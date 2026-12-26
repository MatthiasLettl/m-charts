import { runNow, type RowWork } from './rowWork.js';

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
  let isSorted = true;
  let min = Infinity;
  let max = -Infinity;
  for (let index = 0, previous = -Infinity; index < rows.length; index += 1) {
    const value = values[rows[index]!]!;
    if (value < previous) isSorted = false;
    if (value < min) min = value;
    if (value > max) max = value;
    previous = value;
  }
  if (isSorted) return;
  yield;

  const passes = rows.length < MANY ? 2 : 3;
  // Keeps the distance between the largest and between the smallest numbers there are within the range of a number.
  const unit = max - min === Infinity ? 0.25 : max - min < 1e-290 ? 2 ** 300 : 1;
  const scale = (2 ** Math.min(32, passes * DIGIT) - 1) / (max * unit - min * unit);
  let keys: Uint32Array = new Uint32Array(rows.length);
  const counts = new Uint32Array(DIGITS * passes);
  for (let index = 0; index < rows.length; index += 1) {
    const key = (values[rows[index]!]! * unit - min * unit) * scale >>> 0;
    keys[index] = key;
    for (let pass = 0; pass < passes; pass += 1) counts[pass * DIGITS + (key >>> pass * DIGIT & DIGITS - 1)]! += 1;
  }
  yield;
  let source = rows;
  let target: Uint32Array = new Uint32Array(rows.length);
  let nextKeys: Uint32Array = new Uint32Array(rows.length);
  for (let pass = 0; pass < passes; pass += 1) {
    moveRows(source, keys, target, nextKeys, counts.subarray(pass * DIGITS, (pass + 1) * DIGITS), pass * DIGIT);
    [source, target] = [target, source];
    [keys, nextKeys] = [nextKeys, keys];
    yield;
  }
  if (source !== rows) rows.set(source);

  for (let start = 0, end = 1; end <= rows.length; end += 1) {
    if (end < rows.length && keys[end] === keys[start]) continue;
    if (end - start > SMALL) yield* sortRowsInSteps(rows.subarray(start, end), values);
    else if (end - start > 1) insertRows(rows, values, start, end);
    start = end;
  }
}

/** One pass of the radix sort. Turns the counts into the next free places. */
function moveRows(
  rows: Uint32Array, keys: Uint32Array, nextRows: Uint32Array, nextKeys: Uint32Array, counts: Uint32Array, shift: number,
): void {
  for (let digit = 0, sum = 0; digit < DIGITS; digit += 1) {
    const count = counts[digit]!;
    counts[digit] = sum;
    sum += count;
  }
  for (let index = 0; index < rows.length; index += 1) {
    const key = keys[index]!;
    const at = counts[key >>> shift & DIGITS - 1]!++;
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
