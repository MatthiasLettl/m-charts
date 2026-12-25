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
    for (const id of ids) {
      const row = inverse ? inverse[id] : id;
      if (row === undefined || row >= capacity) continue;
      const word = row >>> 5;
      const bit = 1 << (row & 31);
      if ((bitset[word]! & bit) === 0) {
        bitset[word] |= bit;
        if (row < pointCount) count++;
        else pending = true;
      }
    }
  }
  return { bitset, count, pending };
}
