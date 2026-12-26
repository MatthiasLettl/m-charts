import type { KernelNumbers } from './rowKernelProgram.js';
import { ROWS_PER_STEP, runNow, type RowWork } from './rowWork.js';
import { sortOnWorkers, type SortNumbers, type SortOptions } from './sortThreads.js';

/** Shorter parts are sorted by insertion. */
const SMALL = 48;
const DIGIT = 11;
const DIGITS = 1 << DIGIT;
/** From here on a third pass costs less than sorting the rows that share a key. */
const MANY = 1 << 20;

/**
 * Sorts rows by their values, in place. Rows with equal values keep their
 * order, and no value may be NaN or infinite. Spreads the values over whole numbers, which a radix sort
 * brings into order without comparisons, and then sorts the few rows that
 * share such a number by their exact values.
 */
export function sortRows(rows: Uint32Array, values: ArrayLike<number>): Uint32Array {
  if (rows.length <= SMALL) insertRows(rows, values, 0, rows.length);
  else runNow(sortRowsInSteps(rows, values));
  return rows;
}

/** The same with pauses in between. */
export function* sortRowsInSteps(rows: Uint32Array, values: ArrayLike<number>): RowWork<void> {
  const { length } = rows;
  if (length >= MANY && ArrayBuffer.isView(values)) {
    const sorted = yield* sortColumn(values as KernelNumbers, { rows });
    if (sorted !== undefined) {
      if (sorted !== null) rows.set(sorted);
      return;
    }
  }
  const range: ValueRange = { isSorted: true, last: -Infinity, max: -Infinity, min: Infinity };
  for (let start = 0; start < length; start += ROWS_PER_STEP) {
    measureRows(rows, values, range, start, Math.min(length, start + ROWS_PER_STEP));
    yield;
  }
  if (range.isSorted) return;

  const { max, min } = range;
  const passes = length < MANY ? 2 : 3;
  // Keeps the distance between the largest and between the smallest numbers there are within the range of a number.
  const unit = max - min === Infinity ? 0.25 : max - min < 1e-290 ? 2 ** 300 : 1;
  const scale = (2 ** Math.min(32, passes * DIGIT) - 1) / (max * unit - min * unit);
  let keys: Uint32Array = new Uint32Array(length);
  const counts = new Uint32Array(DIGITS * passes);
  for (let start = 0; start < length; start += ROWS_PER_STEP) {
    const end = Math.min(length, start + ROWS_PER_STEP);
    for (let index = start; index < end; index += 1) {
      const key = (values[rows[index]!]! * unit - min * unit) * scale >>> 0;
      keys[index] = key;
      for (let pass = 0; pass < passes; pass += 1) counts[pass * DIGITS + (key >>> pass * DIGIT & DIGITS - 1)]! += 1;
    }
    yield;
  }
  let source = rows;
  let target: Uint32Array = new Uint32Array(length);
  let nextKeys: Uint32Array = new Uint32Array(length);
  for (let pass = 0; pass < passes; pass += 1) {
    const next = toPlaces(counts.subarray(pass * DIGITS, (pass + 1) * DIGITS));
    for (let start = 0; start < length; start += ROWS_PER_STEP) {
      moveRows(source, keys, target, nextKeys, next, pass * DIGIT, start, Math.min(length, start + ROWS_PER_STEP));
      yield;
    }
    [source, target] = [target, source];
    [keys, nextKeys] = [nextKeys, keys];
  }
  if (source !== rows) rows.set(source);

  for (let start = 0, end = 1, pause = ROWS_PER_STEP; end <= length; end += 1) {
    if (end >= pause) {
      yield;
      pause += ROWS_PER_STEP;
    }
    if (end < length && keys[end] === keys[start]) continue;
    if (end - start > SMALL) yield* sortRowsInSteps(rows.subarray(start, end), values);
    else if (end - start > 1) insertRows(rows, values, start, end);
    start = end;
  }
}

/** Sorts rows on all cores, see `sortOnWorkers`. Undefined when that does not work. */
export function sortColumn(values: SortNumbers, options: Omit<SortOptions, 'sortFew'> = {}): RowWork<Uint32Array | null | undefined> {
  return sortOnWorkers(values, { ...options, * sortFew(few) {
    const sign = options.isDescending ? -1 : 1;
    const first = values[few[0]!]!;
    // Whole numbers with nearly the same key are close to each other.
    const own = Float64Array.from(few, (row) => sign * (typeof first === 'bigint' ? Number(values[row] as bigint - first) : values[row] as number));
    const order = Uint32Array.from(few, (_, index) => index);
    yield* sortRowsInSteps(order, own);
    few.set(order.map((index) => few[index]!));
  } });
}

interface ValueRange {
  isSorted: boolean;
  last: number;
  max: number;
  min: number;
}

function measureRows(rows: Uint32Array, values: ArrayLike<number>, range: ValueRange, start: number, end: number): void {
  let { isSorted, last, max, min } = range;
  for (let index = start; index < end; index += 1) {
    const value = values[rows[index]!]!;
    if (value < last) isSorted = false;
    if (value < min) min = value;
    if (value > max) max = value;
    last = value;
  }
  Object.assign(range, { isSorted, last, max, min });
}

/** Turns how often every digit occurs into the place of its first row. */
function toPlaces(counts: Uint32Array): Uint32Array {
  for (let digit = 0, sum = 0; digit < counts.length; digit += 1) {
    const count = counts[digit]!;
    counts[digit] = sum;
    sum += count;
  }
  return counts;
}

/** A part of one pass of the radix sort. */
function moveRows(
  rows: Uint32Array, keys: Uint32Array, nextRows: Uint32Array, nextKeys: Uint32Array, places: Uint32Array, shift: number,
  start: number, end: number,
): void {
  for (let index = start; index < end; index += 1) {
    const key = keys[index]!;
    const at = places[key >>> shift & DIGITS - 1]!++;
    nextKeys[at] = key;
    nextRows[at] = rows[index]!;
  }
}

function insertRows(rows: Uint32Array, values: ArrayLike<number>, start: number, end: number): void {
  for (let index = start + 1; index < end; index += 1) {
    const row = rows[index]!;
    const value = values[row]!;
    let at = index;
    while (at > start && values[rows[at - 1]!]! > value) {
      rows[at] = rows[at - 1]!;
      at -= 1;
    }
    rows[at] = row;
  }
}
