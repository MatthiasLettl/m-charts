import { runInSlices, runNow } from '../../plot-engine/core/rowWork.js';
import { appendAxisRows, AxisHits, axisHits, projectYShapes, type AxisRows, type XyAxisShape } from '../core/axisSelection.js';
import { getSeries, getYRange, hasYRanges, matchesSeries, namedYAxes, type XyAxesSubplot } from '../core/yAxes.js';
import { findXyDomainX } from '../core/transforms.js';
import { boundColumns, resetColumnIndexes } from '../core/columnCache.js';
import { findRow, normalizeHoverSourceIndex } from '../core/sourceSelection.js';
import { clientRowIsActive } from '../../client-data-view/core/chartProjection.js';
import { getValueRows } from '../../client-data-view/core/formulaColumn.js';
import { isRowMarked } from '../../client-data-view/core/rowMask.js';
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
  axisToPixel,
  calculateXyNavigatorWindowPixels,
  createXyPointRef,
  formatXyColumnValueForDisplay,
  type XyDataDomain,
  type XyDisplayColumns,
  type XyHoverEvent,
  type XyMetricsEvent,
  type XyMeasurementEvent,
  type XyPointAxisMetadata,
  type XyRange,
  type XySelectionEvent,
  type XySelectionFilter,
  type XySelectionKind,
  type XySelectionDimension,
  type XyViewport,
  type XyViewportChangeReason,
  type XyViewportChangePhase,
  createXyLayout,
  createXyRectangleZoomFeedback,
  createXyViewportWithSharedX,
  dragXyNavigatorWindow,
  findXyPlotRectAtPoint,
  panXyViewportFromDrag,
  pixelToAxis,
  resolveXyRectangleZoomEffectiveAxisMode,
  resizeXyNavigatorWindow,
  getXySelectionPolygonBounds,
  formatXyAxisValue,
  zoomXyViewportAtPointer,
  zoomXyViewportToRectangle,
} from '../core/index.js';
import { isVisibleLinkedRows } from '../../client-data-view/core/linkAdapter.js';
import {
  defineRows, extendWithRows, getRows, getRowsCount, hasSameRows, RowList, type Rows,
} from '../../client-data-view/core/rowList.js';
import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { gpuSelections, selectRows, type SelectRowsOnGpu } from '../core/asyncSelection.js';
import {
  createRowSearch, getXySelectionPointBounds, materializeXySelectedIdSample, mergeRows,
} from '../core/selection.js';
import type {
  XyBinding,
  XyChart,
  XyChartContext,
  XyChartSelection,
  XyChartShape,
  XyControllerOptions,
  XyEngineBackend,
  XyEngineOptions,
  XyPlotInstance,
  XyRendererLike,
  XyRendererAppendOptions,
  XyRendererOptions,
} from './types.js';
import { setHoverPreparation } from './hoverPreparation.js';
import type { XyPlotCommands, XyPointerLasso, XyRectangleSelectionRequest } from './commands.js';
import type {
  XyBrushEvent,
  XyEngineEvents,
  XyLayoutChangeEvent,
  XyLayoutSnapshot,
} from './events.js';
import type { XyOverlayDescriptor, XyOverlayKind } from './overlays.js';
import { linkedSelections, ownSelections, selectionInputs } from './selectionState.js';
import type { XyCursorState, XyRenderState } from './state.js';
import type {
  XyReferenceLine,
  XyReferenceLineHoverEvent,
} from './referenceLines.js';

const DEFAULT_NAVIGATOR_CSS_PX = 36;
const MAX_POINT_MARKERS = 100;
const MAX_ASYNC_SELECTION_ATTEMPTS = 3;
/** The page measures more rows in parts. */
const MAX_ROWS_AT_ONCE = 2 ** 22;
/** Selected ids that an event has. */
const SAMPLE_SIZE = 5;
type AppendedXyData = XyRendererAppendOptions & { readonly dataDomain: XyDataDomain };

const appendHandlers = new WeakMap<XyPlotInstance, (read: () => AppendedXyData | null) => Promise<void>>();
const finishAppendHandlers = new WeakMap<XyPlotInstance, () => Promise<void>>();

/**
 * @internal Streaming adapter handoff; not part of the public plot contract. `read` is called once the renderer is done
 * with earlier changes, so that nothing comes between its rows and the picture. Null leaves the plot as it is.
 */
export async function appendXyEngineData(plot: XyPlotInstance, read: () => AppendedXyData | null): Promise<void> {
  const append = appendHandlers.get(plot);
  if (append === undefined) throw new Error('This plot does not accept streamed data.');
  await append(read);
}

/** @internal Streaming adapter handoff; not part of the public plot contract. */
export async function finishXyEngineData(
  plot: XyPlotInstance,
): Promise<void> {
  await finishAppendHandlers.get(plot)?.();
}

/**
 * Host, viewport, selection, overlays and events of every chart with an X and
 * a Y axis. `backend` draws, and `chart` adds what only one chart type does.
 */
export function createXyEngine<
  Options extends XyEngineOptions,
  RendererOptions extends XyRendererOptions,
  Renderer extends XyRendererLike,
>(
  hostElement: HTMLElement,
  options: Options,
  backend: XyEngineBackend<Options, RendererOptions, Renderer>,
  chart: XyChart<Options, Renderer>,
): XyPlotInstance {
  const emitter = createEmitter<XyEngineEvents>();
  const disposables = new DisposableStack();
  const bindingDisposables = new DisposableStack();
  const document = hostElement.ownerDocument ?? globalThis.document;
  if (!document) {
    throw new Error(`${chart.name} plot requires a DOM document.`);
  }

  let disposed = false;
  const initialReferenceLines = normalizeReferenceLines(chart.name, options.referenceLines ?? []);
  let optionsState: Options = { ...options, referenceLines: initialReferenceLines };
  if (chart.completeViewport) optionsState.viewport = chart.completeViewport(optionsState);
  let renderer: Renderer | null = null;
  let renderState: XyRenderState = 'idle';
  let renderStateMessage: string | undefined;
  let firstRenderReported = backend.asynchronousReady === true;
  let rendererGeneration = 0;
  let activePlotId: string | null = null;
  let cursorState: XyCursorState = 'default';
  let overlays: readonly XyOverlayDescriptor[] = [];
  let activeHover = normalizeHoverSourceIndex(
    options.hoverSourceIndex ?? null,
    options.columns,
  );
  let activeHoverEvent: ReturnType<XyPlotCommands['hoverAtPoint']> = null;
  let activeHoverSource: string | null = activeHover === null ? null : 'programmatic';
  let activeMeasurement: XyMeasurementEvent | null = null;
  // Changes with every selection, so a slower asynchronous one can tell it is outdated.
  let selectionVersion = 0;
  let activeSelectionFilters: readonly XySelectionFilter[] = [];
  const activeRowsByAxis = new Map<string, AxisRows>();
  let pointMarkerSourceIndices: readonly number[] = [];
  let referenceLines = initialReferenceLines;
  let activeReferenceLineHover: XyReferenceLineHoverEvent | null = null;
  let activeReferenceLineDraggingId: string | null = null;
  let viewportGeneration = 0;
  // The range of X for the navigator. Finding it takes a pass over the column.
  let xDomain = options.dataDomain?.x ?? null;
  let isDomainGiven = options.dataDomain !== undefined;
  /** Goes up with every change that can lead to another range, so that a measurement from before is dropped. */
  let domainRevision = 0;
  let measuredRevision = -1;
  const getXDomain = () => xDomain ??= runNow(findXyDomainX(optionsState.columns));
  const context: XyChartContext<Options, Renderer> = {
    emit: (event, payload) => emitter.emit(event as keyof XyEngineEvents, payload as never),
    getOptions: () => optionsState,
    getPlotRects: () => getCurrentPlotRects(),
    getRenderer: () => renderer,
    isDisposed: () => disposed,
  };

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
  canvas.dataset.testid = `${chart.testId}-canvas`;
  Object.assign(canvas.style, {
    display: 'block',
    height: '100%',
    inset: '0',
    position: 'absolute',
    width: '100%',
  });

  const overlayElement = document.createElement('div');
  overlayElement.className = options.overlayClassName ?? chart.overlayClassName;
  overlayElement.dataset.testid = `${chart.testId}-overlay`;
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

  function emitRenderState(state: XyRenderState, message?: string): void {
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

  function emitMetrics(metrics: XyMetricsEvent): void {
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

  function buildRendererOptions(): RendererOptions {
    const rendererOptions = extendWithRows<XyEngineOptions, Omit<XyRendererOptions, keyof XyControllerOptions> & Partial<XyControllerOptions>>(optionsState, {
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
    });
    delete rendererOptions.onReferenceLineChange;
    delete rendererOptions.onReferenceLineCreateRequest;
    delete rendererOptions.onReferenceLineHoverChange;
    delete rendererOptions.referenceLines;
    // The chart's own options are part of them.
    return rendererOptions as unknown as RendererOptions;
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
    // A canvas that gets its size later waits for everything that the renderer has given to the GPU by then.
    const { height, width } = getHostLayoutRect();
    const pixelRatio = globalThis.devicePixelRatio || 1;
    if (canvas.width !== Math.floor(width * pixelRatio)) canvas.width = Math.floor(width * pixelRatio);
    if (canvas.height !== Math.floor(height * pixelRatio)) canvas.height = Math.floor(height * pixelRatio);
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
        handleSetupError(error, backend.setupErrorMessage ?? 'Unknown renderer error.');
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
    return createXyLayout(optionsState.spec, {
      focusedPlotId: optionsState.focusedPlotId,
      heightCssPx: rect.height,
      navigatorCssPx: optionsState.navigatorCssPx ?? DEFAULT_NAVIGATOR_CSS_PX,
      widthCssPx: rect.width,
    });
  }

  function getCurrentPlotRects() {
    return getCurrentLayout().plotRects;
  }

  function getLayoutSnapshot(): XyLayoutSnapshot {
    const { axisByColumn, xKey } = optionsState.columns as XyDisplayColumns;
    return {
      ...getCurrentLayout(),
      axisByColumn,
      focusedPlotId: optionsState.focusedPlotId ?? null,
      spec: optionsState.spec,
      viewport: optionsState.viewport,
      xKey,
    };
  }

  function emitLayoutChange(reason: XyLayoutChangeEvent['reason']): void {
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
    return chart.getFallbackRect?.(hostElement) ?? rect;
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
              backend.contextRestoreErrorMessage ?? 'Unknown renderer restore error.',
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

  const commands: XyPlotCommands = {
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
      activeRowsByAxis.clear();
      ownSelections.delete(instance);
      const emptySourceIndices = new Uint32Array(0);
      if (getRowsCount(getRows(optionsState, 'selectedSourceIndices')) === 0 && !linkedSelections.has(instance)) {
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
        rows: emptySourceIndices,
        tool: 'programmatic',
      });
    },
    clearOverlays(kind?: XyOverlayKind) {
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
      let nearest: ReturnType<XyPlotCommands['getReferenceLineAtPoint']> = null;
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
      return findXyPlotRectAtPoint(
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
    getPlotYKeys(plotId, yAxisId) {
      if (yAxisId === undefined) return getSelectionKeys(plotId);
      const plot = optionsState.spec.plots.find((plot) => plot.id === plotId);
      return (plot && namedYAxes(plot)?.find(({ id }) => id === yAxisId)?.yKeys) ?? [];
    },
    getNavigatorRect() {
      return getCurrentLayout().navigatorRect;
    },
    getNavigatorWindowPixels(widthCssPx) {
      return calculateXyNavigatorWindowPixels(
        optionsState.viewport.x,
        getXDomain(),
        widthCssPx,
      );
    },
    getRenderSnapshot() {
      const rect = hostElement.getBoundingClientRect();
      return {
        ...chart.renderSnapshot?.(context),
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
      return defineRows({
        ...chart.stateSnapshot?.(optionsState),
        activePlotId,
        cursor: cursorState,
        hoverSourceIndex: activeHover,
        measurement: activeMeasurement,
        mode: optionsState.mode,
        overlays,
        pointMarkerSourceIndices,
        referenceLineHover: activeReferenceLineHover,
        referenceLines,
        render: commands.getRenderSnapshot(),
        selectionFilters: activeSelectionFilters,
        viewport: optionsState.viewport,
      }, 'selectedSourceIndices', getRows(optionsState, 'selectedSourceIndices') ?? new Uint32Array(0));
    },
    emitBrushEvent(event: XyBrushEvent) {
      if (disposed) {
        return;
      }
      const plot: XyAxesSubplot | undefined = optionsState.spec.plots.find(({ id }) => id === event.target.plotId);
      if (plot?.yAxes) {
        const { range, target } = event;
        const own = range?.x && range.y && projectYShapes(plot, optionsState.viewport, { x: range.x, y: range.y, points: range.points });
        event = {
          ...event, target: {
            ...target, yAxisId: plot.primaryYAxisId, yKey: plot.yKey,
            parameterKey: target.axisMode === 'x' ? target.parameterKey : plot.yKey,
          },
          ...(own && { range: { ...range, yAxes: own } }),
        };
      }
      emitter.emit(brushEventNameForPhase(event.phase), event as never);
    },
    emitGesture(event) {
      if (!disposed) emitter.emit('gesture', event);
    },
    render() {
      if (disposed) {
        return;
      }
      renderer?.render();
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
        formattedValue: formatXyAxisValue(getXAxis(), value),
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
        optionsState = extendWithRows(optionsState, { referenceLines });
      }
      activeReferenceLineDraggingId =
        phase === 'start' || phase === 'preview' ? id : null;
      const previousReferenceLineHover = activeReferenceLineHover;
      if (activeReferenceLineHover?.id === id) {
        activeReferenceLineHover = {
          ...activeReferenceLineHover,
          formattedValue: formatXyAxisValue(getXAxis(), value),
          line: nextLine,
          value,
        };
      }
      refreshReferenceLineOverlays();
      emitReferenceLineHoverChangeIfNeeded(previousReferenceLineHover);
      if (emit) {
        const event = {
          formattedValue: formatXyAxisValue(getXAxis(), value),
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
      viewport: XyViewport,
      reason: XyViewportChangeReason = 'programmatic',
      phase: XyViewportChangePhase = 'commit',
    ) {
      if (disposed) {
        return;
      }
      const next = extendWithRows(optionsState, { viewport });
      if (chart.completeViewport) viewport = next.viewport = chart.completeViewport(next, optionsState);
      optionsState = next;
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
      const result = panXyViewportFromDrag({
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
      const { hover, metrics } = chart.hoverAtPoint(request, context);
      commitHover(hover, request.pointerCssX, request.pointerCssY, 'pointer');
      if (metrics !== undefined) {
        emitMetrics({
          at: performance.now(),
          detail: JSON.stringify(metrics.detail),
          durationMs: metrics.durationMs,
          phase: 'hover',
          pointCount: optionsState.columns.x.length,
        });
      }
      return hover;
    },
    dragNavigator(request) {
      if (disposed) {
        return null;
      }
      const startedAt = performance.now();
      const domain = getXDomain();
      const x =
        request.edge === null
          ? dragXyNavigatorWindow({
              currentPointerCssX: request.currentPointerCssX,
              domain,
              startPointerCssX: request.startPointerCssX,
              startWindow: request.startWindow,
              widthCssPx: request.widthCssPx,
            })
          : resizeXyNavigatorWindow({
              currentPointerCssX: request.currentPointerCssX,
              domain,
              edge: request.edge,
              startPointerCssX: request.startPointerCssX,
              startWindow: request.startWindow,
              widthCssPx: request.widthCssPx,
            });
      const nextViewport = createXyViewportWithSharedX(optionsState.viewport, x);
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
      return selectShape(createLassoRequest(request));
    },
    selectLassoAsync(request) {
      return selectAsync(createLassoRequest(request), request.signal);
    },
    selectRectangle(request) {
      return selectShape(createRectangleRequest(request));
    },
    selectRectangleAsync(request) {
      return selectAsync(createRectangleRequest(request), request.signal);
    },
    togglePointMarker(request) {
      if (
        disposed ||
        chart.canMarkPoints?.(optionsState) === false ||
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
      const feedback = createXyRectangleZoomFeedback({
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
      const result = zoomXyViewportToRectangle({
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
          axisMode: resolveXyRectangleZoomEffectiveAxisMode(request),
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
      const result = zoomXyViewportAtPointer({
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

  Object.assign(commands, chart.commands?.(context));
  setHoverPreparation(commands, (pointerCssX, pointerCssY) => {
    const plot = disposed ? null : commands.getPlotRectAtPoint(pointerCssX, pointerCssY);
    return plot === null ? null : chart.prepareHover?.(plot.id, context, { pointerCssX, pointerCssY }) ?? null;
  });

  interface ShapeSelection {
    plotBounds?: XyPointerLasso['plotBounds'];
    kind?: XySelectionKind;
    metricDetail: Record<string, number>;
    plotId: string;
    yAxisId?: string;
    shape: XyChartShape;
    tool: 'lasso' | 'rectangle';
    yKey?: string;
  }

  function createLassoRequest(request: XyPointerLasso): ShapeSelection {
    return {
      plotBounds: request.plotBounds,
      kind: request.kind,
      metricDetail: { lassoPointCount: request.points.length },
      plotId: request.plotId,
      yAxisId: request.yAxisId,
      shape: { plotId: request.plotId, points: request.points },
      tool: 'lasso',
      yKey: request.yKey,
    };
  }

  function createRectangleRequest({ bounds, kind, plotId, yAxisId }: XyRectangleSelectionRequest): ShapeSelection {
    return {
      kind,
      metricDetail: {},
      plotId,
      yAxisId,
      shape: { plotId, x: bounds.x, y: bounds.y },
      tool: 'rectangle',
      yKey: bounds.yKey,
    };
  }

  /** The columns whose values can lie inside a shape. */
  function getSelectionKeys(plotId: string, yKey?: string): readonly string[] {
    const plot = optionsState.spec.plots.find(({ id }) => id === plotId);
    return plot === undefined ? yKey === undefined ? [] : [yKey] : chart.getYKeys(plot, yKey);
  }

  function hasAxis(plot: XyAxesSubplot | undefined, axisId: string): boolean {
    return plot?.yAxes?.some(({ id }) => id === axisId) ?? false;
  }

  function getShapes({ shape, plotId, yAxisId, yKey, plotBounds }: ShapeSelection, drawn = optionsState.viewport): XyAxisShape[] {
    const plot: XyAxesSubplot | undefined = optionsState.spec.plots.find(({ id }) => id === plotId);
    const bounds = 'points' in shape ? {
      ...plotBounds ?? getXySelectionPointBounds(shape.points) ?? { x: { max: 0, min: 0 }, y: { max: 0, min: 0 } },
      points: shape.points,
    } : { x: normalizeXyRange(shape.x), y: normalizeXyRange(shape.y) };
    if (yAxisId !== undefined && !hasAxis(plot, yAxisId)) {
      throw new TypeError(`Unknown Y axis "${yAxisId}" of subplot "${plotId}".`);
    }
    if (!plot?.yAxes) return [{ ...bounds, yKeys: getSelectionKeys(plotId, yKey) }];
    // A retry can see newer rows, but a growing stream must not move the outline in data coordinates.
    const viewport = drawn === optionsState.viewport || hasYRanges(drawn, [plot]) ? drawn : optionsState.viewport;
    return projectYShapes(plot, viewport, bounds, yAxisId, yKey);
  }

  function selectShape(request: ShapeSelection, drawn = optionsState.viewport): XySelectionEvent | null {
    if (disposed) return null;
    const startedAt = performance.now();
    const shapes = getShapes(request, drawn);
    const found = chart.selectAggregates?.(request.shape, context) ?? selectVisibleRows(shapes);
    return commitShape(request, found, shapes, performance.now() - startedAt);
  }

  function commitShape(
    { metricDetail, plotId, tool, kind }: ShapeSelection,
    { candidateCount, mode, rows, shapeRows, rowsByAxis }: XyChartSelection & { rowsByAxis?: Map<string, AxisRows> },
    shapes: readonly XyAxisShape[], durationMs: number,
  ): XySelectionEvent {
    return commitSelection({
      durationMs,
      kind: kind ?? 'replace',
      metricDetail: {
        candidateCount, computeMs: durationMs, ...metricDetail, mode, observableMs: durationMs, transferMs: 0,
      },
      operation: `${tool}-selection`,
      plotId,
      rows,
      rowsByAxis,
      filters: shapes.map((shape) => createSelectionFilter(plotId, tool, shape)),
      shapeRows,
      tool,
    });
  }

  function selectVisibleRows(shapes: readonly XyAxisShape[]) {
    const { columns } = optionsState;
    const hits = new AxisHits(shapes);
    let candidateCount = 0;
    for (const shape of shapes) {
      for (const yKey of shape.yKeys) {
        const y = columns.y[yKey];
        if (y === undefined || (shape.points && getXySelectionPolygonBounds({ points: shape.points, yKey }) === null)) continue;
        const search = createRowSearch(columns, y, shape);
        search.run(search.start, search.end);
        candidateCount += search.getCandidateCount();
        hits.add(shape, runNow(axisHits(search.rows, columns, shape, yKey)));
      }
    }
    return { candidateCount, mode: 'source-indices', ...runNow(hits.visible(columns)) };
  }

  async function selectAsync(
    request: ShapeSelection,
    signal?: AbortSignal,
  ): Promise<XySelectionEvent | null> {
    if (disposed || signal?.aborted) return null;
    const { kind = 'replace', plotId, tool } = request;
    const version = ++selectionVersion;
    const { spec: original, viewport: drawn } = optionsState;
    // Once the target disappears, its units have no meaning in the new spec.
    const isCurrent = () => !disposed && version === selectionVersion && signal?.aborted !== true &&
      (request.yAxisId === undefined || original === optionsState.spec ||
        hasAxis(optionsState.spec.plots.find(({ id }) => id === plotId), request.yAxisId));
    const startedAt = performance.now();
    const selectOnGpu: SelectRowsOnGpu = async (gpuRequest) =>
      renderer === null ? null : await gpuSelections.get(renderer)?.(gpuRequest) ?? null;
    // Data that changes meanwhile needs a new pass. The blocking command ends
    // the race when a stream is faster than that.
    for (let attempt = 0; attempt < MAX_ASYNC_SELECTION_ATTEMPTS; attempt += 1) {
      const { columns, spec } = optionsState;
      const shapes = getShapes(request, drawn);
      const selectionMode = chart.selectionMode?.(optionsState);
      const yKeys = getSelectionKeys(plotId, request.yKey);
      const isSameChart = () => {
        // The same columns can move to other scales while this search yields to the page.
        if (optionsState.spec !== spec) {
          const axes = (plots: readonly XyAxesSubplot[]) => plots.find(({ id }) => id === plotId)?.yAxes;
          if (axes(spec.plots) !== axes(optionsState.spec.plots)) return false;
        }
        const now = getSelectionKeys(plotId, request.yKey);
        return chart.selectionMode?.(optionsState) === selectionMode && now.length === yKeys.length && now.every((key, index) => key === yKeys[index]);
      };
      if (!yKeys.length || ('points' in request.shape && !getXySelectionPolygonBounds({ points: request.shape.points, yKey: '' }))) break;
      if (chart.showsAggregates?.(context) === true) {
        const found = await chart.selectAggregatesAsync?.(request.shape, context, isCurrent);
        if (!isCurrent()) return null;
        // What is drawn instead of rows depends on all of the columns.
        if (optionsState.columns !== columns || !isSameChart()) continue;
        if (found == null) break;
        return commitShape(request, found, shapes, performance.now() - startedAt);
      }
      const hits = new AxisHits(shapes);
      let backendName = 'cpu';
      for (const shape of shapes) {
        for (const yKey of shape.yKeys) {
          // A GPU polygon search has no separate bounds for a lasso that left the plot.
          const result = await selectRows(columns, { ...shape, yKey }, isCurrent, request.plotBounds ? undefined : selectOnGpu);
          if (result === null || !isCurrent()) return null;
          const rows = await runInSlices(axisHits(result.rows, columns, shape, yKey), isCurrent);
          if (rows === null || !isCurrent()) return null;
          hits.add(shape, rows);
          backendName = result.backend;
        }
      }
      const current = optionsState.columns;
      // Only the columns of a client view keep their values. Applications can
      // refill the same arrays and pass them in a new object. A filter in front
      // of a formula gives other rows a value.
      if (!isSameChart() || (current !== columns && !(
        boundColumns.has(columns) && boundColumns.has(current) && current.x === columns.x && getSeries(current) === getSeries(columns) &&
        yKeys.every((yKey) => current.y[yKey] === columns.y[yKey] && getValueRows(current, [current.x, current.y[yKey]]) === getValueRows(columns, [columns.x, columns.y[yKey]]))
      ))) continue;
      const visibleRows = await runInSlices(hits.visible(current), isCurrent);
      if (visibleRows === null || !isCurrent()) return null;
      if (optionsState.columns !== current || !isSameChart()) continue;
      const computeMs = performance.now() - startedAt;
      return commitSelection({
        durationMs: computeMs,
        kind,
        metricDetail: { backend: backendName, computeMs, mode: 'asynchronous' },
        operation: `${tool}-selection`,
        plotId,
        ...visibleRows,
        filters: shapes.map((shape) => createSelectionFilter(plotId, tool, shape)),
        tool,
      });
    }
    return selectShape(request, drawn);
  }

  function commitSelection({
    durationMs,
    kind,
    metricDetail,
    operation,
    plotId,
    rows: ownRows,
    filters = [],
    rowsByAxis,
    shapeRows,
    tool,
  }: {
    durationMs: number;
    kind: 'append' | 'replace';
    metricDetail?: Record<string, number | string>;
    operation: string;
    plotId: string;
    /** Without the selection that they are appended to. */
    rows: Rows;
    filters?: readonly XySelectionFilter[];
    rowsByAxis?: ReadonlyMap<string, AxisRows>;
    /** The rows of this gesture, also the ones that a client view hides. */
    shapeRows?: RowMask;
    tool: 'lasso' | 'programmatic' | 'rectangle';
  }) {
    selectionVersion += 1;
    const previous = getRows(optionsState, 'selectedSourceIndices');
    const rows = kind === 'append' ? mergeRows(previous, ownRows) : ownRows;
    const selectedCount = getRowsCount(rows);
    const sampleIds = materializeXySelectedIdSample(
      optionsState.columns, rows instanceof RowList ? rows.getFirstRows(SAMPLE_SIZE) : rows, SAMPLE_SIZE,
    );
    activeSelectionFilters = kind === 'append' ? [...activeSelectionFilters, ...filters] : filters;
    if (kind === 'replace') activeRowsByAxis.clear();
    appendAxisRows(activeRowsByAxis, rowsByAxis, isVisibleLinkedRows(previous) ? previous : undefined, optionsState.columns.x.length);
    const sourceIndicesByYAxis: Record<string, Uint32Array> = {};
    for (const [id, hit] of activeRowsByAxis) defineRows(sourceIndicesByYAxis, id, hit.visible);
    const change = defineRows({}, 'selectedSourceIndices', rows);
    optionsState = extendWithRows(optionsState, change);
    renderer?.update(change);
    const event = defineRows({
      durationMs,
      filters: activeSelectionFilters,
      ...(activeRowsByAxis.size > 0 && { sourceIndicesByYAxis }),
      kind,
      plotId,
      sampleIds,
      selectedCount,
      tool,
      viewport: optionsState.viewport,
    }, 'sourceIndices', rows);
    selectionInputs.set(event, defineRows({
      continues: ownSelections.has(instance), rows: shapeRows,
    }, 'sourceIndices', ownRows));
    ownSelections.add(instance);
    optionsState.onSelectionChange?.(event);
    emitter.emit('selectionchange', event);
    emitMetrics({
      at: performance.now(),
      detail: JSON.stringify({
        candidateCount: getRowsCount(ownRows),
        computeMs: durationMs,
        durationMs,
        mode: 'programmatic',
        operation,
        plotId,
        ...metricDetail,
        observableMs: metricDetail?.observableMs ?? durationMs,
        sampleIds,
        selectedCount,
        transferMs: metricDetail?.transferMs ?? 0,
      }),
      durationMs,
      phase: 'selection',
      selectedPointCount: selectedCount,
    });
    return event;
  }

  function createSelectionFilter(
    plotId: string, shape: 'lasso' | 'rectangle', { x, y, yKeys, yAxisId, points, seriesByYKey }: XyAxisShape,
  ): XySelectionFilter {
    const yKey = yKeys[0] ?? plotId;
    const source = getAxisForColumn(yKey)?.source;
    return {
      dimensions: createXySelectionDimensions(yKey, x, y),
      ...(yAxisId !== undefined && { yAxisId }),
      ...(seriesByYKey && { seriesByYKey }),
      ...(points && { points: points.map(({ x, y }) => ({ x, y })) }),
      parameterKey: yKey,
      plotId,
      ranges: { parameter: y, x, y },
      shape,
      ...(source === undefined ? {} : { source }),
      yKey,
      ...(yKeys.length > 1 ? { yKeys } : {}),
    };
  }

  function createXySelectionDimensions(
    yKey: string,
    x: XyRange,
    y: XyRange,
  ): readonly XySelectionDimension[] {
    return [
      createXySelectionDimension('x', getXAxisKey(), x, getXAxis()),
      createXySelectionDimension('y', yKey, y, getAxisForColumn(yKey)),
    ];
  }

  function createXySelectionDimension(
    axis: 'x' | 'y',
    parameterKey: string,
    range: XyRange,
    axisMetadata: XyPointAxisMetadata | undefined,
  ): XySelectionDimension {
    const valueType = axisMetadata?.kind ?? 'unknown';
    const values = getXySelectedCategoricalValues(axisMetadata, range);
    return {
      axis,
      parameterKey,
      range,
      ...(axisMetadata?.source === undefined ? {} : { source: axisMetadata.source }),
      valueType,
      ...(values === undefined ? {} : { values }),
    };
  }

  function getXySelectedCategoricalValues(
    axisMetadata: XyPointAxisMetadata | undefined,
    range: XyRange,
  ): XySelectionDimension['values'] | undefined {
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

  function normalizeXyRange(range: XyRange): XyRange {
    return {
      max: Math.max(range.min, range.max),
      min: Math.min(range.min, range.max),
    };
  }

  function createProgrammaticHoverEvent(sourceIndex: number): XyHoverEvent | null {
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
    if (chart.hoverAtRow !== undefined) {
      // The row can have a value in another subplot only.
      for (const { id } of [plot, ...optionsState.spec.plots.filter((item) => item !== plot)]) {
        const hover = chart.hoverAtRow(pointIndex, id, context);
        if (hover !== null) return hover;
      }
      return null;
    }

    const x = optionsState.columns.x[pointIndex];
    const yKey = chart.getYKeys(plot).find((key) => Number.isFinite(optionsState.columns.y[key]?.[pointIndex]));
    const y = yKey === undefined ? undefined : optionsState.columns.y[yKey]?.[pointIndex];
    if (yKey === undefined || typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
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
      point: createXyPointRef({
        columns: optionsState.columns,
        plotId: plot.id,
        sourceIndex,
        fallbackId: optionsState.columns.ids[pointIndex],
        x,
        y,
        yKey,
      }),
      source: 'programmatic',
      sourcePointIndex: pointIndex,
    };
  }

  const instance: XyPlotInstance = {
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
    update(requestedOptions: Partial<XyEngineOptions>) {
      if (disposed) {
        return;
      }
      // An explicit `focusedPlotId: undefined` clears the focus. The renderers
      // treat `undefined` as "not provided", so pass the clear on as `null`.
      let partialOptions: Partial<XyEngineOptions> =
        'focusedPlotId' in requestedOptions && requestedOptions.focusedPlotId === undefined
          ? extendWithRows(requestedOptions, { focusedPlotId: null })
          : requestedOptions;
      const next = partialOptions.columns;
      if (next && next !== optionsState.columns && !boundColumns.has(next)) {
        resetColumnIndexes(next);
      }
      // Only the X range is read. Hidden rows do not change it, unless a formula has no values for them.
      const keepsDomain = next !== undefined && boundColumns.has(next) && boundColumns.has(optionsState.columns) &&
        next.x === optionsState.columns.x && getValueRows(next, [next.x]) === getValueRows(optionsState.columns, [next.x]) &&
        partialOptions.dataDomain === undefined && !isDomainGiven &&
        (partialOptions.spec === undefined || partialOptions.spec === optionsState.spec);
      const previousRows = getRows(optionsState, 'selectedSourceIndices');
      let nextRows = getRows(partialOptions, 'selectedSourceIndices');
      if (previousRows instanceof RowList && previousRows.gave(nextRows)) {
        // An app that keeps the state itself returns the list of the event.
        nextRows = previousRows;
        partialOptions = defineRows({ ...partialOptions }, 'selectedSourceIndices', previousRows);
      }
      const isSelected = nextRows !== undefined && !isVisibleLinkedRows(nextRows);
      if (isSelected && nextRows !== previousRows) selectionVersion += 1;
      const nextReferenceLines = partialOptions.referenceLines === undefined
        ? undefined
        : normalizeReferenceLines(chart.name, partialOptions.referenceLines);
      const previous = optionsState;
      optionsState = extendWithRows(
        extendWithRows(optionsState, partialOptions),
        nextReferenceLines === undefined ? {} : { referenceLines: nextReferenceLines },
      );
      if (chart.completeViewport && (partialOptions.spec !== undefined || partialOptions.viewport !== undefined)) {
        const viewport = chart.completeViewport(optionsState, previous);
        if (viewport !== optionsState.viewport) {
          optionsState.viewport = viewport;
          partialOptions = extendWithRows(partialOptions, { viewport });
        }
      }
      if (!keepsDomain && (
        partialOptions.columns !== undefined || partialOptions.spec !== undefined ||
        partialOptions.dataDomain !== undefined
      )) {
        isDomainGiven = partialOptions.dataDomain !== undefined;
        xDomain = partialOptions.dataDomain?.x ?? null;
        domainRevision += 1;
      }
      if (isSelected && !hasSameRows(previousRows, nextRows)) {
        activeSelectionFilters = [];
        activeRowsByAxis.clear();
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
        optionsState = extendWithRows(optionsState, { hoverSourceIndex: normalized });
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
    use(binding: XyBinding) {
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

  appendHandlers.set(instance, async (read) => {
    for (let work = renderer?.settle?.(); work; work = renderer?.settle?.()) await work;
    if (disposed) return;
    const data = read();
    if (data === null) return;
    const { dataDomain: nextDomain, ...added } = data;
    const { columns } = added;
    const previousColumns = optionsState.columns as XyDisplayColumns;
    if (renderer?.appendData !== undefined) {
      await renderer.appendData(added);
    } else {
      renderer?.update({ columns });
    }
    const domainChanged = xDomain?.min !== nextDomain.x.min || xDomain.max !== nextDomain.x.max;
    const nextColumns = columns as XyDisplayColumns;
    const axesChanged = previousColumns.axisByColumn !== nextColumns.axisByColumn ||
      previousColumns.xKey !== nextColumns.xKey;
    chart.extendColumns?.(previousColumns, columns);
    // Those of a filter that changed meanwhile have the new rows already.
    const isCurrent = optionsState.columns === previousColumns;
    optionsState = extendWithRows(optionsState, { ...(isCurrent && { columns }), dataDomain: nextDomain });
    xDomain = nextDomain.x;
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
    handleSetupError(error, backend.setupErrorMessage ?? 'Unknown renderer setup error.');
  }

  return instance;

  function replaceOverlayKinds(
    kinds: readonly XyOverlayKind[],
    nextOverlays: readonly XyOverlayDescriptor[],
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
    if (xDomain === null && optionsState.columns.x.length > MAX_ROWS_AT_ONCE) {
      const revision = domainRevision;
      if (measuredRevision === revision) return;
      measuredRevision = revision;
      const isCurrent = () => !disposed && xDomain === null && domainRevision === revision;
      void runInSlices(findXyDomainX(optionsState.columns), isCurrent).then((found) => {
        if (found === null || !isCurrent()) return;
        xDomain = found;
        refreshNavigatorOverlay();
      });
      return;
    }
    const domain = getXDomain();
    const windowPixels = calculateXyNavigatorWindowPixels(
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
            max: formatXyAxisValue(getXAxis(), optionsState.viewport.x.max),
            min: formatXyAxisValue(getXAxis(), optionsState.viewport.x.min),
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
    const markerOverlays: XyOverlayDescriptor[] = [];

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
        if (plotRect === undefined) continue;
        const scales = namedYAxes(plot);
        const keys = scales ? scales.flatMap((axis) => axis.yKeys
          .filter((key) => matchesSeries(optionsState.columns, axis.seriesByYKey?.[key], pointIndex))
          .map((yKey) => ({ yKey, yAxisId: axis.id }))) :
          chart.getYKeys(plot).map((yKey) => ({ yKey, yAxisId: undefined }));
        for (const { yKey, yAxisId } of keys) {
          const yRange = getYRange(optionsState.viewport, plot.id, yAxisId);
          if (!yRange) continue;
          const values = optionsState.columns.y[yKey];
          const y = values?.[pointIndex];
          if (typeof y !== 'number' || !Number.isFinite(y)) continue;
          const shownRows = getValueRows(optionsState.columns, [optionsState.columns.x, values]);
          if (shownRows !== null && !isRowMarked(shownRows, pointIndex)) continue;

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
          const visualCenterOffset = chart.getMarkerOffset?.(optionsState, pointIndex) ?? { xCssPx: 0, yCssPx: 0 };
          const visualCenterXCssPx = xCssPx + visualCenterOffset.xCssPx;
          const visualCenterYCssPx = yCssPx + visualCenterOffset.yCssPx;
          const label = formatXyColumnValueForDisplay({
            axis: getAxisForColumn(yKey),
            encodedValue: y,
            sourceIndex: pointIndex,
          }).label;

          markerOverlays.push({
            id: yAxisId !== undefined ? `point-marker:${JSON.stringify([sourceIndex, plot.id, yAxisId, yKey])}` :
              `point-marker:${sourceIndex}:${plot.id}${keys.length > 1 ? `:${yKey}` : ''}`,
            ...(yAxisId !== undefined && { yAxisId }),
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
            yKey,
            zIndex: 3,
          });
        }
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
    const nextOverlays: XyOverlayDescriptor[] = [];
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
        formattedValue: formatXyAxisValue(getXAxis(), line.value),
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

  function replaceReferenceLines(lines: readonly XyReferenceLine[]): void {
    const previousReferenceLineHover = activeReferenceLineHover;
    referenceLines = normalizeReferenceLines(chart.name, lines);
    optionsState = extendWithRows(optionsState, { referenceLines });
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
            formattedValue: formatXyAxisValue(getXAxis(), hoveredLine.value),
            line: hoveredLine,
            value: hoveredLine.value,
          };
  }

  function isReferenceLineVisibleInPlot(
    line: XyReferenceLine,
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
    previous: XyReferenceLineHoverEvent | null,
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
    const row = findRow(source, sourceIndex);
    return row < 0 ? null : row;
  }

  function commitHover(
    hover: ReturnType<XyPlotCommands['hoverAtPoint']>,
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
        !areXyHoverEventsEquivalent(activeHoverEvent, hover, chart.getHoverKey) ||
        activeHover !== nextHoverSourceIndex ||
        activeHoverSource !== nextHoverSource;
    activeHover = nextHoverSourceIndex;
    activeHoverEvent = hover;
    activeHoverSource = nextHoverSource;
    optionsState = extendWithRows(optionsState, { hoverSourceIndex: nextHoverSourceIndex });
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

  function getXAxis(): Parameters<typeof formatXyAxisValue>[0] {
    const axisColumns = optionsState.columns as typeof optionsState.columns & {
      axisByColumn?: Readonly<Record<string, Parameters<typeof formatXyAxisValue>[0]>>;
      xKey?: string;
    };
    return axisColumns.xKey === undefined
      ? undefined
      : axisColumns.axisByColumn?.[axisColumns.xKey];
  }

  function getXAxisKey(): string {
    return (
      optionsState.columns as XyControllerOptions['columns'] & {
        xKey?: string;
      }
    ).xKey ?? 'x';
  }

  function getAxisForColumn(columnKey: string): Parameters<typeof formatXyAxisValue>[0] {
    const axisColumns = optionsState.columns as typeof optionsState.columns & {
      axisByColumn?: Readonly<Record<string, Parameters<typeof formatXyAxisValue>[0]>>;
    };
    return axisColumns.axisByColumn?.[columnKey];
  }

  function updateHoverOverlays(
    hover: ReturnType<XyPlotCommands['hoverAtPoint']>,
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
          ...(hover.point.yAxisId !== undefined && { yAxisId: hover.point.yAxisId }),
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
          ...(hover.point.yAxisId !== undefined && { yAxisId: hover.point.yAxisId }),
          sourceIndex: hover.point.sourceIndex,
        },
      ],
    );
  }

  function updateMeasurementOverlay(measurement: XyMeasurementEvent | null): void {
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

type XyHoverEventSnapshot = ReturnType<XyPlotCommands['hoverAtPoint']>;

function areXyHoverEventsEquivalent(
  previous: XyHoverEventSnapshot,
  next: XyHoverEventSnapshot,
  getKey: (hover: XyHoverEvent) => string = () => '',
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
    getKey(previous) === getKey(next)
  );
}

function buildRendererUpdateOptions(
  partialOptions: Partial<XyEngineOptions>,
  rendererOptions: XyRendererOptions,
): Partial<XyControllerOptions> {
  const controllerOptions: Partial<XyEngineOptions> & Record<string, unknown> = extendWithRows({}, partialOptions);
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
  return Object.assign(controllerOptions, {
    onHoverChange: rendererOptions.onHoverChange,
    onMeasurementChange: rendererOptions.onMeasurementChange,
    onMetrics: rendererOptions.onMetrics,
    onSelectionChange: rendererOptions.onSelectionChange,
    onViewportChange: rendererOptions.onViewportChange,
    onViewportRender: rendererOptions.onViewportRender,
  });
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

function normalizeReferenceLines(
  name: string,
  lines: readonly XyReferenceLine[],
): readonly XyReferenceLine[] {
  const ids = new Set<string>();
  return lines.map((line) => {
    if (line.axis !== 'x') {
      throw new TypeError(`${name} reference lines currently support only the X axis.`);
    }
    if (line.id.trim().length === 0) {
      throw new TypeError(`${name} reference line IDs must not be empty.`);
    }
    if (ids.has(line.id)) {
      throw new TypeError(`Duplicate ${name.toLowerCase()} reference line ID "${line.id}".`);
    }
    if (!Number.isFinite(line.value)) {
      throw new TypeError(`${name} reference line "${line.id}" must have a finite value.`);
    }
    ids.add(line.id);
    return line;
  });
}

function areReferenceLineHoverEventsEqual(
  previous: XyReferenceLineHoverEvent | null,
  next: XyReferenceLineHoverEvent | null,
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
