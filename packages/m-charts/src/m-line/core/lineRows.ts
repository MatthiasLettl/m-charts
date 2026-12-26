import { isNumberArray } from '../../client-data-view/core/columnScan.js';
import { rowMaskLength, type RowMask } from '../../client-data-view/core/rowMask.js';
import { createRowRunner, MIN_KERNEL_ROWS, type RowKernel } from '../../plot-engine/core/rowKernels.js';
import { withXOrder } from '../../xy-plot/core/xOrder.js';
import type { XyColumns } from '../../xy-plot/core/types.js';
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
export function createLineRows(columns: LineColumns): LineRows {
  const { series, x } = columns;
  if (series === undefined) {
    const order = withXOrder(columns as XyColumns).xOrder ?? null;
    // Rows without a finite X value come last.
    let count = 0;
    let high = x.length;
    while (count < high) {
      const middle = (count + high) >>> 1;
      if (Number.isFinite(x[order?.[middle] ?? middle])) count = middle + 1;
      else high = middle;
    }
    const range = { ends: Uint32Array.of(count), size: count, starts: Uint32Array.of(0) };
    return { ...range, order, x: order === null ? x : gather(x, order, count) };
  }
  if (series.length !== x.length) throw new TypeError(`The series column has ${series.length} rows for ${x.length} points.`);
  const counts = countSeriesRows(series);
  // Most tables keep the rows of a series in order, which saves sorting all of them.
  return findSeriesParts(series, x, counts.length) ?? groupRows(series, x, counts, null) ??
    groupRows(series, x, counts, withXOrder(columns as XyColumns).xOrder)!;
}

function countSeriesRows(series: ArrayLike<number>): Uint32Array {
  const counts = new Uint32Array(MAX_SERIES);
  let largest = 0;
  for (let row = 0; row < series.length; row += 1) {
    const code = series[row]!;
    if (code > largest) largest = code;
    counts[code]! += 1;
  }
  // Codes count the lines, so an ID in this column would ask for billions of them.
  if (largest >= MAX_SERIES) throw new RangeError(`Series codes must be below ${MAX_SERIES}, found ${largest}.`);
  return counts.slice(0, largest + 1);
}

/** Tables with one series after the other need no order at all. */
function findSeriesParts(series: ArrayLike<number>, x: ArrayLike<number>, seriesCount: number): LineRows | null {
  const starts = new Uint32Array(seriesCount);
  const ends = new Uint32Array(seriesCount);
  let code = -1;
  let previous = NaN;
  for (let row = 0; row < x.length; row += 1) {
    const value = x[row]!;
    if (series[row] !== code) {
      if (code >= 0) ends[code] = row;
      code = series[row]!;
      if (ends[code] !== 0 || value - value !== 0) return null;
      starts[code] = row;
    } else if (!(value >= previous) || value === Infinity) return null;
    previous = value;
  }
  if (code >= 0) ends[code] = x.length;
  return { ends, order: null, size: x.length, starts, x };
}

/** Puts the rows of each series together. Null when `order` does not sort them. */
function groupRows(
  series: ArrayLike<number>, x: ArrayLike<number>, counts: Uint32Array, order: Uint32Array | null | undefined,
): LineRows | null {
  const starts = new Uint32Array(counts.length);
  for (let code = 1; code < counts.length; code += 1) starts[code] = starts[code - 1]! + counts[code - 1]!;
  const ends = starts.slice();
  const last = new Float64Array(counts.length).fill(-Infinity);
  const rows = new Uint32Array(x.length);
  const sorted = createLike(x, x.length);
  for (let position = 0; position < x.length; position += 1) {
    const row = order?.[position] ?? position;
    const value = x[row]!;
    if (!Number.isFinite(value)) continue;
    const code = series[row]!;
    if (value < last[code]!) return null;
    last[code] = value;
    const at = ends[code]!++;
    rows[at] = row;
    sorted[at] = value;
  }
  return { ends, order: rows, size: x.length, starts, x: sorted };
}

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

/** An array of the same type. */
function createLike(values: ArrayLike<number>, length: number): NumberArray {
  const ArrayType = (ArrayBuffer.isView(values) ? values.constructor : Float64Array) as Float64ArrayConstructor;
  return new ArrayType(length);
}

function growArray<T extends Float64Array | Uint32Array>(values: T, length: number): T {
  if (values.length >= length) return values;
  const next = createLike(values, length);
  next.set(values);
  return next as T;
}

function gather(values: ArrayLike<number>, order: Uint32Array, count: number): NumberArray {
  const sorted = createLike(values, count);
  for (let position = 0; position < count; position += 1) sorted[position] = values[order[position]!]!;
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
export function createLineValues(column: ArrayLike<number>, { order, size }: LineRows): LineValues {
  const values = order === null ? column : gather(column, order, size);
  return { ...readRange(values, 0, size), values };
}

/** The values after rows were added. */
export function appendLineValues(
  { isComplete, max, min, values }: LineValues, column: ArrayLike<number>, { ranges, rows: { order, size, x } }: LineRowChanges,
): LineValues {
  const next = order === null ? column : growArray(values as NumberArray, x.length);
  for (let range = 0; range < ranges.length; range += 2) {
    const start = ranges[range]!;
    const end = ranges[range + 1]!;
    if (order !== null) for (let position = start; position < end; position += 1) (next as NumberArray)[position] = column[order[position]!]!;
    const own = readRange(next, start, Math.min(end, size));
    isComplete &&= own.isComplete;
    max = Math.max(max, own.max);
    min = Math.min(min, own.min);
  }
  return { isComplete, max, min, values: next };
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
  const bits = new Uint32Array(rowMaskLength(end - start));
  if (start === 0 && end >= MIN_KERNEL_ROWS && isNumberArray(values)) {
    const rows: RowKernel[] = mask === undefined ? [] : [{ mask: order === null ? mask : gatherBits(mask, order, end), op: 'mask' }];
    if (!isComplete) rows.push({ max: Number.MAX_VALUE, min: -Number.MAX_VALUE, op: 'range', values });
    const result = createRowRunner({ args: rows, op: 'and' })?.run(0, end, bits);
    if (result !== undefined) return result.markedCount === end ? null : bits;
  }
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

/** The bits of the rows at the first positions. */
function gatherBits(mask: RowMask, order: Uint32Array, count: number): Uint32Array {
  const bits = new Uint32Array(rowMaskLength(count));
  for (let word = 0, position = 0; word < bits.length; word += 1) {
    let own = 0;
    for (let shift = 0; shift < 32 && position < count; shift += 1, position += 1) {
      const row = order[position]!;
      own |= (mask[row >>> 5]! >>> (row & 31) & 1) << shift;
    }
    bits[word] = own;
  }
  return bits;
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
    const middle = (low + high) >>> 1;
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
    const middle = (low + high) >>> 1;
    if (sorted[middle]! < value || (sorted[middle] === value && order[middle]! < row)) low = middle + 1;
    else high = middle;
  }
  if (order[low] === row) return low;
  // An order from outside can mix them.
  low = findPosition(sorted, value, starts[code]!, ends[code]!, ends[code]! - starts[code]!);
  while (low < ends[code]! && sorted[low] === value && order[low] !== row) low += 1;
  return low < ends[code]! && order[low] === row ? low : NO_POSITION;
}
