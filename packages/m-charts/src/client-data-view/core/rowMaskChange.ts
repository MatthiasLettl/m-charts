import { createRowRunner, MIN_KERNEL_ROWS } from '../../plot-engine/core/rowKernels.js';
import { combineRowMasks, countRowMask, rowMaskToIndices, type RowMask } from './rowMask.js';

/** Rows that only one of two masks shows. They are listed in ascending order when something reads them. */
export interface RowMaskChange {
  readonly added: Uint32Array;
  readonly count: number;
  readonly removed: Uint32Array;
}

/** With more changes than one row in eight, a new pass over all rows takes about as long. */
const MAX_CHANGED_SHARE = 1 / 8;
/** Listing more rows would hold up the page for longer than a frame. */
const MAX_CHANGED_ROWS = 2 ** 22;

const changes = new WeakMap<RowMask, WeakMap<RowMask, RowMaskChange | null>>();

/**
 * What a brush changes from one step to the next. Linked charts add and remove
 * only these rows instead of counting all rows again, an idea from Crossfilter
 * (https://github.com/crossfilter/crossfilter). They share the lists, so the masks must not change any more. Null when a new
 * count is as fast.
 */
export function getRowMaskChange(previous: RowMask, next: RowMask): RowMaskChange | null {
  let known = changes.get(next);
  if (known === undefined) changes.set(next, known = new WeakMap());
  let change = known.get(previous);
  if (change === undefined) known.set(previous, change = findChange(previous, next));
  return change;
}

function findChange(previous: RowMask, next: RowMask): RowMaskChange | null {
  if (previous.length !== next.length) return null;
  const [added, removed] = [createDifference(next, previous), createDifference(previous, next)];
  const count = added.count() + removed.count();
  if (count > Math.min(MAX_CHANGED_ROWS, next.length * 32 * MAX_CHANGED_SHARE)) return null;
  const lists: { added?: Uint32Array; removed?: Uint32Array } = {};
  return {
    count,
    get added() { return lists.added ??= rowMaskToIndices(added.mask()); },
    get removed() { return lists.removed ??= rowMaskToIndices(removed.mask()); },
  };
}

/** The rows of `mask` that `other` does not have. */
function createDifference(mask: RowMask, other: RowMask) {
  const rowCount = mask.length * 32;
  const runner = rowCount < MIN_KERNEL_ROWS ? null
    : createRowRunner({ args: [{ mask, op: 'mask' }, { arg: { mask: other, op: 'mask' }, op: 'not' }], op: 'and' });
  return {
    count: () => runner?.run(0, rowCount).markedCount ?? countRowMask(combineRowMasks(mask, other, 'subtract')),
    mask() {
      if (runner === null) return combineRowMasks(mask, other, 'subtract');
      const rows = new Uint32Array(mask.length);
      runner.run(0, rowCount, rows);
      return rows;
    },
  };
}
