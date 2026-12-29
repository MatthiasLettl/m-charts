import { extendColumn } from '../../plot-engine/core/growingColumn.js';
import { createRowRunner, KERNEL_ROWS, MAX_KERNEL_PARTS, writeDifferences, writeRows, isAscending as checkOrder, type KernelNumbers, type NumberKernel } from '../../plot-engine/core/rowKernels.js';
import { countWorkers, createSharedArray, MIN_THREAD_ROWS } from '../../plot-engine/core/rowKernelThreads.js';
import { runNow } from '../../plot-engine/core/rowWork.js';
import { sortRows } from '../../plot-engine/core/sortRows.js';
import { numberOnWorkers, sortColumn, type SortNumbers } from '../../plot-engine/core/sortThreads.js';
import { BLOCK_ROWS, isNumberArray, type BlockReader } from './columnScan.js';
import { datetimeBigInt, finiteNumeric } from './expressions.js';
import { createColumnCache, createNumberReader, derive, getColumnCodes, getExactTimes, getTimeNumbers, getTimeOrder, getUsedValues, isDerived, type ColumnCache } from './fieldAccess.js';
import { createFieldReader, getFieldDecoding, getFieldLength, isFieldDecoded } from './fieldDecoding.js';
import { getFormula } from './formulaColumn.js';
import { canonicalValue, compareValues, toBoolean } from './predicates.js';
import { getRowMaskCount, getRowMaskIndices, isRowMarked, type RowMask } from './rowMask.js';
import type { ClientDataField, ClientDataValue } from './types.js';

/** With a smaller share of the rows, the others never take part in the sorting. */
const FEW_ROWS = 1 / 3;
/** The same when the order of all rows is known. */
const FEW_ORDERED_ROWS = 1 / 10;
/** With a smaller one, they take part when the same rows get in order again. */
const MOST_ROWS = 0.95;

/** All rows, one part after the other. */
interface PartOrder {
  /** Rows of the same part have the same numbers in all of them. Gone once the parts have numbers. */
  keys: readonly SortNumbers[];
  parts: RowParts | null;
  isUsed: boolean;
  /** Null when they are in this order already. */
  readonly rows: Uint32Array | null;
}

/** The rows that a difference looks at. */
interface DifferenceFields {
  readonly direction: 'backward' | 'forward';
  readonly input: ClientDataField;
  /** The exact times of the input, with the smallest number for rows without one. */
  readonly inputTimes?: BigInt64Array;
  readonly missingValue?: 'null' | 'zero';
  /** Rows follow each other in the order of its values. */
  readonly order: ClientDataField | undefined;
  /** Rows with other values in one of them do not belong together. */
  readonly parts: readonly ClientDataField[];
}

/** The number of the part that each row belongs to, or none for a single part. */
interface RowParts {
  readonly codes?: Uint8Array | Uint16Array | Uint32Array;
  readonly count: number;
}

/**
 * The difference between each active row and the active one before or after it.
 * The order and the parts of all rows stay the same with another filter, so
 * only the differences are calculated again then. `known` is the result for the
 * first rows. The new one continues it, unless new rows come before or change some of them.
 */
export function calculateDifferences(
  given: DifferenceFields, activeMask: RowMask, cache: ColumnCache, rowCount: number, known?: Float64Array,
): Float64Array {
  const fields = withExactTimes(given, cache);
  const appended = known && appendDifferences(fields, activeMask, cache, rowCount, known);
  if (appended) return appended;
  const values = calculateAll({ ...fields, parts: fields.parts.map((field) => toTimeOrder(field, cache) ?? field) }, activeMask, cache, rowCount);
  // The next rows do not make them fewer.
  if (known && lastRows.get(known) === null) lastRows.set(values, null);
  return values;
}

/** Times that are texts or bigints take a detour for every row. */
function withExactTimes(fields: DifferenceFields, cache: ColumnCache): DifferenceFields {
  const input = getTimeNumbers(fields.input) === null ? getExactTimes(fields.input, cache) : undefined;
  const order = fields.order && toTimeOrder(fields.order, cache);
  return { ...fields, ...(input && (input.rows ? { inputTimes: input.epochs } : { input: toTimeField(input.epochs) })), ...(order && { order }) };
}

const toTimeField = (values: BigInt64Array): ClientDataField => ({ kind: 'datetime-ns', values });

function toTimeOrder(field: ClientDataField, cache: ColumnCache): ClientDataField | undefined {
  const order = getTimeNumbers(field) === null ? getTimeOrder(field, cache) : undefined;
  return order && toTimeField(order);
}

function calculateAll(fields: DifferenceFields, activeMask: RowMask, cache: ColumnCache, rowCount: number): Float64Array {
  const { direction, missingValue, order, parts: partFields } = fields;
  const orderFields = order === undefined ? [] : [order];
  const allFields = [...partFields, ...orderFields];
  const activeShare = allFields.length === 0 ? 1 : getRowMaskCount(activeMask) / rowCount;
  const partOrderName = `order in ${partFields.length} parts`;
  const isKnown = isDerived(cache, partOrderName, allFields) || orderFields.length > 0 && isDerived(cache, 'order', orderFields);
  // Rows without parts that are in order already need no sorting.
  const isOrdered = () => order === undefined || isInOrder(order);
  if (activeShare < (isKnown ? FEW_ORDERED_ROWS : FEW_ROWS) ||
    !isKnown && isFirstUse(partFields.length, allFields, cache) && activeShare < MOST_ROWS && !(partFields.length === 0 && isOrdered())) {
    return calculateOnce(fields, activeMask, cache, rowCount);
  }
  const usesThreads = rowCount >= MIN_THREAD_ROWS && countWorkers() > 0;
  const codedParts = derive(cache, 'parts', partFields, () => findParts(partFields, cache, rowCount));
  // A kernel needs the rows of many parts one part after the other, the loop only those without codes.
  const hasMany = codedParts === null || codedParts.count > MAX_KERNEL_PARTS;
  const isGrouped = codedParts === null || hasMany && usesThreads;
  let parts = codedParts;
  let rows: Uint32Array | null;
  if (isGrouped) {
    const known = derive(cache, partOrderName, allFields, () => orderParts(partFields, orderFields, cache, rowCount));
    ({ parts, rows } = known);
    // The next filters need a number for each part. Nobody knows yet whether there are any.
    if (parts === null && !known.isUsed && !usesThreads) {
      known.isUsed = true;
      return subtractInOrder(fields, rowCount, known.keys, rows ?? createRowNumbers(rowCount), { mask: activeMask });
    }
    if (parts === null) [known.parts, known.keys] = [parts = numberParts(known, rowCount), []];
  } else rows = derive(cache, 'order', orderFields, () => isOrdered() ? null : sortByFields(orderFields, 0, cache, rowCount).rows);
  const { codes, count } = parts!;
  const isForward = direction === 'forward';
  const missing = missingValue === 'zero' ? 0 : NaN;
  const values = createSharedArray(Float64Array, rowCount);
  // On one core, a kernel takes longer for rows in another order than the loop.
  const difference = rowCount < KERNEL_ROWS || !usesThreads && (rows !== null || hasMany && !isGrouped) ? undefined : getDifferenceKernel(fields);
  if (difference !== undefined && writeDifferences(
    { difference, isForward, missing, parts: { ...parts!, isGrouped }, rows: { mask: activeMask, op: 'mask' } }, rowCount, values, rows ?? undefined,
  )) return values;

  const subtract = createSubtraction(fields, rowCount);
  /** The last row of each part, counted from one. */
  const last = new Uint32Array(count);
  values.fill(NaN);
  for (let index = 0; index < rowCount; index += 1) {
    const row = rows === null ? index : rows[index]!;
    if ((activeMask[row >>> 5]! >>> (row & 31) & 1) === 0) continue;
    const part = codes === undefined ? 0 : codes[row]!;
    const previous = last[part]! - 1;
    last[part] = row + 1;
    if (isForward) values[row] = missing;
    const difference = previous < 0 ? NaN : subtract(row, previous);
    const result = difference - difference === 0 ? difference : missing;
    if (!isForward) values[row] = result;
    else if (previous >= 0) values[previous] = result;
  }
  return values;
}

function isFirstUse(partCount: number, fields: readonly ClientDataField[], cache: ColumnCache): boolean {
  let isFirst = false;
  derive(cache, `use of ${partCount} parts`, fields, () => isFirst = true);
  return isFirst;
}

/** Sorts nothing but the active rows. That takes less time than all of them, but has to be done again for others. */
function calculateOnce(fields: DifferenceFields, activeMask: RowMask, cache: ColumnCache, rowCount: number): Float64Array {
  const rows = getRowMaskIndices(activeMask);
  const pick = (field: ClientDataField): ClientDataField => {
    if (isFieldDecoded(field)) {
      const read = createFieldReader(field);
      return { kind: field.kind, values: Array.from(rows, read) };
    }
    const { values } = field;
    const Type = isNumberArray(values) || values instanceof BigInt64Array ? values.constructor : Array;
    const picked = new (Type as new (length: number) => ClientDataValue[])(rows.length);
    for (let index = 0; index < rows.length; index += 1) picked[index] = values[rows[index]!];
    return { kind: field.kind, values: picked };
  };
  const { order, parts } = fields;
  const isFew = rows.length < rowCount * FEW_ROWS;
  const allFields = [...parts, ...order === undefined ? [] : [order]];
  const { keys, rows: sorted } = isFew ? sortByFields(allFields.map(pick), parts.length, createColumnCache(), rows.length)
    : sortByFields(allFields, parts.length, cache, rowCount, rows.slice());
  return subtractInOrder(fields, rowCount, keys, sorted, isFew ? { picked: rows } : {});
}

/** The differences between sorted rows. The keys and the order can be those of some `picked` rows, or contain rows that the mask hides. */
function subtractInOrder(
  fields: DifferenceFields, rowCount: number, keys: readonly SortNumbers[], sorted: Uint32Array, { mask, picked }: { readonly mask?: RowMask; readonly picked?: Uint32Array },
): Float64Array {
  const { direction, missingValue } = fields;
  const missing = missingValue === 'zero' ? 0 : NaN;
  const subtract = createSubtraction(fields, rowCount, picked !== undefined);
  const values = createSharedArray(Float64Array, rowCount).fill(NaN);
  for (let index = 0, last = -1, previous = -1; index < sorted.length; index += 1) {
    const row = sorted[index]!;
    if (mask !== undefined && (mask[row >>> 5]! >>> (row & 31) & 1) === 0) continue;
    const at = picked === undefined ? row : picked[row]!;
    let isPair = previous >= 0;
    for (let key = 0; key < keys.length && isPair; key += 1) isPair = isSameNumber(keys[key]![row]!, keys[key]![previous]!);
    const difference = isPair ? subtract(at, last) : NaN;
    const result = difference - difference === 0 ? difference : missing;
    if (direction === 'backward') values[at] = result;
    else {
      values[at] = missing;
      if (previous >= 0) values[last] = result;
    }
    previous = row;
    last = at;
  }
  return values;
}

const isSameNumber = (value: bigint | number, other: bigint | number): boolean => value === other || Number.isNaN(value) && Number.isNaN(other);

/** The last active row of each part, for the rows that come after it. */
interface LastRows {
  readonly last: Map<number, number>;
  /** By field, the part of each value and of each code, and what the codes stood for. */
  readonly partsByCode: { readonly parts: number[]; readonly values: readonly ClientDataValue[] }[];
  readonly partsByKey: readonly Map<ClientDataValue, number>[];
  /** The part of each pair of parts, where several fields tell it. */
  readonly partsByPair: Map<number, number>;
}

/** Null for too many parts. */
const lastRows = new WeakMap<Float64Array, LastRows | null>();

/** Each of them takes up to about 100 bytes. */
const MAX_LAST_ROWS = 2 ** 21;

/** Looks only at the rows behind those of `known`. Null when these do not just come after the ones before. */
function appendDifferences(
  { direction, input, inputTimes, missingValue, order, parts }: DifferenceFields, activeMask: RowMask, cache: ColumnCache, rowCount: number, known: Float64Array,
): Float64Array | null {
  const from = known.length;
  let state = lastRows.get(known);
  if (state === null || direction === 'forward' || (order !== undefined && !isInOrder(order, state === undefined ? 0 : Math.max(0, from - 1)))) return null;
  // Without codes, each row tells its value.
  const columns = parts.map((field) => getColumnCodes(field, cache) ?? createFieldReader(field));
  const isNew = state === undefined;
  state ??= { last: new Map(), partsByCode: [], partsByKey: parts.map(() => new Map()), partsByPair: new Map() };
  // An error behind this step brings back `known`, whose last rows are others then.
  lastRows.delete(known);
  const giveUp = () => {
    lastRows.set(known, null);
    return null;
  };
  const { last, partsByCode, partsByKey, partsByPair } = state;
  for (const [index, column] of columns.entries()) {
    if (typeof column === 'function') continue;
    const before = partsByCode[index];
    // A formula gets its own codes from some number of rows on.
    const isSame = before?.values === column.values || before?.values.every((value, code) => Object.is(value, column.values[code]));
    partsByCode[index] = { parts: isSame ? before!.parts : [], values: column.values };
  }
  const findOwn = (index: number, value: ClientDataValue) => getNumber(partsByKey[index]!, getPartKey(value, parts[index]!.kind));
  const findPart = (row: number): number => {
    let part = 0;
    for (let index = 0; index < columns.length; index += 1) {
      const column = columns[index]!;
      const own = typeof column === 'function' ? findOwn(index, column(row))
        : partsByCode[index]!.parts[column.codes[row]!] ??= findOwn(index, column.values[column.codes[row]!]);
      part = index === 0 ? own : getNumber(partsByPair, part * MAX_LAST_ROWS * 2 + own);
    }
    return part;
  };
  for (let row = 0; isNew && row < from; row += 1) {
    if (isRowMarked(activeMask, row)) last.set(findPart(row), row);
    if (last.size > MAX_LAST_ROWS) return giveUp();
  }
  const missing = missingValue === 'zero' ? 0 : NaN;
  const subtract = createSubtraction({ input, inputTimes }, rowCount, true);
  const values = extendColumn(known, rowCount);
  for (let row = from; row < rowCount; row += 1) {
    if (!isRowMarked(activeMask, row)) {
      values[row] = NaN;
      continue;
    }
    const part = findPart(row);
    const previous = last.get(part);
    const difference = previous === undefined ? NaN : subtract(row, previous);
    values[row] = difference - difference === 0 ? difference : missing;
    last.set(part, row);
    if (last.size > MAX_LAST_ROWS) return giveUp();
  }
  lastRows.set(values, state);
  return values;
}

/** The number of a key, or the next one for a new key. */
function getNumber<Key>(numbers: Map<Key, number>, key: Key): number {
  let number = numbers.get(key);
  if (number === undefined) numbers.set(key, number = numbers.size);
  return number;
}

function getDifferenceKernel({ input, inputTimes }: DifferenceFields): BigInt64Array | NumberKernel | undefined {
  if (inputTimes !== undefined) return undefined;
  if (input.kind === 'numeric') return createNumberReader(input).number;
  if (!isFieldDecoded(input) && input.values instanceof BigInt64Array) return input.values;
  return getTimeNumbers(input)?.read.number;
}

const HIGH = 2 ** 32;

/** The lower and the upper half of every time in a column of 64 bit integers. As numbers, large ones round first. */
function getEpochHalves(field: ClientDataField): Int32Array | null {
  if (field.kind !== 'datetime-ns' || isFieldDecoded(field) || !(field.values instanceof BigInt64Array)) return null;
  return toHalves(field.values);
}

const toHalves = ({ buffer, byteOffset, length }: BigInt64Array): Int32Array => new Int32Array(buffer, byteOffset, length * 2);

/** The upper half of the smallest number, whose lower one is zero. */
const NO_TIME = -(2 ** 31);

/** The value of one row less the value of another, or NaN when one of them has none. `isForFew` does not copy a column for some of its rows. */
function createSubtraction({ input, inputTimes }: Pick<DifferenceFields, 'input' | 'inputTimes'>, rowCount: number, isForFew = false): (row: number, other: number) => number {
  const read = input.kind === 'numeric' ? createNumberReader(input) : getTimeNumbers(input)?.read;
  const numbers = findNumbers(input) ?? (read === undefined || isForFew ? undefined : copyNumbers(read, rowCount));
  if (numbers !== undefined) return (row, other) => numbers[row]! - numbers[other]!;
  const halves = inputTimes === undefined ? getEpochHalves(input) : toHalves(inputTimes);
  if (halves !== null) {
    const hasTime = (row: number) => inputTimes === undefined || halves[row * 2 + 1] !== NO_TIME || halves[row * 2] !== 0;
    return (row, other) => !hasTime(row) || !hasTime(other) ? NaN : (halves[row * 2 + 1]! - halves[other * 2 + 1]!) * HIGH + ((halves[row * 2]! >>> 0) - (halves[other * 2]! >>> 0));
  }
  const readRow = createFieldReader(input);
  if (input.kind === 'numeric') return (row, other) => (finiteNumeric(readRow(row)) ?? NaN) - (finiteNumeric(readRow(other)) ?? NaN);
  return (row, other) => {
    const time = datetimeBigInt(readRow(row));
    const otherTime = datetimeBigInt(readRow(other));
    return time === null || otherTime === null ? NaN : Number(time - otherTime);
  };
}

/** The numbers of a field, where a column has them. */
function findNumbers(field: ClientDataField): KernelNumbers | undefined {
  const formula = getFormula(field);
  if (formula !== undefined) return formula.column.getValues();
  return field.kind === 'numeric' && !isFieldDecoded(field) && isNumberArray(field.values) ? field.values : undefined;
}

function copyNumbers(read: BlockReader, rowCount: number): Float64Array {
  const numbers = new Float64Array(rowCount);
  for (let start = 0; start < rowCount; start += BLOCK_ROWS) {
    const end = Math.min(rowCount, start + BLOCK_ROWS);
    read(start, end - start, numbers.subarray(start, end));
  }
  return numbers;
}

const MAX_CODES = 0x1_0000;

/** Null for too many parts. */
function findParts(fields: readonly ClientDataField[], cache: ColumnCache, rowCount: number): RowParts | null {
  if (fields.length === 0) return { count: 1 };
  const columns = fields.map((field) => findFieldParts(field, cache));
  const count = columns.reduce((product, column) => product * (column?.count ?? Infinity), 1);
  if (count > MAX_CODES) return null;
  const [first, ...others] = columns as readonly CodeParts[];
  const { codes, table } = first!;
  if (others.length === 0 && table === undefined) return { codes, count };
  const Type = count <= 256 ? Uint8Array : Uint16Array;
  const combined = createSharedArray<Uint8Array | Uint16Array>(Type, rowCount);
  let step = first!.count;
  const number = others.reduce<NumberKernel>((sum, column) => {
    const part = { numbers: [getPart(column), { op: 'number', value: step }], op: 'multiply' } as const;
    step *= column.count;
    return { numbers: [sum, part], op: 'add' };
  }, getPart(first!));
  if (writeRows({ codes: Type, number, rows: { op: 'all' } }, rowCount, combined) === null) return null;
  return { codes: combined, count };
}

/** Codes, and the part that each of them stands for when it is another number. */
interface CodeParts extends RowParts {
  readonly codes: Uint8Array | Uint16Array;
  readonly table?: Float64Array;
}

const getPart = ({ codes, table }: CodeParts): NumberKernel =>
  table === undefined ? { op: 'column', values: codes } : { number: { op: 'column', values: codes }, op: 'lookup', table };

/** Several codes can stand for equal values. Null for a column with too many of them. */
function findFieldParts(field: ClientDataField, cache: ColumnCache): CodeParts | null {
  const known = getColumnCodes(field, cache);
  if (known === null) return null;
  const parts = new Map<ClientDataValue, number>();
  const table = Float64Array.from(getUsedValues(known), (value) => getNumber(parts, getPartKey(value, field.kind)));
  return { codes: known.codes, count: parts.size, table: parts.size === table.length ? undefined : table };
}

/** The same for two values exactly when they compare as equal. */
function getPartKey(value: ClientDataValue, kind: ClientDataField['kind']): ClientDataValue {
  const key = kind === 'boolean' ? toBoolean(value) : kind === 'datetime-ns' ? datetimeBigInt(value) : kind === 'numeric' ? finiteNumeric(value) : null;
  return key ?? canonicalValue(value);
}

/** All rows in the order of their parts and then of a field. */
function orderParts(parts: readonly ClientDataField[], order: readonly ClientDataField[], cache: ColumnCache, rowCount: number): PartOrder {
  const { keys, rows } = sortByFields([...parts, ...order], parts.length, cache, rowCount);
  let sortedCount = 0;
  while (sortedCount < rowCount && rows[sortedCount] === sortedCount) sortedCount += 1;
  return { isUsed: false, keys, parts: null, rows: sortedCount === rowCount ? null : rows };
}

function numberParts({ keys, rows: order }: PartOrder, rowCount: number): RowParts {
  const rows = order ?? createRowNumbers(rowCount);
  return runNow(numberOnWorkers(rows, keys)) ?? numberRows(rows, keys);
}

/** Gives sorted rows with the same keys the same number. */
function numberRows(rows: Uint32Array, keys: readonly SortNumbers[]): RowParts {
  const codes = new Uint32Array(rows.length);
  let part = 0;
  for (const key of keys) {
    part = 0;
    let [last, lastCode] = [key[rows[0]!]!, 0];
    for (let index = 1; index < rows.length; index += 1) {
      const row = rows[index]!;
      const value = key[row]!;
      const code = codes[row]!;
      if (code !== lastCode || !isSameNumber(value, last)) part += 1;
      [last, lastCode] = [value, code];
      codes[row] = part;
    }
  }
  return { codes, count: part + 1 };
}

/** All rows, or the ones of a list, in the order of these fields, the first one first. */
function sortByFields(
  fields: readonly ClientDataField[], partCount: number, cache: ColumnCache, rowCount: number, list?: Uint32Array,
): {
  /** Rows with the same values in the first fields, as many as `partCount`, have the same number in all of these. */
  readonly keys: readonly SortNumbers[];
  readonly rows: Uint32Array;
} {
  // Every sort keeps the order of equal rows, so the last field comes first.
  const lastFirst = [...fields].reverse();
  const orderCount = fields.length - partCount;
  const quickKeys = rowCount < MIN_THREAD_ROWS || list !== undefined || countWorkers() === 0 ? [] : lastFirst.flatMap((field) => getQuickKey(field, cache, rowCount) ?? []);
  if (quickKeys.length === fields.length) {
    let order: Uint32Array | null | undefined = null;
    for (const key of quickKeys) {
      const sorted: Uint32Array | null | undefined = runNow(sortColumn(key, { rows: order }));
      order = sorted === null ? order : sorted;
      if (order === undefined) break;
    }
    if (order !== undefined) return { keys: quickKeys.slice(orderCount), rows: order ?? createRowNumbers(rowCount) };
  }
  const rows = list ?? createRowNumbers(rowCount);
  const keysByField = lastFirst.map((field) => createSortKeys(field, cache, rowCount));
  if (!keysByField.includes(null)) {
    for (const own of keysByField) for (const key of own ?? []) sortRows(rows, key);
    return { keys: keysByField.slice(orderCount).flatMap((own) => own ?? []), rows };
  }
  const comparisons = fields.map((field) => {
    const read = createFieldReader(field);
    return (row: number, other: number) => compareValues(read(row), read(other), field.kind);
  });
  const compare = (row: number, other: number, own = comparisons): number => {
    for (const compareField of own) {
      const result = compareField(row, other);
      if (result !== 0) return result;
    }
    return 0;
  };
  let isSorted = true;
  for (let index = 1; index < rows.length && isSorted; index += 1) isSorted = compare(rows[index - 1]!, rows[index]!) <= 0;
  if (!isSorted) rows.sort((row, other) => compare(row, other) || row - other);
  const parts = comparisons.slice(0, partCount);
  const key = new Uint32Array(rowCount);
  for (let index = 1; index < rows.length; index += 1) {
    const [row, previous] = [rows[index]!, rows[index - 1]!];
    key[row] = key[previous]! + (compare(row, previous, parts) === 0 ? 0 : 1);
  }
  return { keys: [key], rows };
}

function createRowNumbers(rowCount: number): Uint32Array {
  const rows = createSharedArray(Uint32Array, rowCount);
  for (let row = 0; row < rowCount; row += 1) rows[row] = row;
  return rows;
}

/** Whether the values of a field ascend, from a row on. Only looks at the column behind it where that is enough. */
function isInOrder(field: ClientDataField, from = 0): boolean {
  if (field.kind !== 'numeric' && field.kind !== 'datetime-ns') return false;
  const halves = getEpochHalves(field);
  if (halves !== null) {
    for (let at = 2 * from + 2; at < halves.length; at += 2) {
      const change = halves[at + 1]! - halves[at - 1]!;
      if (change < 0 || change === 0 && (halves[at]! >>> 0) < (halves[at - 2]! >>> 0)) return false;
    }
    return true;
  }
  const decoding = getFieldDecoding(field);
  if (decoding?.numbers?.isFalling) return false;
  const values = decoding === undefined ? field.kind === 'numeric' ? createNumberReader(field).values : undefined : decoding.numbers?.read.values;
  if (values === undefined) {
    const read = createFieldReader(field);
    const length = getFieldLength(field);
    let last = from < length ? read(from) : null;
    for (let row = from + 1; row < length; row += 1) {
      const value = read(row);
      if (compareValues(last, value, field.kind) > 0) return false;
      last = value;
    }
    return true;
  }
  if (checkOrder(from === 0 ? values : values.subarray(from)) !== true) return false;
  // Infinite values have another place among the missing ones, see `placeMissing`.
  const { convert = Number } = decoding?.numbers ?? {};
  return Number.isFinite(convert(values[from]!)) && Number.isFinite(convert(values[values.length - 1]!));
}

/** Numbers in the order of the values that all cores can sort. Null when that needs a closer look at the missing ones. */
function getQuickKey(field: ClientDataField, cache: ColumnCache, rowCount: number): SortNumbers | null {
  if (field.kind !== 'numeric' && field.kind !== 'datetime-ns') {
    const ranks = rankCodes(field, cache);
    if (ranks === null) return null;
    const number = { number: { op: 'column', values: ranks.codes }, op: 'lookup', table: Float64Array.from(ranks.ranks) } as const;
    const key = createSharedArray(Uint16Array, rowCount);
    return writeRows({ codes: Uint16Array, number, rows: { op: 'all' } }, rowCount, key) && key;
  }
  if (getEpochHalves(field) !== null) return field.values as BigInt64Array;
  const read = field.kind === 'numeric' ? createNumberReader(field) : getTimeNumbers(field)?.read;
  if (read === undefined) return null;
  let key: KernelNumbers | null = null;
  // Reading the values of other fields would make a list of them.
  if (field.kind === 'numeric' && !isFieldDecoded(field) && getFormula(field) === undefined && isNumberArray(field.values)) key = field.values;
  const isPlain = key !== null;
  if (key === null) {
    if (read.number === undefined) return null;
    const written = createSharedArray(Float64Array, rowCount);
    if (writeRows({ number: read.number, rows: { op: 'all' } }, rowCount, written) === null) return null;
    key = written;
  }
  const count = (min: number, max: number) => createRowRunner({ max, min, op: 'range', values: key })?.run(0, rowCount).markedCount;
  // Numbers that are not there come last. `compareValues` puts others somewhere else.
  return count(-Number.MAX_VALUE, Number.MAX_VALUE) === rowCount || isPlain && count(-Infinity, -Infinity) === 0 ? key : null;
}

/** Numbers in the order of the values, the least important ones first. Null when only a comparison of the values can tell their order. */
function createSortKeys(field: ClientDataField, cache: ColumnCache, rowCount: number): readonly KernelNumbers[] | null {
  if (field.kind === 'numeric' || field.kind === 'datetime-ns') {
    const halves = getEpochHalves(field);
    if (halves !== null) {
      const low = new Uint32Array(rowCount);
      const high = new Int32Array(rowCount);
      for (let row = 0; row < rowCount; row += 1) {
        low[row] = halves[row * 2]!;
        high[row] = halves[row * 2 + 1]!;
      }
      return [low, high];
    }
    const read = field.kind === 'numeric' ? createNumberReader(field) : getTimeNumbers(field)?.read;
    const numbers = read && placeMissing(findNumbers(field) ?? copyNumbers(read, rowCount), field);
    return numbers ? [numbers] : null;
  }
  const ranked = rankCodes(field, cache);
  return ranked && [ranked.codes.map((code) => ranked.ranks[code]!) as Uint16Array];
}

/** The place of each code among the values of a column. Null for too many of them, and without a clear order. */
function rankCodes(field: ClientDataField, cache: ColumnCache): { readonly codes: Uint8Array | Uint16Array; readonly ranks: Uint16Array } | null {
  const known = getColumnCodes(field, cache);
  // The order of booleans next to numbers depends on which ones meet.
  if (known === null || (field.kind === 'boolean' && known.values.some((value) => typeof value !== 'boolean' && value != null))) return null;
  const { codes, values } = known;
  const compare = (code: number, other: number) => compareValues(values[code], values[other], field.kind);
  const sorted = [...values.keys()].sort(compare);
  const ranks = new Uint16Array(sorted.length);
  // Several codes can stand for the same value.
  for (let index = 1, rank = 0; index < sorted.length; index += 1) {
    if (compare(sorted[index - 1]!, sorted[index]!) !== 0) rank += 1;
    ranks[sorted[index]!] = rank;
  }
  return { codes, ranks };
}

/**
 * Replaces everything that is no finite number by one before or after all of
 * them, where `compareValues` puts it. Null for values without such a place.
 */
function placeMissing(known: KernelNumbers, field: ClientDataField): KernelNumbers | null {
  let [max, min] = [-Infinity, Infinity];
  let finiteCount = 0;
  for (let row = 0; row < known.length; row += 1) {
    const value = known[row]!;
    if (value - value !== 0) continue;
    finiteCount += 1;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  if (finiteCount === known.length) return known;
  if (finiteCount === 0) [max, min] = [0, 0];
  const room = Math.max(1, Math.abs(max), Math.abs(min));
  if (!Number.isFinite(room * 4)) return null;
  const read = createFieldReader(field);
  const numbers = Float64Array.from(known);
  // Texts of `canonicalValue` decide between a number and anything else, and a decoded time is none.
  const isDecodedTime = field.kind === 'datetime-ns' && isFieldDecoded(field);
  let hasNull = false;
  for (let row = 0; row < numbers.length; row += 1) {
    if (Number.isFinite(numbers[row])) continue;
    const value = read(row);
    if (isDecodedTime && value === null) numbers[row] = max + room;
    else if (field.kind === 'datetime-ns') {
      if (!Number.isNaN(value)) return null;
      numbers[row] = max + room;
    } else if (value === null) {
      numbers[row] = min - room;
      hasNull = true;
    } else if (value === Infinity) numbers[row] = max + room;
    else if (Number.isNaN(value)) numbers[row] = max + room * 1.5;
    else if (value === undefined) numbers[row] = max + room * 2;
    else return null;
  }
  // The texts of numbers come after the one of null, and those of bigints before it.
  for (let row = 0; hasNull && row < numbers.length; row += 1) if (typeof read(row) === 'bigint') return null;
  return numbers;
}
