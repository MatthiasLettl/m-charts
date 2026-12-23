import { withXOrder } from '../../xy-plot/core/xOrder.js';
import type { XyColumns } from '../../xy-plot/core/types.js';
import type { LineColumns } from './types.js';

/** The rows of every series in the order of X. */
export interface LineRows {
  /** Row at each position. Null when positions and rows are the same. */
  readonly order: Uint32Array | null;
  /** First position of each series, and the end of the last one. */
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
    return createRows(x, order, Uint32Array.of(0, count));
  }
  if (series.length !== x.length) throw new TypeError(`The series column has ${series.length} rows for ${x.length} points.`);
  const starts = countSeriesRows(series, x);
  // Most tables keep the rows of a series in order, which saves sorting all of them.
  return createRows(x, groupRows(series, x, starts, null) ?? groupRows(series, x, starts, withXOrder(columns as XyColumns).xOrder)!, starts);
}

const createRows = (x: ArrayLike<number>, order: Uint32Array | null, starts: Uint32Array): LineRows =>
  ({ order, starts, x: sortValues(x, order, starts) });

/** First position of every series, without the rows that have no finite X value. */
function countSeriesRows(series: ArrayLike<number>, x: ArrayLike<number>): Uint32Array {
  let seriesCount = 1;
  for (let row = 0; row < series.length; row += 1) {
    if (series[row]! >= seriesCount) seriesCount = series[row]! + 1;
  }
  // Codes count the lines, so an ID in this column would ask for billions of them.
  if (seriesCount > MAX_SERIES) throw new RangeError(`Series codes must be below ${MAX_SERIES}, found ${seriesCount - 1}.`);
  const starts = new Uint32Array(seriesCount + 1);
  for (let row = 0; row < series.length; row += 1) {
    if (Number.isFinite(x[row])) starts[series[row]! + 1]! += 1;
  }
  for (let code = 0; code < seriesCount; code += 1) starts[code + 1]! += starts[code]!;
  return starts;
}

/** Puts the rows of each series together. Null when `order` does not sort them. */
function groupRows(
  series: ArrayLike<number>, x: ArrayLike<number>, starts: Uint32Array, order: Uint32Array | null | undefined,
): Uint32Array | null {
  const next = starts.slice();
  const last = new Float64Array(starts.length).fill(-Infinity);
  const rows = new Uint32Array(starts.at(-1)!);
  for (let position = 0; position < x.length; position += 1) {
    const row = order?.[position] ?? position;
    const value = x[row]!;
    if (!Number.isFinite(value)) continue;
    const code = series[row]!;
    if (value < last[code]!) return null;
    last[code] = value;
    rows[next[code]!++] = row;
  }
  return rows;
}

/**
 * The value at each position. Tables often hold the rows of many lines in turn, and reading one line from all over
 * the memory takes several times longer than from a copy in its order.
 */
export function sortValues(values: ArrayLike<number>, order: Uint32Array | null, starts: Uint32Array): ArrayLike<number> {
  if (order === null) return values;
  const count = starts.at(-1)!;
  const ArrayType = (ArrayBuffer.isView(values) ? values.constructor : Float64Array) as Float64ArrayConstructor;
  const sorted = new ArrayType(count);
  for (let position = 0; position < count; position += 1) sorted[position] = values[order[position]!]!;
  return sorted;
}

const MAX_SERIES = 65_536;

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
