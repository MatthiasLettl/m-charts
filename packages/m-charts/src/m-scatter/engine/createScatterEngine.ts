import { boundScatterColumns, resetScatterIndexes } from '../core/columnCache.js';
import { findScatterRow, normalizeHoverSourceIndex } from '../core/sourceSelection.js';
import { clientRowIsActive } from '../../client-data-view/core/chartProjection.js';
import {
  DisposableStack,
  brushEventNameForPhase,
  createEmitter,
  createResizeLifecycle,
  toDisposable,
  type Disposable,
} from '../../plot-engine/core/index.js';
import { releaseCanvasContext } from '../../plot-engine/core/canvasContext.js';
import {
  FAST_SCATTER_SHAPE_CODES,
  axisToPixel,
  calculateFastScatterDomain,
  calculateFastScatterNavigatorWindowPixels,
  createFastScatterBubbleRadiusPx,
  createFastScatterPointRef,
  formatFastScatterColumnValueForDisplay,
  type FastScatterControllerOptions,
  type FastScatterDataDomain,
  type FastScatterDisplayColumns,
  type FastScatterAggregationSet,
  type FastScatterBubbleAggregationSet,
  type FastScatterHoverEvent,
  type FastScatterMetricsEvent,
  type FastScatterMeasurementEvent,
  type FastScatterPlotRect,
  type FastScatterPointAxisMetadata,
  type FastScatterRange,
  type FastScatterSelectionEvent,
  type FastScatterSelectionFilter,
  type FastScatterSelectionKind,
  type FastScatterSelectionDimension,
  type FastScatterSelectionPoint,
  type FastScatterRendererOptions,
  type FastScatterViewport,
  type FastScatterViewportChangeReason,
  type FastScatterViewportChangePhase,
  createFastScatterLayout,
  createFastScatterRectangleZoomFeedback,
  createFastScatterSelectionState,
  createFastScatterViewportWithSharedX,
  dragFastScatterNavigatorWindow,
  findFastScatterPlotRectAtPoint,
  mergeFastScatterSelectionSourceIndices,
  panFastScatterViewportFromDrag,
  pixelToAxis,
  resolveFastScatterRectangleZoomEffectiveAxisMode,
  resizeFastScatterNavigatorWindow,
  lookupFastScatterNearestPoint,
  lookupFastScatterAggregateHit,
  materializeFastScatterHeatmapCellSourceIndices,
  estimateFastScatterSelectionCandidateCount,
  getFastScatterSelectionPolygonBounds,
  selectFastScatterSourceIndicesInBounds,
  selectFastScatterSourceIndicesInPolygon,
  isFastScatterPointInPolygon,
  normalizeSelectionSourceIndices,
  formatFastScatterAxisValue,
  zoomFastScatterViewportAtPointer,
  zoomFastScatterViewportToRectangle,
} from '../core/index.js';
import { isVisibleLinkedRows } from '../../client-data-view/core/linkAdapter.js';
import type { RowMask } from '../../client-data-view/core/rowMask.js';
import {
  rowsToSourceIndices, selectScatterRows, type ScatterSelectionShape, type SelectScatterRowsOnGpu,
} from '../core/asyncSelection.js';
import type {
  FastScatterBinding,
  FastScatterEngineBackend,
  FastScatterEngineOptions,
  FastScatterPlotInstance,
  FastScatterPlotOptions,
  FastScatterRendererLike,
  FastScatterRendererAppendOptions,
} from './types.js';
import type { FastScatterPlotCommands } from './scatterCommands.js';
import type {
  FastScatterBrushEvent,
  FastScatterEngineEvents,
  FastScatterLayoutChangeEvent,
  FastScatterLayoutSnapshot,
} from './scatterEvents.js';
import type { FastScatterOverlayDescriptor, FastScatterOverlayKind } from './scatterOverlays.js';
import type { FastScatterCursorState, FastScatterRenderState } from './scatterState.js';
import type {
  FastScatterReferenceLine,
  FastScatterReferenceLineHoverEvent,
} from './scatterReferenceLines.js';

const DEFAULT_OVERLAY_CLASS = 'scatter-fast-engine-overlay';
const DEFAULT_NAVIGATOR_CSS_PX = 36;
const DEFAULT_POINT_MARKER_SIZE_CSS_PX = 4;
const MAX_POINT_MARKERS = 100;
const PIN_GLYPH_VISUAL_CENTER_LOCAL_Y = 0.13153;
const TRIANGLE_GLYPH_VISUAL_CENTER_LOCAL_Y = -1 / 3;
const MAX_ASYNC_SELECTION_ATTEMPTS = 3;
const appendHandlers = new WeakMap<FastScatterPlotInstance, (
  options: FastScatterRendererAppendOptions & { dataDomain: FastScatterDataDomain },
) => Promise<void>>();
const finishAppendHandlers = new WeakMap<FastScatterPlotInstance, () => Promise<void>>();

interface ScatterSelectionInput {
  /** Whether a gesture or command made the selection before. */
  readonly continues: boolean;
  /** All rows of the shape, also the ones that a client view hides, when they are already known. */
  readonly rows?: RowMask;
  /** Visible rows of this command, without the selection it appends to. */
  readonly sourceIndices: Uint32Array;
}

const selectionInputs = new WeakMap<FastScatterSelectionEvent, ScatterSelectionInput>();

/** @internal What the command behind an event added. */
export function getScatterSelectionInput(event: FastScatterSelectionEvent): ScatterSelectionInput | undefined {
  return selectionInputs.get(event);
}

const ownSelections = new WeakSet<object>();

/** @internal Whether a gesture or command made the plot's selection, and not an option. */
export function hasScatterOwnSelection(plot: object): boolean {
  return ownSelections.has(plot);
}

const linkedSelections = new WeakSet<object>();

/** @internal A linked selection can be active while other plots hide all of its rows. */
export function setScatterLinkedSelection(plot: object, active: boolean): void {
  if (active) linkedSelections.add(plot);
  else linkedSelections.delete(plot);
}

/** @internal Streaming adapter handoff; not part of the public plot contract. */
export async function appendFastScatterEngineData(
  plot: FastScatterPlotInstance,
  options: FastScatterRendererAppendOptions & { dataDomain: FastScatterDataDomain },
): Promise<void> {
  const append = appendHandlers.get(plot);
  if (append === undefined) throw new Error('Fast scatter plot does not accept streamed data.');
  await append(options);
}

/** @internal Streaming adapter handoff; not part of the public plot contract. */
export async function finishFastScatterEngineData(
  plot: FastScatterPlotInstance,
): Promise<void> {
  await finishAppendHandlers.get(plot)?.();
}

export function createFastScatterEngine(
  hostElement: HTMLElement,
  options: FastScatterEngineOptions,
  backend: FastScatterEngineBackend,
): FastScatterPlotInstance {
  const emitter = createEmitter<FastScatterEngineEvents>();
  const disposables = new DisposableStack();
  const bindingDisposables = new DisposableStack();
  const document = hostElement.ownerDocument ?? globalThis.document;
  if (!document) {
    throw new Error('Fast scatter plot requires a DOM document.');
  }

  let disposed = false;
  const initialReferenceLines = normalizeReferenceLines(options.referenceLines ?? []);
  let optionsState = { ...options, referenceLines: initialReferenceLines };
  let renderer: FastScatterRendererLike | null = null;
  let renderState: FastScatterRenderState = 'idle';
  let renderStateMessage: string | undefined;
  let firstRenderReported = backend.asynchronousReady === true;
  let rendererGeneration = 0;
  let activePlotId: string | null = null;
  let cursorState: FastScatterCursorState = 'default';
  let overlays: readonly FastScatterOverlayDescriptor[] = [];
  let activeHover = normalizeHoverSourceIndex(
    options.hoverSourceIndex ?? null,
    options.columns,
  );
  let activeHoverEvent: ReturnType<FastScatterPlotCommands['hoverAtPoint']> = null;
  let activeHoverSource: string | null = activeHover === null ? null : 'programmatic';
  let activeMeasurement: FastScatterMeasurementEvent | null = null;
  // Changes with every selection, so a slower asynchronous one can tell it is outdated.
  let selectionVersion = 0;
  let activeSelectionFilters: readonly FastScatterSelectionFilter[] = [];
  let pointMarkerSourceIndices: readonly number[] = [];
  let referenceLines = initialReferenceLines;
  let activeReferenceLineHover: FastScatterReferenceLineHoverEvent | null = null;
  let activeReferenceLineDraggingId: string | null = null;
  let viewportGeneration = 0;
  let dataDomain = options.dataDomain ?? calculateFastScatterDomain(options.columns, options.spec);

  const previousHostClassName = hostElement.className;
  const previousHostInlinePosition = hostElement.style.position;
  if (options.hostClassName ?? backend.hostClassName) {
    hostElement.classList.add(...splitClassNames(options.hostClassName ?? backend.hostClassName));
  }
  hostElement.style.position ||= 'relative';

  const canvas = document.createElement('canvas');
  canvas.className = options.canvasClassName ?? backend.canvasClassName;
  canvas.setAttribute('aria-label', options.canvasLabel ?? backend.canvasLabel);
  canvas.dataset.renderer = backend.canvasRenderer;
  canvas.dataset.testid = 'scatter-fast-engine-canvas';
  Object.assign(canvas.style, {
    display: 'block',
    height: '100%',
    inset: '0',
    position: 'absolute',
    width: '100%',
  });

  const overlayElement = document.createElement('div');
  overlayElement.className = options.overlayClassName ?? DEFAULT_OVERLAY_CLASS;
  overlayElement.dataset.testid = 'scatter-fast-engine-overlay';
  Object.assign(overlayElement.style, {
    inset: '0',
    pointerEvents: 'none',
    position: 'absolute',
  });

  hostElement.append(canvas, overlayElement);
  disposables.defer(() => {
    bindingDisposables.dispose();
    renderer?.dispose();
    renderer = null;
    releaseCanvasContext(canvas);
    canvas.remove();
    overlayElement.remove();
    hostElement.className = previousHostClassName;
    hostElement.style.position = previousHostInlinePosition;
  });

  function emitRenderState(state: FastScatterRenderState, message?: string): void {
    if (disposed) {
      return;
    }
    if (renderState === state && renderStateMessage === message) {
      return;
    }
    renderState = state;
    renderStateMessage = message;
    const event = { message, state };
    emitter.emit('renderstate', event);
    emitter.emit('renderstatechange', event);
  }

  function emitMetrics(metrics: FastScatterMetricsEvent): void {
    if (disposed) {
      return;
    }
    optionsState.onMetrics?.(metrics);
    emitter.emit('metrics', metrics);
    if (metrics.phase === 'render' && !firstRenderReported) {
      firstRenderReported = true;
      emitRenderState('ready');
    }
  }

  function buildRendererOptions(): FastScatterRendererOptions {
    const {
      onReferenceLineChange: _onReferenceLineChange,
      onReferenceLineCreateRequest: _onReferenceLineCreateRequest,
      onReferenceLineHoverChange: _onReferenceLineHoverChange,
      referenceLines: _referenceLines,
      ...rendererState
    } = optionsState;
    void _onReferenceLineChange;
    void _onReferenceLineCreateRequest;
    void _onReferenceLineHoverChange;
    void _referenceLines;
    return {
      ...rendererState,
      canvas,
      onHoverChange: (hover) => {
        optionsState.onHoverChange?.(hover);
        emitter.emit('hoverchange', hover);
      },
      onMeasurementChange: (measurement) => {
        optionsState.onMeasurementChange?.(measurement);
        emitter.emit('measurementchange', measurement);
      },
      onMetrics: emitMetrics,
      onSelectionChange: (selection) => {
        optionsState.onSelectionChange?.(selection);
        emitter.emit('selectionchange', selection);
      },
      onViewportChange: (viewport, reason, phase) => {
        optionsState.onViewportChange?.(viewport, reason, phase);
        emitter.emit('viewportchange', { phase, reason, viewport });
      },
      onViewportRender: (viewport) => {
        if (!disposed) emitter.emit('viewportrender', { viewport });
      },
    };
  }

  function resizeRenderer(): void {
    if (disposed || renderer === null) {
      return;
    }
    const rect = getHostLayoutRect();
    renderer.resize(rect.width, rect.height, globalThis.devicePixelRatio || 1);
    refreshNavigatorOverlay();
    refreshPointMarkerOverlays();
    refreshReferenceLineOverlays();
    emitLayoutChange('resize');
  }

  function createRenderer(): void {
    if (disposed || renderer !== null) {
      return;
    }
    emitRenderState('rendering');
    firstRenderReported = backend.asynchronousReady === true;
    const generation = ++rendererGeneration;
    const isCurrentGeneration = () => !disposed && generation === rendererGeneration;
    backend.assertAvailable?.(optionsState);
    renderer = backend.createRenderer(buildRendererOptions(), optionsState, {
      onContextLost(detail) {
        if (!isCurrentGeneration()) return;
        emitMetrics({ at: performance.now(), detail, phase: 'context-lost' });
        emitter.emit('contextlost', {});
        emitRenderState(
          'rendering',
          backend.contextLostMessage ?? 'Renderer context lost; waiting for restore.',
        );
      },
      onContextRestored(detail) {
        if (!isCurrentGeneration()) return;
        emitMetrics({ at: performance.now(), detail, phase: 'context-restored' });
        emitter.emit('contextrestored', {});
        emitRenderState('ready');
      },
      onError(error) {
        if (!isCurrentGeneration()) return;
        handleSetupError(error, backend.setupErrorMessage ?? 'Unknown scatter renderer error.');
      },
      onReady() {
        if (!isCurrentGeneration()) return;
        emitRenderState('ready');
      },
    });
    resizeRenderer();
    if (backend.asynchronousReady !== true) emitRenderState('ready');
  }

  function destroyRenderer(): void {
    rendererGeneration += 1;
    renderer?.dispose();
    renderer = null;
  }

  function getCurrentLayout() {
    const rect = getHostLayoutRect();
    return createFastScatterLayout(optionsState.spec, {
      focusedPlotId: optionsState.focusedPlotId,
      heightCssPx: rect.height,
      navigatorCssPx: optionsState.navigatorCssPx ?? DEFAULT_NAVIGATOR_CSS_PX,
      widthCssPx: rect.width,
    });
  }

  function getCurrentPlotRects() {
    return getCurrentLayout().plotRects;
  }

  function getLayoutSnapshot(): FastScatterLayoutSnapshot {
    const { axisByColumn, xKey } = optionsState.columns as FastScatterDisplayColumns;
    return {
      ...getCurrentLayout(),
      axisByColumn,
      focusedPlotId: optionsState.focusedPlotId ?? null,
      spec: optionsState.spec,
      viewport: optionsState.viewport,
      xKey,
    };
  }

  function emitLayoutChange(reason: FastScatterLayoutChangeEvent['reason']): void {
    if (!disposed) emitter.emit('layoutchange', { layout: getLayoutSnapshot(), reason });
  }

  function getHostLayoutRect(): DOMRect {
    const rect = hostElement.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return rect;
    }
    const parentRect = hostElement.parentElement?.getBoundingClientRect();
    if (parentRect !== undefined && parentRect.width > 0 && parentRect.height > 0) {
      return parentRect;
    }
    const shell = hostElement.closest('.scatter-fast-chart-shell');
    const shellRect = shell?.getBoundingClientRect();
    const header = shell?.querySelector('.fast-route-header');
    const headerRect = header?.getBoundingClientRect();
    if (shellRect !== undefined && shellRect.width > 0 && shellRect.height > 0) {
      return new DOMRect(
        shellRect.x,
        (headerRect?.bottom ?? shellRect.y) - shellRect.y,
        shellRect.width,
        Math.max(0, shellRect.height - (headerRect?.height ?? 0)),
      );
    }
    return rect;
  }

  function handleSetupError(error: unknown, fallback: string): void {
    const message = error instanceof Error ? error.message : fallback;
    emitRenderState('error', message);
  }

  if (backend.attachContextLifecycle !== undefined) {
    disposables.add(
      backend.attachContextLifecycle(canvas, {
        onLost(event) {
          if (disposed) {
            return;
          }
          emitMetrics({ at: performance.now(), phase: 'context-lost' });
          emitter.emit('contextlost', { originalEvent: event });
          emitRenderState('rendering', backend.contextLostMessage);
          destroyRenderer();
        },
        onRestored(event) {
          if (disposed) {
            return;
          }
          emitMetrics({ at: performance.now(), phase: 'context-restored' });
          emitter.emit('contextrestored', { originalEvent: event });
          try {
            createRenderer();
          } catch (error) {
            handleSetupError(
              error,
              backend.contextRestoreErrorMessage ?? 'Unknown scatter renderer restore error.',
            );
          }
        },
      }),
    );
  }

  disposables.add(
    createResizeLifecycle(hostElement, (event) => {
      const useVisibleFallback =
        (event.cssSize.width <= 0 || event.cssSize.height <= 0) &&
        hostElement.offsetParent !== null;
      const fallbackRect = useVisibleFallback ? getHostLayoutRect() : null;
      renderer?.resize(
        event.cssSize.width > 0 ? event.cssSize.width : (fallbackRect?.width ?? 0),
        event.cssSize.height > 0 ? event.cssSize.height : (fallbackRect?.height ?? 0),
        event.devicePixelRatio,
      );
      refreshNavigatorOverlay();
      refreshPointMarkerOverlays();
      refreshReferenceLineOverlays();
      emitLayoutChange('resize');
    }),
  );

  const commands: FastScatterPlotCommands = {
    clearPointMarkers() {
      if (disposed || pointMarkerSourceIndices.length === 0) {
        return;
      }
      pointMarkerSourceIndices = [];
      refreshPointMarkerOverlays();
    },
    clearHover() {
      commitHover(null);
    },
    clearSelection(kind = 'replace') {
      if (disposed) {
        return null;
      }
      selectionVersion += 1;
      activeSelectionFilters = [];
      ownSelections.delete(instance);
      const emptySourceIndices = new Uint32Array(0);
      const currentSelection = optionsState.selectedSourceIndices;
      if ((currentSelection === undefined || currentSelection.length === 0) && !linkedSelections.has(instance)) {
        commands.clearOverlays('committed-selection');
        return {
          durationMs: 0,
          filters: activeSelectionFilters,
          kind,
          plotId: activePlotId ?? optionsState.spec.plots[0]?.id ?? 'programmatic',
          sampleIds: [],
          selectedCount: 0,
          sourceIndices: emptySourceIndices,
          tool: 'programmatic',
          viewport: optionsState.viewport,
        };
      }
      commands.clearOverlays('committed-selection');
      return commitSelection({
        durationMs: 0,
        kind,
        operation: 'clear-selection',
        plotId: activePlotId ?? optionsState.spec.plots[0]?.id ?? 'programmatic',
        rawSourceIndices: emptySourceIndices,
        tool: 'programmatic',
      });
    },
    clearOverlays(kind?: FastScatterOverlayKind) {
      if (disposed) {
        return;
      }
      const nextOverlays = kind
        ? overlays.filter((overlay) => overlay.kind !== kind)
        : [];
      if (nextOverlays.length === overlays.length) {
        return;
      }
      overlays = nextOverlays;
      emitter.emit('overlaychange', { overlays, reason: 'clear' });
    },
    getAggregation() {
      return renderer?.getAggregation?.() ?? null;
    },
    getCanvas() {
      return canvas;
    },
    getHostElement() {
      return hostElement;
    },
    getOverlayElement() {
      return overlayElement;
    },
    getOverlays() {
      return overlays;
    },
    getReferenceLineAtPoint({
      draggableOnly = false,
      hitToleranceCssPx = 6,
      pointerCssX,
      pointerCssY,
    }) {
      if (disposed) return null;
      const tolerance = Math.max(0, hitToleranceCssPx);
      const referenceOverlays = overlays.filter(
        (overlay) => overlay.kind === 'reference-line',
      );
      let nearest: ReturnType<FastScatterPlotCommands['getReferenceLineAtPoint']> = null;
      for (let overlayIndex = referenceOverlays.length - 1; overlayIndex >= 0; overlayIndex -= 1) {
        const overlay = referenceOverlays[overlayIndex]!;
        if (draggableOnly && overlay.line.draggable !== true) continue;
        for (const segment of overlay.segments) {
          if (pointerCssY < segment.y1CssPx || pointerCssY > segment.y2CssPx) continue;
          const distanceCssPx = Math.abs(pointerCssX - segment.xCssPx);
          if (distanceCssPx > tolerance ||
              (nearest !== null && distanceCssPx >= nearest.distanceCssPx)) continue;
          nearest = {
            distanceCssPx,
            formattedValue: overlay.formattedValue,
            id: overlay.referenceLineId,
            line: overlay.line,
            plotId: segment.plotId,
            value: overlay.value,
            xCssPx: segment.xCssPx,
          };
        }
      }
      return nearest;
    },
    getReferenceLines() {
      return referenceLines;
    },
    getLayout() {
      return getLayoutSnapshot();
    },
    getPlotRectAtPoint(pointerCssX, pointerCssY) {
      return findFastScatterPlotRectAtPoint(
        getCurrentPlotRects(),
        pointerCssX,
        pointerCssY,
      );
    },
    getPlotXKey() {
      return optionsState.columns.xKey ?? null;
    },
    getPlotYKey(plotId) {
      return optionsState.spec.plots.find((plot) => plot.id === plotId)?.yKey ?? null;
    },
    getNavigatorRect() {
      return getCurrentLayout().navigatorRect;
    },
    getNavigatorWindowPixels(widthCssPx) {
      return calculateFastScatterNavigatorWindowPixels(
        optionsState.viewport.x,
        dataDomain.x,
        widthCssPx,
      );
    },
    getRenderSnapshot() {
      const rect = hostElement.getBoundingClientRect();
      return {
        aggregation: renderer?.getAggregation?.() ?? null,
        canvas: {
          cssHeight: rect.height,
          cssWidth: rect.width,
          devicePixelRatio: globalThis.devicePixelRatio || 1,
          height: canvas.height,
          width: canvas.width,
        },
        renderState,
        renderStateMessage,
      };
    },
    getStateSnapshot() {
      return {
        activePlotId,
        cursor: cursorState,
        heatmapBinSizePx: optionsState.heatmapBinSizePx,
        hoverSourceIndex: activeHover,
        measurement: activeMeasurement,
        mode: optionsState.mode,
        overlays,
        pointMarkerSourceIndices,
        pointSizeScale: optionsState.pointSizeScale,
        referenceLineHover: activeReferenceLineHover,
        referenceLines,
        render: commands.getRenderSnapshot(),
        selectionFilters: activeSelectionFilters,
        selectedSourceIndices: optionsState.selectedSourceIndices ?? new Uint32Array(0),
        viewport: optionsState.viewport,
        visualizationMode: optionsState.visualizationMode ?? 'points',
      };
    },
    emitBrushEvent(event: FastScatterBrushEvent) {
      if (disposed) {
        return;
      }
      emitter.emit(brushEventNameForPhase(event.phase), event as never);
    },
    emitGesture(event) {
      if (!disposed) emitter.emit('gesture', event);
    },
    playEasterEgg(request) {
      if (disposed) {
        return false;
      }
      return renderer?.playEasterEgg?.(request) ?? false;
    },
    render() {
      if (disposed) {
        return;
      }
      renderer?.render();
    },
    requestHeatmapBinSizeAdjust(request) {
      if (disposed) {
        return;
      }
      emitter.emit('heatmapbinsizeadjustrequest', {
        delta: request.delta,
        heatmapBinSizePx: request.heatmapBinSizePx ?? optionsState.heatmapBinSizePx,
        palette: request.palette ?? optionsState.heatmapPalette,
        source: request.source ?? 'command',
      });
    },
    requestPointSizeAdjust(request) {
      if (disposed) {
        return;
      }
      emitter.emit('pointsizeadjustrequest', {
        delta: request.delta,
        mode: request.mode ?? optionsState.visualizationMode ?? 'points',
        pointSizeScale: request.pointSizeScale ?? optionsState.pointSizeScale,
        source: request.source ?? 'command',
      });
    },
    requestViewportUndo(source = 'command') {
      if (disposed) {
        return;
      }
      emitter.emit('viewportundorequest', { source });
    },
    resize() {
      resizeRenderer();
    },
    setActivePlot(plotId, reason = 'command') {
      if (disposed || activePlotId === plotId) {
        return;
      }
      const previousPlotId = activePlotId;
      activePlotId = plotId;
      emitter.emit('activeplotchange', { plotId, previousPlotId, reason });
    },
    setCursorState(cursor, reason = 'command') {
      if (disposed || cursorState === cursor) {
        return;
      }
      const previousCursor = cursorState;
      cursorState = cursor;
      emitter.emit('cursorchange', { cursor, previousCursor, reason });
    },
    setHoverSourceIndex(sourceIndex) {
      if (disposed) {
        return;
      }
      const normalized = normalizeHoverSourceIndex(sourceIndex, optionsState.columns);
      if (normalized === null) {
        commitHover(null, undefined, undefined, 'programmatic');
        return;
      }
      const hover = createProgrammaticHoverEvent(normalized);
      commitHover(
        hover,
        hover?.canvasPoint.canvasX,
        hover?.canvasPoint.canvasY,
        'programmatic',
      );
    },
    setOverlays(nextOverlays, reason = 'set') {
      if (disposed) {
        return;
      }
      if (reason === 'set') {
        const nextKinds = new Set(nextOverlays.map((overlay) => overlay.kind));
        overlays = [
          ...overlays.filter((overlay) => !nextKinds.has(overlay.kind)),
          ...nextOverlays,
        ];
      } else {
        overlays = [...nextOverlays];
      }
      emitter.emit('overlaychange', { overlays, reason });
    },
    requestReferenceLineCreate({
      pointerCssX,
      pointerCssY,
      source = 'programmatic',
    }) {
      if (disposed) return null;
      const plotRect = commands.getPlotRectAtPoint(pointerCssX, pointerCssY);
      if (plotRect === null) return null;
      const value = pixelToAxis(
        pointerCssX,
        optionsState.viewport.x,
        plotRect.xCssPx,
        plotRect.xCssPx + plotRect.widthCssPx,
      );
      if (!Number.isFinite(value)) return null;
      const event = {
        axis: 'x' as const,
        canvasPoint: { xCssPx: pointerCssX, yCssPx: pointerCssY },
        formattedValue: formatFastScatterAxisValue(getXAxis(), value),
        plotId: plotRect.id,
        source,
        value,
        xKey: optionsState.columns.xKey ?? null,
      };
      optionsState.onReferenceLineCreateRequest?.(event);
      emitter.emit('referencelinecreaterequest', event);
      return event;
    },
    setReferenceLineHover(request) {
      if (disposed) return null;
      const next = request === null
        ? null
        : {
            canvasPoint: {
              xCssPx: request.pointerCssX,
              yCssPx: request.pointerCssY,
            },
            detailsVisible: request.detailsVisible ?? true,
            formattedValue: request.hit.formattedValue,
            id: request.hit.id,
            line: request.hit.line,
            plotId: request.hit.plotId,
            value: request.hit.value,
          };
      if (areReferenceLineHoverEventsEqual(activeReferenceLineHover, next)) {
        return activeReferenceLineHover;
      }
      activeReferenceLineHover = next;
      refreshReferenceLineOverlays();
      optionsState.onReferenceLineHoverChange?.(next);
      emitter.emit('referencelinehoverchange', next);
      return next;
    },
    setReferenceLines(lines) {
      if (disposed) return;
      replaceReferenceLines(lines);
    },
    setReferenceLineValue({
      emit = false,
      id,
      phase = 'commit',
      previousValue,
      source = 'programmatic',
      value,
    }) {
      if (disposed || !Number.isFinite(value)) return false;
      const index = referenceLines.findIndex((line) => line.id === id);
      if (index < 0) return false;
      const current = referenceLines[index]!;
      const previous = previousValue ?? current.value;
      const nextLine = current.value === value ? current : { ...current, value };
      if (nextLine !== current) {
        referenceLines = referenceLines.map((line, lineIndex) =>
          lineIndex === index ? nextLine : line,
        );
        optionsState = { ...optionsState, referenceLines };
      }
      activeReferenceLineDraggingId =
        phase === 'start' || phase === 'preview' ? id : null;
      const previousReferenceLineHover = activeReferenceLineHover;
      if (activeReferenceLineHover?.id === id) {
        activeReferenceLineHover = {
          ...activeReferenceLineHover,
          formattedValue: formatFastScatterAxisValue(getXAxis(), value),
          line: nextLine,
          value,
        };
      }
      refreshReferenceLineOverlays();
      emitReferenceLineHoverChangeIfNeeded(previousReferenceLineHover);
      if (emit) {
        const event = {
          formattedValue: formatFastScatterAxisValue(getXAxis(), value),
          id,
          line: nextLine,
          phase,
          previousValue: previous,
          source,
          value,
        };
        optionsState.onReferenceLineChange?.(event);
        emitter.emit('referencelinechange', event);
      }
      return true;
    },
    setViewport(
      viewport: FastScatterViewport,
      reason: FastScatterViewportChangeReason = 'programmatic',
      phase: FastScatterViewportChangePhase = 'commit',
    ) {
      if (disposed) {
        return;
      }
      optionsState = { ...optionsState, viewport };
      viewportGeneration += 1;
      if (renderer?.updateViewport !== undefined) {
        renderer.updateViewport(viewport, {
          generation: viewportGeneration,
          phase,
          reason,
        });
      } else {
        renderer?.update({ viewport });
      }
      const previousReferenceLineHover = activeReferenceLineHover;
      reconcileReferenceLineHoverState();
      if (phase === 'commit') {
        refreshNavigatorOverlay();
        refreshPointMarkerOverlays();
      }
      refreshReferenceLineOverlays();
      emitReferenceLineHoverChangeIfNeeded(previousReferenceLineHover);
      optionsState.onViewportChange?.(viewport, reason, phase);
      emitter.emit('viewportchange', { phase, reason, viewport });
    },
    panFromDrag(request) {
      if (disposed) {
        return null;
      }
      const startedAt = performance.now();
      const result = panFastScatterViewportFromDrag({
        axisMode: request.axisMode,
        currentPointerCssX: request.currentPointerCssX,
        currentPointerCssY: request.currentPointerCssY,
        plotId: request.plotId,
        plotRects: getCurrentPlotRects(),
        startPointerCssX: request.startPointerCssX,
        startPointerCssY: request.startPointerCssY,
        startViewport: request.startViewport,
      });

      if (result === null) {
        return null;
      }

      commands.setViewport(result.viewport, 'drag', 'preview');
      emitMetrics({
        at: performance.now(),
        detail: JSON.stringify({
          axisMode: request.axisMode,
          deltaX: result.deltaX,
          deltaY: result.deltaY,
          operation: 'drag-pan',
          plotId: result.plotId,
          updateCount: request.updateCount ?? 0,
        }),
        durationMs: performance.now() - startedAt,
        phase: 'interaction',
      });
      return result;
    },
    hoverAtPoint(request) {
      if (disposed) {
        return null;
      }
      if ((optionsState.visualizationMode ?? 'points') === 'heatmap') {
        const aggregateHover = lookupAggregateHoverAtPoint(
          request.pointerCssX,
          request.pointerCssY,
          request.source,
        );
        commitHover(aggregateHover, request.pointerCssX, request.pointerCssY, 'pointer');
        return aggregateHover;
      }
      const lookup = lookupFastScatterNearestPoint({
        columns: optionsState.columns,
        hoverIndex: optionsState.hoverIndex,
        isPointEligible: renderer?.isPointRendered === undefined
          ? undefined
          : (pointIndex, plotId) => renderer?.isPointRendered?.(pointIndex, plotId) ?? true,
        maxDistanceCssPx: 18,
        plotRects: getCurrentPlotRects(),
        pointerCssX: request.pointerCssX,
        pointerCssY: request.pointerCssY,
        spec: optionsState.spec,
        viewport: optionsState.viewport,
      });
      const hover =
        lookup.hit === null
          ? null
          : {
              canvasPoint: lookup.hit.canvasPoint,
              candidateCount: lookup.diagnostics.candidateCount,
              distancePx: lookup.hit.distancePx,
              durationMs: lookup.diagnostics.durationMs,
              pinned: false,
              point: lookup.hit.point,
              source: request.source,
              sourcePointIndex: lookup.hit.pointIndex,
            };
      const aggregateHover = lookupAggregateHoverAtPoint(
        request.pointerCssX,
        request.pointerCssY,
        request.source,
      );
      if (aggregateHover !== null) {
        commitHover(aggregateHover, request.pointerCssX, request.pointerCssY, 'pointer');
        return aggregateHover;
      }
      commitHover(hover, request.pointerCssX, request.pointerCssY, 'pointer');
      emitMetrics({
        at: performance.now(),
        detail: JSON.stringify({
          candidateCount: lookup.diagnostics.candidateCount,
          changed: true,
          distancePx: lookup.hit?.distancePx ?? null,
          operation: 'nearest-point-lookup',
          plotId: lookup.diagnostics.plotId,
          scheduling: 'raf-coalesced',
          source: hover?.source ?? 'none',
          sourceIndex: hover?.point.sourceIndex ?? null,
          yKey: lookup.diagnostics.yKey,
        }),
        durationMs: lookup.diagnostics.durationMs,
        phase: 'hover',
        pointCount: optionsState.columns.x.length,
      });
      return hover;
    },
    dragNavigator(request) {
      if (disposed) {
        return null;
      }
      const startedAt = performance.now();
      const domain = dataDomain.x;
      const x =
        request.edge === null
          ? dragFastScatterNavigatorWindow({
              currentPointerCssX: request.currentPointerCssX,
              domain,
              startPointerCssX: request.startPointerCssX,
              startWindow: request.startWindow,
              widthCssPx: request.widthCssPx,
            })
          : resizeFastScatterNavigatorWindow({
              currentPointerCssX: request.currentPointerCssX,
              domain,
              edge: request.edge,
              startPointerCssX: request.startPointerCssX,
              startWindow: request.startWindow,
              widthCssPx: request.widthCssPx,
            });
      const nextViewport = createFastScatterViewportWithSharedX(optionsState.viewport, x);
      commands.setViewport(nextViewport, 'navigator', 'preview');
      emitMetrics({
        at: performance.now(),
        detail: JSON.stringify({
          durationMs: performance.now() - startedAt,
          edge: request.edge ?? 'window',
          operation: 'navigator-drag',
          updateCount: request.updateCount ?? 0,
          windowMax: x.max,
          windowMin: x.min,
        }),
        durationMs: performance.now() - startedAt,
        phase: 'interaction',
      });
      return x;
    },
    setMeasurement(measurement) {
      if (disposed) {
        return;
      }
      activeMeasurement = measurement;
      updateMeasurementOverlay(measurement);
      optionsState.onMeasurementChange?.(measurement);
      emitter.emit('measurementchange', measurement);
    },
    selectLasso(request) {
      if (disposed) {
        return null;
      }
      const startedAt = performance.now();
      const aggregateSelection = collectHeatmapAggregateSelectionInPolygon({
        points: request.points,
        plotId: request.plotId,
      });
      const polygonSelection =
        aggregateSelection === null
          ? selectFastScatterSourceIndicesInPolygon(optionsState.columns, {
              points: request.points,
              yKey: request.yKey,
            })
          : null;
      const durationMs = performance.now() - startedAt;
      const rawSelection =
        aggregateSelection?.sourceIndices ??
        polygonSelection?.sourceIndices ??
        new Uint32Array(0);
      return commitSelection({
        durationMs,
        kind: request.kind ?? 'replace',
        metricDetail: {
          candidateCount:
            aggregateSelection?.candidateCount ??
            polygonSelection?.diagnostics.candidateCount ??
            0,
          computeMs: durationMs,
          lassoPointCount: request.points.length,
          mode: aggregateSelection === null ? 'source-indices' : 'aggregate-heatmap',
          observableMs: durationMs,
          transferMs: 0,
        },
        operation: 'lasso-selection',
        plotId: request.plotId,
        rawSourceIndices: rawSelection,
        selectionFilter: createLassoSelectionFilter(request),
        tool: 'lasso',
      });
    },
    selectLassoAsync(request) {
      const bounds = getFastScatterSelectionPolygonBounds(request);
      return selectAsync({
        plotId: request.plotId,
        select: () => commands.selectLasso(request),
        selectionFilter: () => createLassoSelectionFilter(request),
        shape: bounds && { points: request.points, x: bounds.x, y: bounds.y, yKey: request.yKey },
        tool: 'lasso',
      }, request.kind, request.signal);
    },
    selectRectangle(request) {
      if (disposed) {
        return null;
      }
      const startedAt = performance.now();
      const aggregateSelection = collectHeatmapAggregateSelectionInBounds({
        plotId: request.plotId,
        xBounds: request.bounds.x,
        yBounds: request.bounds.y,
      });
      const sourceSelection =
        aggregateSelection === null
          ? selectFastScatterSourceIndicesInBounds(optionsState.columns, request.bounds)
          : null;
      const durationMs = performance.now() - startedAt;
      const rawSourceIndices =
        aggregateSelection?.sourceIndices ?? sourceSelection ?? new Uint32Array(0);
      return commitSelection({
        durationMs,
        kind: request.kind ?? 'replace',
        metricDetail: {
          candidateCount:
            aggregateSelection?.candidateCount ??
            estimateFastScatterSelectionCandidateCount(
              optionsState.columns,
              request.bounds,
            ),
          computeMs: durationMs,
          mode: aggregateSelection === null ? 'source-indices' : 'aggregate-heatmap',
          observableMs: durationMs,
          transferMs: 0,
        },
        operation: 'rectangle-selection',
        plotId: request.plotId,
        rawSourceIndices,
        selectionFilter: createRectangleSelectionFilter(request),
        tool: 'rectangle',
      });
    },
    selectRectangleAsync(request) {
      return selectAsync({
        plotId: request.plotId,
        select: () => commands.selectRectangle(request),
        selectionFilter: () => createRectangleSelectionFilter(request),
        shape: {
          x: normalizeScatterRange(request.bounds.x),
          y: normalizeScatterRange(request.bounds.y),
          yKey: request.bounds.yKey,
        },
        tool: 'rectangle',
      }, request.kind, request.signal);
    },
    togglePointMarker(request) {
      if (
        disposed ||
        (optionsState.visualizationMode ?? 'points') !== 'points' ||
        resolvePointIndexForSourceIndex(request.sourceIndex) === null
      ) {
        return false;
      }

      const sourceIndex = Math.floor(request.sourceIndex);
      const existingIndex = pointMarkerSourceIndices.indexOf(sourceIndex);
      if (existingIndex >= 0) {
        pointMarkerSourceIndices = pointMarkerSourceIndices.filter(
          (candidate) => candidate !== sourceIndex,
        );
        refreshPointMarkerOverlays();
        return false;
      }

      const nextSourceIndices = [...pointMarkerSourceIndices, sourceIndex];
      pointMarkerSourceIndices =
        nextSourceIndices.length > MAX_POINT_MARKERS
          ? nextSourceIndices.slice(nextSourceIndices.length - MAX_POINT_MARKERS)
          : nextSourceIndices;
      refreshPointMarkerOverlays();
      return true;
    },
    zoomToRectangle(request) {
      if (disposed) {
        return null;
      }
      const feedback = createFastScatterRectangleZoomFeedback({
        axisMode: request.axisMode,
        axisModeStrategy: request.axisModeStrategy,
        currentPointerCssX: request.currentPointerCssX,
        currentPointerCssY: request.currentPointerCssY,
        plotRect: request.plotRect,
        startPointerCssX: request.startPointerCssX,
        startPointerCssY: request.startPointerCssY,
      });

      if (feedback !== null) {
        commands.setOverlays([
          {
            id: 'rectangle-zoom-preview',
            kind: 'rectangle-zoom',
            plotId: feedback.plotId,
            rect: feedback,
          },
        ]);
      }

      const startedAt = request.startedAt ?? performance.now();
      const result = zoomFastScatterViewportToRectangle({
        axisMode: request.axisMode,
        axisModeStrategy: request.axisModeStrategy,
        currentPointerCssX: request.currentPointerCssX,
        currentPointerCssY: request.currentPointerCssY,
        plotRect: request.plotRect,
        startPointerCssX: request.startPointerCssX,
        startPointerCssY: request.startPointerCssY,
        viewport: optionsState.viewport,
      });

      if (result === null) {
        return null;
      }

      commands.setViewport(result.viewport, 'rectangle-zoom');
      emitMetrics({
        at: performance.now(),
        detail: JSON.stringify({
          axisMode: resolveFastScatterRectangleZoomEffectiveAxisMode(request),
          operation: 'rectangle-zoom',
          plotId: result.plotId,
          rectHeight: result.zoomRect.heightCssPx,
          rectWidth: result.zoomRect.widthCssPx,
        }),
        durationMs: performance.now() - startedAt,
        phase: 'interaction',
      });
      return result;
    },
    zoomAtPointer(request) {
      if (disposed) {
        return null;
      }
      const startedAt = performance.now();
      const result = zoomFastScatterViewportAtPointer({
        axisMode: request.axisMode,
        deltaMode: request.deltaMode,
        deltaY: request.deltaY,
        plotRects: getCurrentPlotRects(),
        pointerCssX: request.pointerCssX,
        pointerCssY: request.pointerCssY,
        viewport: optionsState.viewport,
      });

      if (result === null) {
        return null;
      }

      commands.setViewport(result.viewport, 'wheel', request.phase ?? 'commit');
      emitMetrics({
        at: performance.now(),
        detail: JSON.stringify({
          axisMode: request.axisMode,
          browserDeltaX: request.deltaX ?? 0,
          browserDeltaY: request.deltaY,
          effectiveDeltaY: request.deltaY,
          operation: 'wheel-zoom',
          plotId: result.plotId,
          scale: result.scale,
        }),
        durationMs: performance.now() - startedAt,
        phase: 'interaction',
      });
      return result;
    },
  };

  async function selectAsync(
    { plotId, select, selectionFilter, shape, tool }: {
      plotId: string;
      select(): FastScatterSelectionEvent | null;
      selectionFilter(): FastScatterSelectionFilter;
      /** Null for an outline without an area, which selects no rows. */
      shape: ScatterSelectionShape | null;
      tool: 'lasso' | 'rectangle';
    },
    kind: FastScatterSelectionKind = 'replace',
    signal?: AbortSignal,
  ): Promise<FastScatterSelectionEvent | null> {
    if (disposed || signal?.aborted) return null;
    const version = ++selectionVersion;
    const isCurrent = () => !disposed && version === selectionVersion && signal?.aborted !== true;
    const startedAt = performance.now();
    // Internal to the built-in renderers, so it is not part of their public interface.
    const selectOnGpu: SelectScatterRowsOnGpu = async (request) =>
      await (renderer as { selectRows?: SelectScatterRowsOnGpu } | null)?.selectRows?.(request) ?? null;
    // Data that changes meanwhile needs a new pass. The blocking command ends
    // the race when a stream is faster than that.
    for (let attempt = 0; attempt < MAX_ASYNC_SELECTION_ATTEMPTS; attempt += 1) {
      const { aggregation, columns } = optionsState;
      if ((renderer?.getAggregation?.() ?? aggregation)?.kind === 'heatmap' || shape === null) break;
      const result = await selectScatterRows(columns, shape, isCurrent, selectOnGpu);
      if (result === null || !isCurrent()) return null;
      const current = optionsState.columns;
      // Only the columns of a client view keep their values. Applications can
      // refill the same arrays and pass them in a new object.
      if (current !== columns && !(
        boundScatterColumns.has(columns) && boundScatterColumns.has(current) &&
        current.x === columns.x && current.y[shape.yKey] === columns.y[shape.yKey]
      )) continue;
      const computeMs = performance.now() - startedAt;
      return commitSelection({
        durationMs: computeMs,
        kind,
        metricDetail: { backend: result.backend, computeMs, mode: 'asynchronous' },
        operation: `${tool}-selection`,
        plotId,
        rawSourceIndices: rowsToSourceIndices(result.rows, current),
        rows: result.rows,
        selectionFilter: selectionFilter(),
        tool,
      });
    }
    return select();
  }

  function commitSelection({
    durationMs,
    kind,
    metricDetail,
    operation,
    plotId,
    rawSourceIndices,
    rows,
    selectionFilter,
    tool,
  }: {
    durationMs: number;
    kind: 'append' | 'replace';
    metricDetail?: Record<string, number | string>;
    operation: string;
    plotId: string;
    rawSourceIndices: Uint32Array;
    /** The rows of this gesture, also the ones that a client view hides. */
    rows?: RowMask;
    selectionFilter?: FastScatterSelectionFilter;
    tool: 'lasso' | 'programmatic' | 'rectangle';
  }) {
    selectionVersion += 1;
    const sourceIndices =
      kind === 'append'
        ? mergeFastScatterSelectionSourceIndices(
            optionsState.selectedSourceIndices ?? new Uint32Array(0),
            rawSourceIndices,
          )
        : rawSourceIndices;
    const selectionState = createFastScatterSelectionState(
      optionsState.columns,
      sourceIndices,
    );
    activeSelectionFilters =
      kind === 'append'
        ? selectionFilter === undefined
          ? activeSelectionFilters
          : [...activeSelectionFilters, selectionFilter]
        : selectionFilter === undefined
          ? []
          : [selectionFilter];
    optionsState = { ...optionsState, selectedSourceIndices: selectionState.sourceIndices };
    renderer?.update({ selectedSourceIndices: selectionState.sourceIndices });
    const event = {
      durationMs,
      filters: activeSelectionFilters,
      kind,
      plotId,
      sampleIds: selectionState.sampleIds,
      selectedCount: selectionState.selectedCount,
      sourceIndices: selectionState.sourceIndices,
      tool,
      viewport: optionsState.viewport,
    };
    selectionInputs.set(event, {
      continues: ownSelections.has(instance), rows, sourceIndices: rawSourceIndices,
    });
    ownSelections.add(instance);
    optionsState.onSelectionChange?.(event);
    emitter.emit('selectionchange', event);
    emitMetrics({
      at: performance.now(),
      detail: JSON.stringify({
        candidateCount: rawSourceIndices.length,
        computeMs: durationMs,
        durationMs,
        mode: 'programmatic',
        operation,
        plotId,
        ...metricDetail,
        observableMs: metricDetail?.observableMs ?? durationMs,
        sampleIds: selectionState.sampleIds,
        selectedCount: selectionState.selectedCount,
        transferMs: metricDetail?.transferMs ?? 0,
      }),
      durationMs,
      phase: 'selection',
      selectedPointCount: selectionState.selectedCount,
    });
    return event;
  }

  function createRectangleSelectionFilter(request: {
    bounds: {
      x: FastScatterRange;
      y: FastScatterRange;
      yKey: string;
    };
    plotId: string;
  }): FastScatterSelectionFilter {
    const x = normalizeScatterRange(request.bounds.x);
    const y = normalizeScatterRange(request.bounds.y);
    const source = getAxisForColumn(request.bounds.yKey)?.source;
    return {
      dimensions: createScatterSelectionDimensions(request.bounds.yKey, x, y),
      parameterKey: request.bounds.yKey,
      plotId: request.plotId,
      ranges: {
        parameter: y,
        x,
        y,
      },
      shape: 'rectangle',
      ...(source === undefined ? {} : { source }),
      yKey: request.bounds.yKey,
    };
  }

  function createLassoSelectionFilter(request: {
    plotId: string;
    points: readonly FastScatterSelectionPoint[];
    yKey: string;
  }): FastScatterSelectionFilter {
    const bounds = getScatterSelectionPointBounds(request.points) ?? {
      x: { max: 0, min: 0 },
      y: { max: 0, min: 0 },
    };
    const x = normalizeScatterRange(bounds.x);
    const y = normalizeScatterRange(bounds.y);
    const source = getAxisForColumn(request.yKey)?.source;
    return {
      dimensions: createScatterSelectionDimensions(request.yKey, x, y),
      parameterKey: request.yKey,
      plotId: request.plotId,
      points: request.points.map((point) => ({ x: point.x, y: point.y })),
      ranges: {
        parameter: y,
        x,
        y,
      },
      shape: 'lasso',
      ...(source === undefined ? {} : { source }),
      yKey: request.yKey,
    };
  }

  function createScatterSelectionDimensions(
    yKey: string,
    x: FastScatterRange,
    y: FastScatterRange,
  ): readonly FastScatterSelectionDimension[] {
    return [
      createScatterSelectionDimension('x', getXAxisKey(), x, getXAxis()),
      createScatterSelectionDimension('y', yKey, y, getAxisForColumn(yKey)),
    ];
  }

  function createScatterSelectionDimension(
    axis: 'x' | 'y',
    parameterKey: string,
    range: FastScatterRange,
    axisMetadata: FastScatterPointAxisMetadata | undefined,
  ): FastScatterSelectionDimension {
    const valueType = axisMetadata?.kind ?? 'unknown';
    const values = getScatterSelectedCategoricalValues(axisMetadata, range);
    return {
      axis,
      parameterKey,
      range,
      ...(axisMetadata?.source === undefined ? {} : { source: axisMetadata.source }),
      valueType,
      ...(values === undefined ? {} : { values }),
    };
  }

  function getScatterSelectedCategoricalValues(
    axisMetadata: FastScatterPointAxisMetadata | undefined,
    range: FastScatterRange,
  ): FastScatterSelectionDimension['values'] | undefined {
    if (
      axisMetadata === undefined ||
      (axisMetadata.kind !== 'categorical' && axisMetadata.kind !== 'boolean') ||
      axisMetadata.categories === undefined
    ) {
      return undefined;
    }
    return axisMetadata.categories
      .filter(
        (category) => category.encoded >= range.min && category.encoded <= range.max,
      )
      .map((category) => ({
        encoded: category.encoded,
        label: category.label,
        value:
          axisMetadata.kind === 'boolean'
            ? coerceBooleanCategoryValue(category.value)
            : category.value,
      }));
  }

  function coerceBooleanCategoryValue(value: boolean | number | string): boolean | string {
    if (typeof value === 'boolean') {
      return value;
    }
    if (value === 'true') {
      return true;
    }
    if (value === 'false') {
      return false;
    }
    return String(value);
  }

  function getScatterSelectionPointBounds(
    points: readonly FastScatterSelectionPoint[],
  ): { x: FastScatterRange; y: FastScatterRange } | null {
    if (points.length === 0) {
      return null;
    }
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const point of points) {
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
      minY = Math.min(minY, point.y);
      maxY = Math.max(maxY, point.y);
    }
    if (
      !Number.isFinite(minX) ||
      !Number.isFinite(maxX) ||
      !Number.isFinite(minY) ||
      !Number.isFinite(maxY)
    ) {
      return null;
    }
    return {
      x: { max: maxX, min: minX },
      y: { max: maxY, min: minY },
    };
  }

  function normalizeScatterRange(range: FastScatterRange): FastScatterRange {
    return {
      max: Math.max(range.min, range.max),
      min: Math.min(range.min, range.max),
    };
  }

  function lookupAggregateHoverAtPoint(
    pointerCssX: number,
    pointerCssY: number,
    source: 'measure' | 'shift-hover',
  ) {
    const visualizationMode = optionsState.visualizationMode ?? 'points';
    if (visualizationMode === 'points') {
      return null;
    }
    const aggregation = renderer?.getAggregation?.() ?? optionsState.aggregation ?? null;
    if (aggregation === null || aggregation.kind !== visualizationMode) {
      return null;
    }
    const plotRects = getCurrentPlotRects();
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
      aggregate: createAggregateSummary(lookup.hit),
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

  function createProgrammaticHoverEvent(sourceIndex: number): FastScatterHoverEvent | null {
    const pointIndex = resolvePointIndexForSourceIndex(sourceIndex);
    if (pointIndex === null || !clientRowIsActive(optionsState.columns.activeMask, pointIndex)) {
      return null;
    }

    const plot =
      optionsState.spec.plots.find((item) => item.id === activePlotId) ??
      optionsState.spec.plots.find((item) => item.id === optionsState.focusedPlotId) ??
      optionsState.spec.plots[0];
    if (plot === undefined) {
      return null;
    }

    const x = optionsState.columns.x[pointIndex];
    const y = optionsState.columns.y[plot.yKey]?.[pointIndex];
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
      return null;
    }

    const plotRect = getCurrentPlotRects().find((rect) => rect.id === plot.id);
    const yRange = optionsState.viewport.yByPlot[plot.id];
    if (plotRect === undefined || yRange === undefined) {
      return null;
    }

    return {
      canvasPoint: {
        canvasX: axisToPixel(
          x,
          optionsState.viewport.x,
          plotRect.xCssPx,
          plotRect.xCssPx + plotRect.widthCssPx,
        ),
        canvasY: axisToPixel(
          y,
          yRange,
          plotRect.yCssPx + plotRect.heightCssPx,
          plotRect.yCssPx,
        ),
      },
      candidateCount: 1,
      distancePx: 0,
      durationMs: 0,
      pinned: false,
      point: createFastScatterPointRef({
        columns: optionsState.columns,
        plotId: plot.id,
        sourceIndex,
        fallbackId: optionsState.columns.ids[pointIndex],
        x,
        y,
        yKey: plot.yKey,
      }),
      source: 'programmatic',
      sourcePointIndex: pointIndex,
    };
  }

  function collectHeatmapAggregateSelectionInBounds({
    plotId,
    xBounds,
    yBounds,
  }: {
    plotId: string;
    xBounds: FastScatterRange;
    yBounds: FastScatterRange;
  }): { candidateCount: number; sourceIndices: Uint32Array } | null {
    const aggregation = renderer?.getAggregation?.() ?? optionsState.aggregation ?? null;
    if (aggregation?.kind !== 'heatmap') {
      return null;
    }
    const subplot = aggregation.subplots.find((candidate) => candidate.plotId === plotId);
    if (subplot === undefined) {
      return { candidateCount: 0, sourceIndices: new Uint32Array(0) };
    }
    const selected: Uint32Array[] = [];
    let selectedCount = 0;
    let candidateCount = 0;
    for (let cellIndex = 0; cellIndex < subplot.cellCount; cellIndex += 1) {
      if ((subplot.counts[cellIndex] ?? 0) === 0) {
        continue;
      }
      candidateCount += 1;
      const xBin = cellIndex % subplot.xBinCount;
      const yBin = Math.floor(cellIndex / subplot.xBinCount);
      const centerX = subplot.xRange.min + (xBin + 0.5) * subplot.xBinSize;
      const centerY = subplot.yRange.min + (yBin + 0.5) * subplot.yBinSize;
      if (
        centerX < xBounds.min ||
        centerX > xBounds.max ||
        centerY < yBounds.min ||
        centerY > yBounds.max
      ) {
        continue;
      }
      const membership = materializeFastScatterHeatmapCellSourceIndices(subplot, cellIndex);
      selected.push(membership);
      selectedCount += membership.length;
    }
    return {
      candidateCount,
      sourceIndices: normalizeSelectionSourceIndices(
        concatenateSourceIndexArrays(selected, selectedCount),
      ),
    };
  }

  function collectHeatmapAggregateSelectionInPolygon({
    plotId,
    points,
  }: {
    plotId: string;
    points: readonly FastScatterSelectionPoint[];
  }): { candidateCount: number; sourceIndices: Uint32Array } | null {
    const aggregation = renderer?.getAggregation?.() ?? optionsState.aggregation ?? null;
    if (aggregation?.kind !== 'heatmap') {
      return null;
    }
    const subplot = aggregation.subplots.find((candidate) => candidate.plotId === plotId);
    if (subplot === undefined || points.length < 3) {
      return { candidateCount: 0, sourceIndices: new Uint32Array(0) };
    }
    const selected: Uint32Array[] = [];
    let selectedCount = 0;
    let candidateCount = 0;
    for (let cellIndex = 0; cellIndex < subplot.cellCount; cellIndex += 1) {
      if ((subplot.counts[cellIndex] ?? 0) === 0) {
        continue;
      }
      candidateCount += 1;
      const xBin = cellIndex % subplot.xBinCount;
      const yBin = Math.floor(cellIndex / subplot.xBinCount);
      const center = {
        x: subplot.xRange.min + (xBin + 0.5) * subplot.xBinSize,
        y: subplot.yRange.min + (yBin + 0.5) * subplot.yBinSize,
      };
      if (!isFastScatterPointInPolygon(center, points)) {
        continue;
      }
      const membership = materializeFastScatterHeatmapCellSourceIndices(subplot, cellIndex);
      selected.push(membership);
      selectedCount += membership.length;
    }
    return {
      candidateCount,
      sourceIndices: normalizeSelectionSourceIndices(
        concatenateSourceIndexArrays(selected, selectedCount),
      ),
    };
  }

  function createAggregateSummary(hit: NonNullable<ReturnType<typeof lookupFastScatterAggregateHit>['hit']>) {
    const axisColumns = optionsState.columns as typeof optionsState.columns & {
      axisByColumn?: Readonly<Record<string, Parameters<typeof formatFastScatterAxisValue>[0]>>;
      xKey?: string;
    };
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

  const instance: FastScatterPlotInstance = {
    canvas,
    commands,
    hostElement,
    overlayElement,
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      disposables.dispose();
      emitter.clear();
    },
    on(event, handler) {
      return emitter.on(event, handler);
    },
    update(requestedOptions: Partial<FastScatterPlotOptions>) {
      if (disposed) {
        return;
      }
      // An explicit `focusedPlotId: undefined` clears the focus. The renderers
      // treat `undefined` as "not provided", so pass the clear on as `null`.
      const partialOptions: Partial<FastScatterPlotOptions> =
        'focusedPlotId' in requestedOptions && requestedOptions.focusedPlotId === undefined
          ? { ...requestedOptions, focusedPlotId: null }
          : requestedOptions;
      const next = partialOptions.columns;
      if (next && next !== optionsState.columns && !boundScatterColumns.has(next)) {
        resetScatterIndexes(next);
      }
      const previousSelectedSourceIndices = optionsState.selectedSourceIndices;
      const selectionRepeated = isVisibleLinkedRows(partialOptions.selectedSourceIndices);
      if (
        partialOptions.selectedSourceIndices !== undefined && !selectionRepeated &&
        partialOptions.selectedSourceIndices !== previousSelectedSourceIndices
      ) {
        selectionVersion += 1;
      }
      const nextReferenceLines = partialOptions.referenceLines === undefined
        ? undefined
        : normalizeReferenceLines(partialOptions.referenceLines);
      optionsState = {
        ...optionsState,
        ...partialOptions,
        ...(nextReferenceLines === undefined ? {} : { referenceLines: nextReferenceLines }),
      };
      if (
        partialOptions.columns !== undefined || partialOptions.spec !== undefined ||
        partialOptions.dataDomain !== undefined
      ) {
        dataDomain = partialOptions.dataDomain ??
          calculateFastScatterDomain(optionsState.columns, optionsState.spec);
      }
      if (
        partialOptions.selectedSourceIndices !== undefined && !selectionRepeated &&
        !areSourceIndexArraysEqual(
          previousSelectedSourceIndices,
          partialOptions.selectedSourceIndices,
        )
      ) {
        activeSelectionFilters = [];
        ownSelections.delete(instance);
      }
      if (partialOptions.hoverSourceIndex !== undefined) {
        const normalized = normalizeHoverSourceIndex(
          partialOptions.hoverSourceIndex,
          optionsState.columns,
        );
	        if (normalized === null) {
	          activeHover = null;
	          activeHoverEvent = null;
	          activeHoverSource = null;
	          updateHoverOverlays(null);
	        } else {
	          activeHover = normalized;
	          activeHoverEvent = null;
	          activeHoverSource = 'programmatic';
	        }
        optionsState = { ...optionsState, hoverSourceIndex: normalized };
      }
      renderer?.update(buildRendererUpdateOptions(partialOptions, buildRendererOptions()));
      if (
        partialOptions.viewport !== undefined ||
        partialOptions.columns !== undefined ||
        'focusedPlotId' in partialOptions ||
        'navigatorCssPx' in partialOptions ||
        partialOptions.spec !== undefined
      ) {
        const previousReferenceLineHover = activeReferenceLineHover;
        if (nextReferenceLines === undefined) reconcileReferenceLineHoverState();
        refreshNavigatorOverlay();
        refreshPointMarkerOverlays();
        if (nextReferenceLines === undefined) {
          refreshReferenceLineOverlays();
          emitReferenceLineHoverChangeIfNeeded(previousReferenceLineHover);
        }
      }
      if (nextReferenceLines !== undefined) {
        replaceReferenceLines(nextReferenceLines);
      }
      if (
        partialOptions.viewport !== undefined || partialOptions.columns !== undefined ||
        'focusedPlotId' in partialOptions || partialOptions.spec !== undefined ||
        'navigatorCssPx' in partialOptions
      ) {
        emitLayoutChange('update');
      }
    },
    use(binding: FastScatterBinding) {
      if (disposed) {
        return toDisposable(() => {});
      }
      const attached =
        typeof binding === 'function' ? binding(instance) : binding.attach(instance);
      const disposable = normalizeDisposable(attached);
      bindingDisposables.add(disposable);
      return disposable;
    },
  };

  appendHandlers.set(instance, async ({
    capacity,
    columns,
    dataDomain: nextDomain,
    maxPointSize,
    packedStyles,
    startPoint,
  }) => {
    if (disposed) return;
    if (renderer?.appendData !== undefined) {
      await renderer.appendData({ capacity, columns, maxPointSize, packedStyles, startPoint });
    } else {
      renderer?.update({ columns });
    }
    const domainChanged = !areFastScatterDataDomainsEqual(dataDomain, nextDomain);
    const previousColumns = optionsState.columns as FastScatterDisplayColumns;
    const nextColumns = columns as FastScatterDisplayColumns;
    const axesChanged = previousColumns.axisByColumn !== nextColumns.axisByColumn ||
      previousColumns.xKey !== nextColumns.xKey;
    optionsState = { ...optionsState, columns, dataDomain: nextDomain };
    dataDomain = nextDomain;
    if (domainChanged) refreshNavigatorOverlay();
    // Appended batches can add categories or widen datetime spans; axes read them from the layout.
    if (axesChanged) emitLayoutChange('data');
    if (pointMarkerSourceIndices.length > 0) refreshPointMarkerOverlays();
    if (referenceLines.length > 0) refreshReferenceLineOverlays();
  });
  finishAppendHandlers.set(instance, async () => {
    await renderer?.finishDataAppend?.();
  });

  try {
    createRenderer();
    refreshNavigatorOverlay();
    refreshReferenceLineOverlays();
  } catch (error) {
    handleSetupError(error, backend.setupErrorMessage ?? 'Unknown scatter renderer setup error.');
  }

  return instance;

  function areFastScatterDataDomainsEqual(
    left: FastScatterDataDomain,
    right: FastScatterDataDomain,
  ): boolean {
    if (
      left.x.min !== right.x.min || left.x.max !== right.x.max ||
      Object.keys(left.yByPlot).length !== Object.keys(right.yByPlot).length
    ) return false;
    return Object.entries(left.yByPlot).every(([plotId, range]) => {
      const other = right.yByPlot[plotId];
      return other !== undefined && range.min === other.min && range.max === other.max;
    });
  }

  function replaceOverlayKinds(
    kinds: readonly FastScatterOverlayKind[],
    nextOverlays: readonly FastScatterOverlayDescriptor[],
    reason: 'clear' | 'replace' | 'set' = 'set',
  ): void {
    if (disposed) {
      return;
    }
    const kindSet = new Set(kinds);
    overlays = [
      ...overlays.filter((overlay) => !kindSet.has(overlay.kind)),
      ...nextOverlays,
    ];
    emitter.emit('overlaychange', { overlays, reason });
  }

  function refreshNavigatorOverlay(): void {
    if (disposed) {
      return;
    }
    const layout = getCurrentLayout();
    const navigatorRect = layout.navigatorRect;
    if (navigatorRect === null) {
      replaceOverlayKinds(['navigator'], [], 'clear');
      return;
    }
    const domain = dataDomain.x;
    const windowPixels = calculateFastScatterNavigatorWindowPixels(
      optionsState.viewport.x,
      domain,
      navigatorRect.widthCssPx,
    );
    replaceOverlayKinds(
      ['navigator'],
      [
        {
          domain,
          id: 'x-navigator',
          kind: 'navigator',
          rect: {
            heightCssPx: navigatorRect.heightCssPx,
            widthCssPx: navigatorRect.widthCssPx,
            xCssPx: navigatorRect.xCssPx,
            yCssPx: navigatorRect.yCssPx,
          },
          viewportRect: {
            heightCssPx: Math.max(1, navigatorRect.heightCssPx - 8),
            widthCssPx: windowPixels.widthCssPx,
            xCssPx: navigatorRect.xCssPx + windowPixels.leftCssPx,
            yCssPx: navigatorRect.yCssPx + 4,
          },
          window: optionsState.viewport.x,
          windowLabel: {
            max: formatFastScatterAxisValue(getXAxis(), optionsState.viewport.x.max),
            min: formatFastScatterAxisValue(getXAxis(), optionsState.viewport.x.min),
          },
        },
      ],
    );
  }

  function refreshPointMarkerOverlays(): void {
    if (disposed) {
      return;
    }
    if (pointMarkerSourceIndices.length === 0) {
      replaceOverlayKinds(['point-marker'], [], 'clear');
      return;
    }

    const layout = getCurrentLayout();
    const markerOverlays: FastScatterOverlayDescriptor[] = [];

    for (const sourceIndex of pointMarkerSourceIndices) {
      const pointIndex = resolvePointIndexForSourceIndex(sourceIndex);
      if (pointIndex === null) {
        continue;
      }
      const x = optionsState.columns.x[pointIndex];
      if (typeof x !== 'number' || !Number.isFinite(x)) {
        continue;
      }

      for (const plot of optionsState.spec.plots) {
        const plotRect = layout.plotRects.find((rect) => rect.id === plot.id);
        const yRange = optionsState.viewport.yByPlot[plot.id];
        const y = optionsState.columns.y[plot.yKey]?.[pointIndex];

        if (
          plotRect === undefined ||
          yRange === undefined ||
          typeof y !== 'number' ||
          !Number.isFinite(y)
        ) {
          continue;
        }

        const xCssPx = axisToPixel(
          x,
          optionsState.viewport.x,
          plotRect.xCssPx,
          plotRect.xCssPx + plotRect.widthCssPx,
        );
        const yCssPx = axisToPixel(
          y,
          yRange,
          plotRect.yCssPx + plotRect.heightCssPx,
          plotRect.yCssPx,
        );
        const visualCenterOffset = getPointVisualCenterOffsetCssPx(pointIndex);
        const visualCenterXCssPx = xCssPx + visualCenterOffset.xCssPx;
        const visualCenterYCssPx = yCssPx + visualCenterOffset.yCssPx;
        const label = formatFastScatterColumnValueForDisplay({
          axis: getAxisForColumn(plot.yKey),
          encodedValue: y,
          sourceIndex: pointIndex,
        }).label;

        markerOverlays.push({
          id: `point-marker:${sourceIndex}:${plot.id}`,
          kind: 'point-marker',
          label,
          line: {
            xCssPx: visualCenterXCssPx,
            y1CssPx: plotRect.yCssPx,
            y2CssPx: plotRect.yCssPx + plotRect.heightCssPx,
          },
          plotId: plot.id,
          point: {
            xCssPx: visualCenterXCssPx,
            yCssPx: visualCenterYCssPx,
          },
          sourceIndex,
          yKey: plot.yKey,
          zIndex: 3,
        });
      }
    }

    replaceOverlayKinds(['point-marker'], markerOverlays);
  }

  function refreshReferenceLineOverlays(): void {
    if (disposed) return;
    if (referenceLines.length === 0) {
      replaceOverlayKinds(['reference-line'], [], 'clear');
      return;
    }
    const plotRects = getCurrentPlotRects();
    const viewport = optionsState.viewport.x;
    const nextOverlays: FastScatterOverlayDescriptor[] = [];
    for (const line of referenceLines) {
      if (line.value < viewport.min || line.value > viewport.max) continue;
      const scopedPlots = line.plotIds === undefined ? null : new Set(line.plotIds);
      const segments = plotRects.flatMap((plotRect) => {
        if (scopedPlots !== null && !scopedPlots.has(plotRect.id)) return [];
        return [{
          plotId: plotRect.id,
          xCssPx: axisToPixel(
            line.value,
            viewport,
            plotRect.xCssPx,
            plotRect.xCssPx + plotRect.widthCssPx,
          ),
          y1CssPx: plotRect.yCssPx,
          y2CssPx: plotRect.yCssPx + plotRect.heightCssPx,
        }];
      });
      if (segments.length === 0) continue;
      nextOverlays.push({
        dragging: activeReferenceLineDraggingId === line.id,
        formattedValue: formatFastScatterAxisValue(getXAxis(), line.value),
        hovered: activeReferenceLineHover?.id === line.id,
        id: `reference-line:${line.id}`,
        kind: 'reference-line',
        label: line.label,
        line,
        referenceLineId: line.id,
        segments,
        style: line.style,
        value: line.value,
        zIndex: 4,
      });
    }
    replaceOverlayKinds(['reference-line'], nextOverlays);
  }

  function replaceReferenceLines(lines: readonly FastScatterReferenceLine[]): void {
    const previousReferenceLineHover = activeReferenceLineHover;
    referenceLines = normalizeReferenceLines(lines);
    optionsState = { ...optionsState, referenceLines };
    reconcileReferenceLineHoverState();

    if (
      !referenceLines.some(
        (line) => line.id === activeReferenceLineDraggingId && line.draggable === true,
      )
    ) {
      activeReferenceLineDraggingId = null;
    }

    refreshReferenceLineOverlays();
    emitReferenceLineHoverChangeIfNeeded(previousReferenceLineHover);
  }

  function reconcileReferenceLineHoverState(): void {
    if (activeReferenceLineHover === null) return;
    const hoveredLine = referenceLines.find(
      (line) => line.id === activeReferenceLineHover?.id,
    );
    activeReferenceLineHover =
      hoveredLine === undefined ||
        !isReferenceLineVisibleInPlot(hoveredLine, activeReferenceLineHover.plotId)
        ? null
        : {
            ...activeReferenceLineHover,
            formattedValue: formatFastScatterAxisValue(getXAxis(), hoveredLine.value),
            line: hoveredLine,
            value: hoveredLine.value,
          };
  }

  function isReferenceLineVisibleInPlot(
    line: FastScatterReferenceLine,
    plotId: string,
  ): boolean {
    return (
      line.value >= optionsState.viewport.x.min &&
      line.value <= optionsState.viewport.x.max &&
      (line.plotIds === undefined || line.plotIds.includes(plotId)) &&
      getCurrentPlotRects().some((plotRect) => plotRect.id === plotId)
    );
  }

  function emitReferenceLineHoverChangeIfNeeded(
    previous: FastScatterReferenceLineHoverEvent | null,
  ): void {
    if (areReferenceLineHoverEventsEqual(previous, activeReferenceLineHover)) return;
    optionsState.onReferenceLineHoverChange?.(activeReferenceLineHover);
    emitter.emit('referencelinehoverchange', activeReferenceLineHover);
  }

  function resolvePointIndexForSourceIndex(sourceIndex: number): number | null {
    if (!Number.isInteger(sourceIndex) || normalizeHoverSourceIndex(sourceIndex, optionsState.columns) === null) {
      return null;
    }
    const source = optionsState.columns.sourceIndex;
    if (!source) return sourceIndex;
    const row = findScatterRow(source, sourceIndex);
    return row < 0 ? null : row;
  }

  function getPointVisualCenterOffsetCssPx(pointIndex: number): {
    xCssPx: number;
    yCssPx: number;
  } {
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

  function commitHover(
    hover: ReturnType<FastScatterPlotCommands['hoverAtPoint']>,
    pointerCssX?: number,
    pointerCssY?: number,
    reason: 'binding' | 'command' | 'pointer' | 'programmatic' = 'command',
  ): void {
    if (disposed) {
      return;
    }
    const nextHoverSourceIndex = normalizeHoverSourceIndex(
      hover?.point.sourceIndex ?? null,
      optionsState.columns,
    );
    const nextHoverSource = hover?.source ?? null;
	    const changed =
	      !areScatterHoverEventsEquivalent(activeHoverEvent, hover) ||
	      activeHover !== nextHoverSourceIndex ||
	      activeHoverSource !== nextHoverSource;
    activeHover = nextHoverSourceIndex;
    activeHoverEvent = hover;
    activeHoverSource = nextHoverSource;
    optionsState = { ...optionsState, hoverSourceIndex: nextHoverSourceIndex };
    renderer?.update({ hoverSourceIndex: nextHoverSourceIndex });

    if (
      hover === null ||
      pointerCssX === undefined ||
      pointerCssY === undefined
    ) {
      updateHoverOverlays(null);
    } else {
      updateHoverOverlays(hover, pointerCssX, pointerCssY);
      commands.setActivePlot(hover.point.plotId, reason);
    }

    if (!changed) {
      return;
    }
    optionsState.onHoverChange?.(hover);
    emitter.emit('hoverchange', hover);
  }

  function getXAxis(): Parameters<typeof formatFastScatterAxisValue>[0] {
    const axisColumns = optionsState.columns as typeof optionsState.columns & {
      axisByColumn?: Readonly<Record<string, Parameters<typeof formatFastScatterAxisValue>[0]>>;
      xKey?: string;
    };
    return axisColumns.xKey === undefined
      ? undefined
      : axisColumns.axisByColumn?.[axisColumns.xKey];
  }

  function getXAxisKey(): string {
    return (
      optionsState.columns as FastScatterControllerOptions['columns'] & {
        xKey?: string;
      }
    ).xKey ?? 'x';
  }

  function getAxisForColumn(columnKey: string): Parameters<typeof formatFastScatterAxisValue>[0] {
    const axisColumns = optionsState.columns as typeof optionsState.columns & {
      axisByColumn?: Readonly<Record<string, Parameters<typeof formatFastScatterAxisValue>[0]>>;
    };
    return axisColumns.axisByColumn?.[columnKey];
  }

  function updateHoverOverlays(
    hover: ReturnType<FastScatterPlotCommands['hoverAtPoint']>,
    pointerCssX?: number,
    pointerCssY?: number,
  ): void {
    if (hover === null || pointerCssX === undefined || pointerCssY === undefined) {
      replaceOverlayKinds(['hover-guide', 'cursor-tooltip'], [], 'clear');
      return;
    }
    replaceOverlayKinds(
      ['hover-guide', 'cursor-tooltip'],
      [
        {
          anchor: {
            xCssPx: hover.canvasPoint.canvasX,
            yCssPx: hover.canvasPoint.canvasY,
          },
          id: 'hover-guide',
          kind: 'hover-guide',
          plotId: hover.point.plotId,
          sourceIndex: hover.point.sourceIndex,
        },
        {
          anchor: {
            xCssPx: pointerCssX,
            yCssPx: pointerCssY,
          },
          id: 'cursor-tooltip',
          kind: 'cursor-tooltip',
          plotId: hover.point.plotId,
          sourceIndex: hover.point.sourceIndex,
        },
      ],
    );
  }

  function updateMeasurementOverlay(measurement: FastScatterMeasurementEvent | null): void {
    if (
      measurement === null ||
      measurement.current?.canvasPoint === undefined ||
      measurement.reference.canvasPoint === undefined
    ) {
      replaceOverlayKinds(['measurement-guide'], [], 'clear');
      return;
    }
    replaceOverlayKinds(
      ['measurement-guide'],
      [
        {
          current: {
            xCssPx: measurement.current.canvasPoint.canvasX,
            yCssPx: measurement.current.canvasPoint.canvasY,
          },
          id: 'measurement-guide',
          kind: 'measurement-guide',
          plotId: measurement.reference.plotId,
          reference: {
            xCssPx: measurement.reference.canvasPoint.canvasX,
            yCssPx: measurement.reference.canvasPoint.canvasY,
          },
        },
      ],
    );
  }
}

type ScatterHoverEventSnapshot = ReturnType<FastScatterPlotCommands['hoverAtPoint']>;

function areScatterHoverEventsEquivalent(
  previous: ScatterHoverEventSnapshot,
  next: ScatterHoverEventSnapshot,
): boolean {
  if (previous === next) {
    return true;
  }

  if (previous === null || next === null) {
    return false;
  }

  return (
    previous.point.sourceIndex === next.point.sourceIndex &&
    previous.point.plotId === next.point.plotId &&
    previous.point.yKey === next.point.yKey &&
    previous.source === next.source &&
    previous.aggregate?.kind === next.aggregate?.kind &&
    previous.aggregate?.count === next.aggregate?.count &&
    getAggregateVisualIdentity(previous.aggregate) === getAggregateVisualIdentity(next.aggregate)
  );
}

function getAggregateVisualIdentity(
  aggregate: NonNullable<ScatterHoverEventSnapshot>['aggregate'] | undefined,
): string {
  const visual = aggregate?.visual;
  if (visual === undefined) {
    return 'none';
  }

  return visual.kind === 'bubble'
    ? `bubble:${visual.aggregateIndex}`
    : `heatmap:${visual.cellIndex}:${visual.xBin}:${visual.yBin}`;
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

function buildRendererUpdateOptions(
  partialOptions: Partial<FastScatterPlotOptions>,
  rendererOptions: FastScatterRendererOptions,
): Partial<FastScatterControllerOptions> {
  const controllerOptions = { ...partialOptions };
  delete controllerOptions.canvasClassName;
  delete controllerOptions.canvasLabel;
  delete controllerOptions.dataDomain;
  delete controllerOptions.forceWebglUnavailable;
  delete controllerOptions.hostClassName;
  delete controllerOptions.onReferenceLineChange;
  delete controllerOptions.onReferenceLineCreateRequest;
  delete controllerOptions.onReferenceLineHoverChange;
  delete controllerOptions.overlayClassName;
  delete controllerOptions.preserveDrawingBuffer;
  delete controllerOptions.rendererFactory;
  delete controllerOptions.referenceLines;
  return {
    ...controllerOptions,
    onHoverChange: rendererOptions.onHoverChange,
    onMeasurementChange: rendererOptions.onMeasurementChange,
    onMetrics: rendererOptions.onMetrics,
    onSelectionChange: rendererOptions.onSelectionChange,
    onViewportChange: rendererOptions.onViewportChange,
    onViewportRender: rendererOptions.onViewportRender,
  };
}

function normalizeDisposable(
  disposable: Disposable | (() => void) | void,
): Disposable {
  if (!disposable) {
    return toDisposable(() => {});
  }
  return typeof disposable === 'function' ? toDisposable(disposable) : disposable;
}

function splitClassNames(className: string): string[] {
  return className.split(/\s+/).filter(Boolean);
}

function areSourceIndexArraysEqual(
  first: Uint32Array | readonly number[] | undefined,
  second: Uint32Array | readonly number[] | undefined,
): boolean {
  if (first === second) {
    return true;
  }
  if (first === undefined || second === undefined) {
    return false;
  }
  if (first.length !== second.length) {
    return false;
  }
  for (let index = 0; index < first.length; index += 1) {
    if (first[index] !== second[index]) {
      return false;
    }
  }
  return true;
}

function normalizeReferenceLines(
  lines: readonly FastScatterReferenceLine[],
): readonly FastScatterReferenceLine[] {
  const ids = new Set<string>();
  return lines.map((line) => {
    if (line.axis !== 'x') {
      throw new TypeError('Fast scatter reference lines currently support only the X axis.');
    }
    if (line.id.trim().length === 0) {
      throw new TypeError('Fast scatter reference line IDs must not be empty.');
    }
    if (ids.has(line.id)) {
      throw new TypeError(`Duplicate fast scatter reference line ID "${line.id}".`);
    }
    if (!Number.isFinite(line.value)) {
      throw new TypeError(`Fast scatter reference line "${line.id}" must have a finite value.`);
    }
    ids.add(line.id);
    return line;
  });
}

function areReferenceLineHoverEventsEqual(
  previous: FastScatterReferenceLineHoverEvent | null,
  next: FastScatterReferenceLineHoverEvent | null,
): boolean {
  if (previous === next) return true;
  if (previous === null || next === null) return false;
  return (
    previous.id === next.id &&
    previous.plotId === next.plotId &&
    previous.value === next.value &&
    previous.formattedValue === next.formattedValue &&
    previous.detailsVisible === next.detailsVisible &&
    previous.line === next.line
  );
}
