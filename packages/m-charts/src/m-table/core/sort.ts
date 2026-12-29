import { isNumberArray, type NumberArray } from '../../client-data-view/core/columnScan.js';
import { createCategoryFinder } from '../../client-data-view/core/fieldDecoding.js';
import type { ClientDataValue } from '../../client-data-view/core/types.js';
import { createSharedArray } from '../../plot-engine/core/rowKernelThreads.js';
import { createRowRunner, MIN_KERNEL_ROWS, writeRows } from '../../plot-engine/core/rowKernels.js';
import { keepArrays, MIN_SORT_ROWS, scaleOnWorkers, sortColumn, type NumberScaling } from '../../plot-engine/core/sortThreads.js';
import { createColumnSource, sampleRows, type TableColumnSource } from './columns.js';
import { rankTexts } from './textRanks.js';
import { ROWS_PER_STEP, type RowWork } from './work.js';

/** Whole numbers per row in the order of the values. `high` counts first. */
interface SortKeys {
  readonly high: Uint32Array | null;
  /** Whether the numbers are a copy that sorting may overwrite. */
  readonly isOwned?: boolean;
  /** Whether larger numbers come first. */
  readonly isReversed?: boolean;
  readonly low: Uint32Array;
  /** One byte per row, or null when every row has a value. */
  readonly missing: Uint8Array | null;
}

export interface TableSortKey {
  readonly isDescending: boolean;
  readonly source: TableColumnSource;
}

const DIGIT_BITS = 11;
const DIGITS = 1 << DIGIT_BITS;
const SHIFTS = [0, DIGIT_BITS, 2 * DIGIT_BITS] as const;
const SIGN = 0x8000_0000;
/** With fewer rows, one thread is as fast. */
const MANY_ROWS = 1 << 20;
/** With more different texts, finding out which ones are the same takes longer than sorting all of them. */
const MANY_TEXTS = 1 << 16;
/** After each of so many rows it may turn out that a column has only a few different texts. */
const FEW_ROWS = 1024;

/** The places of the texts of a column with many different ones. */
interface TextRanks {
  readonly locale: string | undefined;
  readonly ranks: Float64Array;
}

const textRanks = new WeakMap<TableColumnSource, TextRanks>();

function getTextRanks(source: TableColumnSource, locale: string | undefined): Float64Array | undefined {
  const known = textRanks.get(source);
  return known !== undefined && known.locale === locale && known.ranks.length >= source.length ? known.ranks : undefined;
}

/**
 * Sorts rows by one or several columns. Rows with equal values keep their
 * order, missing values come last in both directions. Null means that the rows
 * already are in order.
 */
export function* sortRows(keys: readonly TableSortKey[], rowCount: number, locale?: string): RowWork<Uint32Array | null> {
  let order: Uint32Array | null = null;
  // The last column first, since every pass keeps the order of equal rows.
  for (const { isDescending, source } of [...keys].reverse()) {
    const sorted: Uint32Array | null | undefined = rowCount < MANY_ROWS ? undefined : yield* sortOnAllCores(source, order, rowCount, isDescending, locale);
    if (sorted !== undefined) {
      if (sorted !== order) keepArrays([order]);
      order = sorted;
      continue;
    }
    const sortKeys: SortKeys = yield* createSortKeys(source, rowCount, locale);
    order = yield* sortByKeys(sortKeys, order, rowCount, isDescending !== (sortKeys.isReversed ?? false));
  }
  return order;
}

/** The same for some of the rows, on all cores. Undefined like `sortOnAllCores`. */
export function* sortSomeRows(keys: readonly TableSortKey[], rows: Uint32Array, rowCount: number, locale?: string): RowWork<Uint32Array | undefined> {
  if (rows.length < MIN_SORT_ROWS) return undefined;
  let order = rows;
  for (const { isDescending, source } of [...keys].reverse()) {
    const sorted = yield* sortOnAllCores(source, order, rowCount, isDescending, locale);
    if (sorted === undefined) return undefined;
    // Rows that are in order already come back as they are.
    if (sorted !== order && order !== rows) keepArrays([order]);
    order = sorted ?? order;
  }
  return order;
}

/** Undefined when the page has no other threads, or when they cannot read the column. */
function* sortOnAllCores(
  source: TableColumnSource, order: Uint32Array | null, rowCount: number, isDescending: boolean, locale?: string,
): RowWork<Uint32Array | null | undefined> {
  // Otherwise the ranks of up to 65,536 codes would be for nothing.
  if (!globalThis.crossOriginIsolated) return undefined;
  const { values } = source;
  const ranks = yield* rankCodes(source, locale);
  if (ranks !== null) {
    // Those without a value come last in both directions.
    const last = ranks.reduce((count, rank) => count + Number(!Number.isNaN(rank)), 0);
    const table = ranks.map((rank) => Number.isNaN(rank) ? last : isDescending ? last - 1 - rank : rank);
    const own = createSharedArray(Uint16Array, rowCount);
    const isWritten = writeRows({
      codes: Uint16Array, number: { number: { op: 'column', values: values as Uint8Array | Uint16Array }, op: 'lookup', table }, rows: { op: 'all' },
    }, rowCount, own);
    if (isWritten === null) return undefined;
    const sorted = yield* sortColumn(own, { rows: order });
    return sorted === null ? order : sorted;
  }
  if (source.kind === 'categorical') yield* rankManyTexts(source, locale);
  const numbers = getOrderedNumbers(source, locale);
  if (numbers === null || numbers.hasInfinite) return undefined;
  const stored = numbers.values.subarray(0, rowCount);
  const own = numbers.rounding ? yield* scaleOnWorkers(stored as NumberArray, numbers.rounding, order) : stored;
  if (own === undefined) return undefined;
  const sorted = yield* sortColumn(own, { isDescending: isDescending !== (numbers.isReversed && !numbers.rounding), rows: order });
  return sorted === null ? order : sorted;
}

/** The place of each code of a column with texts or true and false, or NaN for one without a value. Null for other columns. */
export function* rankCodes({ axis, kind, values }: TableColumnSource, locale?: string): RowWork<Float64Array | null> {
  if ((kind !== 'categorical' && kind !== 'boolean') || !(values instanceof Uint8Array || values instanceof Uint16Array)) return null;
  const codes = Uint16Array.from({ length: values instanceof Uint8Array ? 1 << 8 : 1 << 16 }, (_, code) => code);
  if (kind === 'boolean') return Float64Array.from(codes, (code) => code < 2 ? code : NaN);
  const { low, missing }: SortKeys = yield* createSortKeys(createColumnSource(codes, codes.length, axis, kind), codes.length, locale);
  return Float64Array.from(low, (key, code) => missing?.[code] ? NaN : key);
}

function* sortByKeys({ high, isOwned = false, low, missing }: SortKeys, input: Uint32Array | null, rowCount: number, isDescending: boolean): RowWork<Uint32Array | null> {
  let order = input;
  let count = rowCount;
  if (missing !== null) {
    order = createSharedArray(Uint32Array, rowCount);
    count = 0;
    for (const isMissing of [0, 1]) {
      let end = count;
      for (let start = 0; start < rowCount; start += ROWS_PER_STEP) {
        end = pickRows(missing, isMissing, input, order, start, Math.min(rowCount, start + ROWS_PER_STEP), end);
        yield;
      }
      if (isMissing === 0) count = end;
    }
  }
  let isSorted = true;
  for (let start = 1; start < count && isSorted; start += ROWS_PER_STEP) {
    isSorted = isInOrder(low, high, order, start, Math.min(count, start + ROWS_PER_STEP), isDescending);
    yield;
  }
  if (isSorted) return order;

  // The input belongs to the caller and must not change.
  let isInput = order === input;
  for (const words of high === null ? [low] : [low, high]) {
    const sorted: Uint32Array | null = yield* sortByWord(words, isOwned, order, isInput, count, rowCount, isDescending);
    isInput &&= sorted === order;
    order = sorted;
  }
  return order;
}

/**
 * Radix sort by one number per row. The numbers move together with their rows,
 * as reading them from all over the memory would take most of the time.
 */
function* sortByWord(
  words: Uint32Array, isOwned: boolean, order: Uint32Array | null, isInput: boolean, count: number, rowCount: number, isDescending: boolean,
): RowWork<Uint32Array | null> {
  let keys = words;
  let spareKeys: Uint32Array | null = null;
  if (order !== null) {
    keys = new Uint32Array(count);
    for (let start = 0; start < count; start += ROWS_PER_STEP) {
      gather(words, order, keys, start, Math.min(count, start + ROWS_PER_STEP));
      yield;
    }
    if (isOwned) spareKeys = words;
  }
  const counts = SHIFTS.map(() => new Uint32Array(DIGITS));
  for (let start = 0; start < count; start += ROWS_PER_STEP) {
    countDigits(keys, counts, start, Math.min(count, start + ROWS_PER_STEP));
    yield;
  }
  // A digit that is the same in all rows changes nothing.
  const passes = SHIFTS.map((shift, index) => ({ places: counts[index]!, shift })).filter(({ places }) => !places.includes(count));
  let rows = order;
  let spareRows: Uint32Array | null = null;
  for (const [index, { places, shift }] of passes.entries()) {
    let place = 0;
    for (let digit = 0; digit < DIGITS; digit += 1) {
      const next = isDescending ? DIGITS - 1 - digit : digit;
      const size = places[next]!;
      places[next] = place;
      place += size;
    }
    const nextRows: Uint32Array = spareRows ?? createSharedArray(Uint32Array, rowCount);
    const nextKeys: Uint32Array | null = index === passes.length - 1 ? null : spareKeys ?? new Uint32Array(count);
    for (let start = 0; start < count; start += ROWS_PER_STEP) {
      scatter(keys, rows, nextKeys, nextRows, places, shift, start, Math.min(count, start + ROWS_PER_STEP));
      yield;
    }
    if (rows !== null && count < rowCount) nextRows.set(rows.subarray(count), count);
    spareRows = rows === order && (isInput || rows === null) ? null : rows;
    rows = nextRows;
    if (nextKeys !== null) {
      spareKeys = keys !== words || isOwned ? keys : null;
      keys = nextKeys;
    }
  }
  return rows;
}

// These loops take most of the time. As plain functions browsers compile them much better than inside of a generator.

/** Appends the rows with or without a value, and returns the next free place. */
function pickRows(missing: Uint8Array, wanted: number, input: Uint32Array | null, order: Uint32Array, from: number, to: number, end: number): number {
  let place = end;
  for (let index = from; index < to; index += 1) {
    const row = input === null ? index : input[index]!;
    if (missing[row] === wanted) order[place++] = row;
  }
  return place;
}

function isInOrder(low: Uint32Array, high: Uint32Array | null, order: Uint32Array | null, from: number, to: number, isDescending: boolean): boolean {
  for (let index = from; index < to; index += 1) {
    const before = order === null ? index - 1 : order[index - 1]!;
    const row = order === null ? index : order[index]!;
    let difference = high === null ? 0 : high[row]! - high[before]!;
    if (difference === 0) difference = low[row]! - low[before]!;
    if (isDescending ? difference > 0 : difference < 0) return false;
  }
  return true;
}

function gather(words: Uint32Array, order: Uint32Array, keys: Uint32Array, from: number, to: number): void {
  for (let index = from; index < to; index += 1) keys[index] = words[order[index]!]!;
}

function countDigits(keys: Uint32Array, counts: readonly Uint32Array[], from: number, to: number): void {
  const [first, second, third] = counts as [Uint32Array, Uint32Array, Uint32Array];
  for (let index = from; index < to; index += 1) {
    const key = keys[index]!;
    first[key & (DIGITS - 1)]! += 1;
    second[key >>> DIGIT_BITS & (DIGITS - 1)]! += 1;
    third[key >>> 2 * DIGIT_BITS]! += 1;
  }
}

function scatter(
  keys: Uint32Array, rows: Uint32Array | null, nextKeys: Uint32Array | null, nextRows: Uint32Array, places: Uint32Array, shift: number, from: number, to: number,
): void {
  for (let index = from; index < to; index += 1) {
    const key = keys[index]!;
    const digit = key >>> shift & (DIGITS - 1);
    const place = places[digit]!;
    places[digit] = place + 1;
    nextRows[place] = rows === null ? index : rows[index]!;
    if (nextKeys !== null) nextKeys[place] = key;
  }
}

/** The numbers of a column that have the order of its values. */
interface OrderedNumbers {
  /** Whether some times are infinite, so the column has no value there. Kernels would sort them like others. */
  readonly hasInfinite?: boolean;
  /** Whether larger numbers come first. */
  readonly isReversed: boolean;
  /** What can turn different numbers into the same value. */
  readonly rounding?: NumberScaling;
  readonly values: BigInt64Array | BigUint64Array | NumberArray;
}

export function getOrderedNumbers(source: TableColumnSource, locale?: string): OrderedNumbers | null {
  const ranks = getTextRanks(source, locale);
  if (ranks !== undefined) return { isReversed: false, values: ranks };
  const { axis, kind, values } = source;
  const isInteger = values instanceof BigInt64Array || values instanceof BigUint64Array;
  if ((kind !== 'numeric' && kind !== 'datetime-ns') || !(isInteger || isNumberArray(values))) return null;
  // Without an encoding, only whole numbers are times.
  if (kind === 'datetime-ns' && axis?.kind !== 'datetime-ns') return values instanceof Float32Array || values instanceof Float64Array ? null : { isReversed: false, values };
  if (axis?.kind === 'numeric') {
    const { encodedOffset = 0, encodedScale = 1 } = axis;
    // Without a finite scale, the values are not the ones of the array.
    if (!Number.isFinite(encodedOffset) || !Number.isFinite(encodedScale) || encodedScale === 0) return null;
    const canRound = !isInteger && !keepsDistances(values, encodedScale, encodedOffset);
    return { isReversed: encodedScale < 0, ...(canRound && { rounding: { offset: encodedOffset, scale: encodedScale } }), values };
  }
  if (axis !== undefined && axis.kind !== 'datetime-ns' && axis.kind !== 'boolean') return null;
  // Exact times have no encoding.
  if (isInteger) return { isReversed: false, values };
  // Encoded times can be too coarse for close ones. The exact ones are in the list.
  const { encodedScaleMs = 1, epochNsValues = undefined } = axis?.kind === 'datetime-ns' ? axis : {};
  if (epochNsValues !== undefined && epochNsValues.length > 0 || !Number.isFinite(encodedScaleMs) || encodedScaleMs === 0) return null;
  return { hasInfinite: axis !== undefined && findInfinite(source), isReversed: encodedScaleMs < 0, values };
}

const infinite = new WeakMap<TableColumnSource, boolean>();

function findInfinite(source: TableColumnSource): boolean {
  const { length, values } = source;
  if (!(values instanceof Float32Array || values instanceof Float64Array)) return false;
  let found = infinite.get(source);
  if (found === undefined) {
    const ends = [Infinity, -Infinity].map((end) => ({ max: end, min: end, op: 'range' as const, values }));
    const runner = length < MIN_KERNEL_ROWS ? null : createRowRunner({ args: ends, op: 'or' });
    found = runner ? runner.run(0, length).markedCount > 0 : values.subarray(0, length).some((value: number) => Math.abs(value) === Infinity);
    infinite.set(source, found);
  }
  return found;
}

/** Whether different numbers of an array stay different after a scale and an offset. */
function keepsDistances(values: NumberArray, scale: number, offset: number): boolean {
  if (scale === 1 && offset === 0) return true;
  const size = Math.abs(scale);
  // The distances of singles are far above the precision of a double, unless something is added.
  if (values instanceof Float32Array) return offset === 0 && size > 1e-200 && size < 1e200;
  return !(values instanceof Float64Array) && size > (size * 2 ** 32 + Math.abs(offset)) * 2 ** -50;
}

const hasEncoding = ({ axis }: TableColumnSource): boolean =>
  axis?.kind === 'numeric' && ((axis.encodedScale ?? 1) !== 1 || (axis.encodedOffset ?? 0) !== 0);

export function* createSortKeys(source: TableColumnSource, rowCount: number, locale?: string): RowWork<SortKeys> {
  const { kind } = source;
  if (kind === 'categorical') yield* rankManyTexts(source, locale);
  const numbers = getOrderedNumbers(source, locale);
  if (numbers?.rounding) return yield* createNumberKeys(source.readNumber!, rowCount);
  if (numbers?.hasInfinite) {
    const keys: SortKeys = yield* createNumberKeys(source.readNumber!, rowCount);
    return { ...keys, isReversed: numbers.isReversed };
  }
  if (numbers !== null) return { ...yield* createArrayKeys(numbers.values, rowCount), isReversed: numbers.isReversed };
  if (kind === 'categorical') return yield* createTextKeys(source, rowCount, locale);
  // An encoding can turn the order around, or give all whole numbers the same value.
  if (kind === 'datetime-ns' || kind === 'numeric' && !hasEncoding(source)) {
    const keys = yield* createBigIntKeys(source, rowCount);
    if (keys !== null) return keys;
  }
  return yield* createNumberKeys(source.readNumber!, rowCount);
}

function* createArrayKeys(values: BigInt64Array | BigUint64Array | NumberArray, rowCount: number): RowWork<SortKeys> {
  if (values instanceof Uint32Array) return { high: null, low: values, missing: null };
  if (values instanceof Float32Array) return yield* createSingleKeys(values, rowCount);
  if (values instanceof Float64Array) return yield* createNumberKeys((row) => values[row]!, rowCount);
  if (values instanceof BigInt64Array || values instanceof BigUint64Array) {
    const words = new Uint32Array(values.buffer, values.byteOffset, rowCount * 2);
    const low = new Uint32Array(rowCount);
    const high = new Uint32Array(rowCount);
    const sign = values instanceof BigInt64Array ? SIGN : 0;
    for (let start = 0; start < rowCount; start += ROWS_PER_STEP) {
      splitWords(words, low, high, sign, start, Math.min(rowCount, start + ROWS_PER_STEP));
      yield;
    }
    return { high, isOwned: true, low, missing: null };
  }
  const low = new Uint32Array(rowCount);
  const sign = values instanceof Int8Array || values instanceof Int16Array || values instanceof Int32Array ? SIGN : 0;
  for (let start = 0; start < rowCount; start += ROWS_PER_STEP) {
    readIntegers(values, low, sign, start, Math.min(rowCount, start + ROWS_PER_STEP));
    yield;
  }
  return { high: null, isOwned: true, low, missing: null };
}

function readIntegers(values: ArrayLike<number>, low: Uint32Array, sign: number, from: number, to: number): void {
  for (let row = from; row < to; row += 1) low[row] = values[row]! ^ sign;
}

/** Null when a value is no whole number of 64 bits, with or without a sign. */
function* createBigIntKeys(source: TableColumnSource, rowCount: number): RowWork<SortKeys | null> {
  let first = 0;
  for (; first < rowCount && source.read(first) === null; first += 1) if (first % ROWS_PER_STEP === 0) yield;
  // Usual numbers are common here and need none of the memory.
  if (first === rowCount || typeof source.read(first) !== 'bigint') return null;
  for (const origin of [0n, 1n << 63n]) {
    const numbers = new BigInt64Array(rowCount);
    const missing = new Uint8Array(rowCount);
    let row = 0;
    for (; row < rowCount; row += 1) {
      const value = source.read(row);
      if (value === null) missing[row] = 1;
      else if (typeof value !== 'bigint') return null;
      else {
        const number = value - origin;
        if (BigInt.asIntN(64, number) !== number) break;
        numbers[row] = number;
      }
      if (row % (ROWS_PER_STEP >> 3) === 0) yield;
    }
    if (row < rowCount) continue;
    const keys: SortKeys = yield* createSortKeys({ ...source, axis: undefined, values: numbers as unknown as ArrayLike<ClientDataValue> }, rowCount);
    return { ...keys, missing };
  }
  return null;
}

function splitWords(words: Uint32Array, low: Uint32Array, high: Uint32Array, sign: number, from: number, to: number): void {
  for (let row = from; row < to; row += 1) {
    low[row] = words[row * 2]!;
    high[row] = words[row * 2 + 1]! ^ sign;
  }
}

/** The bits of a single already have the order of the numbers, apart from their sign. */
function* createSingleKeys(values: Float32Array, rowCount: number): RowWork<SortKeys> {
  const words = new Uint32Array(values.buffer, values.byteOffset, rowCount);
  const low = new Uint32Array(rowCount);
  const missing = new Uint8Array(rowCount);
  let missingCount = 0;
  for (let start = 0; start < rowCount; start += ROWS_PER_STEP) {
    missingCount += readSingles(words, low, missing, start, Math.min(rowCount, start + ROWS_PER_STEP));
    yield;
  }
  return { high: null, isOwned: true, low, missing: missingCount === 0 ? null : missing };
}

function readSingles(words: Uint32Array, low: Uint32Array, missing: Uint8Array, from: number, to: number): number {
  let missingCount = 0;
  for (let row = from; row < to; row += 1) {
    const word = words[row]!;
    if ((word & 0x7fff_ffff) > 0x7f80_0000) {
      missing[row] = 1;
      missingCount += 1;
    // Zero has two signs.
    } else low[row] = word === SIGN ? SIGN : word > SIGN ? ~word : word | SIGN;
  }
  return missingCount;
}

/** Turns numbers into whole numbers with the same order. */
function* createNumberKeys(read: (row: number) => number, rowCount: number): RowWork<SortKeys> {
  // Most columns fit into single precision, which halves the work.
  let isWide = sampleRows(rowCount).some((row) => {
    const value = read(row);
    return !Number.isNaN(value) && Math.fround(value) !== value;
  });
  for (;;) {
    const low = new Uint32Array(rowCount);
    const high = isWide ? new Uint32Array(rowCount) : null;
    const missing = new Uint8Array(rowCount);
    let missingCount = 0;
    for (let start = 0; start < rowCount && missingCount >= 0; start += ROWS_PER_STEP) {
      const end = Math.min(rowCount, start + ROWS_PER_STEP);
      const added = high === null ? readNarrowNumbers(read, low, missing, start, end) : readNumbers(read, low, high, missing, start, end);
      missingCount = added < 0 ? -1 : missingCount + added;
      yield;
    }
    if (missingCount >= 0) return { high, isOwned: true, low, missing: missingCount === 0 ? null : missing };
    isWide = true;
  }
}

/** Returns how many values are missing, or -1 when a number needs double precision. */
function readNarrowNumbers(read: (row: number) => number, low: Uint32Array, missing: Uint8Array, from: number, to: number): number {
  const single = new Float32Array(1);
  const word = new Uint32Array(single.buffer);
  let missingCount = 0;
  for (let row = from; row < to; row += 1) {
    // Zero has two signs.
    const value = read(row) + 0;
    if (Number.isNaN(value)) {
      missing[row] = 1;
      missingCount += 1;
      continue;
    }
    single[0] = value;
    if (single[0] !== value) return -1;
    low[row] = word[0]! >>> 31 === 1 ? ~word[0]! : word[0]! | SIGN;
  }
  return missingCount;
}

function readNumbers(read: (row: number) => number, low: Uint32Array, high: Uint32Array, missing: Uint8Array, from: number, to: number): number {
  const number = new Float64Array(1);
  const words = new Uint32Array(number.buffer);
  let missingCount = 0;
  for (let row = from; row < to; row += 1) {
    const value = read(row) + 0;
    if (Number.isNaN(value)) {
      missing[row] = 1;
      missingCount += 1;
      continue;
    }
    number[0] = value;
    const isNegative = words[1]! >>> 31 === 1;
    low[row] = isNegative ? ~words[0]! : words[0]!;
    high[row] = isNegative ? ~words[1]! : words[1]! | SIGN;
  }
  return missingCount;
}

/** Remembers the places of all texts, unless there are only few different ones. */
function* rankManyTexts(source: TableColumnSource, locale?: string): RowWork<void> {
  const { axis, length, values } = source;
  // Categories have a number for each text.
  if (ArrayBuffer.isView(values) || getTextRanks(source, locale) !== undefined || !hasManyTexts(values, length)) return;
  const readText = createTextReader(axis);
  textRanks.set(source, { locale, ranks: yield* rankTexts((row) => readText(values[row]), length, locale) });
}

/** Whether a fourth of `MANY_TEXTS` rows all over the column have a text of their own. */
function hasManyTexts(values: ArrayLike<ClientDataValue>, length: number): boolean {
  if (length < MANY_TEXTS / 4) return false;
  const texts = new Set<ClientDataValue>();
  for (let index = 0; index < MANY_TEXTS; index += 1) {
    // Steps of the golden ratio, so that the first rows are from everywhere as well.
    const place = index * 40_503 % MANY_TEXTS;
    texts.add(values[Math.floor((place + 0.5) * length / MANY_TEXTS)]!);
    if (texts.size >= MANY_TEXTS / 4) return true;
    // The share of new texts only falls with more rows.
    if (index % FEW_ROWS === 0 && index > 0 && texts.size < index * 3 / 16) return false;
  }
  return false;
}

function createTextReader(axis: TableColumnSource['axis']): (value: ClientDataValue) => string | null {
  const findCategory = axis?.kind === 'categorical' ? createCategoryFinder({ count: axis.categories.length, list: axis.categories }) : null;
  return (value) => {
    if (typeof value === 'string') return value;
    const text = findCategory !== null && typeof value === 'number' ? findCategory(value)?.label : value;
    return text == null || Number.isNaN(text) ? null : String(text);
  };
}

/** The place of each text among the different texts of a column. */
function* createTextKeys({ axis, values }: TableColumnSource, rowCount: number, locale?: string): RowWork<SortKeys> {
  const readText = createTextReader(axis);
  const texts: string[] = [];
  const low = new Uint32Array(rowCount);
  const missing = new Uint8Array(rowCount);
  /** The number of a text, or -1 without one. */
  const addText = (value: ClientDataValue): number => {
    const text = readText(value);
    return text === null ? -1 : texts.push(text) - 1;
  };
  const find = createTextLookup(values, addText);
  let missingCount = 0;
  for (let start = 0; start < rowCount; start += ROWS_PER_STEP >> 2) {
    missingCount += readTexts(values, find, low, missing, start, Math.min(rowCount, start + (ROWS_PER_STEP >> 2)));
    yield;
  }
  const ranks = yield* rankTexts((index) => texts[index]!, texts.length, locale);
  for (let start = 0; start < rowCount; start += ROWS_PER_STEP) {
    replaceByRank(low, ranks, start, Math.min(rowCount, start + ROWS_PER_STEP));
    yield;
  }
  return { high: null, isOwned: true, low, missing: missingCount === 0 ? null : missing };
}

function createTextLookup(values: ArrayLike<ClientDataValue>, addText: (value: ClientDataValue) => number): (value: ClientDataValue) => number {
  if (values instanceof Uint8Array || values instanceof Uint16Array) {
    const UNKNOWN = -2;
    const codes = new Int32Array(1 << 16).fill(UNKNOWN);
    return (value) => {
      const code = codes[value as number]!;
      return code === UNKNOWN ? codes[value as number] = addText(value) : code;
    };
  }
  const codes = new Map<ClientDataValue, number>();
  return (value) => {
    let code = codes.get(value);
    if (code === undefined) codes.set(value, code = addText(value));
    return code;
  };
}

function readTexts(
  values: ArrayLike<ClientDataValue>, find: (value: ClientDataValue) => number, low: Uint32Array, missing: Uint8Array, from: number, to: number,
): number {
  let missingCount = 0;
  for (let row = from; row < to; row += 1) {
    const code = find(values[row]);
    if (code < 0) {
      missing[row] = 1;
      missingCount += 1;
    } else low[row] = code;
  }
  return missingCount;
}

function replaceByRank(low: Uint32Array, ranks: Float64Array, from: number, to: number): void {
  for (let row = from; row < to; row += 1) low[row] = ranks[low[row]!]!;
}
