import { getBubbleRadii, getMaxBubbleCount } from '../core/bubbleLayer.js';
import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { hasOwnSource } from '../../plot-engine/core/rowNumbers.js';
import { runInSlices, runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import { findVisibleRows, limitToValues, rowsToSourceIndices } from '../../xy-plot/core/selection.js';
import { findHeatmapRows, findHeatmapRowsAsync, heatmapRowFinders, listMarkedHeatmapRows } from '../core/heatmap.js';
import { continueHoverGrids } from '../core/hoverGrid.js';
import { getHoverBox, prepareScatterHover } from '../core/hoverLookup.js';
import {
  appendXyEngineData, createXyEngine, finishXyEngineData,
} from '../../xy-plot/engine/createXyEngine.js';
import type { XyChart, XyChartContext, XyChartSelection, XyChartShape } from '../../xy-plot/engine/types.js';
import {
  FAST_SCATTER_SHAPE_CODES,
  createFastScatterPointRef,
  formatFastScatterAxisValue,
  isFastScatterPointInPolygon,
  lookupFastScatterAggregateHit,
  lookupFastScatterNearestPoint,
  normalizeFastScatterPointSizeScale,
  type FastScatterAggregationSet,
  type FastScatterDataDomain,
  type FastScatterDisplayColumns,
  type FastScatterHeatmapAggregationSet,
  type FastScatterHeatmapSubplotAggregation,
  type FastScatterHoverEvent,
  type FastScatterPointColumns,
  type FastScatterRendererOptions,
} from '../core/index.js';
import type { FastScatterPlotCommands } from './scatterCommands.js';
import type {
  FastScatterEngineBackend, FastScatterEngineOptions, FastScatterPlotInstance, FastScatterRendererAppendOptions, FastScatterRendererLike,
} from './types.js';

export {
  getSelectionInput as getScatterSelectionInput,
  hasOwnSelection as hasScatterOwnSelection,
  setLinkedSelection as setScatterLinkedSelection,
} from '../../xy-plot/engine/selectionState.js';

type ScatterContext = XyChartContext<FastScatterEngineOptions, FastScatterRendererLike>;

const DEFAULT_POINT_MARKER_SIZE_CSS_PX = 4;
const HOVER_DISTANCE_CSS_PX = 18;
const PIN_GLYPH_VISUAL_CENTER_LOCAL_Y = 0.13153;
const TRIANGLE_GLYPH_VISUAL_CENTER_LOCAL_Y = -1 / 3;

/** @internal Streaming adapter handoff; not part of the public plot contract. */
export function appendFastScatterEngineData(
  plot: FastScatterPlotInstance,
  options: FastScatterRendererAppendOptions & { dataDomain: FastScatterDataDomain },
): Promise<void> {
  return appendXyEngineData(plot, () => options);
}

/** @internal Streaming adapter handoff; not part of the public plot contract. */
export function finishFastScatterEngineData(plot: FastScatterPlotInstance): Promise<void> {
  return finishXyEngineData(plot);
}

/** Points, bubbles and heat map cells on the shared X/Y engine. */
export function createFastScatterEngine(
  hostElement: HTMLElement,
  options: FastScatterEngineOptions,
  backend: FastScatterEngineBackend,
): FastScatterPlotInstance {
  return createXyEngine<FastScatterEngineOptions, FastScatterRendererOptions, FastScatterRendererLike>(
    hostElement, options, backend, scatterChart,
  ) as FastScatterPlotInstance;
}

const scatterChart: XyChart<FastScatterEngineOptions, FastScatterRendererLike> = {
  canMarkPoints: ({ visualizationMode = 'points' }) => visualizationMode === 'points',
  commands: (context): Pick<
    FastScatterPlotCommands, 'getAggregation' | 'playEasterEgg' | 'requestHeatmapBinSizeAdjust' | 'requestPointSizeAdjust'
  > => ({
    getAggregation: () => getCountedAggregation(context),
    playEasterEgg: (request) => !context.isDisposed() && (context.getRenderer()?.playEasterEgg?.(request) ?? false),
    requestHeatmapBinSizeAdjust(request) {
      if (context.isDisposed()) return;
      const { heatmapBinSizePx, heatmapPalette } = context.getOptions();
      context.emit('heatmapbinsizeadjustrequest', {
        delta: request.delta,
        heatmapBinSizePx: request.heatmapBinSizePx ?? heatmapBinSizePx,
        palette: request.palette ?? heatmapPalette,
        source: request.source ?? 'command',
      });
    },
    requestPointSizeAdjust(request) {
      if (context.isDisposed()) return;
      const { pointSizeScale, visualizationMode } = context.getOptions();
      context.emit('pointsizeadjustrequest', {
        delta: request.delta,
        mode: request.mode ?? visualizationMode ?? 'points',
        pointSizeScale: request.pointSizeScale ?? pointSizeScale,
        source: request.source ?? 'command',
      });
    },
  }),
  getFallbackRect,
  getHoverKey(hover) {
    const { aggregate } = hover as FastScatterHoverEvent;
    if (aggregate === undefined) return '';
    const { count, kind, visual } = aggregate;
    return visual === undefined ? `${kind}:${count}`
      : visual.kind === 'bubble' ? `${kind}:${count}:${visual.aggregateIndex}`
        : `${kind}:${count}:${visual.cellIndex}:${visual.xBin}:${visual.yBin}`;
  },
  getMarkerOffset: getPointVisualCenterOffsetCssPx,
  getYKeys: (plot, yKey) => [yKey ?? plot.yKey],
  extendColumns: continueHoverGrids,
  hoverAtPoint(request, context) {
    const options = context.getOptions();
    const aggregateHover = lookupAggregateHoverAtPoint(request, context);
    if (aggregateHover !== null || options.visualizationMode === 'heatmap') return { hover: aggregateHover };
    // Rows between the bubbles are part of a bubble.
    if (options.visualizationMode === 'bubble' && getShownAggregation(context) !== null) return { hover: null };
    const renderer = context.getRenderer();
    const { diagnostics, hit } = lookupFastScatterNearestPoint({
      columns: options.columns,
      hoverIndex: options.hoverIndex,
      isPointEligible: renderer?.isPointRendered === undefined
        ? undefined
        : (pointIndex, plotId) => renderer.isPointRendered?.(pointIndex, plotId) ?? true,
      maxDistanceCssPx: HOVER_DISTANCE_CSS_PX,
      plotRects: context.getPlotRects(),
      pointerCssX: request.pointerCssX,
      pointerCssY: request.pointerCssY,
      spec: options.spec,
      viewport: options.viewport,
    });
    const hover = hit === null ? null : {
      canvasPoint: hit.canvasPoint,
      candidateCount: diagnostics.candidateCount,
      distancePx: hit.distancePx,
      durationMs: diagnostics.durationMs,
      pinned: false,
      point: hit.point,
      source: request.source,
      sourcePointIndex: hit.pointIndex,
    };
    return {
      hover,
      metrics: {
        detail: {
          candidateCount: diagnostics.candidateCount,
          changed: true,
          distancePx: hit?.distancePx ?? null,
          operation: 'nearest-point-lookup',
          plotId: diagnostics.plotId,
          scheduling: 'raf-coalesced',
          source: hover?.source ?? 'none',
          sourceIndex: hover?.point.sourceIndex ?? null,
          yKey: diagnostics.yKey,
        },
        durationMs: diagnostics.durationMs,
      },
    };
  },
  name: 'Fast scatter',
  prepareHover(plotId, context, pointer) {
    const { columns, hoverIndex, spec, viewport, visualizationMode = 'points' } = context.getOptions();
    const plot = spec.plots.find(({ id }) => id === plotId);
    const rect = context.getPlotRects().find(({ id }) => id === plotId);
    const yRange = viewport.yByPlot[plotId];
    if (plot === undefined || rect === undefined || yRange === undefined || visualizationMode !== 'points') return null;
    return prepareScatterHover(columns, plot.yKey, getHoverBox(rect, viewport.x, yRange, { ...pointer, maxDistanceCssPx: HOVER_DISTANCE_CSS_PX }), hoverIndex);
  },
  overlayClassName: 'scatter-fast-engine-overlay',
  renderSnapshot: (context) => ({ aggregation: getCountedAggregation(context) }),
  selectAggregates: selectHeatmapCells,
  selectAggregatesAsync: selectHeatmapCellsAsync,
  // A zoom meanwhile changes nothing: the shape was drawn over the cells of that moment.
  selectionMode: ({ heatmapBinSizePx, visualizationMode }) => visualizationMode === 'heatmap' ? `heatmap ${heatmapBinSizePx}` : 'rows',
  showsAggregates: (context) => completeHeatmap(context) !== null,
  stateSnapshot: ({ heatmapBinSizePx, pointSizeScale, visualizationMode = 'points' }) =>
    ({ heatmapBinSizePx, pointSizeScale, visualizationMode }),
  testId: 'scatter-fast-engine',
};

/** A renderer keeps the counts of the last mode until it has counted for the next one. */
function getCountedAggregation(context: ScatterContext): FastScatterAggregationSet | null {
  return ofMode(context, context.getRenderer()?.getAggregation?.());
}

function getShownAggregation(context: ScatterContext): FastScatterAggregationSet | null {
  return getCountedAggregation(context) ?? ofMode(context, context.getOptions().aggregation);
}

/** The heat map of the view and the rows as they are now, or null in the other modes. */
function completeHeatmap(context: ScatterContext): FastScatterHeatmapAggregationSet | null {
  if (context.getOptions().visualizationMode !== 'heatmap') return null;
  context.getRenderer()?.completeAggregation?.();
  const aggregation = getShownAggregation(context);
  return aggregation?.kind === 'heatmap' ? aggregation : null;
}

function ofMode(context: ScatterContext, aggregation: FastScatterAggregationSet | null | undefined): FastScatterAggregationSet | null {
  return aggregation?.kind === context.getOptions().visualizationMode ? aggregation ?? null : null;
}

/** The chart shell of the demo, whose plot can have no size of its own yet. */
function getFallbackRect(hostElement: HTMLElement): DOMRect | undefined {
  const shell = hostElement.closest('.scatter-fast-chart-shell');
  const shellRect = shell?.getBoundingClientRect();
  const headerRect = shell?.querySelector('.fast-route-header')?.getBoundingClientRect();
  if (shellRect === undefined || shellRect.width <= 0 || shellRect.height <= 0) return undefined;
  return new DOMRect(
    shellRect.x,
    (headerRect?.bottom ?? shellRect.y) - shellRect.y,
    shellRect.width,
    Math.max(0, shellRect.height - (headerRect?.height ?? 0)),
  );
}

/** A heat map selects the whole cells whose center is inside the shape. */
function selectHeatmapCells(shape: XyChartShape, context: ScatterContext): XyChartSelection | null {
  const marked = markHeatmapCells(shape, context);
  return marked && runNow(describeSelection(marked, marked.subplot && findHeatmapRows(marked.subplot, marked.isMarked)));
}

async function selectHeatmapCellsAsync(
  shape: XyChartShape, context: ScatterContext, isCurrent: () => boolean,
): Promise<XyChartSelection | null> {
  const marked = markHeatmapCells(shape, context);
  if (marked === null) return null;
  const renderer = context.getRenderer();
  const rows = marked.subplot &&
    await findHeatmapRowsAsync(marked.subplot, marked.isMarked, isCurrent, renderer === null ? undefined : heatmapRowFinders.get(renderer));
  return rows === undefined ? null : runInSlices(describeSelection(marked, rows), isCurrent);
}

interface MarkedCells {
  readonly candidateCount: number;
  /** The ones of the heat map. New ones can arrive while its rows are looked up. */
  readonly columns: FastScatterPointColumns;
  readonly isMarked: Uint8Array;
  /** Null without cells in the shape. */
  readonly subplot: FastScatterHeatmapSubplotAggregation | null;
}

function* describeSelection(
  { candidateCount, columns, isMarked, subplot }: MarkedCells, cellRows: RowMask | null,
): RowWork<XyChartSelection> {
  const mode = 'aggregate-heatmap';
  if (cellRows !== null && subplot !== null) {
    const shapeRows = limitToValues(cellRows, columns, subplot.yKey);
    // The numbers of an application stay in the order of the rows.
    const rows = hasOwnSource(columns) ? yield* findVisibleRows(shapeRows, columns) : rowsToSourceIndices(shapeRows, columns, false);
    return { candidateCount, mode, rows, shapeRows };
  }
  return { candidateCount, mode, rows: subplot === null ? new Uint32Array(0) : listMarkedHeatmapRows(subplot, isMarked) };
}

function markHeatmapCells(shape: XyChartShape, context: ScatterContext): MarkedCells | null {
  const aggregation = completeHeatmap(context);
  if (aggregation === null) return null;
  const { columns } = context.getOptions();
  const subplot = aggregation.subplots.find((candidate) => candidate.plotId === shape.plotId);
  if (subplot === undefined || ('points' in shape && shape.points.length < 3)) return { candidateCount: 0, columns, isMarked: new Uint8Array(0), subplot: null };
  const isMarked = new Uint8Array(subplot.cellCount);
  let candidateCount = 0;
  for (let cellIndex = 0; cellIndex < subplot.cellCount; cellIndex += 1) {
    if ((subplot.counts[cellIndex] ?? 0) > 0) candidateCount += 1;
    const center = {
      x: subplot.xRange.min + (cellIndex % subplot.xBinCount + 0.5) * subplot.xBinSize,
      y: subplot.yRange.min + (Math.floor(cellIndex / subplot.xBinCount) + 0.5) * subplot.yBinSize,
    };
    const isInside = 'points' in shape
      ? isFastScatterPointInPolygon(center, shape.points)
      : center.x >= shape.x.min && center.x <= shape.x.max && center.y >= shape.y.min && center.y <= shape.y.max;
    if (isInside) isMarked[cellIndex] = 1;
  }
  return { candidateCount, columns, isMarked, subplot };
}

function lookupAggregateHoverAtPoint(
  { pointerCssX, pointerCssY, source }: { pointerCssX: number; pointerCssY: number; source: 'measure' | 'shift-hover' },
  context: ScatterContext,
): FastScatterHoverEvent | null {
  const optionsState = context.getOptions();
  // Bubbles take as long to count as their picture, so that the pointer finds none as long as newer rows wait.
  if (optionsState.visualizationMode === 'heatmap') context.getRenderer()?.completeWaitingAggregation?.();
  const aggregation = getShownAggregation(context);
  if (aggregation === null) {
    return null;
  }
  const plotRects = context.getPlotRects();
  const maxCount = aggregation.kind === 'bubble' ? getMaxBubbleCount(aggregation.subplots) : 0;
  const radii = new Map(plotRects.map(({ heightCssPx, id, widthCssPx }) => [
    id, getBubbleRadii(maxCount, widthCssPx, heightCssPx, normalizeFastScatterPointSizeScale(optionsState.pointSizeScale)),
  ]));
  const getRadius = (count: number, plotId: string) => {
    const { perRow = 0, single = 0 } = radii.get(plotId) ?? {};
    return single + perRow * (count - 1);
  };
  const lookup = lookupFastScatterAggregateHit({
    aggregation,
    bubbleMaxRadiusCssPx: Math.max(0, ...plotRects.map(({ id }) => getRadius(maxCount, id))),
    bubbleRadiusCssPx: ({ count, plotId }) => getRadius(count, plotId),
    columns: optionsState.columns,
    plotRects,
    pointerCssX,
    pointerCssY,
    sampleSize: 5,
    viewport: optionsState.viewport,
  });
  if (lookup.hit === null) {
    return null;
  }
  const sourceIndex = resolveAggregateRepresentativeSourceIndex(aggregation, lookup.hit);
  if (sourceIndex === null) {
    return null;
  }
  const point = createFastScatterPointRef({
    columns: optionsState.columns,
    fallbackId: lookup.hit.sampleIds[0],
    plotId: lookup.hit.plotId,
    sourceIndex,
    x: lookup.hit.axis.x.center,
    y: lookup.hit.axis.y.center,
    yKey: lookup.hit.yKey,
  });
  return {
    aggregate: createAggregateSummary(lookup.hit, optionsState.columns),
    canvasPoint: lookup.hit.canvasPoint,
    candidateCount: lookup.hit.count,
    distancePx: lookup.hit.aggregateKind === 'bubble' ? lookup.hit.distancePx : 0,
    durationMs: lookup.diagnostics.durationMs,
    pinned: false,
    point,
    source,
    sourcePointIndex: sourceIndex,
  };
}

function createAggregateSummary(
  hit: NonNullable<ReturnType<typeof lookupFastScatterAggregateHit>['hit']>,
  columns: FastScatterPointColumns,
) {
  const axisColumns = columns as FastScatterDisplayColumns;
  const xAxis =
    axisColumns.xKey === undefined
      ? undefined
      : axisColumns.axisByColumn?.[axisColumns.xKey];
  const yAxis = axisColumns.axisByColumn?.[hit.yKey];
  return {
    axis: hit.axis,
    count: hit.count,
    kind: hit.aggregateKind,
    membership: hit.membership,
    sampleIds: hit.sampleIds,
    visual:
      hit.aggregateKind === 'bubble'
        ? {
            aggregateIndex: hit.aggregateIndex,
            kind: 'bubble' as const,
            radiusCssPx: hit.radiusCssPx,
          }
        : {
            cellIndex: hit.cellIndex,
            kind: 'heatmap' as const,
            xBin: hit.xBin,
            yBin: hit.yBin,
          },
    xLabel:
      hit.aggregateKind === 'heatmap'
        ? `${formatFastScatterAxisValue(xAxis, hit.axis.x.min)} - ${formatFastScatterAxisValue(xAxis, hit.axis.x.max)}`
        : formatFastScatterAxisValue(xAxis, hit.axis.x.center),
    yLabel:
      hit.aggregateKind === 'heatmap'
        ? `${formatFastScatterAxisValue(yAxis, hit.axis.y.min)} - ${formatFastScatterAxisValue(yAxis, hit.axis.y.max)}`
        : formatFastScatterAxisValue(yAxis, hit.axis.y.center),
  };
}

function resolveAggregateRepresentativeSourceIndex(
  aggregation: FastScatterAggregationSet,
  hit: NonNullable<ReturnType<typeof lookupFastScatterAggregateHit>['hit']>,
): number | null {
  const preferredSourceIndex = hit.membership.minSourceIndex;
  if (
    preferredSourceIndex != null &&
    Number.isSafeInteger(preferredSourceIndex) &&
    preferredSourceIndex >= 0
  ) {
    return preferredSourceIndex;
  }
  const subplot = aggregation.subplots.find((candidate) => candidate.plotId === hit.plotId);
  return subplot?.sourceIndices[hit.membership.offset] ?? null;
}

function getPointVisualCenterOffsetCssPx(
  optionsState: FastScatterEngineOptions, pointIndex: number,
): { xCssPx: number; yCssPx: number } {
  const shape = optionsState.columns.shape?.[pointIndex] ?? FAST_SCATTER_SHAPE_CODES.circle;
  const localCenterY =
    shape === FAST_SCATTER_SHAPE_CODES.pin
      ? PIN_GLYPH_VISUAL_CENTER_LOCAL_Y
      : shape === FAST_SCATTER_SHAPE_CODES.triangle
        ? TRIANGLE_GLYPH_VISUAL_CENTER_LOCAL_Y
        : 0;
  if (localCenterY === 0) {
    return { xCssPx: 0, yCssPx: 0 };
  }

  const { columns } = optionsState;
  const rotation = (columns.rotation ?? columns.rotationRadians)?.[pointIndex] ?? 0;
  const size =
    columns.size?.[pointIndex] ?? DEFAULT_POINT_MARKER_SIZE_CSS_PX;
  const pointSizeScale = optionsState.pointSizeScale ?? 1;
  if (
    !Number.isFinite(rotation) ||
    !Number.isFinite(size) ||
    size <= 0 ||
    !Number.isFinite(pointSizeScale) ||
    pointSizeScale <= 0
  ) {
    return { xCssPx: 0, yCssPx: 0 };
  }

  const visualCenterLocalY = localCenterY * size * pointSizeScale;
  return {
    xCssPx: -Math.sin(rotation) * visualCenterLocalY,
    yCssPx: -Math.cos(rotation) * visualCenterLocalY,
  };
}
