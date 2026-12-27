import { createRowRunner, MIN_KERNEL_ROWS } from '../../plot-engine/core/rowKernels.js';
import { combineRowMasks, countBits, countRowMask, rowMaskToIndices, type RowMask } from './rowMask.js';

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

/** Every so many blocks of words, one tells how much two masks differ. */
const SAMPLE_BLOCKS = 64;
const SAMPLE_WORDS = 16;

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

/** About how many rows only one of two masks shows, from a part of them. */
export function estimateRowMaskChange(previous: RowMask, next: RowMask): number {
  const step = next.length < SAMPLE_BLOCKS * SAMPLE_WORDS * 16 ? 1 : SAMPLE_BLOCKS;
  let count = 0;
  let words = 0;
  for (let block = 0; block * SAMPLE_WORDS < next.length; block += step) {
    const from = block * SAMPLE_WORDS;
    const to = Math.min(next.length, from + SAMPLE_WORDS);
    for (let word = from; word < to; word += 1) count += countBits(next[word]! ^ previous[word]!);
    words += to - from;
  }
  return words === 0 ? 0 : count * next.length / words;
}

function findChange(previous: RowMask, next: RowMask): RowMaskChange | null {
  if (previous.length !== next.length) return null;
  const limit = Math.min(MAX_CHANGED_ROWS, next.length * 32 * MAX_CHANGED_SHARE);
  // Comparing all rows of large masks takes a while. A filter often changes far more than the limit.
  if (estimateRowMaskChange(previous, next) > limit * 2) return null;
  // Most steps of a brush only change rows close to its ends.
  let first = 0;
  let end = next.length;
  while (first < end && previous[first] === next[first]) first += 1;
  while (end > first && previous[end - 1] === next[end - 1]) end -= 1;
  const [before, after] = [previous.subarray(first, end), next.subarray(first, end)];
  const [added, removed] = [createDifference(after, before), createDifference(before, after)];
  const count = added.count() + removed.count();
  if (count > limit) return null;
  const lists: { added?: Uint32Array; removed?: Uint32Array } = {};
  return {
    count,
    get added() { return lists.added ??= rowMaskToIndices(added.mask(), first); },
    get removed() { return lists.removed ??= rowMaskToIndices(removed.mask(), first); },
  };
}

/** The rows of `mask` that `other` does not have. */
function createDifference(mask: RowMask, other: RowMask) {
  const rowCount = mask.length * 32;
  const runner = rowCount < MIN_KERNEL_ROWS ? null
    : createRowRunner({ args: [{ mask, op: 'mask' }, { arg: { mask: other, op: 'mask' }, op: 'not' }], op: 'and' });
  return {
    count: () => runner?.run(0, rowCount).markedCount ?? countRowMask(combineRowMasks(mask, other, 'subtract')),
    mask: () => combineRowMasks(mask, other, 'subtract'),
  };
}
