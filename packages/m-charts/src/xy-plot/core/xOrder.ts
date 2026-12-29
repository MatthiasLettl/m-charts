import { isNumberArray } from '../../client-data-view/core/columnScan.js';
import { onRenewedValues } from '../../client-data-view/core/renewedValues.js';
import { isAscending, MIN_KERNEL_ROWS } from '../../plot-engine/core/rowKernels.js';
import { createArrayLike } from '../../plot-engine/core/rowKernelThreads.js';
import { ROWS_PER_STEP, runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import { sortRowsInSteps } from '../../plot-engine/core/sortRows.js';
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
// Also when no chart shows the view that gets the new values, as another chart can start with the same array later.
onRenewedValues((given) => { invalidateXOrder(given as XColumns['x']); });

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

/** `values` starts with all of `previous`, so only its other rows can change the answer. */
export function isLongerXSorted(values: XColumns['x'], previous: XColumns['x']): boolean {
  if (isXSorted(previous)) return isXSorted(values, previous.length);
  unsorted.add(values);
  return false;
}

/** Finds the answer of `isXSorted` with pauses, before somebody needs it at once. */
export function* checkXOrder(values: XColumns['x']): RowWork<boolean> {
  if (values.length <= CHECK_ROWS || projections.has(values) || unsorted.has(values)) return isXSorted(values);
  const revision = getXRevision(values);
  let isSorted = true;
  for (let start = 0; start < values.length && isSorted; start += CHECK_ROWS) {
    isSorted = isSortedXRange(values, start, Math.min(values.length, start + CHECK_ROWS));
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
    order = (sorted ?? isXSorted(values)) ? null : runNow(createXOrder(values));
    projections.set(values, order);
  }
  return order ? addXOrder(columns, order) : columns;
}

/** `{ ...columns, xOrder }` that leaves out calculating the styles of all rows, which only have a getter until somebody needs them. */
function addXOrder<T extends XColumns>(columns: T, xOrder: Uint32Array): T {
  return Object.create(Object.prototype, {
    ...Object.getOwnPropertyDescriptors(columns), xOrder: { configurable: true, enumerable: true, value: xOrder, writable: true },
  }) as T;
}

/** The order of `withXOrder` with pauses. Null for rows that are in order already. */
export function* findXOrder({ x, xOrder }: XColumns): RowWork<Uint32Array | null> {
  if (xOrder !== undefined) return xOrder;
  const known = projections.get(x);
  if (known !== undefined) return known;
  const revision = getXRevision(x);
  const order = (yield* checkXOrder(x)) ? null : yield* createXOrder(x);
  // The app may have changed the values meanwhile.
  if (getXRevision(x) !== revision) return yield* findXOrder({ x });
  projections.set(x, order);
  return order;
}

/**
 * Columns that can be searched by X without sorting first, or null. Without
 * `check` this never reads the values, but can miss that they are sorted.
 */
export function getKnownXOrder<T extends XColumns>(columns: T, check = true): T | null {
  if (columns.xOrder !== undefined) return columns;
  const order = projections.get(columns.x);
  if (order) return addXOrder(columns, order);
  const isSorted = order === null || (columns.x as { generatedOverlapIndex?: boolean }).generatedOverlapIndex ||
    (check && isXSorted(columns.x));
  return isSorted ? columns : null;
}

export function withProjectedXOrder(columns: XyColumns): XyColumns {
  // A transformed X column cannot reuse the source's explicit order.
  return withXOrder({ ...columns, xOrder: undefined });
}

/** Rows in the order of X. Equal values keep the order of the rows, and rows without a finite value come last. */
function* createXOrder(values: XColumns['x']): RowWork<Uint32Array> {
  const count = values.length;
  const rows = createArrayLike(Uint32Array, count, values);
  let finiteCount = 0;
  for (const isFinite of [true, false]) {
    let at = isFinite ? 0 : finiteCount;
    for (let start = 0; start < count && at < count; start += ROWS_PER_STEP) {
      for (let row = start, end = Math.min(count, start + ROWS_PER_STEP); row < end; row += 1) if (Number.isFinite(values[row]) === isFinite) rows[at++] = row;
      yield;
    }
    if (isFinite) finiteCount = at;
  }
  yield* sortRowsInSteps(rows.subarray(0, finiteCount), values);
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
