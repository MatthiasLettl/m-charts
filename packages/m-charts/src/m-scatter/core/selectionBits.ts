import { countBits } from '../../client-data-view/core/rowMask.js';
import { createSourceSelectionInSteps, type SourceSelection } from '../../client-data-view/core/sourceSelection.js';
import { ROWS_PER_STEP, runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import type { FastScatterPointColumns } from './types.js';

interface SelectionBits {
  readonly bitset: Uint32Array;
  readonly count: number;
  readonly pending: boolean;
}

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
): SelectionBits {
  return runNow(createSelectionBitsInSteps(ids, pointCount, sourceIndex, inverse, capacity));
}

function* createSelectionBitsInSteps(
  ids: Uint32Array, pointCount: number, sourceIndex?: Uint32Array, inverse?: Uint32Array, capacity = pointCount,
): RowWork<SelectionBits> {
  const bitset = new Uint32Array(Math.ceil(capacity / 32));
  let count = 0;
  let pending = false;
  if (sourceIndex && !inverse) {
    // Widely spaced external IDs would require an unbounded inverse table.
    // Scan the displayed rows directly and write one bit per matched row.
    const selected = yield* createSourceSelectionInSteps(ids, pointCount);
    for (let start = 0; start < pointCount; start += ROWS_PER_STEP) {
      count += markRows(bitset, sourceIndex, selected, start, Math.min(pointCount, start + ROWS_PER_STEP));
      yield;
    }
  } else {
    for (let index = 0; index < ids.length; index++) {
      if (index % ROWS_PER_STEP === 0) yield;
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

function markRows(
  bitset: Uint32Array, sourceIndex: Uint32Array, selected: SourceSelection, start: number, end: number,
): number {
  let count = 0;
  for (let row = start; row < end; row += 1) {
    if (!selected.has(sourceIndex[row]!)) continue;
    bitset[row >>> 5]! |= 1 << (row & 31);
    count += 1;
  }
  return count;
}

/** Finds the rows of a selection once for all subplots and views, as long as its arrays do not change. */
export class SelectedRows {
  private known: {
    readonly bits: Uint32Array; readonly ids: Uint32Array; readonly rowCount: number; readonly sourceIndex: Uint32Array | undefined;
  } | null = null;

  *find(ids: Uint32Array, { sourceIndex, x }: Pick<FastScatterPointColumns, 'sourceIndex' | 'x'>): RowWork<Uint32Array> {
    const { known } = this;
    if (known?.ids === ids && known.sourceIndex === sourceIndex && known.rowCount === x.length) return known.bits;
    const { bitset: bits } = yield* createSelectionBitsInSteps(ids, x.length, sourceIndex);
    this.known = { bits, ids, rowCount: x.length, sourceIndex };
    return bits;
  }
}
