import { isNumberArray } from '../../client-data-view/core/columnScan.js';
import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { findStart, getNext, roundUp } from '../../plot-engine/core/numberSteps.js';
import {
  addPlaceCounts, createPlaceCounter, createPlaceCounts, createRowRunner, MIN_KERNEL_ROWS, PLACE_ROWS,
  type KernelNumbers, type PlaceCounting, type PlaceCounts, type RowKernel,
} from '../../plot-engine/core/rowKernels.js';
import { hasThreads } from '../../plot-engine/core/rowKernelThreads.js';
import { QuickSteps, type RowWork } from '../../plot-engine/core/rowWork.js';
import { BLOCK_ROWS, createRowBlock } from './rowBlocks.js';
import type { FastScatterPointColumns, FastScatterRange } from './types.js';

export interface HeatmapGrid {
  readonly xBinCount: number;
  readonly xRange: FastScatterRange;
  readonly yBinCount: number;
  readonly yRange: FastScatterRange;
}

/** The rows of a heat map. Those that `activeMask` hides are in no cell. */
export interface HeatmapSource {
  readonly columns: Pick<FastScatterPointColumns, 'activeMask' | 'x'>;
  readonly grid: HeatmapGrid;
  readonly yValues: ArrayLike<number>;
}

/** Rows per cell that are known without another pass, which is what a tooltip shows. */
export const FIRST_ROWS = PLACE_ROWS;
/** Rows between two pauses, which take some milliseconds. */
const KERNEL_STEP_ROWS = 2 ** 20;
/** With all cores, a step takes as long with more rows. */
const THREAD_STEP_ROWS = 2 ** 23;
/** With more cells, adding up the steps takes longer than a loop. */
const MAX_KERNEL_CELLS = 2 ** 16;

/**
 * The first number of each bin, and the first one after the last bin. Rounding
 * decides where they are, so they are searched for. Null when there are not
 * enough numbers for the bins. The last bin includes the upper edge of the range.
 */
export function findBinStarts({ max, min }: FastScatterRange, binCount: number): Float64Array | null {
  const span = max - min;
  if (!(span > 0 && span < Infinity)) return null;
  const starts = Float64Array.from({ length: binCount + 1 }, (_, bin) => {
    if (bin === 0) return min;
    if (bin === binCount) return getNext(max);
    return findStart(min + span * (bin / binCount), Math.max(Math.abs(min), Math.abs(max)), (value) => (value - min) / span * binCount < bin);
  });
  return isRising(starts) ? starts : null;
}

const isRising = (values: Float64Array): boolean => values.every((value, index) => index === 0 || value > values[index - 1]!);

/** The cell of a value pair, or -1 outside the heat map. Keep the rule for edges in step with getBinIndex. */
export function getCell({ xBinCount, xRange, yBinCount, yRange }: HeatmapGrid, x: number, y: number): number {
  if (!(x >= xRange.min && x <= xRange.max && y >= yRange.min && y <= yRange.max)) return -1;
  const column = Math.min(xBinCount - 1, (((x - xRange.min) / (xRange.max - xRange.min)) * xBinCount) | 0);
  const line = Math.min(yBinCount - 1, (((y - yRange.min) / (yRange.max - yRange.min)) * yBinCount) | 0);
  return line * xBinCount + column;
}

/** Adds one row to its cell. Rows can come in any order. */
export function addHeatmapRow(cells: PlaceCounts, cell: number, row: number): void {
  addPlaceCounts({
    counts: cells.counts.subarray(cell, cell + 1), firstRows: cells.firstRows.subarray(cell * FIRST_ROWS, (cell + 1) * FIRST_ROWS),
    lastRows: cells.lastRows.subarray(cell, cell + 1),
  }, { counts: Uint32Array.of(1), firstRows: Uint32Array.of(row), lastRows: Uint32Array.of(row) });
}

interface CellKernel {
  /** The number of the first cell. The kernel counts bins from one. */
  readonly firstPlace: number;
  readonly places: PlaceCounting['places'];
  /** The rows that are in a cell. */
  readonly rows: readonly RowKernel[];
  readonly xStarts: Float64Array;
  readonly yStarts: Float64Array;
}

function createCellKernel({ columns: { activeMask, x }, grid, yValues: y }: HeatmapSource): CellKernel | null {
  const { xBinCount, xRange, yBinCount, yRange } = grid;
  if (x.length < MIN_KERNEL_ROWS || !isNumberArray(x) || !isNumberArray(y) || xBinCount * yBinCount > MAX_KERNEL_CELLS) return null;
  const roundStarts = (values: KernelNumbers, starts: Float64Array | null) => starts?.map((start) => roundUp(values, start)) ?? null;
  const [xStarts, yStarts] = [roundStarts(x, findBinStarts(xRange, xBinCount)), roundStarts(y, findBinStarts(yRange, yBinCount))];
  if (xStarts === null || yStarts === null || !isRising(xStarts) || !isRising(yStarts)) return null;
  const rows = { op: 'all' } as const;
  return {
    firstPlace: xBinCount + 1,
    places: {
      base: 0, count: (yBinCount + 1) * xBinCount + 1,
      paints: [
        { cells: { starts: yStarts, values: y }, factor: xBinCount, first: 0, op: 'cells', rows },
        { cells: { starts: xStarts, values: x }, first: 0, isAdded: true, op: 'cells', rows },
      ],
    },
    rows: [
      ...(activeMask === undefined ? [] : [toMaskKernel(activeMask, x.length)]),
      { max: xRange.max, min: xRange.min, op: 'range', values: x }, { max: yRange.max, min: yRange.min, op: 'range', values: y },
    ],
    xStarts, yStarts,
  };
}

/** Rows past a short mask are hidden. */
export function toMaskKernel(mask: RowMask, rowCount: number): RowKernel {
  const length = Math.ceil(rowCount / 32);
  if (mask.length >= length) return { mask, op: 'mask' };
  const whole = new Uint32Array(length);
  whole.set(mask);
  return { mask: whole, op: 'mask' };
}

/** Counts the rows from `start` to `end`. Pauses are possible between any two blocks of rows. */
function* countWithKernel(
  source: HeatmapSource, cells: PlaceCounts, start: number, end: number, only?: RowMask,
): RowWork<boolean> {
  const { columns: { x }, grid, yValues } = source;
  const kernel = createCellKernel(source);
  if (kernel === null) return false;
  const { firstPlace, places, rows } = kernel;
  // Few rows of a selection leave most blocks empty.
  const args = only === undefined ? rows : [toMaskKernel(only, x.length), ...rows];
  const counter = createPlaceCounter({ places, rows: { args, op: 'and' } });
  if (counter === null) return false;
  const sums = createPlaceCounts(places.count);
  const steps = hasThreads([x, yValues]) ? new QuickSteps(THREAD_STEP_ROWS, THREAD_STEP_ROWS) : new QuickSteps(KERNEL_STEP_ROWS);
  for (let row = start; row < end;) {
    const next = Math.min(end, row + steps.rows);
    steps.run(() => { counter.add(sums, row, next); });
    row = next;
    yield;
  }
  const cellCount = grid.xBinCount * grid.yBinCount;
  addPlaceCounts(cells, {
    counts: sums.counts.subarray(firstPlace, firstPlace + cellCount),
    firstRows: sums.firstRows.subarray(firstPlace * FIRST_ROWS, (firstPlace + cellCount) * FIRST_ROWS),
    lastRows: sums.lastRows.subarray(firstPlace, firstPlace + cellCount),
  });
  return true;
}

/** Adds the rows from `start` to `end` to their cells, which have none of them yet. */
export function* countCells(source: HeatmapSource, cells: PlaceCounts, start: number, end: number): RowWork<void> {
  const block = createRowBlock(source.columns, source.yValues);
  // Kernels start with a whole word of a mask.
  const first = Math.min(end, Math.ceil(start / 32) * 32);
  if (first > start) countBlock(source.grid, block, cells, start, first);
  if (yield* countWithKernel(source, cells, first, end)) return;
  for (let row = first; row < end; row += BLOCK_ROWS) {
    countBlock(source.grid, block, cells, row, Math.min(end, row + BLOCK_ROWS));
    yield;
  }
}

function countBlock(
  { xBinCount, xRange: { max: xMax, min: xMin }, yBinCount, yRange: { max: yMax, min: yMin } }: HeatmapGrid,
  block: ReturnType<typeof createRowBlock>, { counts, firstRows, lastRows }: PlaceCounts, start: number, end: number,
): void {
  const { x, y } = block;
  const xSpan = xMax - xMin;
  const ySpan = yMax - yMin;
  const length = end - start;
  block.read(start, end);
  for (let index = 0; index < length; index += 1) {
    const xValue = x[index]!;
    const yValue = y[index]!;
    if (!(xValue >= xMin && xValue <= xMax && yValue >= yMin && yValue <= yMax)) continue;
    let column = (((xValue - xMin) / xSpan) * xBinCount) | 0;
    let line = (((yValue - yMin) / ySpan) * yBinCount) | 0;
    if (column >= xBinCount) column = xBinCount - 1;
    if (line >= yBinCount) line = yBinCount - 1;
    const cell = line * xBinCount + column;
    const count = counts[cell]!;
    counts[cell] = count + 1;
    if (count < FIRST_ROWS) firstRows[cell * FIRST_ROWS + count] = start + index;
    lastRows[cell] = start + index;
  }
}

/** Counts the rows from `start` to `end` that have a bit in `rows`. */
export function* countMarkedCells(source: HeatmapSource, rows: RowMask, start: number, end: number): RowWork<Uint32Array> {
  const { columns: { activeMask, x }, grid, yValues } = source;
  const cellCount = grid.xBinCount * grid.yBinCount;
  const cells = createPlaceCounts(cellCount);
  const { counts } = cells;
  // Kernels start with a whole word of a mask.
  const firstWord = Math.ceil(start / 32);
  for (let row = start; row < Math.min(end, firstWord * 32); row += 1) {
    if (((rows[row >>> 5] ?? 0) & (activeMask === undefined ? -1 : activeMask[row >>> 5] ?? 0) & (1 << (row & 31))) === 0) continue;
    const cell = getCell(grid, x[row]!, yValues[row]!);
    if (cell >= 0) counts[cell]! += 1;
  }
  if (yield* countWithKernel(source, cells, firstWord * 32, end, rows)) return counts;
  const endWord = Math.min(rows.length, Math.ceil(end / 32));
  for (let first = firstWord; first < endWord; first += BLOCK_ROWS / 32) {
    yield;
    for (let index = first; index < Math.min(endWord, first + BLOCK_ROWS / 32); index += 1) {
      for (let word = rows[index]! & (activeMask === undefined ? -1 : activeMask[index] ?? 0); word !== 0; word &= word - 1) {
        const row = index * 32 + 31 - Math.clz32(word & -word);
        // Bits can also belong to later rows.
        const cell = row < end ? getCell(grid, x[row]!, yValues[row]!) : -1;
        if (cell >= 0) counts[cell]! += 1;
      }
    }
  }
  return counts;
}

/** The rows in the marked cells. */
export function findRowsInCells(source: HeatmapSource, isMarked: Uint8Array): RowMask {
  const { rows, run } = createCellSearch(source, isMarked);
  run(0, source.columns.x.length);
  return rows;
}

/** Looks for the rows in the marked cells. Parts start with a multiple of 32. */
export function createCellSearch(source: HeatmapSource, isMarked: Uint8Array): { readonly rows: RowMask; run(start: number, end: number): void } {
  const { columns, grid: { xBinCount, yBinCount }, grid, yValues } = source;
  const mask = new Uint32Array(Math.ceil(columns.x.length / 32));
  let [left, right, bottom, top, markedCount] = [xBinCount, -1, yBinCount, -1, 0];
  isMarked.forEach((marked, cell) => {
    if (marked === 0) return;
    const column = cell % xBinCount;
    const line = Math.floor(cell / xBinCount);
    [left, right, bottom, top] = [Math.min(left, column), Math.max(right, column), Math.min(bottom, line), Math.max(top, line)];
    markedCount += 1;
  });
  if (markedCount === 0) return { rows: mask, run: () => undefined };
  const kernel = createCellKernel(source);
  if (kernel !== null) {
    const { firstPlace, places, rows, xStarts, yStarts } = kernel;
    const getRange = (values: ArrayLike<number>, starts: Float64Array, from: number, to: number): RowKernel =>
      ({ max: -getNext(-starts[to + 1]!), min: starts[from]!, op: 'range', values: values as KernelNumbers });
    const inside: RowKernel = {
      args: [...rows, getRange(columns.x, xStarts, left, right), getRange(yValues, yStarts, bottom, top)], op: 'and',
    };
    const marks = new Uint32Array(Math.ceil(places.count / 32));
    isMarked.forEach((marked, cell) => { marks[firstPlace + cell >>> 5]! |= marked << (firstPlace + cell & 31); });
    // The cells of a box are all rows between its edges.
    const isBox = markedCount === (right - left + 1) * (top - bottom + 1);
    const runner = createRowRunner(isBox ? inside : { arg: inside, marks, op: 'places', places });
    if (runner !== null) return { rows: mask, run: (start, end) => { runner.run(start, end, mask); } };
  }
  const block = createRowBlock(columns, yValues);
  return {
    rows: mask,
    run(start, end) {
      for (let row = start; row < end; row += BLOCK_ROWS) {
        const count = Math.min(end - row, BLOCK_ROWS);
        block.read(row, row + count);
        for (let index = 0; index < count; index += 1) {
          const cell = getCell(grid, block.x[index]!, block.y[index]!);
          if (cell >= 0 && isMarked[cell] === 1) mask[row + index >>> 5]! |= 1 << (row + index & 31);
        }
      }
    },
  };
}
