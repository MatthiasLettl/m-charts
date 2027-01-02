import { getRowsCount, listRows, RowList, type Rows } from '../../client-data-view/core/rowList.js';
import { countBits } from '../../client-data-view/core/rowMask.js';
import { createSourceSelectionInSteps, type SourceSelection } from '../../client-data-view/core/sourceSelection.js';
import { hasOwnSource } from '../../plot-engine/core/rowNumbers.js';
import { ROWS_PER_STEP, runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import type { FastScatterPointColumns } from './types.js';

export interface SelectionBits {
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

export function* createSelectionBitsInSteps(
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

/** The bits of rows that are a mask already, with room for rows that arrive later. */
export function getKnownBits(
  rows: Rows, columns: Pick<FastScatterPointColumns, 'sourceIndex' | 'x'>, capacity = columns.x.length,
): SelectionBits | null {
  if (getRowsCount(rows) === 0) return { bitset: new Uint32Array(0), count: 0, pending: false };
  if (!(rows instanceof RowList) || rows.rowCount > columns.x.length || !hasOwnSource(columns)) return null;
  const { count, mask } = rows;
  const words = Math.ceil(capacity / 32);
  if (words <= mask.length) return { bitset: mask, count, pending: false };
  const bitset = new Uint32Array(words);
  bitset.set(mask);
  return { bitset, count, pending: false };
}

/** Stays the same object as long as the same rows are selected. */
export type SelectionKey = object | null;

/**
 * Finds the rows of a selection once for all who ask, also while they still wait
 * for it. The IDs must not change until `forget`.
 */
export class SelectedRows {
  private lookup: {
    ids: Rows; result?: SelectionBits; readonly rowCount: number;
    sourceIndex: Uint32Array | undefined;
    /** Holds on to its arrays, and goes once the result is there. */
    work?: RowWork<SelectionBits>;
  } | null = null;
  private key: { ids: Rows } | null = null;

  /** Without `isKept`, an application can fill the array of the source index again at any time. */
  constructor(private readonly isKept = false) {}

  forget(): void {
    this.lookup = null;
    this.key = null;
  }

  /** Names the same values in other arrays. */
  renameValues(find: <V>(values: V) => V): void {
    if (this.lookup !== null) {
      this.lookup.ids = find(this.lookup.ids);
      this.lookup.sourceIndex = find(this.lookup.sourceIndex);
    }
    if (this.key !== null) this.key.ids = find(this.key.ids);
  }

  /** Counts with the same key have the same selected rows. */
  getKey(ids: Rows | undefined): SelectionKey {
    if (ids === undefined || getRowsCount(ids) === 0) return null;
    if (this.key?.ids !== ids) this.key = { ids };
    return this.key;
  }

  *find(ids: Rows, columns: Pick<FastScatterPointColumns, 'sourceIndex' | 'x'>): RowWork<SelectionBits> {
    const sourceIndex = this.isKept && hasOwnSource(columns) ? undefined : columns.sourceIndex;
    const { x, x: { length: rowCount } } = columns;
    const known = sourceIndex === undefined ? getKnownBits(ids, { x }) : null;
    if (known !== null) return known;
    let { lookup } = this;
    if (lookup?.ids !== ids || lookup.sourceIndex !== sourceIndex || lookup.rowCount !== rowCount) {
      lookup = { ids, rowCount, sourceIndex, work: createSelectionBitsInSteps(listRows(ids), rowCount, sourceIndex) };
      this.lookup = lookup;
    }
    while (lookup.result === undefined) {
      const step = lookup.work!.next();
      if (step.done) {
        lookup.result = step.value;
        delete lookup.work;
      } else yield;
    }
    return lookup.result;
  }
}
