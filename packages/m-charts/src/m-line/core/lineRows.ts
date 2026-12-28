import { isNumberArray } from '../../client-data-view/core/columnScan.js';
import { rowMaskLength, type RowMask } from '../../client-data-view/core/rowMask.js';
import type { KernelNumbers } from '../../plot-engine/core/rowKernelProgram.js';
import { createRowRunner, gatherMarks, MIN_KERNEL_ROWS, type RowKernel } from '../../plot-engine/core/rowKernels.js';
import { createArrayLike, hasThreads } from '../../plot-engine/core/rowKernelThreads.js';
import { ROWS_PER_STEP, runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import { sortRows } from '../../plot-engine/core/sortRows.js';
import { findRunsOnWorkers, gatherOnWorkers, sortColumn } from '../../plot-engine/core/sortThreads.js';
import { findXOrder, isSortedXRange } from '../../xy-plot/core/xOrder.js';
import { NO_POSITION } from './lineLevels.js';
import type { LineColumns } from './types.js';

/** The rows of every series in the order of X. */
export interface LineRows {
  /** End of the rows of each series. Those of a stream have room behind it. */
  readonly ends: Uint32Array;
  /** Row at each position. Null when positions and rows are the same. */
  readonly order: Uint32Array | null;
  /** Number of positions, with the ones that no row has. */
  readonly size: number;
  /** First position of each series. */
  readonly starts: Uint32Array;
  /** Value at each position. */
  readonly x: ArrayLike<number>;
}

/** Leaves out rows without a finite X value. */
export const createLineRows = (columns: LineColumns): LineRows => runNow(findLineRows(columns, countSeries(columns)));

/** The same with pauses. */
export function* findLineRows(columns: LineColumns, seriesCount: number): RowWork<LineRows> {
  const { series, x } = columns;
  if (series === undefined) {
    const order = yield* findXOrder(columns);
    const count = countFiniteRows(x, order);
    const range = { ends: Uint32Array.of(count), size: count, starts: Uint32Array.of(0) };
    return { ...range, order, x: order === null ? x : yield* gather(x, order, count) };
  }
  // Most tables keep the rows of a series in order, which saves sorting all of them.
  return (yield* findSeriesParts(series, x, seriesCount)) ?? (yield* groupRows(series, x, seriesCount, null)) ??
    (yield* groupRows(series, x, seriesCount, yield* findXOrder(columns)))!;
}

/** Rows of a large table that show what it looks like until all of them are in order. */
const SAMPLE_ROWS = 2 ** 16;
/** Rows at the same distance could all belong to the same series. */
const GOLDEN_RATIO = 0.618_034;

/** A few rows from everywhere in the table. */
export function sampleLineRows({ series, x }: LineColumns, seriesCount: number): LineRows {
  const rows = new Uint32Array(SAMPLE_ROWS);
  const distance = x.length / SAMPLE_ROWS;
  let count = 0;
  for (let index = 0; index < SAMPLE_ROWS; index += 1) {
    const row = Math.floor((index + index * GOLDEN_RATIO % 1) * distance);
    if (Number.isFinite(x[row])) rows[count++] = row;
  }
  const order = sortRows(rows.subarray(0, count), x);
  if (series !== undefined) return runNow(groupRows(series, x, seriesCount, order))!;
  return { ends: Uint32Array.of(count), order, size: count, starts: Uint32Array.of(0), x: runNow(gather(x, order, count)) };
}

/** Rows without a finite value come last. */
function countFiniteRows(x: ArrayLike<number>, order: Uint32Array | null): number {
  let count = 0;
  let high = order?.length ?? x.length;
  while (count < high) {
    const middle = count + ((high - count) >>> 1);
    if (Number.isFinite(x[order?.[middle] ?? middle])) count = middle + 1;
    else high = middle;
  }
  return count;
}

/** Series from 0 to the largest code of the rows from `start` on. */
export function countSeries({ series, x }: LineColumns, start = 0): number {
  if (series === undefined) return 1;
  if (series.length !== x.length) throw new TypeError(`The series column has ${series.length} rows for ${x.length} points.`);
  const largest = Math.max(0, readRange(series, start, series.length).max);
  // Codes count the lines, so an ID in this column would ask for billions of them.
  if (largest >= MAX_SERIES) throw new RangeError(`Series codes must be below ${MAX_SERIES}, found ${largest}.`);
  return largest + 1;
}

/** Tables with one series after the other need no order at all. */
function* findSeriesParts(series: SeriesCodes, x: ArrayLike<number>, seriesCount: number): RowWork<LineRows | null> {
  const starts = new Uint32Array(seriesCount);
  const ends = new Uint32Array(seriesCount);
  let code = -1;
  const startPart = (row: number) => {
    if (code >= 0) ends[code] = row;
    code = series[row]!;
    if (ends[code] !== 0) return false;
    starts[code] = row;
    return true;
  };
  let previous = NaN;
  for (let row = 0; row < x.length;) {
    for (const end = Math.min(x.length, row + ROWS_PER_STEP); row < end; row += 1) {
      const value = x[row]!;
      if (series[row] !== code) {
        if (!startPart(row) || value - value !== 0) return null;
      } else if (!(value >= previous) || value === Infinity) return null;
      previous = value;
    }
    yield;
    // Many tables have their rows in another order, which the first ones show.
    if (row !== ROWS_PER_STEP || !isNumberArray(x)) continue;
    const found = yield* findRunsOnWorkers(series, x, seriesCount);
    if (found === null) return null;
    if (found === undefined) continue;
    ends.fill(0);
    code = -1;
    for (const start of found.slice().sort()) if (!startPart(start)) return null;
    break;
  }
  if (code >= 0) ends[code] = x.length;
  return { ends, order: null, size: x.length, starts, x };
}

/**
 * Puts the rows of each series together. Null when the table does not sort them and there is no `order`. With one, the values
 * can only be out of order when the arrays get others meanwhile. The chart then reads them again.
 */
function* groupRows(series: SeriesCodes, x: ArrayLike<number>, seriesCount: number, order: Uint32Array | null): RowWork<LineRows | null> {
  const count = order === null ? x.length : countFiniteRows(x, order);
  if (hasThreads([series, x]) && (order !== null || readRange(x, 0, count).isComplete)) {
    const rows = yield* sortColumn(series, { rows: order?.subarray(0, count) });
    // They are together already.
    if (rows === null && order === null) return null;
    if (rows !== undefined) return yield* findSeriesEnds(series, x, seriesCount, rows ?? order!.subarray(0, count), order !== null);
  }
  const starts = new Uint32Array(seriesCount);
  const ends = new Uint32Array(seriesCount);
  for (let start = 0; start < count; start += ROWS_PER_STEP) {
    for (let position = start, end = Math.min(count, start + ROWS_PER_STEP); position < end; position += 1) ends[series[order?.[position] ?? position]!]! += 1;
    yield;
  }
  for (let code = 1; code < seriesCount; code += 1) starts[code] = starts[code - 1]! + ends[code - 1]!;
  ends.set(starts);
  const last = new Float64Array(seriesCount).fill(-Infinity);
  const rows = createArrayLike(Uint32Array, count, x);
  const sorted = createLike(x, count);
  for (let start = 0; start < count; start += ROWS_PER_STEP) {
    for (let position = start, end = Math.min(count, start + ROWS_PER_STEP); position < end; position += 1) {
      const row = order?.[position] ?? position;
      const value = x[row]!;
      if (!Number.isFinite(value)) continue;
      const code = series[row]!;
      if (order === null && value < last[code]!) return null;
      last[code] = value;
      const at = ends[code]!++;
      rows[at] = row;
      sorted[at] = value;
    }
    yield;
  }
  return { ends, order: rows, size: count, starts, x: sorted };
}

/** Finds where each series is among rows in the order of their series. Null when the rows of one are not in the order of X, unless they are known to be. */
function* findSeriesEnds(series: SeriesCodes, x: ArrayLike<number>, seriesCount: number, order: Uint32Array, isSorted: boolean): RowWork<LineRows | null> {
  const starts = new Uint32Array(seriesCount);
  const ends = new Uint32Array(seriesCount);
  const sorted = yield* gather(x, order, order.length);
  for (let code = 0, start = 0; code < seriesCount; code += 1) {
    let end = start;
    for (let high = order.length; end < high;) {
      const middle = end + ((high - end) >>> 1);
      if (series[order[middle]!]! <= code) end = middle + 1;
      else high = middle;
    }
    if (!isSorted && !isSortedXRange(sorted.subarray(start, end), 0, end - start)) return null;
    starts[code] = start;
    ends[code] = start = end;
    if (code % 256 === 255) yield;
  }
  return { ends, order, size: order.length, starts, x: sorted };
}

type SeriesCodes = NonNullable<LineColumns['series']>;

/** What new rows change. */
export interface LineRowChanges {
  /** Start and end of the positions that have a new row, or one from another place. */
  readonly ranges: readonly number[];
  readonly rows: LineRows;
  /** The series that they belong to. */
  readonly series: readonly number[];
  /** Position before which each of them stays as it was, in `previous`. */
  readonly unchanged: readonly number[];
}

/**
 * Adds rows from `from` on. Every series has some room behind its rows, and moves behind the others when it needs more.
 * Returns null when all rows need a new place.
 */
export function appendLineRows(rows: LineRows, { series, x }: LineColumns, from: number): LineRowChanges | null {
  const { order } = rows;
  if (series === undefined && order === null && rows.ends[0] === from && isAscending(x, Math.max(0, from - 1))) {
    return { ranges: [from, x.length], rows: { ...rows, ends: Uint32Array.of(x.length), size: x.length, x }, series: [0], unchanged: [from] };
  }
  const own = rows as StreamedRows;
  if (order === null || own.limits === undefined) return null;
  let largest = own.starts.length - 1;
  const codes: number[] = [];
  const added = new Uint32Array(MAX_SERIES);
  for (let row = from; row < x.length; row += 1) {
    if (!Number.isFinite(x[row])) continue;
    const code = series === undefined ? 0 : series[row]!;
    if (code > largest) largest = code;
    if (added[code]!++ === 0) codes.push(code);
  }
  if (largest >= MAX_SERIES) throw new RangeError(`Series codes must be below ${MAX_SERIES}, found ${largest}.`);
  const seriesCount = largest + 1;
  const [ends, limits, starts] = [own.ends, own.limits, own.starts].map((values) => growArray(values, seriesCount)) as [Uint32Array, Uint32Array, Uint32Array];
  let { size } = own;
  let movedSize = 0;
  for (const code of codes) {
    const count = ends[code]! - starts[code]! + added[code]!;
    if (starts[code]! + count > limits[code]!) movedSize += addRoom(count, code);
  }
  // Too much of the memory would be unused places.
  if (size + movedSize > 2 * getLargestSize(x.length, seriesCount)) return null;
  const needsMore = size + movedSize > own.order.length;
  const capacity = needsMore ? Math.max(size + movedSize, Math.floor(own.order.length * 1.25)) : own.order.length;
  const sortedRows = growArray(own.order, capacity);
  const sortedX = growArray(own.x, capacity);
  /** Where the first new row of each series goes. */
  const firsts = new Uint32Array(seriesCount);
  const isMoved = new Uint8Array(seriesCount);
  const last = new Float64Array(seriesCount);
  for (const code of codes) {
    const start = starts[code]!;
    const count = ends[code]! - start;
    if (ends[code]! + added[code]! > limits[code]!) {
      sortedRows.copyWithin(size, start, start + count);
      sortedX.copyWithin(size, start, start + count);
      starts[code] = size;
      size += addRoom(count + added[code]!, code);
      limits[code] = size;
      isMoved[code] = 1;
    }
    firsts[code] = ends[code] = starts[code]! + count;
    last[code] = count === 0 ? -Infinity : sortedX[firsts[code]! - 1]!;
  }
  const isMixed = new Uint8Array(seriesCount);
  for (let row = from; row < x.length; row += 1) {
    const value = x[row]!;
    if (!Number.isFinite(value)) continue;
    const code = series === undefined ? 0 : series[row]!;
    const at = ends[code]!++;
    sortedRows[at] = row;
    sortedX[at] = value;
    if (value < last[code]!) isMixed[code] = 1;
    last[code] = value;
  }
  const ranges: number[] = [];
  const unchanged: number[] = [];
  for (const code of codes) {
    const start = starts[code]!;
    const changed = isMixed[code] === 1 ? mergeRows(sortedRows, sortedX, start, firsts[code]!, ends[code]!, x) : firsts[code]!;
    ranges.push(isMoved[code] === 1 ? start : changed, ends[code]!);
    unchanged.push(changed);
  }
  return { ranges, rows: { ends, limits, order: sortedRows, size, starts, x: sortedX } as StreamedRows, series: codes, unchanged };
}

/** The same rows with room for `count` of them and more. */
export function createStreamedRows(rows: LineRows, count: number): LineRows {
  const { ends, order, size, starts, x } = rows;
  const growth = Math.max(1, count / Math.max(1, size));
  const nextStarts = new Uint32Array(starts.length);
  const nextEnds = new Uint32Array(starts.length);
  const limits = new Uint32Array(starts.length);
  let nextSize = 0;
  for (let code = 0; code < starts.length; code += 1) {
    const own = ends[code]! - starts[code]!;
    nextStarts[code] = nextSize;
    nextEnds[code] = nextSize + own;
    nextSize += addRoom(Math.ceil(own * growth), code);
    limits[code] = nextSize;
  }
  const next = { ends: nextEnds, limits, size: nextSize, starts: nextStarts };
  return {
    ...next, order: moveSeries(order ?? Uint32Array.from({ length: size }, (_, row) => row), rows, next), x: moveSeries(x, rows, next),
  } as StreamedRows;
}

/** The values at the places of `createStreamedRows`. */
export function moveLineValues(own: LineValues, from: LineRows, to: LineRows): LineValues {
  return { ...own, values: moveSeries(own.values, from, to) };
}

function moveSeries(values: ArrayLike<number>, from: SeriesPlaces, to: SeriesPlaces): ArrayLike<number> {
  const next = createLike(values, to.size);
  for (let code = 0; code < from.starts.length; code += 1) {
    const [start, end] = [from.starts[code]!, from.ends[code]!];
    next.set(ArrayBuffer.isView(values) ? (values as NumberArray).subarray(start, end) : Array.prototype.slice.call(values, start, end), to.starts[code]);
  }
  return next;
}

type SeriesPlaces = Pick<LineRows, 'ends' | 'size' | 'starts'>;

interface StreamedRows extends LineRows {
  /** End of the room of each series. */
  readonly limits: Uint32Array;
  readonly order: Uint32Array;
  readonly x: NumberArray;
}

const MIN_ROOM = 32;
/** Room for up to a quarter more rows. Series get different shares, so that not all of them have to move at once. */
const addRoom = (count: number, code: number) => count + Math.floor(count * (1 + code * 0.618_034 % 1) / 8) + MIN_ROOM;
/** The most that `addRoom` gives to all of them together. */
const getLargestSize = (count: number, seriesCount: number) => count + (count >>> 2) + seriesCount * MIN_ROOM;

/** Puts the rows from `end` to `last` between those before them. Returns the first position that changes. */
function mergeRows(order: Uint32Array, sorted: NumberArray, start: number, end: number, last: number, x: ArrayLike<number>): number {
  // Rows with the same X keep their order.
  const rows = order.slice(end, last).sort((left, right) => x[left]! - x[right]! || left - right);
  let target = end + rows.length - 1;
  let position = end - 1;
  for (let index = rows.length - 1; index >= 0; target -= 1) {
    const row = rows[index]!;
    if (position >= start && sorted[position]! > x[row]!) {
      order[target] = order[position]!;
      sorted[target] = sorted[position]!;
      position -= 1;
    } else {
      order[target] = row;
      sorted[target] = x[row]!;
      index -= 1;
    }
  }
  return position + 1;
}

function isAscending(x: ArrayLike<number>, from: number): boolean {
  let previous = -Infinity;
  for (let row = from; row < x.length; row += 1) {
    const value = x[row]!;
    if (!(value >= previous && Number.isFinite(value))) return false;
    previous = value;
  }
  return true;
}

type NumberArray = Float64Array;

/** An array of the same type and in the same kind of memory. */
function createLike(values: ArrayLike<number>, length: number): NumberArray {
  return createArrayLike((ArrayBuffer.isView(values) ? values.constructor : Float64Array) as Float64ArrayConstructor, length, values);
}

function growArray<T extends Float64Array | Uint32Array>(values: T, length: number): T {
  if (values.length >= length) return values;
  const next = createLike(values, length);
  next.set(values);
  return next as T;
}

function* gather(values: ArrayLike<number>, order: Uint32Array, count: number): RowWork<NumberArray> {
  const sorted = createLike(values, count);
  if (isNumberArray(values) && (yield* gatherOnWorkers(values as KernelNumbers, order.subarray(0, count), sorted))) return sorted;
  for (let start = 0; start < count; start += ROWS_PER_STEP) {
    for (let position = start, end = Math.min(count, start + ROWS_PER_STEP); position < end; position += 1) sorted[position] = values[order[position]!]!;
    yield;
  }
  return sorted;
}

const MAX_SERIES = 65_536;

/** A column in the order of the lines. */
export interface LineValues {
  /** Whether every value is finite. */
  readonly isComplete: boolean;
  /** Of the finite values. Infinite without any. */
  readonly max: number;
  readonly min: number;
  /** Value at each position. */
  readonly values: ArrayLike<number>;
}

/**
 * Tables often hold the rows of many lines in turn, and reading one line from all over the memory takes several times
 * longer than from a copy in its order.
 */
export const createLineValues = (column: ArrayLike<number>, rows: LineRows): LineValues => runNow(findLineValues(column, rows));

/** The same with pauses. */
export function* findLineValues(column: ArrayLike<number>, { order, size }: LineRows): RowWork<LineValues> {
  const values = order === null ? column : yield* gather(column, order, size);
  const range = { isComplete: true, max: -Infinity, min: Infinity };
  for (let start = 0; start < size; start += MEASURED_ROWS) {
    addRange(range, readRange(values, start, Math.min(size, start + MEASURED_ROWS)));
    yield;
  }
  return { ...range, values };
}

/** A kernel measures them in a few milliseconds. */
const MEASURED_ROWS = 2 ** 22;

function addRange(range: Mutable<Omit<LineValues, 'values'>>, { isComplete, max, min }: Omit<LineValues, 'values'>): void {
  range.isComplete &&= isComplete;
  range.max = Math.max(range.max, max);
  range.min = Math.min(range.min, min);
}

type Mutable<T> = { -readonly [Key in keyof T]: T[Key] };

/** The values after rows were added. */
export function appendLineValues(
  { isComplete, max, min, values }: LineValues, column: ArrayLike<number>, { ranges, rows: { order, size, x } }: LineRowChanges,
): LineValues {
  const range = { isComplete, max, min };
  const next = order === null ? column : growArray(values as NumberArray, x.length);
  for (let index = 0; index < ranges.length; index += 2) {
    const start = ranges[index]!;
    const end = ranges[index + 1]!;
    if (order !== null) for (let position = start; position < end; position += 1) (next as NumberArray)[position] = column[order[position]!]!;
    addRange(range, readRange(next, start, Math.min(end, size)));
  }
  return { ...range, values: next };
}

function readRange(values: ArrayLike<number>, start: number, end: number): Omit<LineValues, 'values'> {
  let max = -Infinity;
  let min = Infinity;
  let isComplete = true;
  const runner = end - start >= MIN_KERNEL_ROWS && isNumberArray(values)
    ? createRowRunner({ arg: { op: 'all' }, op: 'measure', values: values.subarray(start, end) }) : null;
  if (runner !== null) {
    const [range] = runner.run(0, end - start).ranges;
    return { isComplete: range!.finiteCount === end - start, max: range!.max, min: range!.min };
  }
  for (let position = start; position < end; position += 1) {
    const value = values[position]!;
    if (!Number.isFinite(value)) {
      isComplete = false;
      continue;
    }
    if (value > max) max = value;
    if (value < min) min = value;
  }
  return { isComplete, max, min };
}

/** One bit per position from `start` whose row is part of the mask and has a value. Null when all of them have one. */
export function createActiveBits(
  { isComplete, values }: LineValues, order: Uint32Array | null, mask: RowMask | undefined, start: number, end: number,
): Uint32Array | null {
  if (mask === undefined && isComplete) return null;
  if (start % 32 === 0 && end - start >= MIN_KERNEL_ROWS && isNumberArray(values)) {
    const marks = mask === undefined ? undefined : order === null ? mask.slice(start / 32, rowMaskLength(end)) : gatherMarks(mask, order.subarray(start, end));
    if (marks !== null && (isComplete || marks?.every((word) => word === 0))) return marks!;
    const args: RowKernel[] = [{ max: Number.MAX_VALUE, min: -Number.MAX_VALUE, op: 'range', values: values.subarray(start, end) }];
    if (marks != null) args.push({ mask: marks, op: 'mask' });
    const bits = new Uint32Array(rowMaskLength(end - start));
    if (marks !== null && createRowRunner({ args, op: 'and' })?.run(0, end - start, bits) !== undefined) return bits;
  }
  const bits = new Uint32Array(rowMaskLength(end - start));
  let hasGaps = false;
  for (let word = 0; word < bits.length; word += 1) {
    const first = start + word * 32;
    const last = Math.min(end, first + 32);
    let own = mask === undefined ? -1 : order === null && first % 32 === 0 ? mask[first >>> 5]! : 0;
    if (mask !== undefined && (order !== null || first % 32 !== 0)) {
      for (let position = first; position < last; position += 1) {
        const row = order === null ? position : order[position]!;
        own |= (mask[row >>> 5]! >>> (row & 31) & 1) << (position - first);
      }
    }
    if (!isComplete) {
      for (let position = first; position < last; position += 1) {
        if (!Number.isFinite(values[position])) own &= ~(1 << (position - first));
      }
    }
    bits[word] = own;
    if ((own | (last - first === 32 ? 0 : -1 << (last - first))) !== -1) hasGaps = true;
  }
  return hasGaps ? bits : null;
}

/** First position from `start` whose X value is not below `target`. Fast when it is close to `start`. */
export function findPosition(
  x: ArrayLike<number>, target: number, start: number, end: number, guess = 1,
): number {
  let low = start;
  let step = Math.max(1, guess);
  let high = low + step;
  while (high < end && x[high]! < target) {
    low = high + 1;
    step *= 2;
    high = low + step;
  }
  if (high > end) high = end;
  while (low < high) {
    const middle = low + ((high - low) >>> 1);
    if (x[middle]! < target) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The same as `findPosition` for a target anywhere. Fast when the rows have about the same distance. */
export function findNearPosition(x: ArrayLike<number>, target: number, start: number, end: number): number {
  if (start >= end || !(x[start]! < target)) return start;
  const first = x[start]!;
  const last = x[end - 1]!;
  if (last < target) return end;
  // Neither end is the answer, so there is a distance between them.
  const guess = Math.min(end - 1, start + 1 + Math.floor((target - first) / (last - first) * (end - 1 - start)));
  if (x[guess]! < target) return findPosition(x, target, guess + 1, end);
  let step = 1;
  let high = guess;
  while (high - step > start && x[high - step]! >= target) {
    high -= step;
    step *= 2;
  }
  return findPosition(x, target, Math.max(start, high - step) + 1, high, step);
}

/** Positions that are searched in a few milliseconds. */
const MAX_SEARCHED_ROWS = 2 ** 13;

/** Positions of the rows of a list in ascending order, without those that belong to no line. Null when finding them takes too long. */
export function findRowPositions(rows: LineRows, columns: LineColumns, list: Uint32Array): Uint32Array | null {
  const { order, size, starts } = rows;
  const { series } = columns;
  if (order === null) return list.subarray(0, findNearPosition(list, size, 0, list.length));
  const positions = new Uint32Array(list.length);
  /** Rows that follow each other in the table often do so in their line. */
  const next = starts.slice();
  let count = 0;
  let searchCount = 0;
  for (let index = 0; index < list.length; index += 1) {
    const row = list[index]!;
    const code = series?.[row] ?? 0;
    let position = next[code]!;
    if (order[position] !== row) {
      searchCount += 1;
      if (searchCount > MAX_SEARCHED_ROWS) return null;
      position = findRowPosition(rows, columns, row);
      if (position === NO_POSITION) continue;
    }
    positions[count++] = position;
    next[code] = position + 1;
  }
  return positions.subarray(0, count);
}

/** Position of a row, or `NO_POSITION` when it belongs to no line. */
export function findRowPosition({ ends, order, starts, x: sorted }: LineRows, { series, x }: LineColumns, row: number): number {
  const value = x[row];
  if (value === undefined || !Number.isFinite(value)) return NO_POSITION;
  if (order === null) return row;
  const code = series?.[row] ?? 0;
  let low = starts[code]!;
  let high = ends[code]!;
  // Rows with the same X keep their order.
  while (low < high) {
    const middle = low + ((high - low) >>> 1);
    if (sorted[middle]! < value || (sorted[middle] === value && order[middle]! < row)) low = middle + 1;
    else high = middle;
  }
  if (order[low] === row) return low;
  // An order from outside can mix them.
  low = findPosition(sorted, value, starts[code]!, ends[code]!, ends[code]! - starts[code]!);
  while (low < ends[code]! && sorted[low] === value && order[low] !== row) low += 1;
  return low < ends[code]! && order[low] === row ? low : NO_POSITION;
}
