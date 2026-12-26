import { getRowsCount, type Rows } from '../../client-data-view/core/rowList.js';
import { BLOCK_ROWS, createRowBlock, isAscending, type RowBlock } from './rowBlocks.js';
import type { SelectedRows } from './selectionBits.js';
import { getVisibleRows } from './visibleRows.js';
import { isScatterXSorted } from './xOrder.js';
import type {
  FastScatterHeatmapSubplotAggregation, FastScatterPointColumns, FastScatterRange,
} from './types.js';

export type HeatmapColumns = Pick<FastScatterPointColumns, 'activeMask' | 'sourceIndex' | 'x' | 'xOrder' | 'y'>;

export interface HeatmapGrid {
  readonly xBinCount: number;
  readonly xRange: FastScatterRange;
  readonly yBinCount: number;
  readonly yRange: FastScatterRange;
}

/** Rows per cell that are known without another pass, which is what a tooltip shows. */
const FIRST_ROWS = 5;
const ROW_YIELD_WORDS = BLOCK_ROWS / 32;

/** The rows behind a heat map, to look up what only some charts ever need. */
interface HeatmapRows {
  readonly block: RowBlock;
  readonly end: number;
  readonly firstRows: Uint32Array;
  readonly grid: HeatmapGrid;
  isAscending?: boolean;
  readonly lastRows: Uint32Array;
  readonly sourceIndex?: Uint32Array;
  readonly start: number;
}

const rowsByAggregation = new WeakMap<FastScatterHeatmapSubplotAggregation, HeatmapRows>();

/** What a heat map has counted, for a pass that only adds the rows after them. */
export interface CountedHeatmapRows extends Pick<HeatmapRows, 'end' | 'firstRows' | 'grid' | 'lastRows' | 'start'> {
  readonly counts: Uint32Array;
}

type HeatmapCounts = Pick<
  FastScatterHeatmapSubplotAggregation, 'counts' | 'hovered' | 'populatedCellCount' | 'selectedCounts'
>;

/**
 * Counts the rows of every cell in one pass over the columns, in the order in
 * which they lie in memory. Pauses are possible between any two blocks of rows.
 * With `previous` the rows until its end are the same as before.
 */
export function* countHeatmapRows(
  columns: HeatmapColumns, yValues: ArrayLike<number> | undefined, grid: HeatmapGrid,
  selected: Rows | undefined, selectedRows: SelectedRows, hoverRows: readonly number[], previous?: CountedHeatmapRows,
): Generator<void, HeatmapCounts & {
  attach(aggregation: FastScatterHeatmapSubplotAggregation): void;
  readonly counted?: CountedHeatmapRows;
}> {
  const cellCount = grid.xBinCount * grid.yBinCount;
  const hovered = new Uint8Array(cellCount);
  const selectedCounts = new Uint32Array(cellCount);
  if (yValues === undefined) {
    return { attach: () => undefined, counts: new Uint32Array(cellCount), hovered, populatedCellCount: 0, selectedCounts };
  }
  const { sourceIndex, x, xOrder } = columns;
  // An order from the app tells nothing about the rows themselves.
  const range = getVisibleRows(x, grid.xRange, xOrder === undefined && isScatterXSorted(x));
  const known = previous !== undefined && previous.start === range.start && previous.end <= range.end && isSameGrid(previous.grid, grid)
    ? previous : null;
  const counts = known?.counts.slice() ?? new Uint32Array(cellCount);
  const rows: HeatmapRows = {
    ...range,
    block: createRowBlock(columns, yValues),
    firstRows: known?.firstRows.slice() ?? new Uint32Array(cellCount * FIRST_ROWS),
    grid,
    lastRows: known?.lastRows.slice() ?? new Uint32Array(cellCount),
    sourceIndex,
  };
  for (let start = known?.end ?? rows.start; start < rows.end; start += BLOCK_ROWS) {
    const end = Math.min(rows.end, start + BLOCK_ROWS);
    rows.block.read(start, end);
    countBlock(rows, counts, start, end);
    yield;
  }
  if (selected !== undefined && getRowsCount(selected) > 0) {
    const { bitset: bits } = yield* selectedRows.find(selected, columns);
    for (let word = rows.start >>> 5; word < bits.length; word += ROW_YIELD_WORDS) {
      yield;
      countMarkedRows(columns, yValues, grid, bits.subarray(word, word + ROW_YIELD_WORDS), word * 32, selectedCounts);
    }
  }
  for (const row of hoverRows) {
    const cell = getCell(grid, x[row]!, yValues[row]!);
    if (cell >= 0) hovered[cell] = 1;
  }
  let populatedCellCount = 0;
  for (let cell = 0; cell < cellCount; cell += 1) if (counts[cell]! > 0) populatedCellCount += 1;
  return {
    attach: (aggregation) => { rowsByAggregation.set(aggregation, rows); },
    // An app can transfer the other ones to a worker.
    counted: { ...rows, counts: counts.slice() }, counts, hovered, populatedCellCount, selectedCounts,
  };
}

function isSameGrid(left: HeatmapGrid, right: HeatmapGrid): boolean {
  return left.xBinCount === right.xBinCount && left.yBinCount === right.yBinCount &&
    left.xRange.min === right.xRange.min && left.xRange.max === right.xRange.max &&
    left.yRange.min === right.yRange.min && left.yRange.max === right.yRange.max;
}

/** Keep the rule for edges in step with getBinIndex: the last cell includes the upper edge of the range. */
function countBlock({ block, firstRows, grid, lastRows }: HeatmapRows, counts: Uint32Array, start: number, end: number): void {
  const { x, y } = block;
  const { xBinCount, xRange: { max: xMax, min: xMin }, yBinCount, yRange: { max: yMax, min: yMin } } = grid;
  const xSpan = xMax - xMin;
  const ySpan = yMax - yMin;
  const length = end - start;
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

/** The cell of a value pair, or -1 outside the heat map. */
function getCell(
  { xBinCount, xRange, yBinCount, yRange }: HeatmapGrid, x: number, y: number,
): number {
  if (!(x >= xRange.min && x <= xRange.max && y >= yRange.min && y <= yRange.max)) return -1;
  const column = Math.min(xBinCount - 1, (((x - xRange.min) / (xRange.max - xRange.min)) * xBinCount) | 0);
  const line = Math.min(yBinCount - 1, (((y - yRange.min) / (yRange.max - yRange.min)) * yBinCount) | 0);
  return line * xBinCount + column;
}

function getActiveCell(columns: HeatmapColumns, yValues: ArrayLike<number>, grid: HeatmapGrid, row: number): number {
  const { activeMask } = columns;
  if (activeMask !== undefined && ((activeMask[row >>> 5] ?? 0) & (1 << (row & 31))) === 0) return -1;
  return getCell(grid, columns.x[row]!, yValues[row]!);
}

function countMarkedRows(
  columns: HeatmapColumns, yValues: ArrayLike<number>, grid: HeatmapGrid,
  words: Uint32Array, firstRow: number, counts: Uint32Array,
): void {
  for (let index = 0; index < words.length; index += 1) {
    for (let word = words[index]!; word !== 0; word &= word - 1) {
      const cell = getActiveCell(columns, yValues, grid, firstRow + index * 32 + 31 - Math.clz32(word & -word));
      if (cell >= 0) counts[cell]! += 1;
    }
  }
}

/** All rows of the heat map by cell, those of one cell in ascending order. */
export function listHeatmapRows(
  aggregation: FastScatterHeatmapSubplotAggregation, membershipOffsets: Uint32Array,
): Uint32Array {
  const rows = rowsByAggregation.get(aggregation);
  const { counts } = aggregation;
  const last = counts.length - 1;
  const list = new Uint32Array(last < 0 ? 0 : membershipOffsets[last]! + counts[last]!);
  if (rows === undefined) return list;
  const next = membershipOffsets.slice();
  visitRows(rows, (cell, row) => {
    const at = next[cell]!;
    // The columns can have changed since the rows were counted.
    if (at < membershipOffsets[cell]! + counts[cell]!) list[at] = row;
    next[cell] = at + 1;
  });
  const { sourceIndex } = rows;
  if (sourceIndex === undefined) return list;
  for (let index = 0; index < list.length; index += 1) list[index] = sourceIndex[list[index]!]!;
  if (!hasAscendingSource(rows)) {
    for (let cell = 0; cell <= last; cell += 1) {
      const count = counts[cell]!;
      if (count > 1) list.subarray(membershipOffsets[cell]!, membershipOffsets[cell]! + count).sort();
    }
  }
  return list;
}

/** Source indices of all rows in the marked cells. */
export function collectHeatmapRows(
  aggregation: FastScatterHeatmapSubplotAggregation, isMarked: Uint8Array,
): Uint32Array {
  const { counts } = aggregation;
  let count = 0;
  for (let cell = 0; cell < isMarked.length; cell += 1) if (isMarked[cell] === 1) count += counts[cell] ?? 0;
  const list = new Uint32Array(count);
  let length = 0;
  const rows = rowsByAggregation.get(aggregation);
  if (rows === undefined) {
    const { membershipOffsets, sourceIndices } = aggregation;
    for (let cell = 0; cell < isMarked.length; cell += 1) {
      const offset = membershipOffsets[cell] ?? 0;
      for (let index = 0; isMarked[cell] === 1 && index < counts[cell]!; index += 1) {
        list[length++] = sourceIndices[offset + index]!;
      }
    }
    return list;
  }
  const { sourceIndex } = rows;
  visitRows(rows, (cell, row) => {
    if (isMarked[cell] === 1 && length < count) list[length++] = sourceIndex === undefined ? row : sourceIndex[row]!;
  });
  return length < count ? list.slice(0, length) : list;
}

function visitRows({ block, end, grid, start }: HeatmapRows, visit: (cell: number, row: number) => void): void {
  for (let first = start; first < end; first += BLOCK_ROWS) {
    const next = Math.min(end, first + BLOCK_ROWS);
    block.read(first, next);
    for (let row = first; row < next; row += 1) {
      const cell = getCell(grid, block.x[row - first]!, block.y[row - first]!);
      if (cell >= 0) visit(cell, row);
    }
  }
}

/** The first and last source index of a cell without the list of all rows, or null if only the list tells. */
export function getHeatmapCellBounds(
  aggregation: FastScatterHeatmapSubplotAggregation, cell: number,
): { max: number; min: number } | null {
  const rows = rowsByAggregation.get(aggregation);
  if (rows === undefined || aggregation.counts[cell] === 0 || !hasAscendingSource(rows)) return null;
  const first = rows.firstRows[cell * FIRST_ROWS]!;
  const last = rows.lastRows[cell]!;
  return { max: rows.sourceIndex?.[last] ?? last, min: rows.sourceIndex?.[first] ?? first };
}

/** The lowest source indices of a cell. Only a long list takes a pass over the rows. */
export function getFirstHeatmapSourceIndices(
  aggregation: FastScatterHeatmapSubplotAggregation, cell: number, limit: number,
): Uint32Array {
  const count = Math.min(limit, aggregation.counts[cell] ?? 0);
  const rows = rowsByAggregation.get(aggregation);
  if (rows === undefined || count > FIRST_ROWS || !hasAscendingSource(rows)) {
    const offset = aggregation.membershipOffsets[cell] ?? 0;
    return aggregation.sourceIndices.subarray(offset, offset + count);
  }
  const first = rows.firstRows.subarray(cell * FIRST_ROWS, cell * FIRST_ROWS + count);
  const { sourceIndex } = rows;
  return sourceIndex === undefined ? first : first.map((row) => sourceIndex[row]!);
}

function hasAscendingSource(rows: HeatmapRows): boolean {
  rows.isAscending ??= isAscending(rows.sourceIndex);
  return rows.isAscending;
}
