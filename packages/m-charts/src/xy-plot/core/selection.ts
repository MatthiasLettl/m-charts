import { BLOCK_ROWS, createBlockReader, createRangeTest, createShapeSearch, runBlocks } from '../../client-data-view/core/columnScan.js';
import { getValueRows } from '../../client-data-view/core/formulaColumn.js';
import { limitRows } from '../../client-data-view/core/linkAdapter.js';
import { getRowsCount, listRows, RowList, type Rows } from '../../client-data-view/core/rowList.js';
import { combineRowMasks, isKnownFullRowMask, rowMaskLength, rowMaskToIndices, type RowMask } from '../../client-data-view/core/rowMask.js';
import { createRowRunner } from '../../plot-engine/core/rowKernels.js';
import { hasOwnSource } from '../../plot-engine/core/rowNumbers.js';
import type { RowWork } from '../../plot-engine/core/rowWork.js';
import { resolveRowId } from './sourceSelection.js';
import {
  classifyPolygonCell, createOutlineTest, createPolygonGrid, createPolygonOutline, NARROW_REACH, POLYGON_CELL_EDGE, POLYGON_CELL_INSIDE,
  resolvePolygonGridSize, type PolygonGrid, type PolygonOutline,
} from './polygonGrid.js';
import { getKnownXOrder, getXScanRange } from './xOrder.js';
import type { XyColumns } from './types.js';

export interface XySelectionBounds {
  readonly x: {
    readonly min: number;
    readonly max: number;
  };
  readonly y: {
    readonly min: number;
    readonly max: number;
  };
  readonly yKey: string;
}

export interface XySelectionPoint {
  readonly x: number;
  readonly y: number;
}

export interface XySelectionPolygon {
  readonly points: readonly XySelectionPoint[];
  readonly yKey: string;
}

export interface XyPolygonSelectionDiagnostics {
  readonly bounds: XySelectionBounds | null;
  readonly candidateCount: number;
}

export interface XyPolygonSelectionResult {
  readonly diagnostics: XyPolygonSelectionDiagnostics;
  readonly sourceIndices: Uint32Array;
}

export interface XySelectionState {
  readonly sourceIndices: Uint32Array;
  readonly selectedCount: number;
  readonly sampleIds: readonly string[];
}

export interface XySelectedRecord {
  readonly id: string;
  readonly sourceIndex: number;
  readonly table: string;
}

export interface CreateXySelectionStateOptions {
  readonly sampleSize?: number;
}

const DEFAULT_SELECTION_SAMPLE_SIZE = 5;
/** Fewer rows are not worth the start of WebAssembly. */
const MIN_KERNEL_ROWS = 2 ** 14;
const ROWS_AT_ONCE = 2 ** 25;

export type SelectionColumns = Pick<XyColumns, 'activeMask' | 'sourceIndex' | 'x' | 'xOrder' | 'y'>;

export function selectXySourceIndicesInBounds(
  columns: SelectionColumns,
  bounds: XySelectionBounds,
): Uint32Array {
  const y = columns.y[bounds.yKey];

  if (y === undefined) {
    return new Uint32Array(0);
  }

  return collectRows(columns, y, bounds).sourceIndices;
}

export function estimateXySelectionCandidateCount(
  columns: Pick<XyColumns, 'x' | 'xOrder'>,
  bounds: Pick<XySelectionBounds, 'x'> | null,
): number {
  if (bounds === null) {
    return 0;
  }

  const ordered = getKnownXOrder(columns);
  if (ordered !== null) {
    const { endIndex, startIndex } = getXScanRange(ordered, normalizeRange(bounds.x));
    return Math.max(0, endIndex - startIndex);
  }

  const { max, min } = limitRange(bounds.x);
  const rows = new Uint32Array(rowMaskLength(columns.x.length));
  return runBlocks(createRangeTest(createBlockReader(columns.x), min, max), 0, columns.x.length, rows);
}

export function selectXySourceIndicesInPolygon(
  columns: SelectionColumns,
  polygon: XySelectionPolygon,
): XyPolygonSelectionResult {
  const y = columns.y[polygon.yKey];
  const bounds = getXySelectionPolygonBounds(polygon);

  if (y === undefined || bounds === null) {
    return {
      diagnostics: {
        bounds,
        candidateCount: 0,
      },
      sourceIndices: new Uint32Array(0),
    };
  }

  const { candidateCount, sourceIndices } = collectRows(
    columns, y, { points: polygon.points, x: bounds.x, y: bounds.y },
  );
  return { diagnostics: { bounds, candidateCount }, sourceIndices };
}

interface PolygonTest {
  readonly grid: PolygonGrid | null;
  readonly outline: PolygonOutline | null;
  /** The exact test, without the grid. */
  isInside(x: number, y: number): boolean;
}

function createPolygonTest(points: readonly XySelectionPoint[], rowCount: number): PolygonTest {
  // Building the grid only pays off for more rows than a small plot has.
  const grid = rowCount < 4096 ? null : createPolygonGrid(points, resolvePolygonGridSize(rowCount), undefined, NARROW_REACH);
  const outline = grid && createPolygonOutline(points, true);
  return { grid, isInside: outline ? createOutlineTest(outline) : (x, y) => isPointInPolygon({ x, y }, points), outline };
}

export interface RowShape {
  readonly points?: readonly XySelectionPoint[];
  readonly x: { readonly max: number; readonly min: number };
  readonly y: { readonly max: number; readonly min: number };
}

interface RowTest {
  /** Tested rows inside the X range. */
  candidateCount: number;
  readonly endIndex: number;
  matches(row: number): boolean;
  /** Rows in X order. Without it, indices are rows. */
  readonly order?: Uint32Array;
  readonly startIndex: number;
}

/**
 * The exact row test and the range of indices that can match. `checkOrder`
 * reads all X values once, unless their order is known, for a shorter range.
 */
export function createRowTest(
  columns: Pick<SelectionColumns, 'activeMask' | 'x' | 'xOrder'>,
  y: XyColumns['x'],
  shape: RowShape,
  checkOrder = true,
  /** How many rows are tested. */
  testCount = columns.x.length,
): RowTest {
  const { activeMask, x } = columns;
  const xRange = normalizeRange(shape.x);
  const yRange = normalizeRange(shape.y);
  const polygon = shape.points === undefined ? undefined : createPolygonTest(shape.points, testCount);
  const isInside = (xValue: number, yValue: number) => {
    if (polygon === undefined) return true;
    const cell = polygon.grid === null ? POLYGON_CELL_EDGE : classifyPolygonCell(polygon.grid, xValue, yValue);
    return cell === POLYGON_CELL_EDGE ? polygon.isInside(xValue, yValue) : cell === POLYGON_CELL_INSIDE;
  };
  const test: RowTest = {
    candidateCount: 0,
    ...getSearchRange(columns, xRange, checkOrder),
    matches(row) {
      const value = x[row]!;
      if (!isWithin(value, xRange)) return false;
      test.candidateCount += 1;
      if (activeMask !== undefined && ((activeMask[row >>> 5] ?? 0) & (1 << (row & 31))) === 0) return false;
      return isWithin(y[row]!, yRange) && isInside(value, y[row]!);
    },
  };
  return test;
}

function getSearchRange(
  columns: Pick<XyColumns, 'x' | 'xOrder'>, xRange: { readonly max: number; readonly min: number }, checkOrder: boolean,
): Pick<RowTest, 'endIndex' | 'order' | 'startIndex'> {
  // A missing X order would need a full sort. One pass over the rows is
  // cheaper and returns them in source order.
  const ordered = getKnownXOrder(columns, checkOrder);
  return ordered === null
    ? { endIndex: columns.x.length, startIndex: 0 }
    : { ...getXScanRange(ordered, xRange), order: ordered.xOrder };
}

/** A search over positions, which are rows or places in the order of X. */
export interface RowSearch {
  /** Fills in while the search runs. */
  readonly rows: RowMask;
  readonly end: number;
  readonly start: number;
  /** Rows inside the X range so far. */
  getCandidateCount(): number;
  /** Searches some positions, `BLOCK_ROWS` at a time from the start on. */
  run(from: number, to: number): void;
}

/** From here on it is faster to visit the rows of the range one by one than to scan all of them. */
const MIN_SCAN_SHARE = 1 / 16;

/**
 * Prepares the search for the rows of a shape, whether a view shows them or
 * not. `checkOrder` is the same as for `createRowTest`.
 */
export function createRowSearch(
  columns: SelectionColumns, y: XyColumns['x'], shape: RowShape, checkOrder = true,
): RowSearch {
  const { x } = columns;
  const rows = new Uint32Array(rowMaskLength(x.length));
  const { endIndex, order, startIndex } = getSearchRange(columns, normalizeRange(shape.x), checkOrder);
  // The display order of such a column leaves out single rows.
  const isIndirect = (x as { generatedOverlapIndex?: boolean }).generatedOverlapIndex === true;
  if (isIndirect || (order !== undefined && endIndex - startIndex < x.length * MIN_SCAN_SHARE)) {
    const test = createRowTest({ x: columns.x, xOrder: columns.xOrder }, y, shape, checkOrder);
    return {
      end: endIndex,
      getCandidateCount: () => test.candidateCount,
      rows,
      run(from, to) {
        for (let index = from; index < to; index += 1) {
          const row = order === undefined ? index : order[index]!;
          if (test.matches(row)) rows[row >>> 5]! |= 1 << (row & 31);
        }
      },
      start: startIndex,
    };
  }
  const search = createShapeSearch(
    { ...limitRange(shape.x), read: createBlockReader(x) },
    { ...limitRange(shape.y), read: createBlockReader(y) },
    shape.points && createPolygonTest(shape.points, x.length),
  );
  return {
    end: order === undefined ? endIndex : x.length,
    getCandidateCount: () => search.candidateCount,
    rows,
    run: (from, to) => search.run(from, to, rows),
    start: order === undefined ? Math.floor(startIndex / BLOCK_ROWS) * BLOCK_ROWS : 0,
  };
}

/** The range without the numbers that are not finite. */
function limitRange(range: { readonly max: number; readonly min: number }): { max: number; min: number } {
  const { max, min } = normalizeRange(range);
  return { max: Math.min(max, Number.MAX_VALUE), min: Math.max(min, -Number.MAX_VALUE) };
}

function collectRows(
  columns: SelectionColumns,
  y: XyColumns['x'],
  shape: RowShape,
): { candidateCount: number; sourceIndices: Uint32Array } {
  const search = createRowSearch(columns, y, shape);
  search.run(search.start, search.end);
  return { candidateCount: search.getCandidateCount(), sourceIndices: rowsToSourceIndices(search.rows, columns) };
}

/** The rows of a shape whose formulas have a value. The columns of formulas also have numbers for the rows that a filter hides. */
export const limitToValues = (rows: RowMask, columns: Pick<XyColumns, 'x' | 'y'>, yKey: string): RowMask =>
  limitRows(rows, getValueRows(columns, [columns.x, columns.y[yKey]]));

/** The rows that are also active. They stay a mask when they are their own source. */
export function* findVisibleRows(
  rows: RowMask, columns: Pick<SelectionColumns, 'activeMask' | 'sourceIndex' | 'x'>,
): RowWork<Rows> {
  if (!hasOwnSource(columns)) return rowsToSourceIndices(rows, columns);
  const { activeMask, x: { length } } = columns;
  const isFiltered = activeMask !== undefined && !isKnownFullRowMask(activeMask, length);
  const runner = length < MIN_KERNEL_ROWS || (isFiltered && activeMask.length < rows.length)
    ? null
    : createRowRunner({ args: [rows, ...isFiltered ? [activeMask] : []].map((mask) => ({ mask, op: 'mask' })), op: 'and' });
  if (runner === null) return new RowList(isFiltered ? combineRowMasks(rows, activeMask, 'intersect') : rows, length);
  const visible = isFiltered ? new Uint32Array(rows.length) : undefined;
  let count = 0;
  for (let row = 0; row < length; row += ROWS_AT_ONCE) {
    count += runner.run(row, Math.min(length, row + ROWS_AT_ONCE), visible).markedCount;
    yield;
  }
  return new RowList(visible ?? rows, length, count);
}

/** The rows of both. */
export function mergeRows(left: Rows | undefined, right: Rows): Rows {
  if (left instanceof RowList && right instanceof RowList) {
    const [longer, shorter] = left.mask.length < right.mask.length ? [right, left] : [left, right];
    return new RowList(combineRowMasks(longer.mask, shorter.mask, 'union'), Math.max(left.rowCount, right.rowCount));
  }
  if (right instanceof RowList && getRowsCount(left) === 0) return right;
  return mergeXySelectionSourceIndices(listRows(left ?? new Uint32Array(0)), listRows(right));
}

/** Sorted source indices of the rows that are also active, or the ones in the order of the rows. */
export function rowsToSourceIndices(
  rows: RowMask,
  { activeMask, sourceIndex }: Pick<SelectionColumns, 'activeMask' | 'sourceIndex'>,
  needsOrder = true,
): Uint32Array {
  const indices = rowMaskToIndices(
    activeMask === undefined ? rows : combineRowMasks(rows, activeMask, 'intersect'),
  );
  if (sourceIndex === undefined) return indices;
  let isSorted = true;
  for (let index = 0; index < indices.length; index += 1) {
    const row = indices[index]!;
    const source = sourceIndex[row] ?? row;
    if (index > 0 && source < indices[index - 1]!) isSorted = false;
    indices[index] = source;
  }
  return isSorted || !needsOrder ? indices : indices.sort();
}

function isWithin(value: number, range: { readonly max: number; readonly min: number }): boolean {
  return value >= range.min && value <= range.max && Number.isFinite(value);
}

export function getXySelectionPolygonBounds(
  polygon: XySelectionPolygon,
): XySelectionBounds | null {
  const bounds = getXySelectionPointBounds(polygon.points, 3);
  return bounds && { ...bounds, yKey: polygon.yKey };
}

/** A selection filter can also describe an unfinished lasso. */
export function getXySelectionPointBounds(
  points: readonly XySelectionPoint[], minimum = 1,
): Pick<XySelectionBounds, 'x' | 'y'> | null {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let validPointCount = 0;

  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      continue;
    }

    validPointCount += 1;
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }

  if (validPointCount < minimum) {
    return null;
  }

  return {
    x: { max: maxX, min: minX },
    y: { max: maxY, min: minY },
  };
}

export function isPointInPolygon(
  point: XySelectionPoint,
  polygon: readonly XySelectionPoint[],
): boolean {
  if (
    polygon.length < 3 ||
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y)
  ) {
    return false;
  }

  let isInside = false;
  let previous = polygon[polygon.length - 1];

  for (const current of polygon) {
    if (
      !Number.isFinite(current.x) ||
      !Number.isFinite(current.y) ||
      !Number.isFinite(previous.x) ||
      !Number.isFinite(previous.y)
    ) {
      previous = current;
      continue;
    }

    if (isPointOnSegment(point, previous, current)) {
      return true;
    }

    const crossesRay =
      current.y > point.y !== previous.y > point.y &&
      point.x <
        ((previous.x - current.x) * (point.y - current.y)) /
          (previous.y - current.y) +
          current.x;

    if (crossesRay) {
      isInside = !isInside;
    }

    previous = current;
  }

  return isInside;
}

export function createXySelectionState(
  columns: Pick<XyColumns, 'ids' | 'sourceIndex'>,
  sourceIndices: Uint32Array | readonly number[] | undefined,
  options: CreateXySelectionStateOptions = {},
): XySelectionState {
  const normalizedSourceIndices = normalizeSelectionSourceIndices(sourceIndices);

  return {
    sourceIndices: normalizedSourceIndices,
    selectedCount: normalizedSourceIndices.length,
    sampleIds: materializeXySelectedIdSample(
      columns,
      normalizedSourceIndices,
      options.sampleSize,
    ),
  };
}

export function mergeXySelectionSourceIndices(
  currentSelection: Uint32Array,
  nextSelection: Uint32Array,
): Uint32Array {
  const normalizedCurrent = ensureSortedUniqueSelectionSourceIndices(currentSelection);
  const normalizedNext = ensureSortedUniqueSelectionSourceIndices(nextSelection);

  if (normalizedCurrent.length === 0) {
    return normalizedNext;
  }

  if (normalizedNext.length === 0) {
    return normalizedCurrent;
  }

  const merged = new Uint32Array(normalizedCurrent.length + normalizedNext.length);
  let count = 0;
  let currentIndex = 0;
  let nextIndex = 0;

  while (currentIndex < normalizedCurrent.length || nextIndex < normalizedNext.length) {
    const currentValue = normalizedCurrent[currentIndex] ?? Number.POSITIVE_INFINITY;
    const nextValue = normalizedNext[nextIndex] ?? Number.POSITIVE_INFINITY;
    merged[count++] = Math.min(currentValue, nextValue);
    if (currentValue <= nextValue) currentIndex += 1;
    if (nextValue <= currentValue) nextIndex += 1;
  }

  return merged.slice(0, count);
}

export function normalizeSelectionSourceIndices(
  sourceIndices: Uint32Array | readonly number[] | undefined,
): Uint32Array {
  if (sourceIndices === undefined || sourceIndices.length === 0) {
    return new Uint32Array(0);
  }

  if (sourceIndices instanceof Uint32Array) {
    return sourceIndices;
  }

  const normalized = new Uint32Array(sourceIndices.length);

  for (let index = 0; index < sourceIndices.length; index += 1) {
    normalized[index] = normalizeSourceIndex(sourceIndices[index], index);
  }

  return normalized;
}

export function materializeXySelectedIdSample(
  columns: Pick<XyColumns, 'ids' | 'sourceIndex'>,
  sourceIndices: Uint32Array,
  sampleSize = DEFAULT_SELECTION_SAMPLE_SIZE,
): string[] {
  const count = Math.min(
    normalizeSampleSize(sampleSize),
    sourceIndices.length,
    columns.ids.length,
  );
  const sampleIds = new Array<string>(count);

  for (let index = 0; index < count; index += 1) {
    sampleIds[index] = materializeIdAtSourceIndex(columns, sourceIndices[index]);
  }

  return sampleIds;
}

export function materializeXySelectedIds(
  columns: Pick<XyColumns, 'ids' | 'sourceIndex'>,
  sourceIndices: Uint32Array,
): string[] {
  const selectedIds = new Array<string>(sourceIndices.length);

  for (let index = 0; index < sourceIndices.length; index += 1) {
    selectedIds[index] = materializeIdAtSourceIndex(columns, sourceIndices[index]);
  }

  return selectedIds;
}

export function serializeXySelectedIdsForExport(
  columns: Pick<XyColumns, 'ids' | 'sourceIndex'>,
  sourceIndices: Uint32Array,
): string {
  return `${materializeXySelectedIds(columns, sourceIndices).join('\n')}\n`;
}

export function materializeXySelectedRecords(
  columns: Pick<XyColumns, 'ids' | 'sourceIndex'> & {
    recordIdentityBySourceIndex?: readonly XySelectedRecord[];
    tableBySourceIndex?: readonly string[];
  },
  sourceIndices: Uint32Array | readonly number[],
): XySelectedRecord[] {
  const records: XySelectedRecord[] = [];

  for (const sourceIndex of sourceIndices) {
    const id = materializeIdAtSourceIndex(columns, sourceIndex);
    const identity = columns.recordIdentityBySourceIndex?.[sourceIndex];
    records.push(
      identity ?? {
        id,
        sourceIndex,
        table: columns.tableBySourceIndex?.[sourceIndex] ?? 'benchmark-primary',
      },
    );
  }

  return records;
}

export function serializeXySelectedRecordsForExport(
  columns: Pick<XyColumns, 'ids' | 'sourceIndex'> & {
    recordIdentityBySourceIndex?: readonly XySelectedRecord[];
    tableBySourceIndex?: readonly string[];
  },
  sourceIndices: Uint32Array | readonly number[],
): string {
  const rows = materializeXySelectedRecords(columns, sourceIndices).map(
    (record) => `${record.table}\t${record.id}`,
  );

  return `table\tid\n${rows.join('\n')}${rows.length === 0 ? '' : '\n'}`;
}

function materializeIdAtSourceIndex(
  columns: Pick<XyColumns, 'ids' | 'sourceIndex'>,
  sourceIndex: number,
): string {
  const id = resolveRowId(columns, sourceIndex);

  if (id === undefined) {
    throw new Error(
      `Selection source index ${sourceIndex} is outside the ${columns.ids.length} loaded IDs.`,
    );
  }

  return id;
}

function normalizeSampleSize(sampleSize: number): number {
  if (!Number.isFinite(sampleSize) || sampleSize <= 0) {
    return 0;
  }

  return Math.floor(sampleSize);
}

function normalizeRange(range: { readonly min: number; readonly max: number }): {
  max: number;
  min: number;
} {
  return range.min <= range.max
    ? { max: range.max, min: range.min }
    : { max: range.min, min: range.max };
}

function isPointOnSegment(
  point: XySelectionPoint,
  start: XySelectionPoint,
  end: XySelectionPoint,
): boolean {
  const cross =
    (point.y - start.y) * (end.x - start.x) -
    (point.x - start.x) * (end.y - start.y);

  if (Math.abs(cross) > 1e-9) {
    return false;
  }

  return (
    point.x >= Math.min(start.x, end.x) - 1e-9 &&
    point.x <= Math.max(start.x, end.x) + 1e-9 &&
    point.y >= Math.min(start.y, end.y) - 1e-9 &&
    point.y <= Math.max(start.y, end.y) + 1e-9
  );
}

function normalizeSourceIndex(sourceIndex: number, selectionOffset: number): number {
  if (
    !Number.isSafeInteger(sourceIndex) ||
    sourceIndex < 0 ||
    sourceIndex > 0xffffffff
  ) {
    throw new Error(
      `Selection source index at offset ${selectionOffset} must fit in Uint32.`,
    );
  }

  return sourceIndex;
}

export function ensureSortedUniqueSelectionSourceIndices(
  sourceIndices: Uint32Array | readonly number[],
): Uint32Array {
  if (sourceIndices.length === 0) {
    return new Uint32Array(0);
  }

  let isSorted = true;
  let isUnique = true;

  for (let index = 1; index < sourceIndices.length; index += 1) {
    if (sourceIndices[index - 1]! > sourceIndices[index]!) {
      isSorted = false;
      break;
    }

    if (sourceIndices[index - 1] === sourceIndices[index]) {
      isUnique = false;
    }
  }

  if (isSorted && isUnique && sourceIndices instanceof Uint32Array) {
    return sourceIndices;
  }

  const sorted = sourceIndices instanceof Uint32Array ? sourceIndices.slice() : Uint32Array.from(sourceIndices, normalizeSourceIndex);
  if (!isSorted) sorted.sort();
  let count = 1;
  for (const value of sorted) if (value !== sorted[count - 1]) sorted[count++] = value;
  return sorted.slice(0, count);
}
