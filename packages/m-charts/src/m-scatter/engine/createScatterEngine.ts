import {
  appendXyEngineData, createXyEngine, finishXyEngineData,
} from '../../xy-plot/engine/createXyEngine.js';
import type { XyChart, XyChartContext, XyChartSelection, XyChartShape } from '../../xy-plot/engine/types.js';
import {
  FAST_SCATTER_SHAPE_CODES,
  calculateFastScatterDomain,
  createFastScatterBubbleRadiusPx,
  createFastScatterPointRef,
  formatFastScatterAxisValue,
  isFastScatterPointInPolygon,
  lookupFastScatterAggregateHit,
  lookupFastScatterNearestPoint,
  materializeFastScatterHeatmapCellSourceIndices,
  normalizeSelectionSourceIndices,
  type FastScatterAggregationSet,
  type FastScatterBubbleAggregationSet,
  type FastScatterDataDomain,
  type FastScatterDisplayColumns,
  type FastScatterHoverEvent,
  type FastScatterPlotRect,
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
} from '../../xy-plot/engine/createXyEngine.js';

type ScatterContext = XyChartContext<FastScatterEngineOptions, FastScatterRendererLike>;

const DEFAULT_POINT_MARKER_SIZE_CSS_PX = 4;
const PIN_GLYPH_VISUAL_CENTER_LOCAL_Y = 0.13153;
const TRIANGLE_GLYPH_VISUAL_CENTER_LOCAL_Y = -1 / 3;

/** @internal Streaming adapter handoff; not part of the public plot contract. */
export function appendFastScatterEngineData(
  plot: FastScatterPlotInstance,
  options: FastScatterRendererAppendOptions & { dataDomain: FastScatterDataDomain },
): Promise<void> {
  return appendXyEngineData(plot, options);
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
  calculateDomain: calculateFastScatterDomain,
  canMarkPoints: ({ visualizationMode = 'points' }) => visualizationMode === 'points',
  commands: (context): Pick<
    FastScatterPlotCommands, 'getAggregation' | 'playEasterEgg' | 'requestHeatmapBinSizeAdjust' | 'requestPointSizeAdjust'
  > => ({
    getAggregation: () => context.getRenderer()?.getAggregation?.() ?? null,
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
  hoverAtPoint(request, context) {
    const options = context.getOptions();
    if ((options.visualizationMode ?? 'points') === 'heatmap') {
      return { hover: lookupAggregateHoverAtPoint(request, context) };
    }
    const renderer = context.getRenderer();
    const { diagnostics, hit } = lookupFastScatterNearestPoint({
      columns: options.columns,
      hoverIndex: options.hoverIndex,
      isPointEligible: renderer?.isPointRendered === undefined
        ? undefined
        : (pointIndex, plotId) => renderer.isPointRendered?.(pointIndex, plotId) ?? true,
      maxDistanceCssPx: 18,
      plotRects: context.getPlotRects(),
      pointerCssX: request.pointerCssX,
      pointerCssY: request.pointerCssY,
      spec: options.spec,
      viewport: options.viewport,
    });
    const aggregateHover = lookupAggregateHoverAtPoint(request, context);
    if (aggregateHover !== null) return { hover: aggregateHover };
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
  overlayClassName: 'scatter-fast-engine-overlay',
  renderSnapshot: (context) => ({ aggregation: context.getRenderer()?.getAggregation?.() ?? null }),
  selectAggregates: selectHeatmapCells,
  showsAggregates: (context) => getShownAggregation(context)?.kind === 'heatmap',
  stateSnapshot: ({ heatmapBinSizePx, pointSizeScale, visualizationMode = 'points' }) =>
    ({ heatmapBinSizePx, pointSizeScale, visualizationMode }),
  testId: 'scatter-fast-engine',
};

function getShownAggregation(context: ScatterContext): FastScatterAggregationSet | null {
  return context.getRenderer()?.getAggregation?.() ?? context.getOptions().aggregation ?? null;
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
  const aggregation = getShownAggregation(context);
  if (aggregation?.kind !== 'heatmap') return null;
  const subplot = aggregation.subplots.find((candidate) => candidate.plotId === shape.plotId);
  const selected: Uint32Array[] = [];
  let selectedCount = 0;
  let candidateCount = 0;
  if (subplot !== undefined && !('points' in shape && shape.points.length < 3)) {
    for (let cellIndex = 0; cellIndex < subplot.cellCount; cellIndex += 1) {
      if ((subplot.counts[cellIndex] ?? 0) === 0) continue;
      candidateCount += 1;
      const center = {
        x: subplot.xRange.min + (cellIndex % subplot.xBinCount + 0.5) * subplot.xBinSize,
        y: subplot.yRange.min + (Math.floor(cellIndex / subplot.xBinCount) + 0.5) * subplot.yBinSize,
      };
      const isOutside = 'points' in shape
        ? !isFastScatterPointInPolygon(center, shape.points)
        : center.x < shape.x.min || center.x > shape.x.max || center.y < shape.y.min || center.y > shape.y.max;
      if (isOutside) continue;
      const membership = materializeFastScatterHeatmapCellSourceIndices(subplot, cellIndex);
      selected.push(membership);
      selectedCount += membership.length;
    }
  }
  return {
    candidateCount,
    mode: 'aggregate-heatmap',
    sourceIndices: normalizeSelectionSourceIndices(concatenateSourceIndexArrays(selected, selectedCount)),
  };
}

function lookupAggregateHoverAtPoint(
  { pointerCssX, pointerCssY, source }: { pointerCssX: number; pointerCssY: number; source: 'measure' | 'shift-hover' },
  context: ScatterContext,
): FastScatterHoverEvent | null {
  const optionsState = context.getOptions();
  const visualizationMode = optionsState.visualizationMode ?? 'points';
  if (visualizationMode === 'points') {
    return null;
  }
  const aggregation = getShownAggregation(context);
  if (aggregation === null || aggregation.kind !== visualizationMode) {
    return null;
  }
  const plotRects = context.getPlotRects();
  const bubbleRadii =
    aggregation.kind === 'bubble'
      ? createBubbleRadiiLookup(
          aggregation,
          plotRects,
          optionsState.pointSizeScale ?? 1,
        )
      : null;
  const lookup = lookupFastScatterAggregateHit({
    aggregation,
    bubbleMaxRadiusCssPx: bubbleRadii?.maxRadiusCssPx,
    bubbleRadiusCssPx:
      bubbleRadii === null
        ? undefined
        : ({ aggregateIndex, plotId }) =>
            bubbleRadii.radiusByPlotId.get(plotId)?.[aggregateIndex] ?? 0,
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

  const rotation = optionsState.columns.rotation?.[pointIndex] ?? 0;
  const size =
    optionsState.columns.size?.[pointIndex] ?? DEFAULT_POINT_MARKER_SIZE_CSS_PX;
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

function createBubbleRadiiLookup(
  aggregation: FastScatterBubbleAggregationSet,
  plotRects: readonly FastScatterPlotRect[],
  pointSizeScale: number,
): {
  maxRadiusCssPx: number;
  radiusByPlotId: ReadonlyMap<string, Float32Array>;
} {
  const radiusByPlotId = new Map<string, Float32Array>();
  let maxRadiusCssPx = 0;
  const maxCount = getMaxBubbleCount(aggregation.subplots);

  for (const subplot of aggregation.subplots) {
    const plotRect = plotRects.find((candidate) => candidate.id === subplot.plotId);
    if (plotRect === undefined) {
      continue;
    }

    const radii = createFastScatterBubbleRadiusPx(
      subplot.counts,
      plotRect.widthCssPx,
      plotRect.heightCssPx,
      pointSizeScale,
      { maxCount },
    );
    radiusByPlotId.set(subplot.plotId, radii);

    for (let index = 0; index < radii.length; index += 1) {
      const radius = radii[index] ?? 0;
      if (Number.isFinite(radius) && radius > maxRadiusCssPx) {
        maxRadiusCssPx = radius;
      }
    }
  }

  return { maxRadiusCssPx, radiusByPlotId };
}

function concatenateSourceIndexArrays(
  arrays: readonly Uint32Array[],
  totalLength: number,
): Uint32Array {
  const result = new Uint32Array(totalLength);
  let offset = 0;
  for (const values of arrays) {
    result.set(values, offset);
    offset += values.length;
  }
  return result;
}

function getMaxBubbleCount(
  subplots: readonly FastScatterBubbleAggregationSet['subplots'][number][],
): number {
  let maxCount = 0;
  for (const subplot of subplots) {
    for (let index = 0; index < subplot.counts.length; index += 1) {
      maxCount = Math.max(maxCount, subplot.counts[index] ?? 0);
    }
  }
  return maxCount;
}
