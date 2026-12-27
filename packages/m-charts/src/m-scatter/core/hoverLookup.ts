import { getFirstHeatmapSourceIndices } from './heatmap.js';
import { canSearchDirectly, findHoverRows, getHoverGrid, getHoverRows, prepareHoverRows, visitRowsInBox, type HoverBox } from './hoverGrid.js';
import { createXyPointRef as createFastScatterPointRef } from '../../xy-plot/core/pointRef.js';
import {
  getPointIndexAtXOrder, getXRevision, getXScanRange, isScatterXSorted, isSortedXRange, lowerBoundByX, upperBoundByX, withScatterXOrder,
} from './xOrder.js';
import { resolveScatterId } from './sourceSelection.js';
import { clientRowIsActive } from '../../client-data-view/core/chartProjection.js';
import {
  getFastScatterBubbleAggregateMembershipSpan,
  getFirstBubbleSourceIndices,
  getFastScatterHeatmapCellAxisBounds,
  getFastScatterHeatmapCellMembershipSpan,
  locateFastScatterHeatmapCellAtPixel,
  type FastScatterAggregateAxisRange,
  type FastScatterAggregationMembershipSpan,
} from './aggregation.js';
import {
  axisToPixel,
  pixelToAxis,
  type FastScatterPlotRect,
} from './transforms.js';
import { findFastScatterPlotRectAtPoint } from './zoom.js';
import type {
  FastScatterAggregationSet,
  FastScatterBubbleSubplotAggregation,
  FastScatterCanvasPoint,
  FastScatterCompactHoverIndex,
  FastScatterHeatmapSubplotAggregation,
  FastScatterHoverGridIndex,
  FastScatterHoverIndexSet,
  FastScatterPlotSpec,
  FastScatterPointColumns,
  FastScatterPointRef,
  FastScatterRange,
  FastScatterViewport,
} from './types.js';

export interface FastScatterNearestPointLookupInput {
  readonly columns: Pick<
    FastScatterPointColumns,
    | 'activeMask'
    | 'ids'
    | 'recordIdentityBySourceIndex'
    | 'sourceIndex'
    | 'tableBySourceIndex'
    | 'x'
    | 'xOrder'
    | 'y'
  >;
  readonly maxDistanceCssPx: number;
  readonly hoverIndex?: FastScatterHoverIndexSet | null;
  readonly isPointEligible?: (pointIndex: number, plotId: string) => boolean;
  readonly plotRects: readonly FastScatterPlotRect[];
  readonly pointerCssX: number;
  readonly pointerCssY: number;
  readonly spec: FastScatterPlotSpec;
  readonly viewport: FastScatterViewport;
}

export interface CreateFastScatterHoverIndexOptions {
  readonly targetPointsPerCell?: number;
  readonly xBinCount?: number;
  readonly yBinCount?: number;
  readonly yKeys?: readonly string[];
}

export interface CreateFastScatterCompactHoverIndexOptions {
  readonly blockSize?: number;
  readonly sortedX?: boolean;
  readonly yBinCount?: number;
  readonly yDomainByKey?: Readonly<Record<string, { max: number; min: number }>>;
  readonly yieldInterval?: number;
  readonly yKeys?: readonly string[];
}

/** Looking at more rows than this for one hover takes a grid. */
const MAX_SCANNED_ROWS = 100_000;
const COMPACT_HOVER_INVALID_BIN = 0xff;
const OVERVIEW_REPRESENTATIVE_BLOCK_SIZE = 4_096;
const OVERVIEW_CATEGORY_LIMIT = 16;

export async function createFastScatterCompactHoverIndex(
  columns: Pick<FastScatterPointColumns, 'x' | 'xOrder' | 'y'>,
  options: CreateFastScatterCompactHoverIndexOptions = {},
): Promise<FastScatterHoverIndexSet> {
  const pointCount = columns.x.length;
  const compactByYKey: Record<string, FastScatterCompactHoverIndex> = {};
  const blockSize = clampInteger(options.blockSize ?? 256, 32, 4096);
  const requestedYBinCount = clampInteger(options.yBinCount ?? 255, 8, 255);
  const yieldInterval = Math.max(1, Math.floor(options.yieldInterval ?? 250_000)) || 250_000;
  const revision = getXRevision(columns.x);
  const xSorted = columns.xOrder === undefined && (
    options.sortedX === true ||
    await isNondecreasingFiniteAsync(columns.x, yieldInterval)
  );
  if (!xSorted) {
    return { compactByYKey, gridsByYKey: {}, pointCount };
  }
  // The compact index already checked X. Reuse that result on first hover, unless the app changed the values meanwhile.
  if (getXRevision(columns.x) === revision) withScatterXOrder(columns, true);

  for (const yKey of options.yKeys ?? Object.keys(columns.y)) {
    const y = columns.y[yKey];
    if (y === undefined || y.length !== pointCount) continue;
    const requestedDomain = options.yDomainByKey?.[yKey];
    const yDomain =
      requestedDomain !== undefined &&
      Number.isFinite(requestedDomain.min) &&
      Number.isFinite(requestedDomain.max) &&
      requestedDomain.max >= requestedDomain.min
        ? requestedDomain
        : await finiteDomainAsync(y, yieldInterval);
    if (yDomain === null) continue;
    const reuseIntegerBins = y instanceof Uint8Array && yDomain.min === 0 &&
      Number.isInteger(yDomain.max) && yDomain.max >= 0 && yDomain.max < 255;
    const yBinCount = reuseIntegerBins
      ? Math.max(1, Math.floor(yDomain.max) + 1)
      : requestedYBinCount;
    const occupancyWordsPerBlock = Math.ceil(yBinCount / 32);
    const yBins = reuseIntegerBins ? y : new Uint8Array(pointCount);
    if (!reuseIntegerBins) yBins.fill(COMPACT_HOVER_INVALID_BIN);
    const blockCount = Math.ceil(pointCount / blockSize);
    const blockOccupancy = new Uint32Array(blockCount * occupancyWordsPerBlock);
    const overviewIndices: number[] = [];
    const categoryFirstIndex = y instanceof Uint8Array ? new Int32Array(256) : null;
    categoryFirstIndex?.fill(-1);
    let overviewBlock = -1;
    let overviewCategoryCount = 0;
    let overviewCategoryOverflow = false;
    let overviewMinIndex = -1;
    let overviewMinValue = Number.POSITIVE_INFINITY;
    let overviewMaxIndex = -1;
    let overviewMaxValue = Number.NEGATIVE_INFINITY;
    const finishOverviewBlock = () => {
      const blockIndices: number[] = [];
      if (categoryFirstIndex !== null && !overviewCategoryOverflow) {
        for (const pointIndex of categoryFirstIndex) {
          if (pointIndex >= 0) blockIndices.push(pointIndex);
        }
      } else {
        if (overviewMinIndex >= 0) blockIndices.push(overviewMinIndex);
        if (overviewMaxIndex >= 0 && overviewMaxIndex !== overviewMinIndex) {
          blockIndices.push(overviewMaxIndex);
        }
      }
      blockIndices.sort((left, right) => left - right);
      overviewIndices.push(...blockIndices);
    };
    for (let pointIndex = 0; pointIndex < pointCount; pointIndex += 1) {
      const value = y[pointIndex];
      if (Number.isFinite(value)) {
        const nextOverviewBlock = Math.floor(pointIndex / OVERVIEW_REPRESENTATIVE_BLOCK_SIZE);
        if (nextOverviewBlock !== overviewBlock) {
          if (overviewBlock >= 0) finishOverviewBlock();
          overviewBlock = nextOverviewBlock;
          overviewCategoryCount = 0;
          overviewCategoryOverflow = false;
          overviewMinIndex = -1;
          overviewMinValue = Number.POSITIVE_INFINITY;
          overviewMaxIndex = -1;
          overviewMaxValue = Number.NEGATIVE_INFINITY;
          categoryFirstIndex?.fill(-1);
        }
        if (value! < overviewMinValue) {
          overviewMinValue = value!;
          overviewMinIndex = pointIndex;
        }
        if (value! > overviewMaxValue) {
          overviewMaxValue = value!;
          overviewMaxIndex = pointIndex;
        }
        if (categoryFirstIndex !== null && !overviewCategoryOverflow) {
          const category = value! & 0xff;
          if (categoryFirstIndex[category] === -1) {
            categoryFirstIndex[category] = pointIndex;
            overviewCategoryCount += 1;
            overviewCategoryOverflow = overviewCategoryCount > OVERVIEW_CATEGORY_LIMIT;
          }
        }
        const yBin = reuseIntegerBins
          ? value!
          : gridBinIndex(value!, yDomain.min, yDomain.max, yBinCount);
        if (!reuseIntegerBins) yBins[pointIndex] = yBin;
        const wordIndex =
          Math.floor(pointIndex / blockSize) * occupancyWordsPerBlock + (yBin >>> 5);
        blockOccupancy[wordIndex] =
          ((blockOccupancy[wordIndex] ?? 0) | (1 << (yBin & 31))) >>> 0;
      }
      if (pointIndex > 0 && pointIndex % yieldInterval === 0) await yieldToHost();
    }
    if (overviewBlock >= 0) finishOverviewBlock();
    compactByYKey[yKey] = {
      blockOccupancy,
      blockSize,
      occupancyWordsPerBlock,
      overviewIndices: Uint32Array.from(overviewIndices),
      yBinCount,
      yBins,
      yKey,
      yMax: yDomain.max,
      yMin: yDomain.min,
    };
    await yieldToHost();
  }
  return { compactByYKey, gridsByYKey: {}, pointCount };
}

export function createFastScatterHoverIndex(
  columns: Pick<FastScatterPointColumns, 'x' | 'y'>,
  options: CreateFastScatterHoverIndexOptions = {},
): FastScatterHoverIndexSet {
  const pointCount = columns.x.length;
  const targetPointsPerCell = Math.max(1, Math.floor(options.targetPointsPerCell ?? 24));
  const defaultCellCount = Math.max(1, Math.ceil(pointCount / targetPointsPerCell));
  // Scatter plots are normally much wider than they are tall, and time-series
  // data can be concentrated into a narrow Y band. Favor fine X buckets so a
  // center-cell nearest-neighbor query remains bounded in that common case.
  const defaultXBinCount = clampInteger(defaultCellCount, 1, 2048);
  const defaultYBinCount = clampInteger(Math.ceil(defaultCellCount / defaultXBinCount), 1, 1024);
  const xBinCount = clampInteger(options.xBinCount ?? defaultXBinCount, 1, 4096);
  const yBinCount = clampInteger(options.yBinCount ?? defaultYBinCount, 1, 2048);
  const xDomain = finiteDomain(columns.x);
  const requestedYKeys = options.yKeys ?? Object.keys(columns.y);
  const gridsByYKey: Record<string, FastScatterHoverGridIndex> = {};

  if (xDomain === null || pointCount === 0) {
    return { gridsByYKey, pointCount };
  }

  for (const yKey of requestedYKeys) {
    const y = columns.y[yKey];
    const yDomain = y === undefined ? null : finiteDomain(y);
    if (y === undefined || y.length !== pointCount || yDomain === null) {
      continue;
    }

    const cellCount = xBinCount * yBinCount;
    const counts = new Uint32Array(cellCount);
    let indexedPointCount = 0;
    for (let pointIndex = 0; pointIndex < pointCount; pointIndex += 1) {
      const xValue = columns.x[pointIndex];
      const yValue = y[pointIndex];
      if (!Number.isFinite(xValue) || !Number.isFinite(yValue)) continue;
      counts[gridCellIndex(xValue, yValue, xDomain, yDomain, xBinCount, yBinCount)] += 1;
      indexedPointCount += 1;
    }

    const cellOffsets = new Uint32Array(cellCount + 1);
    for (let cellIndex = 0; cellIndex < cellCount; cellIndex += 1) {
      cellOffsets[cellIndex + 1] = cellOffsets[cellIndex] + counts[cellIndex];
    }
    const writeOffsets = cellOffsets.slice(0, cellCount);
    const pointIndices = new Uint32Array(indexedPointCount);
    for (let pointIndex = 0; pointIndex < pointCount; pointIndex += 1) {
      const xValue = columns.x[pointIndex];
      const yValue = y[pointIndex];
      if (!Number.isFinite(xValue) || !Number.isFinite(yValue)) continue;
      const cellIndex = gridCellIndex(
        xValue,
        yValue,
        xDomain,
        yDomain,
        xBinCount,
        yBinCount,
      );
      pointIndices[writeOffsets[cellIndex]++] = pointIndex;
    }

    gridsByYKey[yKey] = {
      cellOffsets,
      pointIndices,
      xBinCount,
      xMax: xDomain.max,
      xMin: xDomain.min,
      yBinCount,
      yKey,
      yMax: yDomain.max,
      yMin: yDomain.min,
    };
  }

  return { gridsByYKey, pointCount };
}

export interface FastScatterNearestPointLookupDiagnostics {
  readonly candidateCount: number;
  readonly durationMs: number;
  readonly plotId: string | null;
  readonly scanEndIndex: number;
  readonly scanStartIndex: number;
  readonly yKey: string | null;
}

export interface FastScatterNearestPointHit {
  readonly canvasPoint: FastScatterCanvasPoint;
  readonly distancePx: number;
  readonly point: FastScatterPointRef;
  readonly pointIndex: number;
}

export interface FastScatterNearestPointLookupResult {
  readonly diagnostics: FastScatterNearestPointLookupDiagnostics;
  readonly hit: FastScatterNearestPointHit | null;
}

export type FastScatterBubbleRadiusResolver =
  | number
  | ((input: {
      aggregateIndex: number;
      count: number;
      plotId: string;
      subplot: FastScatterBubbleSubplotAggregation;
    }) => number);

export interface FastScatterAggregateLookupInput {
  readonly aggregation: FastScatterAggregationSet;
  readonly bubbleMaxRadiusCssPx?: number;
  readonly bubbleRadiusCssPx?: FastScatterBubbleRadiusResolver;
  readonly columns: Pick<FastScatterPointColumns, 'ids' | 'sourceIndex'>;
  readonly plotRects: readonly FastScatterPlotRect[];
  readonly pointerCssX: number;
  readonly pointerCssY: number;
  readonly sampleSize?: number;
  readonly viewport: FastScatterViewport;
}

export interface FastScatterAggregateLookupDiagnostics {
  readonly candidateCount: number;
  readonly durationMs: number;
  readonly plotId: string | null;
  readonly yKey: string | null;
}

export interface FastScatterAggregateHoverHitBase {
  readonly aggregateKind: FastScatterAggregationSet['kind'];
  readonly axis: {
    readonly x: FastScatterAggregateAxisRange;
    readonly y: FastScatterAggregateAxisRange;
  };
  readonly canvasPoint: FastScatterCanvasPoint;
  readonly count: number;
  readonly membership: FastScatterAggregationMembershipSpan;
  readonly plotId: string;
  readonly sampleIds: readonly string[];
  readonly yKey: string;
}

export interface FastScatterBubbleAggregateHoverHit
  extends FastScatterAggregateHoverHitBase {
  readonly aggregateIndex: number;
  readonly aggregateKind: 'bubble';
  readonly distancePx: number;
  readonly radiusCssPx: number;
}

export interface FastScatterHeatmapAggregateHoverHit
  extends FastScatterAggregateHoverHitBase {
  readonly aggregateKind: 'heatmap';
  readonly cellIndex: number;
  readonly xBin: number;
  readonly yBin: number;
}

export type FastScatterAggregateHoverHit =
  | FastScatterBubbleAggregateHoverHit
  | FastScatterHeatmapAggregateHoverHit;

export interface FastScatterAggregateLookupResult {
  readonly diagnostics: FastScatterAggregateLookupDiagnostics;
  readonly hit: FastScatterAggregateHoverHit | null;
}

function isOrderedForHover({ x, xOrder }: Pick<FastScatterPointColumns, 'x' | 'xOrder'>): boolean {
  return x.length <= MAX_SCANNED_ROWS || xOrder !== undefined || isScatterXSorted(x);
}

/** Null when a hover over this column is fast. */
export function prepareScatterHover(
  columns: Pick<FastScatterPointColumns, 'activeMask' | 'sourceIndex' | 'x' | 'xOrder' | 'y'>, yKey: string, box: HoverBox,
  hoverIndex?: FastScatterHoverIndexSet | null,
): Promise<void> | null {
  const yValues = columns.y[yKey];
  const isIndexed = hoverIndex?.pointCount === columns.x.length && hoverIndex.gridsByYKey[yKey] !== undefined;
  if (yValues === undefined || isIndexed || columns.x.length <= MAX_SCANNED_ROWS || columns.xOrder !== undefined) return null;
  const { endIndex, startIndex } = isScatterXSorted(columns.x) ? getXScanRange(columns, box.x) : { endIndex: columns.x.length, startIndex: 0 };
  return endIndex - startIndex <= MAX_SCANNED_ROWS || canSearchDirectly(columns.x, yValues, endIndex - startIndex)
    ? null : prepareHoverRows(columns, yValues, yKey, box, startIndex, endIndex);
}

/** The values that are not farther from the pointer than this. */
export function getHoverBox(
  { heightCssPx, widthCssPx, xCssPx, yCssPx }: FastScatterPlotRect, xRange: FastScatterRange, yRange: FastScatterRange,
  { maxDistanceCssPx, pointerCssX, pointerCssY }: Pick<FastScatterNearestPointLookupInput, 'maxDistanceCssPx' | 'pointerCssX' | 'pointerCssY'>,
): HoverBox {
  const toX = (pixel: number) => pixelToAxis(pixel, xRange, xCssPx, xCssPx + widthCssPx);
  const toY = (pixel: number) => pixelToAxis(pixel, yRange, yCssPx + heightCssPx, yCssPx);
  return {
    x: normalizeRange(toX(pointerCssX - maxDistanceCssPx), toX(pointerCssX + maxDistanceCssPx)),
    y: normalizeRange(toY(pointerCssY + maxDistanceCssPx), toY(pointerCssY - maxDistanceCssPx)),
  };
}

export function lookupFastScatterNearestPoint(
  input: FastScatterNearestPointLookupInput,
): FastScatterNearestPointLookupResult {
  const startedAt = nowMs();
  const emptyDiagnostics = {
    candidateCount: 0,
    plotId: null,
    scanEndIndex: 0,
    scanStartIndex: 0,
    yKey: null,
  };

  if (
    input.columns.x.length === 0 ||
    !Number.isFinite(input.pointerCssX) ||
    !Number.isFinite(input.pointerCssY) ||
    !Number.isFinite(input.maxDistanceCssPx) ||
    input.maxDistanceCssPx < 0
  ) {
    return {
      diagnostics: withDuration(emptyDiagnostics, startedAt),
      hit: null,
    };
  }

  const plotRect = findFastScatterPlotRectAtPoint(
    input.plotRects,
    input.pointerCssX,
    input.pointerCssY,
  );

  if (plotRect === null) {
    return {
      diagnostics: withDuration(emptyDiagnostics, startedAt),
      hit: null,
    };
  }

  const plot = input.spec.plots.find((candidate) => candidate.id === plotRect.id);
  const yRange = input.viewport.yByPlot[plotRect.id];
  const yColumn = plot === undefined ? undefined : input.columns.y[plot.yKey];

  if (plot === undefined || yRange === undefined || yColumn === undefined) {
    return {
      diagnostics: withDuration(
        {
          ...emptyDiagnostics,
          plotId: plotRect.id,
          yKey: plot?.yKey ?? null,
        },
        startedAt,
      ),
      hit: null,
    };
  }

  const rowCount = input.columns.x.length;
  const ownIndex = input.hoverIndex?.pointCount === rowCount ? input.hoverIndex : undefined;
  // Without an order, many rows are only searched one by one until their grid is there.
  const isOrdered = isOrderedForHover(input.columns);
  const ordered = isOrdered ? withScatterXOrder(input.columns) : input.columns;
  if (ordered !== input.columns) input = { ...input, columns: ordered };
  const box = getHoverBox(plotRect, input.viewport.x, yRange, input);
  const { x: xRange, y: hoverYRange } = box;
  const scanStartIndex = isOrdered ? lowerBoundByX(input.columns, xRange.min) : 0;
  const scanEndIndex = isOrdered ? upperBoundByX(input.columns, xRange.max) : rowCount;
  const pointerAxisX = pixelToAxis(
    input.pointerCssX,
    input.viewport.x,
    plotRect.xCssPx,
    plotRect.xCssPx + plotRect.widthCssPx,
  );
  const pointerXIndex = isOrdered ? lowerBoundByX(input.columns, pointerAxisX) : 0;
  const maxDistanceSquared = input.maxDistanceCssPx * input.maxDistanceCssPx;
  let bestHit: FastScatterNearestPointHit | null = null;
  let bestDistanceSquared = Number.POSITIVE_INFINITY;
  let candidateCount = 0;

  const considerPoint = (pointIndex: number): void => {
    if (!clientRowIsActive(input.columns.activeMask, pointIndex) || input.isPointEligible?.(pointIndex, plot.id) === false) {
      return;
    }
    const x = input.columns.x[pointIndex];
    const y = yColumn[pointIndex];

    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return;
    }
    if (x < xRange.min || x > xRange.max || y < hoverYRange.min || y > hoverYRange.max) {
      return;
    }
    candidateCount += 1;

    const canvasX = axisToPixel(
      x,
      input.viewport.x,
      plotRect.xCssPx,
      plotRect.xCssPx + plotRect.widthCssPx,
    );
    const canvasY = axisToPixel(
      y,
      yRange,
      plotRect.yCssPx + plotRect.heightCssPx,
      plotRect.yCssPx,
    );
    const distanceSquared =
      (canvasX - input.pointerCssX) * (canvasX - input.pointerCssX) +
      (canvasY - input.pointerCssY) * (canvasY - input.pointerCssY);

    if (distanceSquared > maxDistanceSquared) {
      return;
    }

    if (
      distanceSquared < bestDistanceSquared ||
      (distanceSquared === bestDistanceSquared &&
        compareTieBreak(input.columns, pointIndex, bestHit?.pointIndex) < 0)
    ) {
      const sourceIndex = input.columns.sourceIndex?.[pointIndex] ?? pointIndex;
      bestDistanceSquared = distanceSquared;
      bestHit = {
        canvasPoint: {
          canvasX,
          canvasY,
        },
        distancePx: Math.sqrt(distanceSquared),
        point: createFastScatterPointRef({
          columns: input.columns,
          fallbackId: input.columns.ids[pointIndex],
          plotId: plot.id,
          sourceIndex,
          x,
          y,
          yKey: plot.yKey,
        }),
        pointIndex,
      };
    }
  };

  const compactHover = input.columns.xOrder === undefined ? ownIndex?.compactByYKey?.[plot.yKey] : undefined;
  const ownGrid = ownIndex?.gridsByYKey[plot.yKey];
  const isLarge = compactHover === undefined && ownGrid === undefined && scanEndIndex - scanStartIndex > MAX_SCANNED_ROWS;
  // Places in an order of their own are no rows.
  const [firstRow, endRow] = input.columns.xOrder === undefined ? [scanStartIndex, scanEndIndex] : [0, rowCount];
  const isDirect = isLarge && canSearchDirectly(input.columns.x, yColumn, endRow - firstRow);
  const builtGrid = isLarge && !isDirect ? getHoverGrid(input.columns, yColumn, plot.yKey) : null;
  const isEligible = input.isPointEligible && ((row: number) => input.isPointEligible!(row, plot.id));
  const prepared = isDirect ? null : getHoverRows(input.columns, yColumn, box);
  // They were found before anybody asked which rows are eligible, so the next ones can be missing.
  const isUsable = prepared !== null && (isEligible === undefined || prepared.rows.every(isEligible));
  const near = !isLarge || builtGrid !== null ? null : (isUsable ? prepared : null) ??
    (isDirect || !isOrdered ? findHoverRows(input.columns, yColumn, box, firstRow, endRow, isEligible) : null);
  const hoverGrid = ownGrid ?? builtGrid?.grid;
  if (compactHover !== undefined) {
    visitFastScatterCompactHoverCandidates(
      compactHover,
      scanStartIndex,
      scanEndIndex,
      pointerXIndex,
      hoverYRange,
      considerPoint,
      (pointIndex) => {
        const x = input.columns.x[pointIndex];
        if (!Number.isFinite(x)) return Number.POSITIVE_INFINITY;
        const canvasX = axisToPixel(
          x,
          input.viewport.x,
          plotRect.xCssPx,
          plotRect.xCssPx + plotRect.widthCssPx,
        );
        const distance = canvasX - input.pointerCssX;
        return distance * distance;
      },
      () => bestDistanceSquared,
    );
  } else if (near !== null) {
    near.rows.forEach(considerPoint);
    visitRowsInBox(input.columns.x, yColumn, box, near.end, rowCount, considerPoint);
  } else if (hoverGrid === undefined) {
    if (input.columns.xOrder === undefined && (isLarge || input.isPointEligible === undefined)) {
      visitNearestSortedXFallbackCandidates(
        input.columns,
        scanStartIndex,
        scanEndIndex,
        pointerXIndex,
        input.pointerCssX,
        input.viewport.x,
        plotRect,
        considerPoint,
        () => bestDistanceSquared,
      );
    } else {
      for (let sortedIndex = scanStartIndex; sortedIndex < scanEndIndex; sortedIndex += 1) {
        considerPoint(getPointIndexAtXOrder(input.columns, sortedIndex));
      }
    }
    // Preserve the established diagnostic definition for the unfiltered X-only fallback.
    if (input.isPointEligible === undefined) {
      candidateCount = scanEndIndex - scanStartIndex;
    }
  } else {
    // Rows that came after the grid.
    if (builtGrid !== null) visitRowsInBox(input.columns.x, yColumn, box, builtGrid.rows, rowCount, considerPoint);
    const pointerAxisY = pixelToAxis(
      input.pointerCssY,
      yRange,
      plotRect.yCssPx + plotRect.heightCssPx,
      plotRect.yCssPx,
    );
    visitFastScatterHoverGridCandidates(
      hoverGrid,
      xRange,
      hoverYRange,
      pointerAxisX,
      pointerAxisY,
      considerPoint,
      (scanned) => {
        if (!Number.isFinite(bestDistanceSquared)) return false;
        let nearestUnscannedDistance = Number.POSITIVE_INFINITY;
        if (scanned.xStart > scanned.queryXStart) {
          const boundaryX = gridBinBoundary(hoverGrid.xMin, hoverGrid.xMax, hoverGrid.xBinCount, scanned.xStart);
          nearestUnscannedDistance = Math.min(
            nearestUnscannedDistance,
            Math.abs(axisToPixel(boundaryX, input.viewport.x, plotRect.xCssPx, plotRect.xCssPx + plotRect.widthCssPx) - input.pointerCssX),
          );
        }
        if (scanned.xEnd < scanned.queryXEnd) {
          const boundaryX = gridBinBoundary(hoverGrid.xMin, hoverGrid.xMax, hoverGrid.xBinCount, scanned.xEnd + 1);
          nearestUnscannedDistance = Math.min(
            nearestUnscannedDistance,
            Math.abs(axisToPixel(boundaryX, input.viewport.x, plotRect.xCssPx, plotRect.xCssPx + plotRect.widthCssPx) - input.pointerCssX),
          );
        }
        if (scanned.yStart > scanned.queryYStart) {
          const boundaryY = gridBinBoundary(hoverGrid.yMin, hoverGrid.yMax, hoverGrid.yBinCount, scanned.yStart);
          nearestUnscannedDistance = Math.min(
            nearestUnscannedDistance,
            Math.abs(axisToPixel(boundaryY, yRange, plotRect.yCssPx + plotRect.heightCssPx, plotRect.yCssPx) - input.pointerCssY),
          );
        }
        if (scanned.yEnd < scanned.queryYEnd) {
          const boundaryY = gridBinBoundary(hoverGrid.yMin, hoverGrid.yMax, hoverGrid.yBinCount, scanned.yEnd + 1);
          nearestUnscannedDistance = Math.min(
            nearestUnscannedDistance,
            Math.abs(axisToPixel(boundaryY, yRange, plotRect.yCssPx + plotRect.heightCssPx, plotRect.yCssPx) - input.pointerCssY),
          );
        }
        return bestDistanceSquared < nearestUnscannedDistance * nearestUnscannedDistance;
      },
    );
  }

  return {
    diagnostics: withDuration(
      {
        candidateCount,
        plotId: plot.id,
        scanEndIndex,
        scanStartIndex,
        yKey: plot.yKey,
      },
      startedAt,
    ),
    hit: bestHit,
  };
}

function visitNearestSortedXFallbackCandidates(
  columns: FastScatterPointColumns,
  scanStartIndex: number,
  scanEndIndex: number,
  pointerXIndex: number,
  pointerCssX: number,
  viewportX: FastScatterRange,
  plotRect: FastScatterPlotRect,
  visit: (pointIndex: number) => void,
  bestDistanceSquared: () => number,
): void {
  let left = Math.min(scanEndIndex - 1, pointerXIndex - 1);
  let right = Math.max(scanStartIndex, pointerXIndex);
  const xDistanceSquared = (pointIndex: number): number => {
    const x = columns.x[pointIndex];
    if (!Number.isFinite(x)) return Number.POSITIVE_INFINITY;
    const canvasX = axisToPixel(
      x!,
      viewportX,
      plotRect.xCssPx,
      plotRect.xCssPx + plotRect.widthCssPx,
    );
    const distance = canvasX - pointerCssX;
    return distance * distance;
  };

  while (left >= scanStartIndex || right < scanEndIndex) {
    const leftDistance = left >= scanStartIndex
      ? xDistanceSquared(left)
      : Number.POSITIVE_INFINITY;
    const rightDistance = right < scanEndIndex
      ? xDistanceSquared(right)
      : Number.POSITIVE_INFINITY;
    const nearestXDistance = Math.min(leftDistance, rightDistance);
    if (nearestXDistance > bestDistanceSquared()) return;
    if (leftDistance <= rightDistance) {
      visit(left);
      left -= 1;
    } else {
      visit(right);
      right += 1;
    }
  }
}

function visitFastScatterCompactHoverCandidates(
  index: FastScatterCompactHoverIndex,
  scanStartIndex: number,
  scanEndIndex: number,
  pointerXIndex: number,
  yRange: { max: number; min: number },
  visit: (pointIndex: number) => void,
  xDistanceSquared: (pointIndex: number) => number,
  bestDistanceSquared: () => number,
): void {
  if (
    scanStartIndex >= scanEndIndex ||
    yRange.max < index.yMin ||
    yRange.min > index.yMax
  ) return;
  const yStart = gridBinIndex(
    Math.max(yRange.min, index.yMin), index.yMin, index.yMax, index.yBinCount,
  );
  const yEnd = gridBinIndex(
    Math.min(yRange.max, index.yMax), index.yMin, index.yMax, index.yBinCount,
  );
  const firstBlock = Math.floor(scanStartIndex / index.blockSize);
  const lastBlock = Math.floor((scanEndIndex - 1) / index.blockSize);
  const visitBlock = (block: number) => {
    if (!compactBlockIntersectsY(index, block, yStart, yEnd)) return;
    const blockStart = block * index.blockSize;
    const start = Math.max(scanStartIndex, blockStart);
    const end = Math.min(scanEndIndex, blockStart + index.blockSize);
    for (let pointIndex = start; pointIndex < end; pointIndex += 1) {
      const yBin = index.yBins[pointIndex]!;
      if (yBin >= yStart && yBin <= yEnd) visit(pointIndex);
    }
  };
  const centerBlock = clampInteger(
    Math.floor(Math.min(scanEndIndex - 1, Math.max(scanStartIndex, pointerXIndex)) / index.blockSize),
    firstBlock,
    lastBlock,
  );
  visitBlock(centerBlock);

  let leftBlock = centerBlock - 1;
  let rightBlock = centerBlock + 1;
  while (leftBlock >= firstBlock || rightBlock <= lastBlock) {
    while (
      leftBlock >= firstBlock &&
      !compactBlockIntersectsY(index, leftBlock, yStart, yEnd)
    ) leftBlock -= 1;
    while (
      rightBlock <= lastBlock &&
      !compactBlockIntersectsY(index, rightBlock, yStart, yEnd)
    ) rightBlock += 1;

    const leftPointIndex = leftBlock < firstBlock
      ? null
      : Math.min(scanEndIndex - 1, (leftBlock + 1) * index.blockSize - 1);
    const rightPointIndex = rightBlock > lastBlock
      ? null
      : Math.max(scanStartIndex, rightBlock * index.blockSize);
    const leftDistance = leftPointIndex === null
      ? Number.POSITIVE_INFINITY
      : xDistanceSquared(leftPointIndex);
    const rightDistance = rightPointIndex === null
      ? Number.POSITIVE_INFINITY
      : xDistanceSquared(rightPointIndex);
    if (bestDistanceSquared() < Math.min(leftDistance, rightDistance)) return;
    if (leftDistance <= rightDistance) {
      if (leftBlock < firstBlock) return;
      visitBlock(leftBlock);
      leftBlock -= 1;
    } else {
      if (rightBlock > lastBlock) return;
      visitBlock(rightBlock);
      rightBlock += 1;
    }
  }
}

function compactBlockIntersectsY(
  index: FastScatterCompactHoverIndex,
  block: number,
  yStart: number,
  yEnd: number,
): boolean {
  const firstWord = yStart >>> 5;
  const lastWord = yEnd >>> 5;
  const occupancyOffset = block * index.occupancyWordsPerBlock;
  for (let word = firstWord; word <= lastWord; word += 1) {
    const lowerMask = word === firstWord
      ? (0xffff_ffff << (yStart & 31)) >>> 0
      : 0xffff_ffff;
    const upperMask = word === lastWord
      ? (0xffff_ffff >>> (31 - (yEnd & 31))) >>> 0
      : 0xffff_ffff;
    if (((index.blockOccupancy[occupancyOffset + word] ?? 0) & lowerMask & upperMask) !== 0) {
      return true;
    }
  }
  return false;
}

export function lookupFastScatterAggregateHit(
  input: FastScatterAggregateLookupInput,
): FastScatterAggregateLookupResult {
  const startedAt = nowMs();
  const emptyDiagnostics = {
    candidateCount: 0,
    plotId: null,
    yKey: null,
  };

  if (
    !Number.isFinite(input.pointerCssX) ||
    !Number.isFinite(input.pointerCssY)
  ) {
    return {
      diagnostics: withDuration(emptyDiagnostics, startedAt),
      hit: null,
    };
  }

  const plotRect = findFastScatterPlotRectAtPoint(
    input.plotRects,
    input.pointerCssX,
    input.pointerCssY,
  );

  if (plotRect === null) {
    return {
      diagnostics: withDuration(emptyDiagnostics, startedAt),
      hit: null,
    };
  }

  if (input.aggregation.kind === 'bubble') {
    const subplot = input.aggregation.subplots.find(
      (candidate) => candidate.plotId === plotRect.id,
    );

    if (subplot === undefined) {
      return {
        diagnostics: withDuration(
          {
            ...emptyDiagnostics,
            plotId: plotRect.id,
          },
          startedAt,
        ),
        hit: null,
      };
    }

    const yRange = input.viewport.yByPlot[plotRect.id];

    if (yRange === undefined) {
      return {
        diagnostics: withDuration(
          {
            candidateCount: subplot.aggregateCount,
            plotId: plotRect.id,
            yKey: subplot.yKey,
          },
          startedAt,
        ),
        hit: null,
      };
    }

    const hit = lookupBubbleAggregateHit(
      subplot,
      input.columns,
      input.pointerCssX,
      input.pointerCssY,
      plotRect,
      input.viewport.x,
      yRange,
      input.bubbleRadiusCssPx ?? 0,
      input.bubbleMaxRadiusCssPx,
      input.sampleSize,
    );

    return {
      diagnostics: withDuration(
        {
          candidateCount: hit.candidateCount,
          plotId: plotRect.id,
          yKey: subplot.yKey,
        },
        startedAt,
      ),
      hit: hit.hit,
    };
  }

  const subplot = input.aggregation.subplots.find(
    (candidate) => candidate.plotId === plotRect.id,
  );

  if (subplot === undefined) {
    return {
      diagnostics: withDuration(
        {
          ...emptyDiagnostics,
          plotId: plotRect.id,
        },
        startedAt,
      ),
      hit: null,
    };
  }

  const plotPixelX =
    ((input.pointerCssX - plotRect.xCssPx) / plotRect.widthCssPx) * subplot.plotWidthPx;
  const plotPixelY =
    ((input.pointerCssY - plotRect.yCssPx) / plotRect.heightCssPx) * subplot.plotHeightPx;
  const location = locateFastScatterHeatmapCellAtPixel(subplot, plotPixelX, plotPixelY);
  const cellCount =
    location === null ? 0 : (subplot.counts[location.cellIndex] ?? 0);
  const hit =
    location === null || cellCount <= 0
      ? null
      : createHeatmapAggregateHoverHit(
          subplot,
          input.columns,
          plotRect,
          location.cellIndex,
          input.sampleSize,
        );

  return {
    diagnostics: withDuration(
      {
        candidateCount: hit === null ? 0 : 1,
        plotId: plotRect.id,
        yKey: subplot.yKey,
      },
      startedAt,
    ),
    hit,
  };
}

function lookupBubbleAggregateHit(
  subplot: FastScatterBubbleSubplotAggregation,
  columns: Pick<FastScatterPointColumns, 'ids' | 'sourceIndex'>,
  pointerCssX: number,
  pointerCssY: number,
  plotRect: FastScatterPlotRect,
  xRange: FastScatterViewport['x'],
  yRange: FastScatterViewport['x'],
  radiusResolver: FastScatterBubbleRadiusResolver,
  maxRadiusCssPx: number | undefined,
  sampleSize: number | undefined,
): { candidateCount: number; hit: FastScatterBubbleAggregateHoverHit | null } {
  const scanRange = resolveBubbleAggregateScanRange(
    subplot,
    pointerCssX,
    plotRect,
    xRange,
    maxRadiusCssPx,
  );
  let best = -1;
  let bestDistancePx = Number.POSITIVE_INFINITY;
  let bestRadiusCssPx = 0;
  let canvasPoint: FastScatterCanvasPoint = { canvasX: 0, canvasY: 0 };
  for (let index = scanRange.startIndex; index < scanRange.endIndex; index += 1) {
    const canvasY = axisToPixel(
      subplot.centerY[index]!, yRange, plotRect.yCssPx + plotRect.heightCssPx, plotRect.yCssPx,
    );
    if (maxRadiusCssPx !== undefined && Math.abs(canvasY - pointerCssY) > maxRadiusCssPx) continue;
    const canvasX = axisToPixel(
      subplot.centerX[index]!, xRange, plotRect.xCssPx, plotRect.xCssPx + plotRect.widthCssPx,
    );
    const distancePx = Math.hypot(canvasX - pointerCssX, canvasY - pointerCssY);
    if (!(distancePx <= bestDistancePx)) continue;
    const radiusCssPx = resolveBubbleRadiusCssPx(radiusResolver, subplot, index);
    if (distancePx > radiusCssPx) continue;
    if (distancePx === bestDistancePx) {
      const [left, right] = [index, best].map((candidate) => getFastScatterBubbleAggregateMembershipSpan(subplot, candidate));
      if (left == null || right == null || compareAggregateTieBreak(left, right) >= 0) continue;
    }
    best = index;
    bestDistancePx = distancePx;
    bestRadiusCssPx = radiusCssPx;
    canvasPoint = { canvasX, canvasY };
  }
  const membership = getFastScatterBubbleAggregateMembershipSpan(subplot, best);
  const x = subplot.centerX[best]!;
  const y = subplot.centerY[best]!;
  return {
    candidateCount: scanRange.endIndex - scanRange.startIndex,
    hit: membership === null ? null : createBubbleAggregateHoverHit(
      subplot, columns, best, { x: { center: x, max: x, min: x }, y: { center: y, max: y, min: y } },
      membership, canvasPoint, bestDistancePx, bestRadiusCssPx, sampleSize,
    ),
  };
}

function resolveBubbleAggregateScanRange(
  subplot: FastScatterBubbleSubplotAggregation,
  pointerCssX: number,
  plotRect: FastScatterPlotRect,
  xRange: FastScatterViewport['x'],
  maxRadiusCssPx: number | undefined,
): { endIndex: number; startIndex: number } {
  if (
    maxRadiusCssPx === undefined ||
    !Number.isFinite(maxRadiusCssPx) ||
    maxRadiusCssPx < 0
  ) {
    return {
      endIndex: subplot.aggregateCount,
      startIndex: 0,
    };
  }

  const xMin = pixelToAxis(
    pointerCssX - maxRadiusCssPx,
    xRange,
    plotRect.xCssPx,
    plotRect.xCssPx + plotRect.widthCssPx,
  );
  const xMax = pixelToAxis(
    pointerCssX + maxRadiusCssPx,
    xRange,
    plotRect.xCssPx,
    plotRect.xCssPx + plotRect.widthCssPx,
  );
  const range = normalizeRange(xMin, xMax);

  return {
    endIndex: upperBound(subplot.centerX, range.max),
    startIndex: lowerBound(subplot.centerX, range.min),
  };
}

function createBubbleAggregateHoverHit(
  subplot: FastScatterBubbleSubplotAggregation,
  columns: Pick<FastScatterPointColumns, 'ids' | 'sourceIndex'>,
  aggregateIndex: number,
  axisBounds: {
    readonly x: FastScatterAggregateAxisRange;
    readonly y: FastScatterAggregateAxisRange;
  },
  membership: FastScatterAggregationMembershipSpan,
  canvasPoint: FastScatterCanvasPoint,
  distancePx: number,
  radiusCssPx: number,
  sampleSize: number | undefined,
): FastScatterBubbleAggregateHoverHit {
  return {
    aggregateIndex,
    aggregateKind: 'bubble',
    axis: axisBounds,
    canvasPoint,
    count: subplot.counts[aggregateIndex] ?? membership.count,
    distancePx,
    membership,
    plotId: subplot.plotId,
    radiusCssPx,
    sampleIds: materializeSampleIds(
      columns, getFirstBubbleSourceIndices(subplot, aggregateIndex, normalizeSampleSize(sampleSize)),
    ),
    yKey: subplot.yKey,
  };
}

function createHeatmapAggregateHoverHit(
  subplot: FastScatterHeatmapSubplotAggregation,
  columns: Pick<FastScatterPointColumns, 'ids' | 'sourceIndex'>,
  plotRect: FastScatterPlotRect,
  cellIndex: number,
  sampleSize: number | undefined,
): FastScatterHeatmapAggregateHoverHit | null {
  const axisBounds = getFastScatterHeatmapCellAxisBounds(subplot, cellIndex);
  const membership = getFastScatterHeatmapCellMembershipSpan(subplot, cellIndex);
  const count = subplot.counts[cellIndex] ?? membership?.count ?? 0;

  if (axisBounds === null || membership === null || count <= 0) {
    return null;
  }

  return {
    aggregateKind: 'heatmap',
    axis: {
      x: axisBounds.x,
      y: axisBounds.y,
    },
    canvasPoint: resolveHeatmapCanvasPoint(axisBounds, plotRect, subplot),
    cellIndex,
    count,
    membership,
    plotId: subplot.plotId,
    sampleIds: materializeSampleIds(
      columns, getFirstHeatmapSourceIndices(subplot, cellIndex, normalizeSampleSize(sampleSize)),
    ),
    xBin: axisBounds.xBin,
    yBin: axisBounds.yBin,
    yKey: subplot.yKey,
  };
}

function resolveBubbleRadiusCssPx(
  radiusResolver: FastScatterBubbleRadiusResolver,
  subplot: FastScatterBubbleSubplotAggregation,
  aggregateIndex: number,
): number {
  const count = subplot.counts[aggregateIndex] ?? 0;
  const radiusCssPx =
    typeof radiusResolver === 'function'
      ? radiusResolver({
          aggregateIndex,
          count,
          plotId: subplot.plotId,
          subplot,
        })
      : radiusResolver;

  if (!Number.isFinite(radiusCssPx) || radiusCssPx < 0) {
    return 0;
  }

  return radiusCssPx;
}

function compareAggregateTieBreak(
  left: FastScatterAggregationMembershipSpan,
  right: FastScatterAggregationMembershipSpan,
): number {
  const leftSourceIndex = left.minSourceIndex ?? Number.POSITIVE_INFINITY;
  const rightSourceIndex = right.minSourceIndex ?? Number.POSITIVE_INFINITY;

  if (leftSourceIndex !== rightSourceIndex) {
    return leftSourceIndex - rightSourceIndex;
  }

  return left.offset - right.offset;
}

function materializeSampleIds(
  columns: Pick<FastScatterPointColumns, 'ids' | 'sourceIndex'>, sourceIndices: Uint32Array,
): string[] {
  return Array.from(sourceIndices, (sourceIndex) => resolveScatterId(columns, sourceIndex) ?? String(sourceIndex));
}

function resolveHeatmapCanvasPoint(
  axisBounds: {
    readonly x: FastScatterAggregateAxisRange;
    readonly y: FastScatterAggregateAxisRange;
  },
  plotRect: FastScatterPlotRect,
  subplot: FastScatterHeatmapSubplotAggregation,
): FastScatterCanvasPoint {
  const xFraction = resolveAxisRangeFraction(
    axisBounds.x.center,
    subplot.xRange.min,
    subplot.xRange.max,
  );
  const yFraction = resolveAxisRangeFraction(
    axisBounds.y.center,
    subplot.yRange.min,
    subplot.yRange.max,
  );

  return {
    canvasX: plotRect.xCssPx + xFraction * plotRect.widthCssPx,
    canvasY: plotRect.yCssPx + (1 - yFraction) * plotRect.heightCssPx,
  };
}

function resolveAxisRangeFraction(
  value: number,
  min: number,
  max: number,
): number {
  const span = max - min;

  if (!Number.isFinite(value) || !Number.isFinite(span) || span <= 0) {
    return 0;
  }

  return Math.min(1, Math.max(0, (value - min) / span));
}

function normalizeSampleSize(sampleSize: number | undefined): number {
  if (sampleSize === undefined || !Number.isFinite(sampleSize) || sampleSize <= 0) {
    return 5;
  }

  return Math.floor(sampleSize);
}

function compareTieBreak(
  columns: Pick<FastScatterPointColumns, 'sourceIndex'>,
  pointIndex: number,
  bestPointIndex: number | undefined,
): number {
  if (bestPointIndex === undefined) {
    return -1;
  }

  const sourceIndex = columns.sourceIndex?.[pointIndex] ?? pointIndex;
  const bestSourceIndex = columns.sourceIndex?.[bestPointIndex] ?? bestPointIndex;

  if (sourceIndex !== bestSourceIndex) {
    return sourceIndex - bestSourceIndex;
  }

  return pointIndex - bestPointIndex;
}

function lowerBound(values: ArrayLike<number>, target: number): number {
  let low = 0;
  let high = values.length;

  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (values[mid] < target) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }

  return low;
}

function upperBound(values: ArrayLike<number>, target: number): number {
  let low = 0;
  let high = values.length;

  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (values[mid] <= target) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }

  return low;
}

function normalizeRange(min: number, max: number): { max: number; min: number } {
  return min <= max ? { max, min } : { max: min, min: max };
}

function finiteDomain(values: ArrayLike<number>): { max: number; min: number } | null {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (!Number.isFinite(value)) continue;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return Number.isFinite(min) && Number.isFinite(max) ? { max, min } : null;
}

async function finiteDomainAsync(
  values: ArrayLike<number>,
  yieldInterval: number,
): Promise<{ max: number; min: number } | null> {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (Number.isFinite(value)) {
      min = Math.min(min, value!);
      max = Math.max(max, value!);
    }
    if (index > 0 && index % yieldInterval === 0) await yieldToHost();
  }
  return Number.isFinite(min) && Number.isFinite(max) ? { max, min } : null;
}

async function isNondecreasingFiniteAsync(
  values: FastScatterPointColumns['x'],
  yieldInterval: number,
): Promise<boolean> {
  for (let start = 0; start < values.length; start += yieldInterval) {
    if (start > 0) await yieldToHost();
    if (!isSortedXRange(values, start, Math.min(values.length, start + yieldInterval))) return false;
  }
  return true;
}

function yieldToHost(): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, 0));
}

function gridCellIndex(
  x: number,
  y: number,
  xDomain: { max: number; min: number },
  yDomain: { max: number; min: number },
  xBinCount: number,
  yBinCount: number,
): number {
  const xBin = gridBinIndex(x, xDomain.min, xDomain.max, xBinCount);
  const yBin = gridBinIndex(y, yDomain.min, yDomain.max, yBinCount);
  return yBin * xBinCount + xBin;
}

function gridBinIndex(value: number, min: number, max: number, binCount: number): number {
  if (max <= min) return 0;
  return clampInteger(Math.floor(((value - min) / (max - min)) * binCount), 0, binCount - 1);
}

function visitFastScatterHoverGridCandidates(
  grid: FastScatterHoverGridIndex,
  xRange: { max: number; min: number },
  yRange: { max: number; min: number },
  pointerX: number,
  pointerY: number,
  visit: (pointIndex: number) => void,
  shouldStop: (scanned: {
    queryXEnd: number;
    queryXStart: number;
    queryYEnd: number;
    queryYStart: number;
    xEnd: number;
    xStart: number;
    yEnd: number;
    yStart: number;
  }) => boolean,
): void {
  const xStart = gridBinIndex(Math.max(xRange.min, grid.xMin), grid.xMin, grid.xMax, grid.xBinCount);
  const xEnd = gridBinIndex(Math.min(xRange.max, grid.xMax), grid.xMin, grid.xMax, grid.xBinCount);
  const yStart = gridBinIndex(Math.max(yRange.min, grid.yMin), grid.yMin, grid.yMax, grid.yBinCount);
  const yEnd = gridBinIndex(Math.min(yRange.max, grid.yMax), grid.yMin, grid.yMax, grid.yBinCount);
  const centerX = clampInteger(
    gridBinIndex(pointerX, grid.xMin, grid.xMax, grid.xBinCount),
    xStart,
    xEnd,
  );
  const centerY = clampInteger(
    gridBinIndex(pointerY, grid.yMin, grid.yMax, grid.yBinCount),
    yStart,
    yEnd,
  );
  const maxRing = Math.max(centerX - xStart, xEnd - centerX, centerY - yStart, yEnd - centerY);

  for (let ring = 0; ring <= maxRing; ring += 1) {
    const ringXStart = Math.max(xStart, centerX - ring);
    const ringXEnd = Math.min(xEnd, centerX + ring);
    const ringYStart = Math.max(yStart, centerY - ring);
    const ringYEnd = Math.min(yEnd, centerY + ring);
    for (let yBin = ringYStart; yBin <= ringYEnd; yBin += 1) {
      const rowOffset = yBin * grid.xBinCount;
      // Only the first and last line of a ring are complete, the others have two cells of it.
      const step = Math.abs(yBin - centerY) === ring ? 1 : Math.max(1, 2 * ring);
      for (let xBin = step === 1 ? ringXStart : centerX - ring; xBin <= ringXEnd; xBin += step) {
        if (xBin < ringXStart) continue;
        const cellIndex = rowOffset + xBin;
        const start = grid.cellOffsets[cellIndex];
        const end = grid.cellOffsets[cellIndex + 1];
        for (let offset = start; offset < end; offset += 1) {
          visit(grid.pointIndices[offset]);
        }
      }
    }
    if (shouldStop({
      queryXEnd: xEnd,
      queryXStart: xStart,
      queryYEnd: yEnd,
      queryYStart: yStart,
      xEnd: ringXEnd,
      xStart: ringXStart,
      yEnd: ringYEnd,
      yStart: ringYStart,
    })) return;
  }
}

function gridBinBoundary(min: number, max: number, binCount: number, bin: number): number {
  return max <= min ? min : min + ((max - min) * bin) / binCount;
}

function clampInteger(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function withDuration<T extends object>(
  diagnostics: T,
  startedAt: number,
): T & { readonly durationMs: number } {
  return {
    ...diagnostics,
    durationMs: nowMs() - startedAt,
  };
}

function nowMs(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now();
}

export {
  createXyPointRef as createFastScatterPointRef,
} from '../../xy-plot/core/pointRef.js';
