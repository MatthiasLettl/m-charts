import type { XyColumns } from './types.js';

type XColumns = Pick<XyColumns, 'x' | 'xOrder'>;

// Share a lazy projection across hover, selection, summaries and aggregation.
// The caller owns the original row order and may reuse the underlying storage.
const projections = new WeakMap<XColumns['x'], Uint32Array | null>();

export function invalidateXOrder(values: XColumns['x']): void {
  projections.delete(values);
}

export function isXSorted(values: XColumns['x'], start = 0): boolean {
  if ((values as { generatedOverlapIndex?: boolean }).generatedOverlapIndex) return true;
  const known = projections.get(values);
  if (known !== undefined) return known === null;
  if (!isSortedXRange(values, start, values.length)) return false;
  projections.set(values, null);
  return true;
}

/** The prefix before start has already been checked. Include the join. */
export function isSortedXRange(values: XColumns['x'], start: number, end: number): boolean {
  let previous = Number.NEGATIVE_INFINITY;
  for (let index = Math.max(0, start - 1); index < end; index++) {
    // Invalid values sort into a trailing bucket. Any subsequent finite
    // value requires an index, even across a stream or worker boundary.
    const value = values[index]!;
    if (!Number.isFinite(value)) previous = Number.POSITIVE_INFINITY;
    else if (value < previous) return false;
    else previous = value;
  }
  return true;
}

export function withXOrder<T extends XColumns>(columns: T, sorted?: boolean): T {
  if (columns.xOrder !== undefined) return columns;
  const values = columns.x;
  let order = projections.get(values);
  if (order === undefined) {
    order = (sorted ?? isXSorted(values)) ? null : createXOrder(values);
    projections.set(values, order);
  }
  return order ? { ...columns, xOrder: order } : columns;
}

/**
 * Columns that can be searched by X without sorting first, or null. Without
 * `check` this never reads the values, but can miss that they are sorted.
 */
export function getKnownXOrder<T extends XColumns>(columns: T, check = true): T | null {
  if (columns.xOrder !== undefined) return columns;
  const order = projections.get(columns.x);
  if (order) return { ...columns, xOrder: order };
  const isSorted = order === null || (columns.x as { generatedOverlapIndex?: boolean }).generatedOverlapIndex ||
    (check && isXSorted(columns.x));
  return isSorted ? columns : null;
}

export function withProjectedXOrder(columns: XyColumns): XyColumns {
  // A transformed X column cannot reuse the source's explicit order.
  return withXOrder({ ...columns, xOrder: undefined });
}

/**
 * Rows in the order of X, with rows that have no finite value last and equal
 * values in the order of the rows. Merges the parts that are in order already,
 * so a table with one sorted part per series takes a fraction of a full sort.
 */
function createXOrder(values: XColumns['x']): Uint32Array {
  const count = values.length;
  let rows = new Uint32Array(count);
  let finiteCount = 0;
  let runs = [0];
  let previous = -Infinity;
  for (let row = 0; row < count; row += 1) {
    const value = values[row]!;
    if (!Number.isFinite(value)) continue;
    if (value < previous) runs.push(finiteCount);
    previous = value;
    rows[finiteCount++] = row;
  }
  let next = finiteCount;
  for (let row = 0; next < count; row += 1) if (!Number.isFinite(values[row])) rows[next++] = row;
  runs.push(finiteCount);

  let target = rows.slice();
  while (runs.length > 2) {
    const merged: number[] = [];
    for (let run = 0; run < runs.length - 1; run += 2) {
      const start = runs[run]!;
      const middle = runs[run + 1]!;
      const end = runs[run + 2] ?? middle;
      let left = start;
      let right = middle;
      let leftValue = values[rows[left]!]!;
      let rightValue = right < end ? values[rows[right]!]! : Infinity;
      for (let at = start; at < end; at += 1) {
        if (right >= end || (left < middle && leftValue <= rightValue)) {
          target[at] = rows[left++]!;
          if (left < middle) leftValue = values[rows[left]!]!;
        } else {
          target[at] = rows[right++]!;
          if (right < end) rightValue = values[rows[right]!]!;
        }
      }
      merged.push(start);
    }
    merged.push(finiteCount);
    runs = merged;
    [rows, target] = [target, rows];
  }
  return rows;
}

export function getPointIndexAtXOrder(
  columns: Pick<XyColumns, 'xOrder'>,
  sortedIndex: number,
): number {
  return columns.xOrder?.[sortedIndex] ?? sortedIndex;
}

export function createXValueReader(values: ArrayLike<number>): (index: number) => number {
  if (
    (values as ArrayLike<number> & { generatedOverlapIndex?: boolean })
      .generatedOverlapIndex === true
  ) {
    return (index) => {
      const blockStart = Math.floor(index / 24) * 24;
      const offset = index - blockStart;
      if (offset >= 2 && offset < 5) return blockStart + 2;
      if (offset >= 14 && offset < 16) return blockStart + 14;
      return index;
    };
  }
  return (index) => values[index] ?? Number.NaN;
}

export function getXScanRange(columns: XColumns, range: { min: number; max: number }) {
  return {
    startIndex: lowerBoundByX(columns, range.min),
    endIndex: upperBoundByX(columns, range.max),
  };
}

export function lowerBoundByX(columns: XColumns, target: number): number {
  return findXBound(columns, target, false);
}

export function upperBoundByX(columns: XColumns, target: number): number {
  return findXBound(columns, target, true);
}

function findXBound(columns: XColumns, target: number, inclusive: boolean): number {
  const read = createXValueReader(columns.x);
  let low = 0;
  let high = columns.xOrder?.length ?? columns.x.length;
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    const value = read(getPointIndexAtXOrder(columns, mid));
    if (Number.isFinite(value) && (value < target || (inclusive && value === target))) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}
