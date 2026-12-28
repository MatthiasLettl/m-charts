import { createReadonlyArrayView, extendColumn } from '../../plot-engine/core/growingColumn.js';
import { createPlaceCounter, createPlaceCounts, createRowPainter, PLACE_ROWS, writeRows, type NumberKernel, type RowKernel } from '../../plot-engine/core/rowKernels.js';
import { createArrayLike, createSharedArray } from '../../plot-engine/core/rowKernelThreads.js';
import { BLOCK_ROWS, createBlockReader, createRowReader, isNumberArray, measureColumn, withNumber } from './columnScan.js';
import { datetimeBigInt, finiteNumeric } from './expressions.js';
import { createNumberReader, getColumnCodes, getKernelTimes, type ColumnCache } from './fieldAccess.js';
import { createFieldReader, getFieldDecoding, getFieldLength, isFieldDecoded, setFieldDecoding, type FieldDecoding } from './fieldDecoding.js';
import { getFormula, getValueFormula, writeNumbers } from './formulaColumn.js';
import { getGivenValues } from './renewedValues.js';
import { isRowMarked } from './rowMask.js';
import type { ClientDataField, ClientDataFieldKind, ClientDataValue } from './types.js';

export interface ClientAxisEncoding {
  kind: ClientDataFieldKind;
  categories?: readonly { encoded: number; label: string; value: string | number | boolean }[];
  datetimeOriginNs?: string;
  epochNsValues?: readonly (string | undefined)[];
  encodedScaleMs?: number;
  encodedScale?: number;
  encodedOffset?: number;
  domain?: { min: number; max: number };
}
/** Decode display coordinates when they are read; retain the original column for a no-op projection. */
export function decodeClientField(values: ArrayLike<ClientDataValue>, encoding?: ClientAxisEncoding, lazy = false): ClientDataField {
  const kind = encoding?.kind ?? 'numeric';
  if (kind === 'numeric' && encoding?.encodedScale === undefined && encoding?.encodedOffset === undefined) return { kind, values };
  const decoding: FieldDecoding = { ...createDecoding(values, kind, encoding), renew: (source) => decodeClientField(source, encoding, lazy) };
  const { decode, readSource } = decoding;
  if (!lazy) {
    // Filters read the numbers behind a field. Its own values can take many times their memory, so they wait for an application that wants them.
    let decoded: readonly ClientDataValue[] | undefined;
    const field: ClientDataField = {
      kind,
      get values() { return decoded ??= Array.from({ length: values.length }, (_, row) => decode(readSource(row), row)); },
    };
    setFieldDecoding(field, decoding);
    return field;
  }
  // Compact parallel columns can describe tens of millions of rows. Decode
  // semantics on access; an untouched view must not allocate boxed columns.
  const decoded: ArrayLike<ClientDataValue> = new Proxy({ length: values.length }, {
    get(target, property) {
      if (property === 'length') return target.length;
      if (typeof property !== 'string') return undefined;
      const row = Number(property);
      return Number.isInteger(row) && row >= 0 && row < target.length && String(row) === property ? decode(readSource(row), row) : undefined;
    },
  });
  setFieldDecoding(decoded, decoding);
  return { kind, values: decoded };
}

function createDecoding(values: ArrayLike<ClientDataValue>, kind: ClientDataFieldKind, encoding: ClientAxisEncoding | undefined): FieldDecoding {
  const categories = new Map(encoding?.categories?.map((c) => [c.encoded, c.value]));
  const origin = encoding?.datetimeOriginNs === undefined ? null : BigInt(encoding.datetimeOriginNs);
  const compactRead = (values as { __parallelCompactGetValue?: (index: number) => number }).__parallelCompactGetValue;
  const readSource = compactRead ?? ((row: number) => values[row]);
  const { encodedOffset = 0, encodedScale = 1, encodedScaleMs = 1, epochNsValues } = encoding ?? {};
  const isNumbers = compactRead !== undefined || isNumberArray(values);
  const read = compactRead === undefined ? createBlockReader(values) : createRowReader(compactRead);
  const hasOwnTimes = kind === 'datetime-ns' && Boolean(epochNsValues?.length);
  const apply = (op: 'add' | 'multiply', first: NumberKernel, second: number): NumberKernel => ({ numbers: [first, { op: 'number', value: second }], op });
  const convert = kind === 'numeric' ? (value: number) => value * encodedScale + encodedOffset
    : kind === 'datetime-ns' && isNumbers && origin !== null && !hasOwnTimes
      ? (value: number) => Math.round(value * encodedScaleMs * 1_000_000) : null;
  // The same steps as in `convert`.
  const number = read.number && (kind === 'numeric' ? apply('add', apply('multiply', read.number, encodedScale), encodedOffset)
    : { number: apply('multiply', apply('multiply', read.number, encodedScaleMs), 1_000_000), op: 'round' } as const);
  return {
    ...(kind === 'categorical' && { categories: encoding?.categories }),
    hasOwnTimes,
    length: values.length,
    numbers: convert && {
      convert, isFalling: (kind === 'numeric' ? encodedScale : encodedScaleMs) < 0, read, result: withNumber((start, count, out) => {
        read(start, count, out);
        for (let index = 0; index < count; index += 1) out[index] = convert(out[index]!);
      }, number),
    },
    origin: origin ?? undefined,
    readSource,
    source: values,
    // Encoded chart columns use numbers; semantic raw string arrays have no
    // reusable numeric representation and must be encoded on projection.
    sourceNumbers: ArrayBuffer.isView(values) || values.length === 0 || typeof values[0] === 'number' ? values as ArrayLike<number> : undefined,
    decode(value, row) {
      if (value == null || typeof value === 'number' && !Number.isFinite(value)) return null;
      if (kind === 'boolean') return value === true || value === 1 ? true : value === false || value === 0 ? false : null;
      if (kind === 'categorical') {
        return typeof value === 'number' && encoding?.categories !== undefined ? categories.get(value) ?? null : value;
      }
      if (kind === 'datetime-ns') {
        // The encoded values are all there is without an exact one.
        const exact = epochNsValues?.[row];
        if (exact) return datetimeBigInt(exact);
        if (typeof value === 'number' && origin !== null) return origin + BigInt(Math.round(value * encodedScaleMs * 1_000_000));
        return datetimeBigInt(value);
      }
      const numeric = finiteNumeric(value);
      return numeric === null ? null : numeric * encodedScale + encodedOffset;
    },
  };
}

export function originalClientValues(field: ClientDataField): ArrayLike<number> | undefined {
  return getFieldDecoding(field)?.sourceNumbers;
}

/** Whether a field shows a column as it is. */
export const isClientSource = (field: ClientDataField, source: ArrayLike<ClientDataValue>): boolean => getClientSource(field, source) === source;

/** The column, or the object that stands for it since the application filled it again. Undefined when the field shows something else. */
export function getClientSource(field: ClientDataField, source: ArrayLike<ClientDataValue>): ArrayLike<ClientDataValue> | undefined {
  // Reading the values of a decoded field would decode all of them.
  return [originalClientValues(field), isFieldDecoded(field) ? undefined : field.values].find((values) => values !== undefined && getGivenValues(values) === source);
}

export interface ClientProjection {
  readonly values: ArrayLike<number>;
  readonly encoding: ClientAxisEncoding;
  readonly changed: boolean;
  /** The values as integers for a column of categories. Rows without one have `0xffff_ffff`. */
  getCodes?(): Uint32Array;
}

type NumberRange = NonNullable<ReturnType<typeof measureColumn>>;

/** What a projection of more rows goes on with. */
interface KnownProjection {
  readonly length: number;
  /** Of the finite numbers. */
  readonly range?: NumberRange;
  readonly categories?: CategoryNumbers;
  readonly projected?: ProjectedValues;
  /** Undefined as long as no row has a time. */
  readonly origin?: bigint;
}

const knownProjections = new WeakMap<ClientProjection, KnownProjection>();

/**
 * The numbers of a field for a chart. `first` is the result for the first rows, which have not changed. With `keepsEncoding`, a column that was
 * filled again keeps the unit and the range that the application gave it.
 */
export function projectClientField(
  field: ClientDataField, source: ArrayLike<ClientDataValue>, encoding?: ClientAxisEncoding, first?: ClientProjection, keepsEncoding = false,
): ClientProjection {
  const shown = getClientSource(field, source);
  if (shown === source || keepsEncoding && shown !== undefined) {
    return { values: shown as ArrayLike<number>, encoding: encoding ?? { kind: field.kind }, changed: false };
  }
  const known = first && knownProjections.get(first);
  if (field.kind === 'numeric') {
    // The values of hidden rows do not matter for the range, but they are there, so that a chart keeps the column after a filter.
    const formula = getFormula(field);
    const source = formula?.column.getValues() ?? (isFieldDecoded(field) ? undefined : field.values);
    const read = createNumberReader(field);
    const { activeMask } = formula ?? getValueFormula(field) ?? {};
    const values = isNumberArray(source) ? source : writeNumbers(read, read.number, activeMask ?? null, getFieldLength(field), first?.values as Float64Array | undefined);
    const range = measureMore(values, activeMask, known);
    return remember({ changed: true, encoding: { domain: range ?? { max: 1, min: 0 }, kind: 'numeric' }, values }, { length: values.length, range });
  }
  return field.kind === 'categorical' || field.kind === 'boolean' ? projectValues(field, encoding, known) : projectTimes(field, encoding, first, known);
}

function remember(projection: ClientProjection, known: KnownProjection): ClientProjection {
  knownProjections.set(projection, known);
  return projection;
}

/** The range of all values, from the one of the rows before and the new rows. */
function measureMore(
  values: ArrayLike<number>, mask: Uint32Array | undefined, known: Pick<KnownProjection, 'length' | 'range'> = { length: 0 },
): NumberRange | undefined {
  const range = measureColumn(values.length, createBlockReader(values), mask, undefined, known.length - known.length % BLOCK_ROWS);
  return joinRanges(known.range, range);
}

const joinRanges = (left: NumberRange | undefined, right: NumberRange | undefined): NumberRange | undefined =>
  left === undefined || right === undefined ? left ?? right : { max: Math.max(left.max, right.max), min: Math.min(left.min, right.min) };

/** A number for each different value, in the order in which the rows have them. */
class CategoryNumbers {
  list: NonNullable<ClientAxisEncoding['categories']>;
  range: NumberRange | undefined;
  private next: number;
  private numbers: Map<string, number>;
  /** Another projection has the same list and numbers. */
  private isShared: boolean;

  constructor(private readonly isBoolean: boolean, encoding: ClientAxisEncoding | undefined, known: CategoryNumbers | undefined) {
    this.isShared = known !== undefined;
    this.list = known?.list ?? (isBoolean ? [{ encoded: 0, label: 'False', value: false }, { encoded: 1, label: 'True', value: true }]
      : [...(encoding?.kind === 'categorical' ? encoding.categories ?? [] : [])]);
    this.numbers = known?.numbers ?? new Map(this.list.map(({ encoded, value }) => [`${typeof value}:${value}`, encoded]));
    this.next = known?.next ?? this.list.reduce((max, { encoded }) => Math.max(max, encoded + 1), 0);
    this.range = known?.range;
  }

  encode(value: ClientDataValue): number {
    const number = this.isBoolean
      ? value === true || value === 1 ? 1 : value === false || value === 0 ? 0 : NaN
      : value == null ? NaN : this.numbers.get(`${typeof value}:${value}`) ?? this.add(value);
    if (Number.isFinite(number)) this.range = joinRanges(this.range, { max: number, min: number });
    return number;
  }

  private add(value: NonNullable<ClientDataValue>): number {
    if (this.isShared) [this.list, this.numbers, this.isShared] = [[...this.list], new Map(this.numbers), false];
    const encoded = this.next++;
    this.numbers.set(`${typeof value}:${value}`, encoded);
    (this.list as NonNullable<ClientAxisEncoding['categories']>[number][]).push({ encoded, label: String(value), value: value as string | number | boolean });
    return encoded;
  }
}

function projectValues(field: ClientDataField, encoding: ClientAxisEncoding | undefined, known: KnownProjection | undefined): ClientProjection {
  const { kind } = field;
  const categories = new CategoryNumbers(kind === 'boolean', encoding, known?.categories);
  const projected = projectCodes(field, categories, known) ?? projectRows(field, categories, known);
  const { list, range } = categories;
  return remember(
    { changed: true, getCodes: projected.getCodes, get values() { return projected.getValues(); }, encoding: { categories: list, domain: range ?? { max: 1, min: 0 }, kind } },
    { categories, length: getFieldLength(field), projected },
  );
}

/** What the evaluation of a view found out about the fields of its data. */
const cacheByField = new WeakMap<ClientDataField, ColumnCache>();

/** Lets projections use the codes that filters and styles have. */
export function shareColumnCache(fields: Iterable<ClientDataField>, cache: ColumnCache): void {
  for (const field of fields) cacheByField.set(field, cache);
}

/** Written when something reads them. */
interface ProjectedValues {
  /** By code. Codes without a row have no number. */
  readonly table?: Float64Array;
  /** Whether hidden rows have the number of their code as well. */
  readonly isWhole?: boolean;
  /** What was written so far. */
  readonly numbers: Float64Array | undefined;
  readonly words: Uint32Array | undefined;
  getCodes(): Uint32Array;
  getValues(): Float64Array;
}

/** The last numbers of each column of codes. */
const projectedCodes = new WeakMap<object, ProjectedValues>();

/** Null for a field without codes. */
function projectCodes(field: ClientDataField, categories: CategoryNumbers, known: KnownProjection | undefined): ProjectedValues | null {
  const formula = getValueFormula(field);
  const cache = cacheByField.get(field);
  const codes = formula?.column.codes ?? (cache && formula === undefined ? getColumnCodes(field, cache) : null);
  if (codes === null) return null;
  const { codes: column, values } = codes;
  const { length } = column;
  const count = values.length;
  const all: RowKernel = { op: 'all' };
  const palette = Uint32Array.from({ length: count }, (_, code) => code);
  const sums = createPlaceCounts(count);
  const counter = createPlaceCounter({
    places: { base: 0, count, paints: [{ op: 'codes', palette, rows: all, values: column }] },
    rows: formula === undefined ? all : { mask: formula.activeMask, op: 'mask' },
  });
  if (counter === null) return null;
  const table = new Float64Array(count).fill(NaN);
  const first = known?.projected?.table && known.projected;
  if (first) table.set(first.table!);
  counter.add(sums, first ? toWholeWord(known!.length) : 0, length);
  const getFirstRow = (code: number) => sums.firstRows[code * PLACE_ROWS]!;
  const used = [...palette].filter((code) => sums.counts[code]! > 0).sort((left, right) => getFirstRow(left) - getFirstRow(right));
  for (const code of used) table[code] = categories.encode(values[code]);
  const isWhole = first === undefined || (first.isWhole! && first.table!.every((number, code) => Object.is(number, table[code])));
  // A chart keeps its numbers after a filter that changes none of them.
  const last = projectedCodes.get(codes);
  if (last !== undefined && used.every((code) => Object.is(last.table![code], table[code]))) return last;
  let numbers = first?.numbers;
  let words = first?.words;
  const projected: ProjectedValues = {
    getCodes() {
      if (words?.length === length) return words;
      const from = toWholeWord(words?.length ?? 0);
      words = words === undefined ? createArrayLike(Uint32Array, length, column) : extendColumn(words, length, from);
      const painter = createRowPainter({ base: NO_CATEGORY, paints: [{ op: 'codes', palette: Uint32Array.from(table, toCategory), rows: all, values: column }] });
      if (painter === null) writeCategories(projected.getValues(), words, from);
      else painter.paint(from, length, words);
      return words;
    },
    getValues() {
      if (numbers?.length === length) return numbers;
      const from = toWholeWord(numbers?.length ?? 0);
      numbers = numbers === undefined ? createArrayLike(Float64Array, length, column) : extendColumn(numbers, length, from);
      if (writeRows({ number: { number: { op: 'column', values: column }, op: 'lookup', table }, rows: all }, length, numbers, from) === null) {
        for (let row = from; row < length; row += 1) numbers[row] = table[column[row]!]!;
      }
      return numbers;
    },
    isWhole,
    get numbers() { return numbers; },
    table,
    get words() { return words; },
  };
  if (isWhole) projectedCodes.set(codes, projected);
  return projected;
}

/** Kernels start at a multiple of 32. */
const toWholeWord = (row: number) => row - row % 32;

const NO_CATEGORY = 0xffff_ffff;
const toCategory = (value: number) => value - value === 0 ? value : NO_CATEGORY;

function writeCategories(values: Float64Array, out: Uint32Array, from: number): void {
  for (let row = from; row < out.length; row += 1) out[row] = toCategory(values[row]!);
}

function projectRows(field: ClientDataField, categories: CategoryNumbers, known: KnownProjection | undefined): ProjectedValues {
  const numberByValue = new Map<ClientDataValue, number>();
  const length = getFieldLength(field);
  const first = known?.projected?.getValues();
  const values = first === undefined ? new Float64Array(length) : extendColumn(first, length);
  const { activeMask } = getValueFormula(field) ?? {};
  const read = createFieldReader(field);
  for (let row = first?.length ?? 0; row < length; row += 1) {
    const value = activeMask === undefined || isRowMarked(activeMask, row) ? read(row) : null;
    let number = numberByValue.get(value);
    if (number === undefined) {
      number = categories.encode(value);
      if (numberByValue.size < 65_536) numberByValue.set(value, number);
    }
    values[row] = number;
  }
  let words = known?.projected?.words;
  return {
    getCodes() {
      if (words?.length === length) return words;
      const from = words?.length ?? 0;
      words = words === undefined ? new Uint32Array(length) : extendColumn(words, length);
      writeCategories(values, words, from);
      return words;
    },
    getValues: () => values,
    numbers: values,
    get words() { return words; },
  };
}

function projectTimes(
  field: ClientDataField, encoding: ClientAxisEncoding | undefined, first: ClientProjection | undefined, known: KnownProjection | undefined,
): ClientProjection {
  const length = getFieldLength(field);
  const read = createFieldReader(field);
  const { activeMask } = getValueFormula(field) ?? {};
  const readTime = (row: number): bigint | null => activeMask === undefined || isRowMarked(activeMask, row) ? datetimeBigInt(read(row)) : null;
  let origin: bigint | null = known?.origin ?? (encoding?.kind === 'datetime-ns' && encoding.datetimeOriginNs !== undefined ? BigInt(encoding.datetimeOriginNs) : null);
  for (let row = known?.length ?? 0; origin === null && row < length; row += 1) origin = readTime(row);
  const values = writeTimes(field, origin ?? 0n, readTime, first?.values as Float64Array | undefined);
  const range = measureMore(values, undefined, known);
  return remember({ changed: true, values, encoding: {
    datetimeOriginNs: String(origin ?? 0n), domain: range ?? { max: 1, min: 0 },
    epochNsValues: createReadonlyArrayView(length, (row) => readTime(row)?.toString() ?? ''), kind: 'datetime-ns',
  } }, { length, range, ...(origin !== null && { origin }) });
}

/** Milliseconds since `origin`. `first` has the first rows. */
function writeTimes(field: ClientDataField, origin: bigint, readTime: (row: number) => bigint | null, first: Float64Array | undefined): Float64Array {
  const length = getFieldLength(field);
  const from = toWholeWord(first?.length ?? 0);
  const values = first === undefined ? createSharedArray(Float64Array, length) : extendColumn(first, length, from);
  const time = getKernelTimes(field);
  if (time !== undefined) {
    const elapsed = { op: 'elapsed', times: [{ number: { op: 'number', value: 0 }, origin }, time] } as const;
    const number = { numbers: [elapsed, { op: 'number', value: 1_000_000 }], op: 'divide' } as const;
    if (writeRows({ number, rows: { op: 'all' } }, length, values, from) !== null) return values;
  }
  for (let row = from; row < length; row += 1) {
    const own = readTime(row);
    values[row] = own === null ? NaN : Number(own - origin) / 1_000_000;
  }
  return values;
}
