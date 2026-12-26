import { getRows } from '../../client-data-view/core/rowList.js';
import { countHeatmapRows, getHeatmapCellBounds, listHeatmapRows, type CountedHeatmapRows, type HeatmapColumns, type HeatmapCounter } from './heatmap.js';
import { BubbleCache } from './bubbleCache.js';
import type { RepeatedRowFinder } from './bubblePlaces.js';
import { setAllBubbles } from './bubbleLayer.js';
import { BubbleRows, type BubbleColumns } from './bubbles.js';
import { SelectedRows } from './selectionBits.js';
import { clientRowIsActive } from '../../client-data-view/core/chartProjection.js';
import { runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import type {
  FastScatterAggregationRequest,
  FastScatterAggregationSet,
  FastScatterAggregationSubplotRequest,
  FastScatterBubbleAggregationRequest,
  FastScatterBubbleAggregationSet,
  FastScatterBubbleSubplotAggregation,
  FastScatterColorArray,
  FastScatterHeatmapAggregationRequest,
  FastScatterHeatmapAggregationSet,
  FastScatterHeatmapCellLocation,
  FastScatterHeatmapSubplotAggregation,
  FastScatterPointColumns,
  FastScatterRange,
} from './types.js';

const DEFAULT_PACKED_COLOR = 0xffffffff;

export interface FastScatterAggregationMembershipSpan {
  readonly count: number;
  readonly maxSourceIndex: number | null;
  readonly minSourceIndex: number | null;
  readonly offset: number;
}

export interface FastScatterAggregateAxisRange {
  readonly center: number;
  readonly max: number;
  readonly min: number;
}

export interface FastScatterBubbleAggregateAxisBounds {
  readonly x: FastScatterAggregateAxisRange;
  readonly y: FastScatterAggregateAxisRange;
}

export interface FastScatterHeatmapCellAxisBounds {
  readonly cellIndex: number;
  readonly x: FastScatterAggregateAxisRange;
  readonly xBin: number;
  readonly y: FastScatterAggregateAxisRange;
  readonly yBin: number;
}

export function buildFastScatterAggregation(
  columns: Pick<
    FastScatterPointColumns,
    'color' | 'colorFormat' | 'activeMask' | 'sourceIndex' | 'x' | 'xOrder' | 'y'
  >,
  request: FastScatterAggregationRequest,
): FastScatterAggregationSet {
  return request.mode === 'bubble'
    ? buildFastScatterBubbleAggregation(columns, request)
    : buildFastScatterHeatmapAggregation(columns, request);
}

export function buildFastScatterBubbleAggregation(
  columns: BubbleColumns,
  request: FastScatterBubbleAggregationRequest,
): FastScatterBubbleAggregationSet {
  return snapshotAggregation(runNow(countBubbleAggregation(columns, request, Number.POSITIVE_INFINITY)));
}

const bubbleRows = new WeakMap<FastScatterBubbleSubplotAggregation, BubbleRows>();

/** @internal The same with all columns filled, so that it stays as it is when the caller writes to the data afterwards. */
export function snapshotAggregation<T extends FastScatterAggregationSet>(aggregation: T): T {
  const result = { ...aggregation, subplots: aggregation.subplots.map((subplot) => ({ ...subplot })) } as T;
  result.metrics = { ...aggregation.metrics, resultBytes: getFastScatterAggregationByteLength(result) };
  return result;
}

/** @internal Like {@link buildFastScatterBubbleAggregation}, with pauses and at most `limit` bubbles per subplot. */
export function* countBubbleAggregation(
  columns: BubbleColumns, request: FastScatterBubbleAggregationRequest, limit: number, cache = new BubbleCache(false),
  finder?: RepeatedRowFinder,
): RowWork<FastScatterBubbleAggregationSet> {
  const clock = new WorkClock();
  const xRange = normalizeRange(request.xRange);
  const hoverRows = findSourceRows(columns, normalizeOptionalSourceIndex(request.hoverSourceIndex));
  const subplots: FastScatterBubbleSubplotAggregation[] = [];
  for (const subplot of request.subplots) {
    const { plotHeightPx, plotId, plotWidthPx, yKey, yRange } = subplot;
    const yValues = columns.y[yKey];
    if (yValues === undefined) {
      subplots.push(createEmptyBubbleAggregation(subplot));
      continue;
    }
    const { all, bubbles: { keys, ...bubbles }, places } = yield* clock.measure(cache.collect(
      columns, yValues, getRows(request, 'selectedSourceIndices'),
      { hoverRows, limit: Math.max(1, Math.floor(limit)), plotHeightPx, plotId, plotWidthPx, xRange, yKey, yRange }, finder,
    ));
    const rows = new BubbleRows(columns, yValues, places, keys, bubbles.counts);
    const aggregation = withLazyColumns<FastScatterBubbleSubplotAggregation>(
      { ...bubbles, plotId, yKey },
      {
        ...createMembership(bubbles.counts, (offsets) => rows.list(offsets)),
        representativeColor: () => rows.getFirstRows().map((row) =>
          readPackedColorAtPoint(columns.color, columns.colorFormat, row)),
      },
    );
    bubbleRows.set(aggregation, rows);
    if (all !== null) setAllBubbles(aggregation, all);
    subplots.push(aggregation);
  }
  const result: FastScatterBubbleAggregationSet = {
    kind: 'bubble',
    metrics: { aggregateBuildMs: 0, resultBytes: 0 },
    pointCount: columns.x.length,
    subplots,
    totalAggregateCount: subplots.reduce((total, { totalAggregateCount }) => total + totalAggregateCount, 0),
  };
  result.metrics.resultBytes = getFastScatterAggregationByteLength(result);
  result.metrics.aggregateBuildMs = clock.workMs;
  return result;
}

export function buildFastScatterHeatmapAggregation(
  columns: HeatmapColumns,
  request: FastScatterHeatmapAggregationRequest,
): FastScatterHeatmapAggregationSet {
  return snapshotAggregation(runNow(countHeatmapAggregation(columns, request)));
}

/**
 * @internal Like {@link buildFastScatterHeatmapAggregation}, with a chance to pause every few thousand rows.
 * `countedByPlot` keeps the last heat map of each plot, whose rows stay as they are.
 */
export function* countHeatmapAggregation(
  columns: HeatmapColumns, request: FastScatterHeatmapAggregationRequest, selectedRows = new SelectedRows(),
  countedByPlot = new Map<string, CountedHeatmapRows>(),
  counter?: HeatmapCounter,
): RowWork<FastScatterHeatmapAggregationSet> {
  const clock = new WorkClock();
  const hoverRows = findSourceRows(columns, normalizeOptionalSourceIndex(request.hoverSourceIndex));
  const xRange = normalizeRange(request.xRange);
  const heatBinPx = normalizeHeatBinPx(request.heatBinPx);
  const subplots: FastScatterHeatmapSubplotAggregation[] = [];
  for (const subplot of request.subplots) {
    const plotWidthPx = normalizePlotPixelSize(subplot.plotWidthPx);
    const plotHeightPx = normalizePlotPixelSize(subplot.plotHeightPx);
    const yRange = normalizeRange(subplot.yRange);
    const grid = {
      xBinCount: Math.max(1, Math.ceil(plotWidthPx / heatBinPx)),
      xRange,
      yBinCount: Math.max(1, Math.ceil(plotHeightPx / heatBinPx)),
      yRange,
    };
    const plotKey = JSON.stringify([subplot.plotId, subplot.yKey]);
    const { attach, counted, ...counts } = yield* clock.measure(countHeatmapRows(
      columns, columns.y[subplot.yKey], grid, getRows(request, 'selectedSourceIndices'), selectedRows, hoverRows, countedByPlot.get(plotKey),
      counter && ((rows) => counter(subplot.yKey, rows)),
    ));
    if (counted !== undefined) countedByPlot.set(plotKey, counted);
    const aggregation: FastScatterHeatmapSubplotAggregation = withLazyColumns<FastScatterHeatmapSubplotAggregation>({
      ...counts,
      ...grid,
      cellCount: grid.xBinCount * grid.yBinCount,
      heatBinPx,
      plotHeightPx,
      plotId: subplot.plotId,
      plotWidthPx,
      xBinSize: getBinSize(xRange, grid.xBinCount),
      yBinSize: getBinSize(yRange, grid.yBinCount),
      yKey: subplot.yKey,
    }, createMembership(counts.counts, (offsets) => listHeatmapRows(aggregation, offsets)));
    attach(aggregation);
    subplots.push(aggregation);
  }
  const result: FastScatterHeatmapAggregationSet = {
    kind: 'heatmap',
    metrics: { aggregateBuildMs: 0, resultBytes: 0 },
    pointCount: columns.x.length,
    subplots,
    totalCellCount: subplots.reduce((total, { cellCount }) => total + cellCount, 0),
    totalPopulatedCellCount: subplots.reduce((total, { populatedCellCount }) => total + populatedCellCount, 0),
  };
  result.metrics.resultBytes = getFastScatterAggregationByteLength(result);
  result.metrics.aggregateBuildMs = clock.workMs;
  return result;
}

type LazyColumn = 'membershipCounts' | 'membershipOffsets' | 'representativeColor' | 'sourceIndices';

/**
 * Adds columns that are only computed when somebody reads them for the first
 * time. A chart needs the counts for every view, but the rows behind them hardly ever.
 */
function withLazyColumns<T extends object>(
  known: Omit<T, LazyColumn>, columns: Record<Extract<keyof T, LazyColumn>, (this: T) => Uint32Array>,
): T {
  const result = { ...known } as T;
  for (const key of Object.keys(columns) as Extract<keyof T, LazyColumn>[]) {
    let value: Uint32Array | undefined;
    Object.defineProperty(result, key, {
      configurable: true,
      enumerable: true,
      get() {
        value ??= columns[key].call(result);
        // A result that the app has frozen keeps the getter.
        if (Object.getOwnPropertyDescriptor(result, key)!.configurable) {
          Object.defineProperty(result, key, { configurable: true, enumerable: true, value, writable: true });
        }
        return value;
      },
    });
  }
  return result;
}

function createMembership(counts: Uint32Array, list: (offsets: Uint32Array) => Uint32Array) {
  return {
    membershipCounts: () => counts.slice(),
    membershipOffsets: () => {
      const offsets = new Uint32Array(counts.length);
      for (let index = 1; index < offsets.length; index += 1) offsets[index] = offsets[index - 1]! + counts[index - 1]!;
      return offsets;
    },
    sourceIndices(this: { membershipOffsets: Uint32Array }) {
      return list(this.membershipOffsets);
    },
  };
}

/** Columns that nobody has read yet take no memory. */
function getLazyByteLength(result: object, keys: readonly LazyColumn[]): number {
  return keys.reduce((total, key) => {
    const column: unknown = Object.getOwnPropertyDescriptor(result, key)?.value;
    return column instanceof Uint32Array ? total + column.byteLength : total;
  }, 0);
}

/** Adds up the time between pauses. */
class WorkClock {
  workMs = 0;

  *measure<T>(work: RowWork<T>): RowWork<T> {
    for (;;) {
      const startedAt = performance.now();
      const step = work.next();
      this.workMs += performance.now() - startedAt;
      if (step.done === true) return step.value;
      yield step.value;
    }
  }
}

/** The shown rows with a source index. */
function findSourceRows(
  { activeMask, sourceIndex, x }: Pick<FastScatterPointColumns, 'activeMask' | 'sourceIndex' | 'x'>, source: number | null,
): number[] {
  if (source === null) return [];
  const rows: number[] = [];
  if (sourceIndex === undefined) rows.push(source);
  else for (let row = sourceIndex.indexOf(source); row >= 0; row = sourceIndex.indexOf(source, row + 1)) rows.push(row);
  return rows.filter((row) => row < x.length && clientRowIsActive(activeMask, row));
}

export function materializeFastScatterBubbleSourceIndices(
  aggregation: FastScatterBubbleSubplotAggregation,
  aggregateIndex: number,
): Uint32Array {
  const membership = getFastScatterBubbleAggregateMembershipSpan(
    aggregation,
    aggregateIndex,
  );

  if (membership === null) {
    return new Uint32Array(0);
  }

  return aggregation.sourceIndices.subarray(
    membership.offset,
    membership.offset + membership.count,
  );
}

export function materializeFastScatterHeatmapCellSourceIndices(
  aggregation: FastScatterHeatmapSubplotAggregation,
  cellIndex: number,
): Uint32Array {
  const membership = getFastScatterHeatmapCellMembershipSpan(aggregation, cellIndex);

  if (membership === null) {
    return new Uint32Array(0);
  }

  return aggregation.sourceIndices.subarray(
    membership.offset,
    membership.offset + membership.count,
  );
}

export function getFastScatterBubbleAggregateMembershipSpan(
  aggregation: FastScatterBubbleSubplotAggregation,
  aggregateIndex: number,
): FastScatterAggregationMembershipSpan | null {
  if (aggregateIndex < 0 || aggregateIndex >= aggregation.aggregateCount) {
    return null;
  }

  return createMembershipSpan(
    aggregation, aggregateIndex, bubbleRows.get(aggregation)?.getBounds(aggregateIndex) ?? null,
  );
}

export function getFastScatterHeatmapCellMembershipSpan(
  aggregation: FastScatterHeatmapSubplotAggregation,
  cellIndex: number,
): FastScatterAggregationMembershipSpan | null {
  if (cellIndex < 0 || cellIndex >= aggregation.cellCount) {
    return null;
  }

  return createMembershipSpan(aggregation, cellIndex, getHeatmapCellBounds(aggregation, cellIndex));
}

/** @internal The lowest source indices of a bubble. */
export function getFirstBubbleSourceIndices(
  aggregation: FastScatterBubbleSubplotAggregation, aggregateIndex: number, limit: number,
): Uint32Array {
  const first = bubbleRows.get(aggregation)?.getFirst(aggregateIndex, limit);
  if (first != null) return first;
  const offset = aggregation.membershipOffsets[aggregateIndex] ?? 0;
  return aggregation.sourceIndices.subarray(
    offset, offset + Math.min(limit, aggregation.membershipCounts[aggregateIndex] ?? 0),
  );
}

export function getFastScatterBubbleAggregateAxisBounds(
  aggregation: FastScatterBubbleSubplotAggregation,
  aggregateIndex: number,
): FastScatterBubbleAggregateAxisBounds | null {
  if (aggregateIndex < 0 || aggregateIndex >= aggregation.aggregateCount) {
    return null;
  }

  const centerX = aggregation.centerX[aggregateIndex];
  const centerY = aggregation.centerY[aggregateIndex];

  if (!Number.isFinite(centerX) || !Number.isFinite(centerY)) {
    return null;
  }

  return {
    x: {
      center: centerX,
      max: centerX,
      min: centerX,
    },
    y: {
      center: centerY,
      max: centerY,
      min: centerY,
    },
  };
}

export function getFastScatterHeatmapCellAxisBounds(
  aggregation: FastScatterHeatmapSubplotAggregation,
  location: FastScatterHeatmapCellLocation | number,
): FastScatterHeatmapCellAxisBounds | null {
  const cellLocation =
    typeof location === 'number'
      ? createHeatmapCellLocationFromCellIndex(aggregation, location)
      : location;

  if (cellLocation === null) {
    return null;
  }

  const x = getHeatmapBinAxisRange(
    aggregation.xRange,
    aggregation.xBinCount,
    cellLocation.xBin,
  );
  const y = getHeatmapBinAxisRange(
    aggregation.yRange,
    aggregation.yBinCount,
    cellLocation.yBin,
  );

  if (x === null || y === null) {
    return null;
  }

  return {
    cellIndex: cellLocation.cellIndex,
    x,
    xBin: cellLocation.xBin,
    y,
    yBin: cellLocation.yBin,
  };
}

export function locateFastScatterHeatmapCellAtAxisValue(
  aggregation: FastScatterHeatmapSubplotAggregation,
  xValue: number,
  yValue: number,
): FastScatterHeatmapCellLocation | null {
  if (!Number.isFinite(xValue) || !Number.isFinite(yValue)) {
    return null;
  }

  const xRange = normalizeRange(aggregation.xRange);
  const yRange = normalizeRange(aggregation.yRange);

  if (
    xValue < xRange.min ||
    xValue > xRange.max ||
    yValue < yRange.min ||
    yValue > yRange.max
  ) {
    return null;
  }

  return createHeatmapCellLocation(
    getBinIndex(xValue, xRange, aggregation.xBinCount),
    getBinIndex(yValue, yRange, aggregation.yBinCount),
    aggregation.xBinCount,
  );
}

export function locateFastScatterHeatmapCellAtPixel(
  aggregation: FastScatterHeatmapSubplotAggregation,
  plotPixelX: number,
  plotPixelY: number,
): FastScatterHeatmapCellLocation | null {
  if (!Number.isFinite(plotPixelX) || !Number.isFinite(plotPixelY)) {
    return null;
  }

  if (
    plotPixelX < 0 ||
    plotPixelX > aggregation.plotWidthPx ||
    plotPixelY < 0 ||
    plotPixelY > aggregation.plotHeightPx
  ) {
    return null;
  }

  const xBin = getPixelBinIndex(
    plotPixelX,
    aggregation.plotWidthPx,
    aggregation.xBinCount,
  );
  // Invert the coordinate before flooring. Exact cell edges belong to
  // the upper bin, just as in data-space aggregation.
  const yBin = getPixelBinIndex(
    aggregation.plotHeightPx - plotPixelY,
    aggregation.plotHeightPx,
    aggregation.yBinCount,
  );

  return createHeatmapCellLocation(xBin, yBin, aggregation.xBinCount);
}

export function getFastScatterAggregationByteLength(
  aggregation: FastScatterAggregationSet,
): number {
  if (aggregation.kind === 'bubble') {
    let total = 0;

    for (const subplot of aggregation.subplots) {
      total +=
        subplot.centerX.byteLength +
        subplot.centerY.byteLength +
        subplot.counts.byteLength +
        subplot.hovered.byteLength +
        subplot.selectedCounts.byteLength +
        getLazyByteLength(subplot, ['membershipCounts', 'membershipOffsets', 'representativeColor', 'sourceIndices']);
    }

    return total;
  }

  let total = 0;

  for (const subplot of aggregation.subplots) {
    total +=
      subplot.counts.byteLength +
      subplot.hovered.byteLength +
      subplot.selectedCounts.byteLength +
      getLazyByteLength(subplot, ['membershipCounts', 'membershipOffsets', 'sourceIndices']);
  }

  return total;
}

export function collectFastScatterAggregationTransferables(
  aggregation: FastScatterAggregationSet,
): Transferable[] {
  const buffers = new Set<ArrayBuffer>();

  if (aggregation.kind === 'bubble') {
    for (const subplot of aggregation.subplots) {
      maybeAddTransferableBuffer(buffers, subplot.centerX.buffer);
      maybeAddTransferableBuffer(buffers, subplot.centerY.buffer);
      maybeAddTransferableBuffer(buffers, subplot.counts.buffer);
      maybeAddTransferableBuffer(buffers, subplot.hovered.buffer);
      maybeAddTransferableBuffer(buffers, subplot.membershipCounts.buffer);
      maybeAddTransferableBuffer(buffers, subplot.membershipOffsets.buffer);
      maybeAddTransferableBuffer(buffers, subplot.representativeColor.buffer);
      maybeAddTransferableBuffer(buffers, subplot.selectedCounts.buffer);
      maybeAddTransferableBuffer(buffers, subplot.sourceIndices.buffer);
    }
  } else {
    for (const subplot of aggregation.subplots) {
      maybeAddTransferableBuffer(buffers, subplot.counts.buffer);
      maybeAddTransferableBuffer(buffers, subplot.hovered.buffer);
      maybeAddTransferableBuffer(buffers, subplot.membershipCounts.buffer);
      maybeAddTransferableBuffer(buffers, subplot.membershipOffsets.buffer);
      maybeAddTransferableBuffer(buffers, subplot.selectedCounts.buffer);
      maybeAddTransferableBuffer(buffers, subplot.sourceIndices.buffer);
    }
  }

  return Array.from(buffers);
}

/** Reads the list of all rows only if the first and last one are not known without it. */
function createMembershipSpan(
  aggregation: FastScatterBubbleSubplotAggregation | FastScatterHeatmapSubplotAggregation, index: number,
  known: { readonly max: number; readonly min: number } | null,
): FastScatterAggregationMembershipSpan {
  const offset = aggregation.membershipOffsets[index] ?? 0;
  const count = aggregation.membershipCounts[index] ?? 0;
  if (count === 0) return { count, maxSourceIndex: null, minSourceIndex: null, offset };
  return {
    count,
    maxSourceIndex: known?.max ?? aggregation.sourceIndices[offset + count - 1] ?? null,
    minSourceIndex: known?.min ?? aggregation.sourceIndices[offset] ?? null,
    offset,
  };
}

function createEmptyBubbleAggregation(
  subplot: FastScatterAggregationSubplotRequest,
): FastScatterBubbleSubplotAggregation {
  return {
    aggregateCount: 0,
    centerX: new Float64Array(0),
    centerY: new Float64Array(0),
    counts: new Uint32Array(0),
    hovered: new Uint8Array(0),
    membershipCounts: new Uint32Array(0),
    membershipOffsets: new Uint32Array(0),
    plotId: subplot.plotId,
    representativeColor: new Uint32Array(0),
    selectedCounts: new Uint32Array(0),
    singletonCount: 0,
    sourceIndices: new Uint32Array(0),
    totalAggregateCount: 0,
    yKey: subplot.yKey,
  };
}

function createHeatmapCellLocation(
  xBin: number,
  yBin: number,
  xBinCount: number,
): FastScatterHeatmapCellLocation {
  return {
    cellIndex: yBin * xBinCount + xBin,
    xBin,
    yBin,
  };
}

function createHeatmapCellLocationFromCellIndex(
  aggregation: FastScatterHeatmapSubplotAggregation,
  cellIndex: number,
): FastScatterHeatmapCellLocation | null {
  if (cellIndex < 0 || cellIndex >= aggregation.cellCount) {
    return null;
  }

  return {
    cellIndex,
    xBin: cellIndex % aggregation.xBinCount,
    yBin: Math.floor(cellIndex / aggregation.xBinCount),
  };
}

function readPackedColorAtPoint(
  color: FastScatterColorArray | undefined,
  colorFormat: FastScatterPointColumns['colorFormat'],
  pointIndex: number,
): number {
  if (color === undefined) {
    return DEFAULT_PACKED_COLOR;
  }

  if (color instanceof Uint32Array) {
    if (colorFormat !== 'rgba32') {
      throw new Error('Fast scatter Uint32 color columns must use rgba32 format.');
    }

    return color[pointIndex] ?? DEFAULT_PACKED_COLOR;
  }

  if (colorFormat !== undefined && colorFormat !== 'rgba8') {
    throw new Error('Fast scatter Uint8 color columns must use rgba8 format.');
  }

  const offset = pointIndex * 4;
  const red = color[offset] ?? 255;
  const green = color[offset + 1] ?? 255;
  const blue = color[offset + 2] ?? 255;
  const alpha = color[offset + 3] ?? 255;

  return (((red << 24) | (green << 16) | (blue << 8) | alpha) >>> 0);
}

function maybeAddTransferableBuffer(
  buffers: Set<ArrayBuffer>,
  buffer: ArrayBufferLike,
): void {
  if (buffer instanceof ArrayBuffer) {
    buffers.add(buffer);
  }
}

function normalizeOptionalSourceIndex(sourceIndex: number | null | undefined): number | null {
  if (sourceIndex === null || sourceIndex === undefined) {
    return null;
  }

  return normalizeSourceIndex(sourceIndex, 0);
}

function normalizeRange(range: { readonly max: number; readonly min: number }): FastScatterRange {
  if (!Number.isFinite(range.min) || !Number.isFinite(range.max)) {
    return { min: 0, max: 0 };
  }

  return range.min <= range.max
    ? { max: range.max, min: range.min }
    : { max: range.min, min: range.max };
}

function normalizeHeatBinPx(heatBinPx: number): number {
  if (!Number.isFinite(heatBinPx) || heatBinPx <= 0) {
    return 1;
  }

  return Math.max(1, Math.floor(heatBinPx));
}

function normalizePlotPixelSize(plotPixelSize: number): number {
  if (!Number.isFinite(plotPixelSize) || plotPixelSize <= 0) {
    return 1;
  }

  return Math.max(1, Math.floor(plotPixelSize));
}

function normalizeSourceIndex(sourceIndex: number, offset: number): number {
  if (
    !Number.isSafeInteger(sourceIndex) ||
    sourceIndex < 0 ||
    sourceIndex > 0xffffffff
  ) {
    throw new Error(
      `Scatter-fast aggregation source index at offset ${offset} must fit in Uint32.`,
    );
  }

  return sourceIndex;
}

function getBinSize(range: FastScatterRange, binCount: number): number {
  const span = range.max - range.min;

  if (!Number.isFinite(span) || span <= 0 || binCount <= 0) {
    return 0;
  }

  return span / binCount;
}

function getHeatmapBinAxisRange(
  range: FastScatterRange,
  binCount: number,
  binIndex: number,
): FastScatterAggregateAxisRange | null {
  if (binCount <= 0 || binIndex < 0 || binIndex >= binCount) {
    return null;
  }

  const normalizedRange = normalizeRange(range);
  const binSize = getBinSize(normalizedRange, binCount);

  if (!Number.isFinite(binSize) || binSize <= 0) {
    return {
      center: normalizedRange.min,
      max: normalizedRange.min,
      min: normalizedRange.min,
    };
  }

  const min = normalizedRange.min + binSize * binIndex;
  const max =
    binIndex === binCount - 1 ? normalizedRange.max : normalizedRange.min + binSize * (binIndex + 1);

  return {
    center: (min + max) / 2,
    max,
    min,
  };
}

/** @internal */
export function getBinIndex(value: number, range: FastScatterRange, binCount: number): number {
  if (binCount <= 1) {
    return 0;
  }

  const span = range.max - range.min;

  if (!Number.isFinite(span) || span <= 0) {
    return 0;
  }

  if (value <= range.min) {
    return 0;
  }

  if (value >= range.max) {
    return binCount - 1;
  }

  return Math.min(binCount - 1, Math.max(0, Math.floor(((value - range.min) / span) * binCount)));
}

function getPixelBinIndex(pixel: number, sizePx: number, binCount: number): number {
  if (binCount <= 1 || sizePx <= 0) {
    return 0;
  }

  if (pixel <= 0) {
    return 0;
  }

  if (pixel >= sizePx) {
    return binCount - 1;
  }

  return Math.min(binCount - 1, Math.max(0, Math.floor((pixel / sizePx) * binCount)));
}
