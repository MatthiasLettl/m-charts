import { runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import { countBits, type RowMask } from './rowMask.js';

/** Rows that only one of two masks shows, in ascending order. */
export interface RowMaskChange {
  readonly added: Uint32Array;
  readonly removed: Uint32Array;
}

/** With more changes than one row in eight, a new pass over all rows takes about as long. */
const MAX_CHANGED_SHARE = 1 / 8;
/** Words of a mask that one step compares. */
const WORDS_PER_STEP = 1 << 18;

const changes = new WeakMap<RowMask, WeakMap<RowMask, RowMaskChange | null>>();

/**
 * What a brush changes from one step to the next. Linked charts add and remove
 * only these rows instead of counting all rows again, an idea from Crossfilter
 * (https://github.com/crossfilter/crossfilter). They share the lists, so the masks must not change any more. Null when a new
 * count is as fast.
 */
export function getRowMaskChange(previous: RowMask, next: RowMask): RowMaskChange | null {
  return runNow(findRowMaskChange(previous, next));
}

/** The same in steps. */
export function* findRowMaskChange(previous: RowMask, next: RowMask): RowWork<RowMaskChange | null> {
  let known = changes.get(next);
  if (known === undefined) changes.set(next, known = new WeakMap());
  let change = known.get(previous);
  if (change === undefined) known.set(previous, change = yield* findChange(previous, next));
  return change;
}

function* findChange(previous: RowMask, next: RowMask): RowWork<RowMaskChange | null> {
  if (previous.length !== next.length) return null;
  let addedCount = 0;
  let removedCount = 0;
  for (let index = 0; index < next.length; index += 1) {
    const before = previous[index]!;
    const changed = before ^ next[index]!;
    removedCount += countBits(changed & before);
    addedCount += countBits(changed & ~before);
    if (index % WORDS_PER_STEP === WORDS_PER_STEP - 1) yield;
  }
  if (addedCount + removedCount > next.length * 32 * MAX_CHANGED_SHARE) return null;
  // Both lists get every row, and one of them keeps it. A processor would guess wrong for half of the branches.
  const added = new Uint32Array(addedCount + 1);
  const removed = new Uint32Array(removedCount + 1);
  addedCount = 0;
  removedCount = 0;
  for (let index = 0; index < next.length; index += 1) {
    const before = previous[index]!;
    const last = index * 32 + 31;
    for (let bits = before ^ next[index]!; bits !== 0; bits &= bits - 1) {
      const zeros = Math.clz32(bits & -bits);
      const wasActive = (before >>> (31 - zeros)) & 1;
      added[addedCount] = last - zeros;
      removed[removedCount] = last - zeros;
      addedCount += 1 - wasActive;
      removedCount += wasActive;
    }
    if (index % WORDS_PER_STEP === WORDS_PER_STEP - 1) yield;
  }
  return { added: added.subarray(0, addedCount), removed: removed.subarray(0, removedCount) };
}
