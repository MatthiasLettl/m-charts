import { hasThreads } from '../../plot-engine/core/rowKernelThreads.js';
import { rowMaskLength, type RowMask } from './rowMask.js';
import { runInSlices } from './slices.js';

/** What a shape does with the rows of one cell. The exact test decides rows in edge cells. */
export const CELL_OUTSIDE = 0;
export const CELL_INSIDE = 1;
export const CELL_EDGE = 2;

export interface CellLayout {
  readonly cellCount: number;
  /** Writes the cell of `count` rows from `start` on, or `cellCount` for rows that no shape has. */
  readCells(start: number, count: number, out: Uint16Array): void;
}

export interface CellShape {
  /** The class of every cell. */
  readonly cells: Uint8Array;
  /** Where this is `CELL_OUTSIDE`, all rows of a cell are as in the last shape. */
  readonly changes?: Uint8Array;
  /** Sets or clears the bits of the rows from `start` to `end` in a list. */
  testRows(rows: Uint32Array, start: number, end: number, mask: RowMask): void;
}

/** Tests rows one by one. */
export function createRowsTest(matches: (row: number) => boolean): CellShape['testRows'] {
  return (rows, start, end, mask) => {
    for (let index = start; index < end; index += 1) {
      const row = rows[index]!;
      mask[row >>> 5] = mask[row >>> 5]! & ~(1 << (row & 31)) | Number(matches(row)) << (row & 31);
    }
  };
}

const PLACE_ROWS = 1024;

/**
 * Tests rows by their place. Reads the places of many rows first, so that the
 * slow reads from all over the columns overlap.
 */
export function createPlaceTest(
  x: ArrayLike<number>, y: ArrayLike<number>, matches: (x: number, y: number) => boolean,
): CellShape['testRows'] {
  const xValues = new Float64Array(PLACE_ROWS);
  const yValues = new Float64Array(PLACE_ROWS);
  return (rows, start, end, mask) => {
    for (let from = start; from < end; from += PLACE_ROWS) {
      const count = Math.min(PLACE_ROWS, end - from);
      for (let index = 0; index < count; index += 1) {
        const row = rows[from + index]!;
        xValues[index] = x[row]!;
        yValues[index] = y[row]!;
      }
      for (let index = 0; index < count; index += 1) {
        const row = rows[from + index]!;
        mask[row >>> 5] = mask[row >>> 5]! & ~(1 << (row & 31)) | Number(matches(xValues[index]!, yValues[index]!)) << (row & 31);
      }
    }
  };
}

export interface CellSearch {
  /** Finds the rows of a shape, or returns null while the rows are not grouped yet. */
  find(shape: CellShape): RowMask | null;
  isReady(): boolean;
  dispose(): void;
}

/** Below that a pass over all rows takes less than a millisecond. */
const MIN_ROWS = 1_000_000;
/** Above that the groups would need hundreds of megabytes, and seconds to build. */
const MAX_ROWS = 10_000_000;

/** Whether groups of rows find a shape faster than a pass over all rows does. All cores together are as fast without them. */
export function needsCellSearch(rowCount: number, columns: readonly ArrayLike<unknown>[]): boolean {
  return rowCount >= MIN_ROWS && rowCount <= MAX_ROWS && !hasThreads(columns);
}

/** Shorter than a frame, as the page follows a pointer meanwhile. */
const SLICE_MS = 4;

/**
 * Groups the rows by cell, four bytes each, while the page keeps working. A
 * shape that moves then only touches the rows of cells that it enters, leaves
 * or crosses, as Crossfilter does with sorted columns (https://github.com/crossfilter/crossfilter).
 */
export function createCellSearch(rowCount: number, layout: CellLayout): CellSearch {
  const { cellCount } = layout;
  let isDisposed = false;
  let groups: RowGroups | null = null;
  const mask = new Uint32Array(rowMaskLength(rowCount));
  /** What `mask` has at the moment. */
  const known = new Uint8Array(cellCount);
  groupRows(rowCount, layout, () => !isDisposed).then((result) => { groups = result; }, () => { /* A search over all rows still works. */ });
  return {
    isReady: () => groups !== null,
    dispose() {
      isDisposed = true;
      groups = null;
    },
    find({ cells, changes, testRows }) {
      if (groups === null) return null;
      const { rows, starts } = groups;
      for (let cell = 0; cell < cellCount; cell += 1) {
        if (changes !== undefined && changes[cell] === CELL_OUTSIDE) continue;
        const next = cells[cell]!;
        if (next === known[cell] && next !== CELL_EDGE) continue;
        known[cell] = next;
        const start = starts[cell]!;
        const end = starts[cell + 1]!;
        if (next === CELL_INSIDE) for (let index = start; index < end; index += 1) mask[rows[index]! >>> 5]! |= 1 << (rows[index]! & 31);
        else if (next === CELL_OUTSIDE) for (let index = start; index < end; index += 1) mask[rows[index]! >>> 5]! &= ~(1 << (rows[index]! & 31));
        else testRows(rows, start, end, mask);
      }
      return mask.slice();
    },
  };
}

interface RowGroups {
  /** Rows of the first cell, then of the second one, and so on. */
  readonly rows: Uint32Array;
  readonly starts: Uint32Array;
}

/** A counting sort. Needs two more bytes per row while it runs. */
async function groupRows(rowCount: number, { cellCount, readCells }: CellLayout, isCurrent: () => boolean): Promise<RowGroups | null> {
  const cells = new Uint16Array(rowCount);
  const starts = new Uint32Array(cellCount + 2);
  const isCounted = await runInSlices(0, rowCount, SLICE_MS, isCurrent, (from, to) => {
    const block = cells.subarray(from, to);
    readCells(from, to - from, block);
    countCells(block, starts);
  });
  if (!isCounted) return null;
  for (let cell = 0; cell <= cellCount; cell += 1) starts[cell + 1]! += starts[cell]!;
  const next = starts.slice();
  const rows = new Uint32Array(rowCount);
  return await runInSlices(0, rowCount, SLICE_MS, isCurrent, (from, to) => placeRows(cells, from, to, next, rows))
    ? { rows, starts } : null;
}

function countCells(cells: Uint16Array, starts: Uint32Array): void {
  for (let index = 0; index < cells.length; index += 1) starts[cells[index]! + 1]! += 1;
}

function placeRows(cells: Uint16Array, from: number, to: number, next: Uint32Array, rows: Uint32Array): void {
  for (let row = from; row < to; row += 1) rows[next[cells[row]!]!++] = row;
}
