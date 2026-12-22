import type { FastScatterPointColumns } from './types.js';

type XColumns = Pick<FastScatterPointColumns, 'x' | 'xOrder'>;

// Share a lazy projection across hover, selection, summaries and aggregation.
// The caller owns the original row order and may reuse the underlying storage.
const projections = new WeakMap<XColumns['x'], Uint32Array | null>();

export function invalidateScatterXOrder(values: XColumns['x']): void {
  projections.delete(values);
}

export function isScatterXSorted(values: XColumns['x'], start = 0): boolean {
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

export function withScatterXOrder<T extends XColumns>(columns: T, sorted?: boolean): T {
  if (columns.xOrder !== undefined) return columns;
  const values = columns.x;
  let order = projections.get(values);
  if (order === undefined) {
    order = (sorted ?? isScatterXSorted(values)) ? null : createXOrder(values);
    projections.set(values, order);
  }
  return order ? { ...columns, xOrder: order } : columns;
}

/**
 * Columns that can be searched by X without sorting first, or null. Without
 * `check` this never reads the values, but can miss that they are sorted.
 */
export function getKnownScatterXOrder<T extends XColumns>(columns: T, check = true): T | null {
  if (columns.xOrder !== undefined) return columns;
  const order = projections.get(columns.x);
  if (order) return { ...columns, xOrder: order };
  const isSorted = order === null || (columns.x as { generatedOverlapIndex?: boolean }).generatedOverlapIndex ||
    (check && isScatterXSorted(columns.x));
  return isSorted ? columns : null;
}

export function withProjectedXOrder(columns: FastScatterPointColumns): FastScatterPointColumns {
  // A transformed X column cannot reuse the source's explicit order.
  return withScatterXOrder({ ...columns, xOrder: undefined });
}

function createXOrder(values: XColumns['x']): Uint32Array {
  const indices = new Uint32Array(values.length);
  for (let index = 0; index < indices.length; index++) indices[index] = index;
  indices.sort((left, right) => {
    const leftValue = values[left] ?? Number.NaN;
    const rightValue = values[right] ?? Number.NaN;
    const leftFinite = Number.isFinite(leftValue);
    const rightFinite = Number.isFinite(rightValue);
    if (leftFinite !== rightFinite) return leftFinite ? -1 : 1;
    if (leftFinite && rightFinite && leftValue !== rightValue) return leftValue - rightValue;
    return left - right;
  });
  return indices;
}

export function getPointIndexAtXOrder(
  columns: Pick<FastScatterPointColumns, 'xOrder'>,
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
