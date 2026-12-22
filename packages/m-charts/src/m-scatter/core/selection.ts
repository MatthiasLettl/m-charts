import { resolveScatterId } from './sourceSelection.js';
import {
  classifyPolygonCell,
  createPolygonGrid,
  POLYGON_CELL_EDGE,
  POLYGON_CELL_INSIDE,
  resolvePolygonGridSize,
} from './polygonGrid.js';
import { getKnownScatterXOrder, getXScanRange } from './xOrder.js';
import {
  materializeFastScatterBubbleSourceIndices,
  materializeFastScatterHeatmapCellSourceIndices,
} from './aggregation.js';
import type {
  FastScatterBubbleSubplotAggregation,
  FastScatterHeatmapSubplotAggregation,
  FastScatterPointColumns,
  FastScatterSelectionKind,
} from './types.js';

export interface FastScatterSelectionBounds {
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

export interface FastScatterSelectionPoint {
  readonly x: number;
  readonly y: number;
}

export interface FastScatterSelectionPolygon {
  readonly points: readonly FastScatterSelectionPoint[];
  readonly yKey: string;
}

export interface FastScatterPolygonSelectionDiagnostics {
  readonly bounds: FastScatterSelectionBounds | null;
  readonly candidateCount: number;
}

export interface FastScatterPolygonSelectionResult {
  readonly diagnostics: FastScatterPolygonSelectionDiagnostics;
  readonly sourceIndices: Uint32Array;
}

export interface FastScatterSelectionState {
  readonly sourceIndices: Uint32Array;
  readonly selectedCount: number;
  readonly sampleIds: readonly string[];
}

export interface FastScatterSelectedRecord {
  readonly id: string;
  readonly sourceIndex: number;
  readonly table: string;
}

export interface CreateFastScatterSelectionStateOptions {
  readonly sampleSize?: number;
}

export interface ResolveFastScatterAggregateSelectionOptions
  extends CreateFastScatterSelectionStateOptions {
  readonly currentSourceIndices?: Uint32Array;
  readonly preserveEmptyReplace?: boolean;
  readonly selectionKind?: FastScatterSelectionKind;
}

export interface FastScatterAggregateSelectionResult
  extends FastScatterSelectionState {
  readonly empty: boolean;
}

const DEFAULT_SELECTION_SAMPLE_SIZE = 5;

export type SelectionColumns = Pick<FastScatterPointColumns, 'activeMask' | 'sourceIndex' | 'x' | 'xOrder' | 'y'>;

export function selectFastScatterSourceIndicesInBounds(
  columns: SelectionColumns,
  bounds: FastScatterSelectionBounds,
): Uint32Array {
  const y = columns.y[bounds.yKey];

  if (y === undefined) {
    return new Uint32Array(0);
  }

  return collectRows(columns, y, bounds).sourceIndices;
}

export function estimateFastScatterSelectionCandidateCount(
  columns: Pick<FastScatterPointColumns, 'x' | 'xOrder'>,
  bounds: Pick<FastScatterSelectionBounds, 'x'> | null,
): number {
  if (bounds === null) {
    return 0;
  }

  const xRange = normalizeRange(bounds.x);
  const ordered = getKnownScatterXOrder(columns);
  if (ordered !== null) {
    const { endIndex, startIndex } = getXScanRange(ordered, xRange);
    return Math.max(0, endIndex - startIndex);
  }

  let count = 0;
  for (let row = 0; row < columns.x.length; row += 1) {
    if (isWithin(columns.x[row]!, xRange)) count += 1;
  }
  return count;
}

export function selectFastScatterSourceIndicesInPolygon(
  columns: SelectionColumns,
  polygon: FastScatterSelectionPolygon,
): FastScatterPolygonSelectionResult {
  const y = columns.y[polygon.yKey];
  const bounds = getFastScatterSelectionPolygonBounds(polygon);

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

/** Exact membership with one grid lookup for rows away from the polygon sides. */
function createPolygonTest(
  points: readonly FastScatterSelectionPoint[],
  rowCount: number,
): (x: number, y: number) => boolean {
  const exact = (x: number, y: number) => isFastScatterPointInPolygon({ x, y }, points);
  // Building the grid only pays off for more rows than a small plot has.
  const grid = rowCount < 4096 ? null : createPolygonGrid(points, resolvePolygonGridSize(rowCount));
  if (grid === null) return exact;
  return (x, y) => {
    const cell = classifyPolygonCell(grid, x, y);
    return cell === POLYGON_CELL_EDGE ? exact(x, y) : cell === POLYGON_CELL_INSIDE;
  };
}

interface SelectionShape {
  readonly points?: readonly FastScatterSelectionPoint[];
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
  columns: SelectionColumns,
  y: FastScatterPointColumns['x'],
  shape: SelectionShape,
  checkOrder = true,
): RowTest {
  const { activeMask, x } = columns;
  const xRange = normalizeRange(shape.x);
  const yRange = normalizeRange(shape.y);
  const isInside = shape.points === undefined ? undefined : createPolygonTest(shape.points, x.length);
  // A missing X order would need a full sort. One pass over the rows is
  // cheaper and returns them in source order.
  const ordered = getKnownScatterXOrder(columns, checkOrder);
  const { endIndex, startIndex } = ordered === null
    ? { endIndex: x.length, startIndex: 0 }
    : getXScanRange(ordered, xRange);
  const test: RowTest = {
    candidateCount: 0,
    endIndex,
    matches(row) {
      const value = x[row]!;
      if (!isWithin(value, xRange)) return false;
      test.candidateCount += 1;
      if (activeMask !== undefined && ((activeMask[row >>> 5] ?? 0) & (1 << (row & 31))) === 0) return false;
      return isWithin(y[row]!, yRange) && (isInside === undefined || isInside(value, y[row]!));
    },
    order: ordered?.xOrder,
    startIndex,
  };
  return test;
}

function collectRows(
  columns: SelectionColumns,
  y: FastScatterPointColumns['x'],
  shape: SelectionShape,
): { candidateCount: number; sourceIndices: Uint32Array } {
  const { sourceIndex } = columns;
  const test = createRowTest(columns, y, shape);
  const { endIndex, order, startIndex } = test;
  let rows = new Uint32Array(Math.min(1024, Math.max(0, endIndex - startIndex)));
  let count = 0;
  let ascending = true;

  for (let index = startIndex; index < endIndex; index += 1) {
    const row = order === undefined ? index : order[index]!;
    if (!test.matches(row)) continue;
    if (count === rows.length) {
      const grown = new Uint32Array(Math.min(endIndex - startIndex, rows.length * 2));
      grown.set(rows);
      rows = grown;
    }
    const source = sourceIndex === undefined ? row : sourceIndex[row] ?? row;
    if (count > 0 && source < rows[count - 1]!) ascending = false;
    rows[count++] = source;
  }

  const sourceIndices = rows.slice(0, count);
  return {
    candidateCount: test.candidateCount,
    sourceIndices: ascending ? sourceIndices : sourceIndices.sort(),
  };
}

function isWithin(value: number, range: { readonly max: number; readonly min: number }): boolean {
  return value >= range.min && value <= range.max && Number.isFinite(value);
}

export function getFastScatterSelectionPolygonBounds(
  polygon: FastScatterSelectionPolygon,
): FastScatterSelectionBounds | null {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let validPointCount = 0;

  for (const point of polygon.points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      continue;
    }

    validPointCount += 1;
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }

  if (validPointCount < 3) {
    return null;
  }

  return {
    x: { max: maxX, min: minX },
    y: { max: maxY, min: minY },
    yKey: polygon.yKey,
  };
}

export function isFastScatterPointInPolygon(
  point: FastScatterSelectionPoint,
  polygon: readonly FastScatterSelectionPoint[],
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

export function createFastScatterSelectionState(
  columns: Pick<FastScatterPointColumns, 'ids' | 'sourceIndex'>,
  sourceIndices: Uint32Array | readonly number[] | undefined,
  options: CreateFastScatterSelectionStateOptions = {},
): FastScatterSelectionState {
  const normalizedSourceIndices = normalizeSelectionSourceIndices(sourceIndices);

  return {
    sourceIndices: normalizedSourceIndices,
    selectedCount: normalizedSourceIndices.length,
    sampleIds: materializeFastScatterSelectedIdSample(
      columns,
      normalizedSourceIndices,
      options.sampleSize,
    ),
  };
}

export function mergeFastScatterSelectionSourceIndices(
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

export function applyFastScatterAggregateSelection(
  aggregateSourceIndices: Uint32Array,
  options: ResolveFastScatterAggregateSelectionOptions = {},
): Uint32Array {
  const currentSourceIndices = options.currentSourceIndices ?? new Uint32Array(0);
  const selectionKind = options.selectionKind ?? 'replace';
  const preserveEmptyReplace = options.preserveEmptyReplace ?? true;
  const normalizedAggregate = ensureSortedUniqueSelectionSourceIndices(
    aggregateSourceIndices,
  );

  if (selectionKind === 'append') {
    return mergeFastScatterSelectionSourceIndices(
      currentSourceIndices,
      normalizedAggregate,
    );
  }

  if (preserveEmptyReplace && normalizedAggregate.length === 0) {
    return ensureSortedUniqueSelectionSourceIndices(currentSourceIndices);
  }

  return normalizedAggregate;
}

export function selectFastScatterBubbleAggregateSourceIndices(
  columns: Pick<FastScatterPointColumns, 'ids' | 'sourceIndex'>,
  aggregation: FastScatterBubbleSubplotAggregation,
  aggregateIndex: number,
  options: ResolveFastScatterAggregateSelectionOptions = {},
): FastScatterAggregateSelectionResult {
  const aggregateSourceIndices = materializeFastScatterBubbleSourceIndices(
    aggregation,
    aggregateIndex,
  );
  const sourceIndices = applyFastScatterAggregateSelection(
    aggregateSourceIndices,
    options,
  );

  return {
    ...createFastScatterSelectionState(columns, sourceIndices, options),
    empty: aggregateSourceIndices.length === 0,
  };
}

export function selectFastScatterHeatmapCellSourceIndices(
  columns: Pick<FastScatterPointColumns, 'ids' | 'sourceIndex'>,
  aggregation: FastScatterHeatmapSubplotAggregation,
  cellIndex: number,
  options: ResolveFastScatterAggregateSelectionOptions = {},
): FastScatterAggregateSelectionResult {
  const aggregateSourceIndices = materializeFastScatterHeatmapCellSourceIndices(
    aggregation,
    cellIndex,
  );
  const sourceIndices = applyFastScatterAggregateSelection(
    aggregateSourceIndices,
    options,
  );

  return {
    ...createFastScatterSelectionState(columns, sourceIndices, options),
    empty: aggregateSourceIndices.length === 0,
  };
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

export function materializeFastScatterSelectedIdSample(
  columns: Pick<FastScatterPointColumns, 'ids' | 'sourceIndex'>,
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

export function materializeFastScatterSelectedIds(
  columns: Pick<FastScatterPointColumns, 'ids' | 'sourceIndex'>,
  sourceIndices: Uint32Array,
): string[] {
  const selectedIds = new Array<string>(sourceIndices.length);

  for (let index = 0; index < sourceIndices.length; index += 1) {
    selectedIds[index] = materializeIdAtSourceIndex(columns, sourceIndices[index]);
  }

  return selectedIds;
}

export function serializeFastScatterSelectedIdsForExport(
  columns: Pick<FastScatterPointColumns, 'ids' | 'sourceIndex'>,
  sourceIndices: Uint32Array,
): string {
  return `${materializeFastScatterSelectedIds(columns, sourceIndices).join('\n')}\n`;
}

export function materializeFastScatterSelectedRecords(
  columns: Pick<FastScatterPointColumns, 'ids' | 'sourceIndex'> & {
    recordIdentityBySourceIndex?: readonly FastScatterSelectedRecord[];
    tableBySourceIndex?: readonly string[];
  },
  sourceIndices: Uint32Array | readonly number[],
): FastScatterSelectedRecord[] {
  const records: FastScatterSelectedRecord[] = [];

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

export function serializeFastScatterSelectedRecordsForExport(
  columns: Pick<FastScatterPointColumns, 'ids' | 'sourceIndex'> & {
    recordIdentityBySourceIndex?: readonly FastScatterSelectedRecord[];
    tableBySourceIndex?: readonly string[];
  },
  sourceIndices: Uint32Array | readonly number[],
): string {
  const rows = materializeFastScatterSelectedRecords(columns, sourceIndices).map(
    (record) => `${record.table}\t${record.id}`,
  );

  return `table\tid\n${rows.join('\n')}${rows.length === 0 ? '' : '\n'}`;
}

function materializeIdAtSourceIndex(
  columns: Pick<FastScatterPointColumns, 'ids' | 'sourceIndex'>,
  sourceIndex: number,
): string {
  const id = resolveScatterId(columns, sourceIndex);

  if (id === undefined) {
    throw new Error(
      `Scatter-fast selection source index ${sourceIndex} is outside the ${columns.ids.length} loaded IDs.`,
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
  point: FastScatterSelectionPoint,
  start: FastScatterSelectionPoint,
  end: FastScatterSelectionPoint,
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
      `Scatter-fast selection source index at offset ${selectionOffset} must fit in Uint32.`,
    );
  }

  return sourceIndex;
}

function ensureSortedUniqueSelectionSourceIndices(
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

  const normalizedValues = Array.from(sourceIndices, (value, index) =>
    normalizeSourceIndex(value, index),
  );
  normalizedValues.sort((left, right) => left - right);

  const uniqueValues: number[] = [];

  for (const value of normalizedValues) {
    if (uniqueValues[uniqueValues.length - 1] !== value) {
      uniqueValues.push(value);
    }
  }

  return Uint32Array.from(uniqueValues);
}
