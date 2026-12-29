import { rowMaskToIndices, type RowMask } from '../../client-data-view/core/rowMask.js';

/** A mask is faster than sorting, but takes a bit for every possible row. */
const MAX_BITS_PER_ROW = 256;
const MIN_MASK_ROWS = 4096;
const masks = new WeakMap<Uint32Array, RowMask>();

/** The mask that a collection was made with. It ends with the word of the last row. */
export function getCollectedMask(rows: Uint32Array): RowMask | undefined {
  return masks.get(rows);
}

// Bin memberships may be views into a renderer-owned buffer. Copy ranges
// without boxing every row or using each ID as a function argument.
export function collectSourceIndices(lists: readonly Uint32Array[]): Uint32Array {
  // Empty bins between others say nothing about the order.
  const parts = lists.filter(({ length }) => length > 0);
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const isAscending = parts.every((part, index) => ascends(part, parts[index - 1]?.at(-1)));
  if (!isAscending && size >= MIN_MASK_ROWS) {
    let max = 0;
    for (const part of parts) for (let i = 0; i < part.length; i++) if (part[i]! > max) max = part[i]!;
    if (max < size * MAX_BITS_PER_ROW) {
      const mask = new Uint32Array((max >>> 5) + 1);
      for (const part of parts) for (let i = 0; i < part.length; i++) mask[part[i]! >>> 5]! |= 1 << (part[i]! & 31);
      const rows = rowMaskToIndices(mask);
      masks.set(rows, mask);
      return rows;
    }
  }

  const result = new Uint32Array(size);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  if (isAscending) return result;
  // Mixed bins or overlapping subplots need a sorted, duplicate-free union.
  result.sort();
  let unique = 1;
  for (let i = 1; i < result.length; i++) {
    if (result[unique - 1] !== result[i]) result[unique++] = result[i]!;
  }
  return unique === result.length ? result : result.slice(0, unique);
}

function ascends(rows: Uint32Array, previous = -1): boolean {
  let last = previous;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i]! <= last) return false;
    last = rows[i]!;
  }
  return true;
}
