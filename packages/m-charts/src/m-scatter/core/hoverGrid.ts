import { isNumberArray } from '../../client-data-view/core/columnScan.js';
import { isRowMarked } from '../../client-data-view/core/rowMask.js';
import type { RowKernel } from '../../plot-engine/core/rowKernelProgram.js';
import { createRowRunner, type RowRunner } from '../../plot-engine/core/rowKernels.js';
import { hasThreads } from '../../plot-engine/core/rowKernelThreads.js';
import { runInSlices, runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import { BLOCK_ROWS, createRowBlock, type RowBlock } from './rowBlocks.js';
import { getXRevision } from './xOrder.js';
import type { FastScatterHoverGridIndex, FastScatterPointColumns, FastScatterRange } from './types.js';

type GridColumns = Pick<FastScatterPointColumns, 'x'>;
type NearColumns = Pick<FastScatterPointColumns, 'activeMask' | 'sourceIndex' | 'x'>;

const ROWS_PER_CELL = 16;
const MAX_BINS = 4_096;
const SAMPLE_ROWS = 16_384;
/** This share of the rows on each side may lie outside of the grid, so that single outliers do not make its cells too large. */
const OUTLIER_SHARE = 0.005;
/** A grid is renewed once this share of the rows is newer. */
const MAX_NEW_SHARE = 0.25;
/** A kernel looks through this many rows in about a millisecond. */
const STEP_ROWS = 2 ** 21;
/** Once a box only has a few rows, a step can be this long. All cores then share it. */
const MAX_STEP_ROWS = 8 * STEP_ROWS;
const FEW_ROWS = 2 ** 12;
const FIRST_STEP_ROWS = 2 ** 17;
/** Up to here it finds the rows near the pointer again for every hover. */
const MAX_DIRECT_ROWS = 4 * STEP_ROWS;
/** With all cores, this is faster than to wait for a grid and needs no memory. */
const MAX_DIRECT_ROWS_ON_THREADS = 2 ** 27;
/** A grid needs four bytes per row. With more rows, a kernel finds those near the pointer for every hover. */
const MAX_GRID_ROWS = 2 ** 27;

/** Up to so many rows are compared with each new one, so that only one of those at the same place stays. More are sorted out together. */
const MAX_COMPARED_ROWS = 32;

/** The rows of one step that a kernel found. */
let marks: Uint32Array | undefined;

/** What is close enough to the pointer. */
export interface HoverBox {
  readonly x: FastScatterRange;
  readonly y: FastScatterRange;
}

/** A grid over the first `rows` rows. Later ones came with a stream. */
export interface HoverGrid {
  readonly grid: FastScatterHoverGridIndex;
  readonly rows: number;
}

/** The rows until `end` that can be the closest one to the center of a box. Later ones came with a stream. */
interface NearRows {
  readonly activeMask: Uint32Array | undefined;
  readonly box: HoverBox;
  readonly end: number;
  readonly rows: readonly number[];
  /** Decides which of the rows at the same place is one of them. */
  readonly sourceIndex: NearColumns['sourceIndex'];
}

interface NearRow {
  readonly distance: number;
  row: number;
}

interface Entry {
  building: Promise<void> | null;
  current: HoverGrid | null;
  /** The rows of the last place that was hovered before the grid was there. */
  near: NearRows | null;
  wanted?: HoverBox;
}

/** Grids by X and Y, until their values change. */
const entries = new WeakMap<object, WeakMap<object, Entry>>();

/** The grid for these columns. Without one, it is built in slices for later lookups. */
export function getHoverGrid(columns: GridColumns, yValues: ArrayLike<number>, yKey: string): HoverGrid | null {
  return requestGrid(columns, yValues, yKey).current;
}

/** Null when the grid is there, or when there are too many rows for one. */
export function prepareHoverGrid(columns: GridColumns, yValues: ArrayLike<number>, yKey: string): Promise<void> | null {
  const { building, current } = requestGrid(columns, yValues, yKey);
  return current === null ? building : null;
}

/**
 * Null when a hover at the center of this box is fast. Otherwise the closest rows between
 * `from` and `to` are found first, and then the grid is built for the next hovers, unless there are too many rows.
 */
export function prepareHoverRows(
  columns: NearColumns, yValues: ArrayLike<number>, yKey: string, box: HoverBox, from = 0, to = columns.x.length,
): Promise<void> | null {
  const entry = getEntry(columns, yValues);
  if (entry.current !== null || getHoverRows(columns, yValues, box) !== null) return null;
  const { activeMask, sourceIndex, x: { length: end } } = columns;
  const revision = getXRevision(columns.x);
  entry.wanted = box;
  return runInSlices(findNearestRows(columns, yValues, box, from, to), () => entry.wanted === box && getXRevision(columns.x) === revision)
    .then((rows) => {
      if (rows !== null) entry.near = { activeMask, box, end, rows, sourceIndex };
      requestGrid(columns, yValues, yKey);
    });
}

/** The rows that `prepareHoverRows` found for this box. */
export function getHoverRows(columns: NearColumns, yValues: ArrayLike<number>, box: HoverBox): NearRows | null {
  const { near } = getEntry(columns, yValues);
  return near !== null && near.activeMask === columns.activeMask && near.sourceIndex === columns.sourceIndex && isSameBox(near.box, box) ? near : null;
}

function isSameBox(left: HoverBox, right: HoverBox): boolean {
  return (['x', 'y'] as const).every((axis) => left[axis].min === right[axis].min && left[axis].max === right[axis].max);
}

/** Finds the rows between `from` and `to` that can be the closest one right away. */
export function findHoverRows(
  columns: NearColumns, yValues: ArrayLike<number>, box: HoverBox, from: number, to: number, isShown?: (row: number) => boolean,
): Pick<NearRows, 'end' | 'rows'> {
  return { end: columns.x.length, rows: runNow(findNearestRows(columns, yValues, box, from, to, isShown)) };
}

/** Visits the rows inside of a box, without an index. */
export function visitRowsInBox(
  x: FastScatterPointColumns['x'], yValues: ArrayLike<number>, box: HoverBox, from: number, to: number, visit: (row: number) => void,
): void {
  if (from < to) for (const row of runNow(findRowsInBox(x, yValues, box, from, to))) visit(row);
}

/** Whether a kernel finds the rows of a box fast enough to do it for every hover. */
export function canSearchDirectly(x: ArrayLike<number>, yValues: ArrayLike<number>, rowCount: number): boolean {
  return rowCount <= (hasThreads([x, yValues]) ? MAX_DIRECT_ROWS_ON_THREADS : MAX_DIRECT_ROWS) && createBoxRunner(x, yValues, { x: { max: 0, min: 0 }, y: { max: 0, min: 0 } }) !== null;
}

/** Null when no kernel can do it. */
function createBoxRunner(x: ArrayLike<number>, yValues: ArrayLike<number>, box: HoverBox, knownRow?: number): RowRunner | null {
  if (!isNumberArray(x) || !isNumberArray(yValues)) return null;
  const isIn = (range: HoverBox): RowKernel => ({ args: [{ ...range.x, op: 'range', values: x }, { ...range.y, op: 'range', values: yValues }], op: 'and' });
  if (knownRow === undefined) return createRowRunner(isIn(box));
  const [xValue, yValue] = [x[knownRow]!, yValues[knownRow]!];
  return createRowRunner({ args: [isIn(box), { arg: isIn({ x: { max: xValue, min: xValue }, y: { max: yValue, min: yValue } }), op: 'not' }], op: 'and' });
}

/** Without the hidden rows of a mask. A kernel also leaves out the ones at the place of `knownRow`. */
function* findRowsInBox(
  x: FastScatterPointColumns['x'], yValues: ArrayLike<number>, box: HoverBox, from: number, to: number, stepRows = STEP_ROWS,
  activeMask?: NearColumns['activeMask'], knownRow?: number,
): RowWork<number[]> {
  const rows: number[] = [];
  const runner = createBoxRunner(x, yValues, box, knownRow);
  if (runner === null) {
    const block = createRowBlock({ x }, yValues);
    for (let start = from; start < to; start += BLOCK_ROWS) {
      const end = Math.min(to, start + BLOCK_ROWS);
      block.read(start, end);
      for (let index = 0; index < end - start; index += 1) {
        const xValue = block.x[index]!;
        if (!(xValue >= box.x.min && xValue <= box.x.max)) continue;
        const yValue = block.y[index]!;
        if (yValue >= box.y.min && yValue <= box.y.max && (activeMask === undefined || isRowMarked(activeMask, start + index))) rows.push(start + index);
      }
      yield;
    }
    return rows;
  }
  if (marks === undefined || marks.length < stepRows / 32) marks = new Uint32Array(stepRows / 32);
  for (let start = from - from % 32; start < to; start += stepRows) {
    const end = Math.min(to, start + stepRows);
    if (runner.run(start, end, marks, 0).markedCount > 0) {
      for (let index = 0; start + index * 32 < end; index += 1) {
        for (let word = activeMask === undefined ? marks[index]! : marks[index]! & activeMask[(start >>> 5) + index]!; word !== 0; word &= word - 1) {
          const row = start + index * 32 + 31 - Math.clz32(word & -word);
          if (row >= from) rows.push(row);
        }
      }
    }
    yield;
  }
  return rows;
}

/**
 * The shown rows that can be the closest one to the center of a box. The box gets smaller with
 * every closer row, so that also a dense place among very many rows only has a few.
 */
function* findNearestRows(
  { activeMask, sourceIndex, x }: NearColumns, yValues: ArrayLike<number>, box: HoverBox, from: number, to: number,
  isShown?: (row: number) => boolean,
): RowWork<number[]> {
  const [xCenter, yCenter] = [(box.x.min + box.x.max) / 2, (box.y.min + box.y.max) / 2];
  const [xReach, yReach] = [(box.x.max - box.x.min) / 2, (box.y.max - box.y.min) / 2];
  // Rows this close to the best one stay, because the lookup rounds in another way.
  const slack = 1e-6 + 2 ** -48 * Math.max(Math.abs(xCenter) / xReach, Math.abs(yCenter) / yReach);
  if (!Number.isFinite(slack)) return yield* findRowsInBox(x, yValues, box, from, to, STEP_ROWS, activeMask);
  let near: NearRow[] = [];
  let maxCount = MAX_COMPARED_ROWS;
  let best = 1;
  let knownRow: number | undefined;
  // A place that very many rows share is known after a few of them.
  for (let start = from - from % 32, step = FIRST_STEP_ROWS, end; start < to; start = end) {
    end = start + step;
    const reach = Math.min(1, best + slack);
    const rows = yield* findRowsInBox(x, yValues, reach === 1 ? box : {
      x: { max: xCenter + reach * xReach, min: xCenter - reach * xReach }, y: { max: yCenter + reach * yReach, min: yCenter - reach * yReach },
    }, Math.max(from, start), Math.min(to, end), step, activeMask, knownRow);
    step = rows.length < FEW_ROWS ? Math.min(MAX_STEP_ROWS, step * 4) : Math.min(STEP_ROWS, step * 4);
    for (const row of rows) {
      // Of rows at the same place, the one with the lowest source index is shown, and the first one of those.
      const same = near.length > MAX_COMPARED_ROWS ? undefined : near.find((other) => x[other.row] === x[row] && yValues[other.row] === yValues[row]);
      if (same !== undefined) {
        if (sourceIndex !== undefined && sourceIndex[row]! < sourceIndex[same.row]! && isShown?.(row) !== false) same.row = row;
        continue;
      }
      const distance = Math.hypot((x[row]! - xCenter) / xReach, (yValues[row]! - yCenter) / yReach);
      if (distance > best + slack || isShown?.(row) === false) continue;
      best = Math.min(best, distance);
      if (near.length === maxCount) {
        near = keepClosest(near, best + slack, sourceIndex, x, yValues);
        maxCount = Math.max(MAX_COMPARED_ROWS, 2 * near.length);
      }
      near.push({ distance, row });
    }
    // The first row of a place is the one that is shown, unless source indices tell another one.
    if (sourceIndex === undefined && rows.length >= FEW_ROWS) knownRow = near.find(({ distance }) => distance === best)?.row;
  }
  return keepClosest(near, best + slack, sourceIndex, x, yValues).map(({ row }) => row);
}

/** Only the rows that are close enough, and of those at the same place the one that is shown. */
function keepClosest(
  near: readonly NearRow[], maxDistance: number, sourceIndex: NearColumns['sourceIndex'], x: NearColumns['x'], yValues: ArrayLike<number>,
): NearRow[] {
  const places = new Map<number, Map<number, NearRow>>();
  for (const entry of near) {
    if (entry.distance > maxDistance) continue;
    const [xValue, yValue] = [x[entry.row]!, yValues[entry.row]!];
    let byY = places.get(xValue);
    if (byY === undefined) places.set(xValue, byY = new Map());
    const same = byY.get(yValue);
    if (same === undefined || (sourceIndex !== undefined && sourceIndex[entry.row]! < sourceIndex[same.row]!)) byY.set(yValue, entry);
  }
  return [...places.values()].flatMap((byY) => [...byY.values()]);
}

function getEntry(columns: GridColumns, yValues: ArrayLike<number>): Entry {
  const revision = getXRevision(columns.x);
  let byY = entries.get(revision);
  if (byY === undefined) entries.set(revision, byY = new WeakMap());
  const yRevision = getXRevision(yValues as GridColumns['x']);
  let entry = byY.get(yRevision);
  if (entry === undefined) byY.set(yRevision, entry = { building: null, current: null, near: null });
  return entry;
}

function requestGrid(columns: GridColumns, yValues: ArrayLike<number>, yKey: string): Entry {
  const entry = getEntry(columns, yValues);
  const rows = columns.x.length;
  if (rows <= MAX_GRID_ROWS && entry.building === null && (entry.current === null || rows - entry.current.rows > rows * MAX_NEW_SHARE)) {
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
  const continued = new WeakMap<object, Entry>();
  for (const [yKey, values] of Object.entries(previous.y)) {
    const entry = byY.get(getXRevision(values));
    if (entry !== undefined && next.y[yKey] !== undefined) continued.set(getXRevision(next.y[yKey]), entry);
  }
  entries.set(getXRevision(next.x), continued);
}

async function build(entry: Entry, columns: GridColumns, yValues: ArrayLike<number>, yKey: string): Promise<void> {
  const revision = getXRevision(columns.x);
  const grid = await runInSlices(createHoverGrid(columns, yValues, yKey), () => getXRevision(columns.x) === revision);
  entry.building = null;
  if (grid === null) return;
  entry.current = { grid, rows: columns.x.length };
  entry.near = null;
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
