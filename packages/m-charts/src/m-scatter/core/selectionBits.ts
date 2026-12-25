import { countBits } from '../../client-data-view/core/rowMask.js';
import { createSourceSelection } from './sourceSelection.js';

/**
 * One bit per row for the selected IDs. `capacity` leaves room for rows that
 * arrive later, and `pending` tells whether some of them are selected already.
 */
export function createSelectionBits(
  ids: Uint32Array,
  pointCount: number,
  sourceIndex?: Uint32Array,
  inverse?: Uint32Array,
  capacity = pointCount,
): { bitset: Uint32Array; count: number; pending: boolean } {
  const bitset = new Uint32Array(Math.ceil(capacity / 32));
  let count = 0;
  let pending = false;
  if (sourceIndex && !inverse) {
    // Widely spaced external IDs would require an unbounded inverse table.
    // Scan the displayed rows directly and write one bit per matched row.
    const selected = createSourceSelection(ids, pointCount);
    for (let row = 0; row < pointCount; row++) {
      if (selected.has(sourceIndex[row]!)) {
        bitset[row >>> 5] |= 1 << (row & 31);
        count++;
      }
    }
  } else {
    for (let index = 0; index < ids.length; index++) {
      const id = ids[index]!;
      const row = inverse ? inverse[id] : id;
      if (row === undefined || row >= capacity) continue;
      bitset[row >>> 5]! |= 1 << (row & 31);
      if (row >= pointCount) pending = true;
    }
    // An ID can be there twice, so the bits tell the number of rows.
    const words = pointCount >>> 5;
    for (let word = 0; word < words; word++) count += countBits(bitset[word]!);
    if (pointCount & 31) count += countBits(bitset[words]! & ((1 << (pointCount & 31)) - 1));
  }
  return { bitset, count, pending };
}
