import { isNumberArray } from '../../client-data-view/core/columnScan.js';
import { createRowRunner, MIN_KERNEL_ROWS } from '../../plot-engine/core/rowKernels.js';
import { boundColumns } from '../../xy-plot/core/columnCache.js';
import type { XyColumns } from '../../xy-plot/core/types.js';
import type { MapColumns } from './types.js';

/** The smallest and the largest finite value. Without any, `min` is larger than `max`. */
export interface ColumnRange {
  readonly max: number;
  readonly min: number;
}

/** Of columns that never change in place. A filter needs them again each time. */
const ranges = new WeakMap<ArrayLike<number>, ColumnRange>();

/** The range of the rows from `start` on, or of more rows. */
export function getColumnRange(columns: MapColumns, values: ArrayLike<number>, start = 0): ColumnRange {
  const isBound = boundColumns.has(columns as unknown as XyColumns);
  const known = isBound ? ranges.get(values) : undefined;
  if (known !== undefined) return known;
  const range = findRange(values, start);
  if (isBound && start === 0) ranges.set(values, range);
  return range;
}

/** A new map may get arrays that were filled again. */
export function resetColumnRanges(columns: Iterable<unknown>): void {
  for (const values of columns) if (typeof values === 'object' && values !== null) ranges.delete(values as ArrayLike<number>);
}

function findRange(values: ArrayLike<number>, start: number): ColumnRange {
  if (isNumberArray(values) && values.length - start >= MIN_KERNEL_ROWS) {
    const rows = values.subarray(start);
    const range = createRowRunner({ arg: { op: 'all' }, op: 'measure', values: rows })?.run(0, rows.length).ranges[0];
    if (range !== undefined) return range;
  }
  let min = Infinity;
  let max = -Infinity;
  for (let row = start; row < values.length; row += 1) {
    const value = values[row]!;
    if (value < min && value > -Infinity) min = value;
    if (value > max && value < Infinity) max = value;
  }
  return { max, min };
}
