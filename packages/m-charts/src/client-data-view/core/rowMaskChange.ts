import { countBits, type RowMask } from './rowMask.js';

/** Rows that only one of two masks shows, in ascending order. */
export interface RowMaskChange {
  readonly added: Uint32Array;
  readonly removed: Uint32Array;
}

/** With more changes than one row in eight, a new pass over all rows takes about as long. */
const MAX_CHANGED_SHARE = 1 / 8;

const changes = new WeakMap<RowMask, WeakMap<RowMask, RowMaskChange | null>>();

/**
 * What a brush changes from one step to the next. Linked charts add and remove
 * only these rows, as crossfilter.js does, instead of counting all rows again.
 * They share the lists, so the masks must not change any more. Null when a new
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
  let addedCount = 0;
  let removedCount = 0;
  for (let index = 0; index < next.length; index += 1) {
    const before = previous[index]!;
    const after = next[index]!;
    if (before === after) continue;
    addedCount += countBits(after & ~before);
    removedCount += countBits(before & ~after);
  }
  if (addedCount + removedCount > next.length * 32 * MAX_CHANGED_SHARE) return null;
  const added = new Uint32Array(addedCount);
  const removed = new Uint32Array(removedCount);
  addedCount = 0;
  removedCount = 0;
  for (let index = 0; index < next.length; index += 1) {
    const before = previous[index]!;
    let bits = before ^ next[index]!;
    const first = index * 32;
    while (bits !== 0) {
      const bit = bits & -bits;
      const row = first + 31 - Math.clz32(bit);
      if ((before & bit) === 0) added[addedCount++] = row;
      else removed[removedCount++] = row;
      bits ^= bit;
    }
  }
  return { added, removed };
}
