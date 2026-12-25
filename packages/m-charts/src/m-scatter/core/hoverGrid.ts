import { runInSlices, type RowWork } from '../../plot-engine/core/rowWork.js';
import { BLOCK_ROWS, createRowBlock, type RowBlock } from './rowBlocks.js';
import { getXRevision } from './xOrder.js';
import type { FastScatterHoverGridIndex, FastScatterPointColumns } from './types.js';

type GridColumns = Pick<FastScatterPointColumns, 'x'>;

const ROWS_PER_CELL = 16;
const MAX_BINS = 4_096;
const SAMPLE_ROWS = 16_384;
/** This share of the rows on each side may lie outside of the grid, so that single outliers do not make its cells too large. */
const OUTLIER_SHARE = 0.005;
/** A grid is renewed once this share of the rows is newer. */
const MAX_NEW_SHARE = 0.25;

/** A grid over the first `rows` rows. Later ones came with a stream. */
export interface HoverGrid {
  readonly grid: FastScatterHoverGridIndex;
  readonly rows: number;
}

interface Entry {
  building: Promise<void> | null;
  current: HoverGrid | null;
}

/** Grids by the values of Y, and by X until its values change. */
const entries = new WeakMap<object, WeakMap<ArrayLike<number>, Entry>>();

/** The grid for these columns. Without one, it is built in slices for later lookups. */
export function getHoverGrid(columns: GridColumns, yValues: ArrayLike<number>, yKey: string): HoverGrid | null {
  return requestGrid(columns, yValues, yKey).current;
}

/** Null when the grid is there. */
export function prepareHoverGrid(columns: GridColumns, yValues: ArrayLike<number>, yKey: string): Promise<void> | null {
  const { building, current } = requestGrid(columns, yValues, yKey);
  return current === null ? building : null;
}

function requestGrid(columns: GridColumns, yValues: ArrayLike<number>, yKey: string): Entry {
  const revision = getXRevision(columns.x);
  let byY = entries.get(revision);
  if (byY === undefined) entries.set(revision, byY = new WeakMap());
  let entry = byY.get(yValues);
  if (entry === undefined) byY.set(yValues, entry = { building: null, current: null });
  const rows = columns.x.length;
  if (entry.building === null && (entry.current === null || rows - entry.current.rows > rows * MAX_NEW_SHARE)) {
    entry.building = build(entry, columns, yValues, yKey);
  }
  return entry;
}

/** The grids still hold for a stream that added rows to the columns. */
export function continueHoverGrids(
  previous: Pick<FastScatterPointColumns, 'x' | 'y'>, next: Pick<FastScatterPointColumns, 'x' | 'y'>,
): void {
  const byY = entries.get(getXRevision(previous.x));
  if (byY === undefined || previous.x === next.x) return;
  const continued = new WeakMap<ArrayLike<number>, Entry>();
  for (const [yKey, values] of Object.entries(previous.y)) {
    const entry = byY.get(values);
    if (entry !== undefined && next.y[yKey] !== undefined) continued.set(next.y[yKey], entry);
  }
  entries.set(getXRevision(next.x), continued);
}

async function build(entry: Entry, columns: GridColumns, yValues: ArrayLike<number>, yKey: string): Promise<void> {
  const revision = getXRevision(columns.x);
  const grid = await runInSlices(createHoverGrid(columns, yValues, yKey), () => getXRevision(columns.x) === revision);
  entry.building = null;
  if (grid !== null) entry.current = { grid, rows: columns.x.length };
}

/** Lists the rows of every cell of a grid. */
export function* createHoverGrid({ x }: GridColumns, yValues: ArrayLike<number>, yKey: string): RowWork<FastScatterHoverGridIndex> {
  const rows = x.length;
  const block = createRowBlock({ x }, yValues);
  const [xMin, xMax] = estimateRange(x);
  const [yMin, yMax] = estimateRange(yValues);
  const binCount = Math.min(MAX_BINS, Math.max(1, Math.ceil(Math.sqrt(rows / ROWS_PER_CELL))));
  const layout = { binCount, xMin, xSpan: xMax - xMin || Infinity, yMin, ySpan: yMax - yMin || Infinity };
  const cellOffsets = new Uint32Array(binCount * binCount + 1);
  for (let start = 0; start < rows; start += BLOCK_ROWS) {
    const end = Math.min(rows, start + BLOCK_ROWS);
    block.read(start, end);
    countCells(block, end - start, layout, cellOffsets);
    yield;
  }
  let sum = 0;
  // Each entry becomes the place of the next row in its cell.
  for (let cell = 0; cell < cellOffsets.length; cell += 1) {
    const count = cellOffsets[cell]!;
    cellOffsets[cell] = sum;
    sum += count;
  }
  yield;
  const pointIndices = new Uint32Array(sum);
  for (let start = 0; start < rows; start += BLOCK_ROWS) {
    const end = Math.min(rows, start + BLOCK_ROWS);
    block.read(start, end);
    fillCells(block, start, end - start, layout, cellOffsets, pointIndices);
    yield;
  }
  // By now each entry is the end of its cell, which is the start of the next one.
  cellOffsets.copyWithin(1, 0);
  cellOffsets[0] = 0;
  return { cellOffsets, pointIndices, xBinCount: binCount, xMax, xMin, yBinCount: binCount, yKey, yMax, yMin };
}

interface Layout {
  readonly binCount: number;
  readonly xMin: number;
  readonly xSpan: number;
  readonly yMin: number;
  readonly ySpan: number;
}

function countCells({ x, y }: RowBlock, length: number, layout: Layout, counts: Uint32Array): void {
  const { binCount, xMin, xSpan, yMin, ySpan } = layout;
  const last = binCount - 1;
  for (let index = 0; index < length; index += 1) {
    const column = ((x[index]! - xMin) / xSpan) * binCount;
    const line = ((y[index]! - yMin) / ySpan) * binCount;
    if (!(Number.isFinite(column) && Number.isFinite(line))) continue;
    counts[toBin(line, last) * binCount + toBin(column, last)]! += 1;
  }
}

function fillCells(
  { x, y }: RowBlock, firstRow: number, length: number, layout: Layout, offsets: Uint32Array, rows: Uint32Array,
): void {
  const { binCount, xMin, xSpan, yMin, ySpan } = layout;
  const last = binCount - 1;
  for (let index = 0; index < length; index += 1) {
    const column = ((x[index]! - xMin) / xSpan) * binCount;
    const line = ((y[index]! - yMin) / ySpan) * binCount;
    if (!(Number.isFinite(column) && Number.isFinite(line))) continue;
    const cell = toBin(line, last) * binCount + toBin(column, last);
    rows[offsets[cell]!] = firstRow + index;
    offsets[cell]! += 1;
  }
}

/** Rows outside of the grid belong to the cells at its sides. */
function toBin(position: number, last: number): number {
  return position <= 0 ? 0 : position >= last ? last : Math.floor(position);
}

/** Where most of the values are, from a sample of them. */
function estimateRange(values: ArrayLike<number>): [min: number, max: number] {
  const step = Math.max(1, values.length / SAMPLE_ROWS);
  const sample: number[] = [];
  for (let position = 0; position < values.length; position += step) {
    const value = values[Math.floor(position)]!;
    if (Number.isFinite(value)) sample.push(value);
  }
  if (sample.length === 0) return [0, 0];
  const sorted = Float64Array.from(sample).sort();
  const skipped = Math.floor(sorted.length * OUTLIER_SHARE);
  return [sorted[skipped]!, sorted[sorted.length - 1 - skipped]!];
}
