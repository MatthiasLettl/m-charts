import { isNumberArray } from '../../client-data-view/core/columnScan.js';
import { isAscending, MIN_KERNEL_ROWS } from '../../plot-engine/core/rowKernels.js';
import { sortRows } from '../../plot-engine/core/sortRows.js';
import { isNumberArray } from '../../client-data-view/core/columnScan.js';
import { createRowRunner } from '../../plot-engine/core/rowKernels.js';
import type { RowWork } from '../../plot-engine/core/rowWork.js';
import type { XyColumns } from './types.js';

type XColumns = Pick<XyColumns, 'x' | 'xOrder'>;

/** Rows that are checked in a few milliseconds. */
const CHECK_ROWS = 2 ** 22;

// Share a lazy projection across hover, selection, summaries and aggregation.
// The caller owns the original row order and may reuse the underlying storage.
const projections = new WeakMap<XColumns['x'], Uint32Array | null>();

const unsorted = new WeakSet<XColumns['x']>();

// Other indexes belong to a revision, and are gone once the values change.
const revisions = new WeakMap<XColumns['x'], object>();

export function invalidateXOrder(values: XColumns['x']): void {
  projections.delete(values);
  unsorted.delete(values);
  revisions.delete(values);
}

/** An object that stays the same until the app changes the values. */
export function getXRevision(values: XColumns['x']): object {
  let revision = revisions.get(values);
  if (revision === undefined) revisions.set(values, revision = {});
  return revision;
}

export function isXSorted(values: XColumns['x'], start = 0): boolean {
  if ((values as { generatedOverlapIndex?: boolean }).generatedOverlapIndex) return true;
  const known = projections.get(values);
  if (known !== undefined) return known === null;
  if (unsorted.has(values)) return false;
  const isSorted = isSortedXRange(values, start, values.length);
  if (isSorted) projections.set(values, null);
  else unsorted.add(values);
  return isSorted;
}

/** Finds the answer of `isXSorted` with pauses, before somebody needs it at once. */
export function* checkXOrder(values: XColumns['x']): RowWork<boolean> {
  const last = values.length - 1;
  if (last < CHECK_ROWS || projections.has(values) || unsorted.has(values) || !isNumberArray(values)) return isXSorted(values);
  const revision = getXRevision(values);
  const runner = createRowRunner({
    numbers: [{ op: 'column', values: values.subarray(0, last) }, { op: 'column', values: values.subarray(1) }], op: 'lte',
  });
  let isSorted = true;
  for (let start = 0; start < last && isSorted; start += CHECK_ROWS) {
    const end = Math.min(last, start + CHECK_ROWS);
    // The loop decides about values that are not finite. Negative infinity could only come first here.
    isSorted = (values[start] !== -Infinity && runner?.run(start, end).markedCount === end - start) ||
      isSortedXRange(values, start, end + 1);
    yield;
  }
  // The app may have changed the values meanwhile.
  if (getXRevision(values) !== revision) return isXSorted(values);
  if (isSorted) projections.set(values, null);
  else unsorted.add(values);
  return isSorted;
}

/** The prefix before start has already been checked. Include the join. */
export function isSortedXRange(values: XColumns['x'], start: number, end: number): boolean {
  const first = Math.max(0, start - 1);
  // Numbers can end with infinite ones, but not start with them.
  if (end - first >= MIN_KERNEL_ROWS && isNumberArray(values) && Number.isFinite(values[first]) && isAscending(values.subarray(first, end))) return true;
  let previous = Number.NEGATIVE_INFINITY;
  for (let index = first; index < end; index++) {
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

/** Rows in the order of X. Equal values keep the order of the rows, and rows without a finite value come last. */
function createXOrder(values: XColumns['x']): Uint32Array {
  const count = values.length;
  const rows = new Uint32Array(count);
  let finiteCount = 0;
  for (let row = 0; row < count; row += 1) if (Number.isFinite(values[row])) rows[finiteCount++] = row;
  let next = finiteCount;
  for (let row = 0; next < count; row += 1) if (!Number.isFinite(values[row])) rows[next++] = row;
  sortRows(rows.subarray(0, finiteCount), values);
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
