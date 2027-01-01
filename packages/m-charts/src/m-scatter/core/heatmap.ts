import { getRowsCount, type Rows } from '../../client-data-view/core/rowList.js';
import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { runInSlices } from '../../client-data-view/core/slices.js';
import { addPlaceCounts, createPlaceCounts, type PlaceCounts } from '../../plot-engine/core/rowKernels.js';
import { waitFor, type RowWork } from '../../plot-engine/core/rowWork.js';
import {
  addHeatmapRow, countCells, countMarkedCells, createCellSearch, FIRST_ROWS, getCell, type HeatmapGrid, type HeatmapSource,
} from './heatmapCells.js';
import { BLOCK_ROWS, createRowBlock, isAscending } from './rowBlocks.js';
import type { SelectedRows, SelectionKey } from './selectionBits.js';
import { getVisibleRows } from './visibleRows.js';
import { isScatterXSorted } from './xOrder.js';
import type { FastScatterHeatmapSubplotAggregation, FastScatterPointColumns } from './types.js';

export type HeatmapColumns = Pick<FastScatterPointColumns, 'activeMask' | 'sourceIndex' | 'x' | 'xOrder' | 'y'>;

/** The rows behind a heat map, to look up what only some charts ever need. */
interface HeatmapRows extends HeatmapSource, PlaceCounts {
  readonly end: number;
  isAscending?: boolean;
  readonly sourceIndex?: Uint32Array;
  readonly start: number;
}

const rowsByAggregation = new WeakMap<FastScatterHeatmapSubplotAggregation, HeatmapRows>();

/** Has a heat map look up its rows in other arrays with the same values. `find` leaves what it does not know as it is. */
export function replaceHeatmapArrays(aggregation: FastScatterHeatmapSubplotAggregation, find: <V>(values: V) => V): void {
  const rows = rowsByAggregation.get(aggregation);
  if (rows === undefined) return;
  rowsByAggregation.set(aggregation, { ...rows, columns: find(rows.columns), sourceIndex: find(rows.sourceIndex), yValues: find(rows.yValues) });
}

/** What a heat map has counted, for a pass that only adds the rows after them. */
export type CountedHeatmapRows = Pick<HeatmapRows, 'counts' | 'end' | 'firstRows' | 'grid' | 'lastRows' | 'start'> & {
  readonly selected?: { readonly counts: Uint32Array; readonly key: SelectionKey };
};

/** With fewer rows, the processor is done before the GPU has answered. */
const MIN_COUNTER_ROWS = 2 ** 20;
const SLICE_MS = 8;

/** The counts of a GPU, where rounding leaves some rows open. */
export interface FoundHeatmapRows extends PlaceCounts {
  /** Rows too close to the edge of a cell. They are in no count yet. */
  readonly closeRows: Uint32Array;
  /** Unset when the GPU does not have the selection. */
  readonly selectedCounts?: Uint32Array | undefined;
}

/** Counts somewhere else. Null when that is not possible for these rows. */
export type HeatmapCounter = (
  yKey: string, rows: Pick<HeatmapRows, 'columns' | 'end' | 'grid' | 'start' | 'yValues'>,
) => Promise<FoundHeatmapRows | null> | null;

type HeatmapCounts = Pick<
  FastScatterHeatmapSubplotAggregation, 'counts' | 'hovered' | 'populatedCellCount' | 'selectedCounts'
>;

/**
 * Counts the rows of every cell, with pauses. With `previous` the rows until its
 * end are the same as before.
 */
export function* countHeatmapRows(
  columns: HeatmapColumns, yValues: ArrayLike<number> | undefined, grid: HeatmapGrid,
  selected: Rows | undefined, selectedRows: SelectedRows, hoverRows: readonly number[], previous?: CountedHeatmapRows,
  counter?: (rows: Parameters<HeatmapCounter>[1]) => ReturnType<HeatmapCounter>,
): RowWork<HeatmapCounts & {
  attach(aggregation: FastScatterHeatmapSubplotAggregation): void;
  readonly counted?: CountedHeatmapRows;
}> {
  const cellCount = grid.xBinCount * grid.yBinCount;
  const hovered = new Uint8Array(cellCount);
  if (yValues === undefined) {
    return { attach: () => undefined, counts: new Uint32Array(cellCount), hovered, populatedCellCount: 0, selectedCounts: new Uint32Array(cellCount) };
  }
  const { sourceIndex, x, xOrder } = columns;
  const key = selectedRows.getKey(selected);
  // An order from the app tells nothing about the rows themselves.
  const { end, start } = getVisibleRows(x, grid.xRange, xOrder === undefined && isScatterXSorted(x));
  const known = previous !== undefined && previous.start === start && previous.end <= end && isSameGrid(previous.grid, grid) ? previous : null;
  const from = known?.end ?? start;
  const hasSelection = getRowsCount(selected) > 0;
  const knownSelected = known?.selected?.key === key ? known.selected : undefined;
  /** Rows before it are in all counts already. */
  const first = hasSelection && knownSelected === undefined ? start : from;
  let cells: PlaceCounts = known === null ? createPlaceCounts(cellCount)
    : { counts: known.counts.slice(), firstRows: known.firstRows.slice(), lastRows: known.lastRows.slice() };
  const source = { columns, end, grid, yValues };
  const selectedCounts = knownSelected?.counts.slice() ?? new Uint32Array(cellCount);
  const counted = yield* waitFor(end - first < MIN_COUNTER_ROWS ? null : counter?.({ ...source, start: first }) ?? null);
  const bits = hasSelection ? (yield* selectedRows.find(selected!, columns)).bitset : undefined;
  if (counted !== null) {
    if (first < from) cells = createPlaceCounts(cellCount);
    addPlaceCounts(cells, counted);
    const isSelectionCounted = bits !== undefined && counted.selectedCounts !== undefined;
    if (isSelectionCounted) addCounts(selectedCounts, counted.selectedCounts!);
    for (const row of counted.closeRows) {
      const cell = getCell(grid, x[row]!, yValues[row]!);
      if (cell < 0) continue;
      addHeatmapRow(cells, cell, row);
      if (isSelectionCounted) selectedCounts[cell]! += (bits[row >>> 5] ?? 0) >>> (row & 31) & 1;
    }
  } else yield* countCells(source, cells, from, end);
  if (bits !== undefined && counted?.selectedCounts === undefined) addCounts(selectedCounts, yield* countMarkedCells(source, bits, first, end));
  const rows: HeatmapRows = { ...cells, columns, end, grid, sourceIndex, start, yValues };
  const { counts } = cells;
  for (const row of hoverRows) {
    const cell = getCell(grid, x[row]!, yValues[row]!);
    if (cell >= 0) hovered[cell] = 1;
  }
  let populatedCellCount = 0;
  for (let cell = 0; cell < cellCount; cell += 1) if (counts[cell]! > 0) populatedCellCount += 1;
  return {
    attach: (aggregation) => { rowsByAggregation.set(aggregation, rows); },
    // An app can transfer the other ones to a worker.
    counted: { counts: counts.slice(), end, firstRows: cells.firstRows, grid, lastRows: cells.lastRows, start, ...(hasSelection && { selected: { counts: selectedCounts.slice(), key } }) },
    counts, hovered, populatedCellCount, selectedCounts,
  };
}

function addCounts(counts: Uint32Array, added: Uint32Array): void {
  for (let index = 0; index < counts.length; index += 1) counts[index]! += added[index]!;
}

function isSameGrid(left: HeatmapGrid, right: HeatmapGrid): boolean {
  return left.xBinCount === right.xBinCount && left.yBinCount === right.yBinCount &&
    left.xRange.min === right.xRange.min && left.xRange.max === right.xRange.max &&
    left.yRange.min === right.yRange.min && left.yRange.max === right.yRange.max;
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

/** Which rows a GPU has found in some cells. */
export interface CellRows {
  /** Rows too close to the edge of a cell. They are not in `rows` yet. */
  readonly closeRows: Uint32Array;
  readonly rows: RowMask;
}

/** @internal Looks for rows somewhere else. Null when that is not possible for these rows. */
export type HeatmapRowFinder = (
  yKey: string, rows: Pick<HeatmapRows, 'columns' | 'end' | 'grid' | 'start' | 'yValues'>, isMarked: Uint8Array,
) => Promise<CellRows | null> | null;

/** @internal Renderers that find the rows of cells. Not a method, since custom renderers may have one of the same name. */
export const heatmapRowFinders = new WeakMap<object, HeatmapRowFinder>();

/** All rows in the marked cells, whether a client view shows them or not. Null when the heat map only has a list of them. */
export function findHeatmapRows(aggregation: FastScatterHeatmapSubplotAggregation, isMarked: Uint8Array): RowMask | null {
  const search = createHeatmapSearch(aggregation, isMarked);
  search?.run(search.start, search.end);
  return search && search.rows;
}

function createHeatmapSearch(aggregation: FastScatterHeatmapSubplotAggregation, isMarked: Uint8Array) {
  const rows = rowsByAggregation.get(aggregation);
  if (rows === undefined) return null;
  const { columns: { x }, end, grid, start, yValues } = rows;
  return { ...createCellSearch({ columns: { x }, grid, yValues }, isMarked), end, start: start - start % 32 };
}

/** The same without blocking the page. Undefined once `isCurrent` is false. */
export async function findHeatmapRowsAsync(
  aggregation: FastScatterHeatmapSubplotAggregation, isMarked: Uint8Array, isCurrent: () => boolean, finder?: HeatmapRowFinder,
): Promise<RowMask | null | undefined> {
  const source = rowsByAggregation.get(aggregation);
  if (source === undefined) return null;
  const { columns: { x }, end, grid, start, yValues } = source;
  const found = end - start < MIN_COUNTER_ROWS ? null : await finder?.(aggregation.yKey, source, isMarked) ?? null;
  if (!isCurrent()) return undefined;
  if (found !== null) {
    for (const row of found.closeRows) {
      const cell = getCell(grid, x[row]!, yValues[row]!);
      if (cell >= 0 && isMarked[cell] === 1) found.rows[row >>> 5]! |= 1 << (row & 31);
    }
    return found.rows;
  }
  const search = createHeatmapSearch(aggregation, isMarked)!;
  return await runInSlices(search.start, search.end, SLICE_MS, isCurrent, search.run, [x, yValues]) ? search.rows : undefined;
}

/** Source indices of all rows in the marked cells, for a heat map that only has a list of them. */
export function listMarkedHeatmapRows(
  { counts, membershipOffsets, sourceIndices }: FastScatterHeatmapSubplotAggregation, isMarked: Uint8Array,
): Uint32Array {
  const list = new Uint32Array(counts.reduce((total, count, cell) => isMarked[cell] === 1 ? total + count : total, 0));
  let length = 0;
  for (let cell = 0; cell < isMarked.length; cell += 1) {
    const offset = membershipOffsets[cell] ?? 0;
    for (let index = 0; isMarked[cell] === 1 && index < counts[cell]!; index += 1) list[length++] = sourceIndices[offset + index]!;
  }
  return list;
}

function visitRows({ columns, end, grid, start, yValues }: HeatmapRows, visit: (cell: number, row: number) => void): void {
  const block = createRowBlock(columns, yValues);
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
