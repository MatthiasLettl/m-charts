import {
  createBlockReader, createColumnZones, createRowReader, extendColumnZones, fillBlock, hasDifferentBlocks, isNumberArray, withKernel, withNumber,
  type BlockReader, type BlockTest, type ColumnZones, type NumberArray,
} from './columnScan.js';
import { markAppended } from '../../plot-engine/core/appendedRows.js';
import { extendColumn } from '../../plot-engine/core/growingColumn.js';
import { nextNumber } from '../../plot-engine/core/nextNumber.js';
import { createArrayLike, createSharedArray } from '../../plot-engine/core/rowKernelThreads.js';
import { createRowRunner, KERNEL_ROWS, writeRows, type KernelTimes, type NumberKernel, type RowKernel } from '../../plot-engine/core/rowKernels.js';
import { datetimeBigInt } from './expressions.js';
import { createFieldReader, getFieldDecoding, getFieldLength, isFieldDecoded, type CategoryList, type FieldDecoding } from './fieldDecoding.js';
import { getFieldIdentity, getFormula, getValueFormula } from './formulaColumn.js';
import { createTextColumns, type TextColumns } from './textColumn.js';
import type { ClientDataField, ClientDataValue } from './types.js';

/**
 * What filters found out about the columns of one view. Applications can fill
 * the same arrays again for another view, so views do not share it.
 */
export interface ColumnCache {
  readonly codes: WeakMap<object, ColumnCodes | null>;
  /** What else follows from some of them, see `derive`. */
  readonly derived: { readonly inputs: readonly object[]; readonly name: string; readonly value: unknown }[];
  readonly epochs: WeakMap<object, BigInt64Array | null>;
  /** What an expression says about each different value of a column, for each channel. */
  readonly styles: WeakMap<object, Map<string, ValueStyles>>;
  /** What a predicate says about each different value of a column. */
  readonly tests: WeakMap<object, KnownTest>;
  readonly texts: TextColumns;
  /** The same array can be numbers in one field and times in another. */
  readonly timeZones: ZoneMap;
  readonly zones: ZoneMap;
}

/** The styles of the values of a column, each of them at the place of its value. */
export interface ValueStyles {
  /** The values whose style comes from another expression. */
  readonly fallback: Uint8Array;
  /** The values that have a style. */
  readonly marks: Uint8Array;
  /** The bits of the styles. */
  readonly palette: Uint32Array;
  readonly styles: Float64Array;
  readonly values: readonly ClientDataValue[];
}

interface KnownTest {
  readonly kind: ClientDataField['kind'];
  readonly marks: Uint8Array;
  readonly values: readonly ClientDataValue[];
}

/** One pass over a column does not pay for its zones, and no number of them does for values without any order. */
type ZoneMap = WeakMap<object, KnownZones | 'read once' | 'useless'>;

interface KnownZones {
  /** Rows that they describe. */
  readonly length: number;
  readonly zones: ColumnZones;
}

export function createColumnCache(): ColumnCache {
  return { codes: new WeakMap(), derived: [], epochs: new WeakMap(), styles: new WeakMap(), tests: new WeakMap(), texts: createTextColumns(), timeZones: new WeakMap(), zones: new WeakMap() };
}

/** Each of them can take some bytes per row. */
const MAX_DERIVED = 6;

/** Creates something from the columns of these fields only once. */
export function derive<Value>(cache: ColumnCache, name: string, fields: readonly ClientDataField[], create: () => Value): Value {
  const { derived } = cache;
  const at = findDerived(cache, name, fields);
  const entry = at < 0 ? { inputs: fields.map(getColumnKey), name: getDerivedName(name, fields), value: create() } : derived.splice(at, 1)[0]!;
  // The one that was not in use for the longest time comes first.
  derived.push(entry);
  if (derived.length > MAX_DERIVED) derived.shift();
  return entry.value as Value;
}

/** Whether `derive` has this value already. */
export const isDerived = (cache: ColumnCache, name: string, fields: readonly ClientDataField[]): boolean => findDerived(cache, name, fields) >= 0;

function findDerived({ derived }: ColumnCache, name: string, fields: readonly ClientDataField[]): number {
  const inputs = fields.map(getColumnKey);
  const key = getDerivedName(name, fields);
  return derived.findIndex((known) => known.name === key && known.inputs.length === inputs.length && known.inputs.every((input, index) => input === inputs[index]));
}

/** Values have another order as numbers than as texts. */
const getDerivedName = (name: string, fields: readonly ClientDataField[]): string => [name, ...fields.map(({ kind }) => kind)].join();

/** Keeps nothing that follows from other columns than the ones of these fields. */
export function forgetColumns({ derived, epochs }: ColumnCache, fields: readonly ClientDataField[]): void {
  const columns = new Set<object>(fields.map(getColumnKey).flatMap((key) => {
    const times = epochs.get(key) ?? undefined;
    return [key, times ?? key, times && timeOrders.get(times)?.order || key];
  }));
  derived.splice(0, derived.length, ...derived.filter(({ inputs }) => inputs.every((input) => columns.has(input))));
}

/** The rows of `previous` are the first ones of `next`, so that only the others have to be read. */
export function followColumn(next: ClientDataField, previous: ClientDataField, { codes, epochs, timeZones, zones }: ColumnCache): void {
  markAppended(getFieldIdentity(next), getFieldIdentity(previous));
  const [keys, knownKeys] = [next, previous].map((field) => [getColumnKey(field), getFieldDecoding(field)?.source]);
  for (const map of [codes, epochs, timeZones, zones] as readonly WeakMap<object, unknown>[]) {
    knownKeys!.forEach((key, index) => {
      if (key !== undefined && keys![index] !== undefined && map.has(key)) map.set(keys![index], map.get(key));
    });
  }
}

/** Whether the rows of `previous` mean something else by now, as a later batch can tell what a number stands for, or the first time. */
export function isRelabeled(next: ClientDataField, previous: ClientDataField, largest: LargestCode): boolean {
  const [decoding, known] = [getFieldDecoding(next), getFieldDecoding(previous)];
  if (next.kind !== previous.kind || (decoding === undefined) !== (known === undefined) || decoding?.origin !== known?.origin) return true;
  if (!decoding?.categories || !known?.categories) return decoding?.categories !== known?.categories;
  return hasSomeCode(known.source, known.length, findChangedCodes(decoding.categories, known.categories, ({ value }) => value), largest);
}

export const startsWith = (values: readonly ClientDataValue[], first: readonly ClientDataValue[]): boolean =>
  values === first || first.length <= values.length && first.every((value, index) => Object.is(value, values[index]));

/** The numbers that stand for something else in one of two lists. */
export function findChangedCodes<Category extends { readonly encoded: number }>(
  next: CategoryList<Category>, known: CategoryList<Category>, read: (category: Category) => unknown,
): ReadonlySet<number> {
  const most = Math.min(next.count, known.count);
  let same = next.list === known.list ? most : 0;
  // New ones usually come behind all others.
  for (; same < most; same += 1) {
    const [category, other] = [next.list[same]!, known.list[same]!];
    if (category !== other && (category.encoded !== other.encoded || read(category) !== read(other))) break;
  }
  if (same === next.count && same === known.count) return new Set();
  const [values, others] = [next, known].map(({ count, list }) => new Map(list.slice(same, count).map((category) => [category.encoded, read(category)]))) as [Map<number, unknown>, Map<number, unknown>];
  return new Set([...values.keys(), ...others.keys()].filter((code) => values.get(code) !== others.get(code)));
}

/** The largest number of a column that only grows. Rows that it has read stay as they are. */
export class LargestCode {
  private largest = -Infinity;
  private length = 0;

  get(values: ArrayLike<unknown>, rowCount: number): number {
    const from = this.length;
    if (rowCount <= from) return this.largest;
    const measured = isNumberArray(values) ? createRowRunner({ arg: { op: 'all' }, op: 'measure', values })?.run(from - from % 32, rowCount).ranges[0]?.max : undefined;
    if (measured !== undefined) this.largest = Math.max(this.largest, measured);
    else for (let row = from; row < rowCount; row += 1) if ((values[row] as number) > this.largest) this.largest = values[row] as number;
    this.length = rowCount;
    return this.largest;
  }
}

/** Whether one of the first rows has one of these numbers. */
export function hasSomeCode(values: ArrayLike<unknown>, rowCount: number, codes: ReadonlySet<number>, largest: LargestCode): boolean {
  if (codes.size === 0 || rowCount === 0) return false;
  // New categories usually have larger numbers than all before.
  const most = largest.get(values, rowCount);
  if ([...codes].every((code) => code > most)) return false;
  if (values instanceof Uint8Array || values instanceof Uint16Array) {
    const marks = Uint8Array.from({ length: 256 ** values.BYTES_PER_ELEMENT }, (_, code) => Number(codes.has(code)));
    const runner = createRowRunner({ marks, op: 'codes', values });
    if (runner !== null) return runner.run(0, rowCount).markedCount > 0;
  }
  for (let row = 0; row < rowCount; row += 1) if (codes.has(values[row] as number)) return true;
  return false;
}

/** Reads a field as numbers. Everything else is not a finite number. */
export function createNumberReader(field: ClientDataField): BlockReader {
  const decoding = getFieldDecoding(field);
  if (decoding === undefined) return createBlockReader(field.values);
  if (field.kind === 'numeric' && decoding.numbers !== null) return decoding.numbers.result;
  const number = getKernelTimes(field);
  const isExact = decoding.numbers !== null && decoding.origin !== undefined && BigInt(Number(decoding.origin)) === decoding.origin;
  const readTimes = isExact ? decoding.numbers!.result : undefined;
  const origin = Number(decoding.origin);
  return withNumber(readTimes === undefined ? createRowReader(createFieldReader(field)) : (start, count, out) => {
    readTimes(start, count, out);
    for (let index = 0; index < count; index += 1) out[index]! += origin;
  }, number && 'number' in number ? { ...number, op: 'epoch' } : undefined);
}

/** The exact times of a field for a kernel, or undefined when it has none or needs a loop. */
export function getKernelTimes(field: ClientDataField): KernelTimes | undefined {
  if (field.kind !== 'datetime-ns') return undefined;
  const decoding = getFieldDecoding(field);
  if (decoding === undefined) return field.values instanceof BigInt64Array ? { epochs: field.values } : undefined;
  const number = decoding.numbers?.result?.number;
  return number && decoding.origin !== undefined ? { number, origin: decoding.origin } : undefined;
}

/** Exact times in 64 bits. */
export interface ExactTimes {
  readonly epochs: BigInt64Array;
  /** The rows that have one. Undefined when all of them do. */
  readonly rows?: RowKernel;
}

/** The times of a column with many rows, which kernels cannot read as they are. Undefined for others, and when a time does not fit into 64 bits. */
export function getExactTimes(field: ClientDataField, cache: ColumnCache): ExactTimes | undefined {
  if (field.kind !== 'datetime-ns' || getFieldLength(field) < KERNEL_ROWS || getValueFormula(field) !== undefined || getKernelTimes(field) !== undefined) return undefined;
  const epochs = getEpochs(field, cache);
  if (epochs === null) return undefined;
  return { epochs, ...(!wholeEpochs.has(epochs) && { rows: { max: MAX_EPOCH, min: NO_EPOCH + 1n, op: 'epochs', values: epochs } }) };
}

/** The same times with a number for rows without one, too. */
interface TimeOrder {
  readonly hasBigints: boolean;
  readonly hasNull: boolean;
  readonly hasOthers: boolean;
  readonly order: BigInt64Array;
}

/** Null where only a comparison of the values tells their place. When rows came since then, the order still has to go on with them. */
const timeOrders = new WeakMap<BigInt64Array, TimeOrder | null>();

/** Numbers in the order that `compareValues` gives the times of a field. Also for few rows, as sorting would read each of them many times. */
export function getTimeOrder(field: ClientDataField, cache: ColumnCache): BigInt64Array | undefined {
  if (field.kind !== 'datetime-ns' || getValueFormula(field) !== undefined || !isFieldDecoded(field) && field.values instanceof BigInt64Array) return undefined;
  const epochs = getEpochs(field, cache);
  if (epochs === null || wholeEpochs.has(epochs)) return epochs ?? undefined;
  let known = timeOrders.get(epochs);
  if (known === undefined || known !== null && known.order.length < epochs.length) timeOrders.set(epochs, known = placeMissingTimes(field, epochs, known));
  return known?.order;
}

/** The texts of `canonicalValue` decide between a time and anything else: bigints come before null, then numbers and texts, and undefined comes last. */
function placeMissingTimes(field: ClientDataField, epochs: BigInt64Array, known?: TimeOrder): TimeOrder | null {
  const read = createFieldReader(field);
  const from = known?.order.length ?? 0;
  const order = known === undefined ? createSharedArray(BigInt64Array, epochs.length) : extendColumn(known.order, epochs.length);
  let { hasBigints, hasNull, hasOthers } = known ?? { hasBigints: false, hasNull: false, hasOthers: false };
  for (let row = from; row < epochs.length; row += 1) {
    const [epoch, value] = [epochs[row]!, read(row)];
    if (value === null) hasNull = true;
    else if (value === undefined) order[row] = MAX_EPOCH;
    // Another text or number has its place somewhere between the times.
    else if (epoch === NO_EPOCH || epoch >= MAX_EPOCH - 1n) return null;
    else if (typeof value === 'bigint') hasBigints = true;
    else hasOthers = true;
    if (value != null) order[row] = epoch;
  }
  if (hasNull && hasBigints && hasOthers) return null;
  // The first bigint moves every null.
  if (known?.hasNull && hasBigints !== known.hasBigints) return placeMissingTimes(field, epochs);
  if (hasNull) for (let row = from; row < epochs.length; row += 1) if (read(row) === null) order[row] = hasBigints ? MAX_EPOCH - 1n : NO_EPOCH;
  return { hasBigints, hasNull, hasOthers, order };
}

/** A number for each row that has a time. */
export const pickTimed = (number: NumberKernel, { rows }: Partial<ExactTimes>): NumberKernel =>
  rows === undefined ? number : { number, op: 'pick', otherwise: { op: 'number', value: NaN }, rows };

/** Numbers that a range of a field can be looked up in. */
export interface RangeColumn {
  readonly read: BlockReader;
  /** Null for a column that was read only once. */
  readonly zones: ColumnZones | undefined;
  /** The range of `read` that has exactly the rows of a range of the field. Null for no rows. */
  toSource(min: number, max: number): { readonly max: number; readonly min: number } | null;
}

const isSame: RangeColumn['toSource'] = (min, max) => min > max ? null : { max, min };

/**
 * Looks for the range in the numbers behind a decoded field. That takes a few
 * steps for each bound instead of a calculation for each row.
 */
export function createRangeColumn(field: ClientDataField, read: BlockReader, cache: ColumnCache): RangeColumn {
  const decoding = getFieldDecoding(field);
  if (!decoding?.numbers) {
    return { read, toSource: isSame, zones: getColumnZones(field.kind === 'numeric' ? cache.zones : cache.timeZones, getColumnKey(field), getFieldLength(field), read) };
  }
  if (getFormula(field) !== undefined) return { read, toSource: isSame, zones: undefined };
  const { convert, isFalling, read: readSource } = decoding.numbers;
  return {
    read: readSource,
    toSource(min, max) {
      const first = findNumber((value) => isFalling ? convert(value) <= max : convert(value) >= min);
      const last = nextNumber(findNumber((value) => isFalling ? convert(value) < min : convert(value) > max), -1);
      return first > last ? null : { max: Math.min(Number.MAX_VALUE, last), min: first };
    },
    zones: getColumnZones(cache.zones, decoding.source, decoding.length, readSource),
  };
}

const number = new Float64Array(1);
const numberBits = new BigInt64Array(number.buffer);

/** The smallest finite number that passes, or Infinity. All larger ones have to pass as well. */
function findNumber(passes: (value: number) => boolean): number {
  // Floats have the order of their bits, which negative ones count from zero down.
  const toNumber = (position: bigint) => {
    numberBits[0] = position < 0n ? -position : position;
    return position < 0n ? -number[0]! : number[0]!;
  };
  number[0] = Number.MAX_VALUE;
  let high = numberBits[0]! + 1n;
  let low = -numberBits[0]!;
  while (low < high) {
    const middle = (low + high) >> 1n;
    if (passes(toNumber(middle))) high = middle;
    else low = middle + 1n;
  }
  return toNumber(low);
}

/** What identifies the column of a field, for data kept per column. */
export function getColumnKey(field: ClientDataField): object {
  return isFieldDecoded(field) ? getFieldIdentity(field) : field.values;
}

/** The zones of a column, from the second filter on. */
function getColumnZones(zones: ZoneMap, key: object, length: number, read: BlockReader): ColumnZones | undefined {
  let known = zones.get(key);
  if (known === undefined) known = 'read once';
  else if (known === 'read once') known = hasDifferentBlocks(length, read) ? { length, zones: createColumnZones(length, read) } : 'useless';
  else if (known !== 'useless' && known.length < length) known = { length, zones: extendColumnZones(known.zones, known.length, length, read) };
  zones.set(key, known);
  return typeof known === 'string' ? undefined : known.zones;
}

/** A small number for each row, and the value that each of them stands for. It stays the same when more rows come. */
export interface ColumnCodes {
  readonly codes: Uint8Array | Uint16Array;
  /** The largest number that a row has, once something has asked for it. */
  largest?: number;
  /** The number of every value of the source, where they had to be looked up. */
  readonly codeByValue?: Map<ClientDataValue, number>;
  /** How a field decodes `encodedValues`. */
  readonly decoding?: FieldDecoding;
  /** What the source has for each code, where a field decodes it. */
  readonly encodedValues?: readonly ClientDataValue[];
  readonly values: readonly ClientDataValue[];
}

const MAX_CODES = 0x1_0000;

/** The values that rows have. A column of numbers has a code for each number of its type. */
export function getUsedValues(column: ColumnCodes): readonly ClientDataValue[] {
  const { codes, values } = column;
  if (values.length < 256) return values;
  column.largest ??= measureLargest(codes, 0);
  return values.slice(0, column.largest + 1);
}

const measureLargest = (codes: ColumnCodes['codes'], from: number): number =>
  createRowRunner({ arg: { op: 'all' }, op: 'measure', values: codes })?.run(from, codes.length).ranges[0]?.max ?? Infinity;

/** Null for a column with too many different values. Takes up to two bytes per row, once. */
export function getColumnCodes(field: ClientDataField, { codes }: ColumnCache): ColumnCodes | null {
  const calculated = getValueFormula(field)?.column.codes;
  if (calculated) return calculated;
  const key = getColumnKey(field);
  let known = codes.get(key);
  if (known === undefined || known !== null && known.codes.length < getFieldLength(field)) {
    const decoding = getFieldDecoding(field);
    const numbers = getFormula(field)?.column.getValues();
    const source = numbers ?? decoding?.source ?? field.values;
    const readSource = numbers === undefined ? decoding?.readSource : undefined;
    const { codes: first, largest } = known ?? {};
    const before = known;
    if (known?.encodedValues) known = { ...known, values: known.encodedValues };
    known = decoding?.ownTimes ? null : createColumnCodes(source, readSource ?? ((row) => source[row]), known);
    // The rows before have the same codes.
    if (known !== null && largest !== undefined) known.largest = Math.max(largest, measureLargest(known.codes, first!.length - first!.length % 32));
    if (known !== null && decoding !== undefined) {
      known = { ...known, decoding, encodedValues: known.values, values: decodeValues(known.values, decoding, before) };
    }
    codes.set(key, known);
  }
  return known;
}

/** Only decodes what `known` does not have, as a stream with many categories does this for each batch. */
function decodeValues(encoded: readonly ClientDataValue[], decoding: FieldDecoding, known: ColumnCodes | undefined): readonly ClientDataValue[] {
  const decode = (value: ClientDataValue) => decoding.decode(value, -1);
  const { decoding: before, encodedValues, values } = known ?? {};
  if (!decoding.categories || !before?.categories || encodedValues === undefined) return encoded.map(decode);
  const changed = findChangedCodes(decoding.categories, before.categories, ({ value }) => value);
  if (changed.size === 0 && encoded === encodedValues) return values!;
  const decoded = values!.slice(0, encoded.length);
  for (let code = 0; code < encoded.length; code += 1) {
    const value = encoded[code];
    if (code >= encodedValues.length || value !== encodedValues[code] || changed.size > 0 && changed.has(value as number)) decoded[code] = decode(value);
  }
  return decoded;
}

/** `known` has the codes of the first rows. */
function createColumnCodes(
  source: ArrayLike<ClientDataValue>, read: (row: number) => ClientDataValue, known: ColumnCodes | undefined,
): ColumnCodes | null {
  if (source instanceof Uint8Array || source instanceof Uint16Array) {
    return { codes: source, values: countUp(source instanceof Uint8Array ? 256 : MAX_CODES, known) };
  }
  if (known?.codeByValue === undefined && isNumberArray(source)) {
    const codes = (known && createNumberCodes(source, known)) ?? createNumberCodes(source);
    if (codes !== null) return codes;
  }
  return createMappedCodes(source, read, known);
}

/** Null unless all values are integers that fit into a code themselves. */
function createNumberCodes(source: NumberArray, known?: ColumnCodes): ColumnCodes | null {
  const from = known === undefined ? 0 : known.codes.length - known.codes.length % 32;
  const range = createRowRunner({ arg: { op: 'all' }, op: 'measure', values: source })?.run(from, source.length).ranges[0];
  if (range === undefined || !(range.min >= 0 && range.max < MAX_CODES)) return null;
  const length = Math.max(range.max + 1, known?.values.length ?? 0);
  const Type = length <= 256 ? Uint8Array : Uint16Array;
  if (known !== undefined && !(known.codes instanceof Type)) return null;
  const codes = known === undefined
    ? createArrayLike<Uint8Array | Uint16Array>(Type, source.length, source) : extendColumn(known.codes, source.length, from);
  const written = writeRows({ codes: Type, number: { op: 'column', values: source }, rows: { op: 'all' } }, source.length, codes, from);
  return written?.count === source.length - from ? { codes, values: countUp(length, known) } : null;
}

const countUp = (length: number, known: ColumnCodes | undefined): readonly ClientDataValue[] =>
  known?.values.length === length ? known.values : Array.from({ length }, (_, code) => code);

function createMappedCodes(
  source: ArrayLike<ClientDataValue>, read: (row: number) => ClientDataValue, known?: ColumnCodes,
): ColumnCodes | null {
  // Codes stay the same when more rows come. Those of a column of integers were the numbers themselves.
  const codeByValue = known?.codeByValue ?? new Map<ClientDataValue, number>(known?.values.map((_, code) => [code, code]));
  let codes = known === undefined ? createSharedArray<Uint8Array | Uint16Array>(Uint8Array, source.length) : extendColumn(known.codes, source.length);
  const added: ClientDataValue[] = [];
  let last: ClientDataValue;
  let code = -1;
  for (let row = known?.codes.length ?? 0; row < source.length; row += 1) {
    const value = read(row);
    if (value !== last || code < 0) {
      const found = codeByValue.get(value);
      if (found === undefined) {
        if (codeByValue.size === MAX_CODES) return null;
        code = codeByValue.size;
        codeByValue.set(value, code);
        added.push(value);
        if (code === 256) {
          const first = codes.subarray(0, row);
          codes = createSharedArray(Uint16Array, source.length);
          codes.set(first);
        }
      } else code = found;
      last = value;
    }
    codes[row] = code;
  }
  return { codeByValue, codes, values: added.length === 0 && known ? known.values : [...known?.values ?? [], ...added] };
}

/** What a value counts as a time and as none. */
const TIME_FACTORS = Float64Array.of(NaN, 1);

function keepSafeIntegers(values: Float64Array, count: number): void {
  for (let index = 0; index < count; index += 1) {
    const value = values[index]!;
    values[index] = value * TIME_FACTORS[Number(Math.floor(value) === value) & Number(Math.abs(value) <= Number.MAX_SAFE_INTEGER)]!;
  }
}

/** Times as integers relative to `origin`. */
export interface TimeNumbers {
  readonly origin: bigint;
  readonly read: BlockReader;
}

/** Null for times that need all 64 bits, see `getEpochs`. */
export function getTimeNumbers(field: ClientDataField): TimeNumbers | null {
  const decoding = getFieldDecoding(field);
  if (decoding !== undefined) {
    return decoding.numbers === null || decoding.origin === undefined
      ? null : { origin: decoding.origin, read: decoding.numbers.result };
  }
  const { values } = field;
  if (!isNumberArray(values)) return null;
  const read = createBlockReader(values);
  const isInteger = !(values instanceof Float32Array || values instanceof Float64Array);
  return { origin: 0n, read: isInteger ? read : (start, count, out) => {
    read(start, count, out);
    keepSafeIntegers(out, count);
  } };
}

/** Marks a row without a time. */
const NO_EPOCH = -(2n ** 63n);
const MAX_EPOCH = 2n ** 63n - 1n;
const givenEpochs = new WeakMap<object, BigInt64Array>();

/** Tells the times of a field that a chart has in 64 bits already, with the smallest number for rows without one. */
export function shareEpochs(field: ClientDataField, epochs: BigInt64Array): ClientDataField {
  givenEpochs.set(getColumnKey(field), epochs);
  return field;
}

/** Columns that have a time for every row. */
const wholeEpochs = new WeakSet<BigInt64Array>();

/** Nanoseconds since 1970 in 64 bits, or null when a time does not fit. Takes eight bytes per row, once. */
function getEpochs(field: ClientDataField, { epochs }: ColumnCache): BigInt64Array | null {
  const key = getColumnKey(field);
  let known = epochs.get(key);
  if (known === undefined || known !== null && known.length < getFieldLength(field)) epochs.set(key, known = createEpochs(field, known));
  return known;
}

/** Reads the texts of exact times directly, as `decode` would also look at everything else that a column can have. */
function createEpochReader(field: ClientDataField): (row: number) => bigint | null {
  const read = createFieldReader(field);
  const { ownTimes, sourceNumbers } = getFieldDecoding(field) ?? {};
  if (!ownTimes || !sourceNumbers) return (row) => datetimeBigInt(read(row));
  return (row) => {
    const text = ownTimes[row];
    return text && Number.isFinite(sourceNumbers[row]) ? datetimeBigInt(text) : datetimeBigInt(read(row));
  };
}

/** `known` has the first rows. */
function createEpochs(field: ClientDataField, known: BigInt64Array | undefined): BigInt64Array | null {
  if (!isFieldDecoded(field) && field.values instanceof BigInt64Array) return field.values;
  const given = givenEpochs.get(getColumnKey(field));
  if (given !== undefined) return given;
  const read = createEpochReader(field);
  const length = getFieldLength(field);
  const epochs = known === undefined ? createSharedArray(BigInt64Array, length) : extendColumn(known, length);
  let isWhole = known === undefined || wholeEpochs.has(known);
  for (let row = known?.length ?? 0; row < length; row += 1) {
    const value = read(row);
    if (value !== null && (value <= NO_EPOCH || value > MAX_EPOCH)) return null;
    epochs[row] = value ?? NO_EPOCH;
    if (value === null) isWhole = false;
  }
  if (isWhole) wholeEpochs.add(epochs);
  const order = known && timeOrders.get(known);
  if (order !== undefined) timeOrders.set(epochs, order);
  return epochs;
}

/**
 * Rows with a time between two bounds, which are included, or null for no
 * bound. Returns null for times that do not fit in 64 bits. Compares the halves
 * of each number, as a bigint for every row would be an object each.
 */
export function createEpochRangeTest(
  field: ClientDataField, min: bigint | null, max: bigint | null, cache: ColumnCache,
): BlockTest | null {
  const epochs = getEpochs(field, cache);
  if (epochs === null) return null;
  const lowest = !isFieldDecoded(field) && epochs === field.values ? NO_EPOCH : NO_EPOCH + 1n;
  const low64 = min === null || min < lowest ? lowest : min;
  const high64 = max === null || max > MAX_EPOCH ? MAX_EPOCH : max;
  if (low64 > high64) return withKernel((_, count, out, at) => fillBlock(count, out, at, false), { op: 'none' });
  const words = new Int32Array(epochs.buffer, epochs.byteOffset, epochs.length * 2);
  const bounds: EpochBounds = {
    maxHigh: Number(high64 >> 32n), maxLow: Number(high64 & 0xffff_ffffn),
    minHigh: Number(low64 >> 32n), minLow: Number(low64 & 0xffff_ffffn),
  };
  return withKernel(
    (start, count, out, at) => writeEpochRange(words, start * 2, count, bounds, out, at),
    { max: high64, min: low64, op: 'epochs', values: epochs },
  );
}

interface EpochBounds {
  readonly maxHigh: number;
  readonly maxLow: number;
  readonly minHigh: number;
  readonly minLow: number;
}

function writeEpochRange(
  words: Int32Array, first: number, count: number, { maxHigh, maxLow, minHigh, minLow }: EpochBounds,
  out: Uint32Array, at: number,
): void {
  for (let row = 0, word = at; row < count; word += 1) {
    let bits = 0;
    for (const end = Math.min(count, row + 32); row < end; row += 1) {
      const low = words[first + row * 2]! >>> 0;
      const high = words[first + row * 2 + 1]!;
      if ((high > minHigh || (high === minHigh && low >= minLow)) &&
        (high < maxHigh || (high === maxHigh && low <= maxLow))) bits |= 1 << (row & 31);
    }
    out[word] = bits;
  }
}
