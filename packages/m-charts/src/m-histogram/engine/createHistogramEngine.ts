import {
  DisposableStack,
  brushEventNameForPhase,
  createEmitter,
  createResizeLifecycle,
  toDisposable,
  type Disposable,
} from '../../plot-engine/core/index.js';
import { addRowMask, extendWithRows, getRows, listRows, RowList } from '../../client-data-view/core/rowList.js';
import { releaseCanvasContext } from '../../plot-engine/core/canvasContext.js';
import { runNow } from '../../plot-engine/core/rowWork.js';
import {
  createDefaultHistogramViewport,
  createHistogramLayout,
  findHistogramPlotRectAtPoint,
  locateHistogramBinAtPixel,
  histogramPixelToAxis,
  normalizeHistogramViewport,
  panHistogramViewportFromDrag,
  selectHistogramBinsInBounds,
  selectHistogramBinsInPolygon,
  resolveHistogramRectangleZoomEffectiveAxisMode,
  zoomHistogramViewportAtPointer,
  zoomHistogramViewportToRectangle,
  type HistogramAggregationSet,
  type HistogramAggregationPreparedState,
  type HistogramBinDescriptor,
  type HistogramBinRef,
  type HistogramBinHit,
  type HistogramBinSizeState,
  type HistogramHoverEvent,
  type HistogramLayout,
  type HistogramMeasurementEvent,
  type HistogramMetricsEvent,
  type HistogramParameterSpec,
  type HistogramPixelBounds,
  type HistogramPlotRect,
  type HistogramPoint,
  type HistogramRange,
  type HistogramRendererHoverBin,
  type HistogramSelectionEvent,
  type HistogramSelectionCategoryValue,
  type HistogramSelectionFilter,
  type HistogramSelectionKind,
  type HistogramSelectionResult,
  type HistogramSelectionSource,
  type HistogramSubplotBins,
  type HistogramViewport,
  type HistogramViewportChangePhase,
  type HistogramViewportChangeReason,
  type HistogramRendererOptions,
} from '../core/index.js';
import {
  createBinSizeLookup, getPendingCounts, getReadyBins, getRequestedBinSize, readHistogramBinRows, selectHistogramBins, withBuildMs,
  type HistogramBuildRequest,
} from '../core/aggregation.js';
import { histogramIndexKey } from '../core/histogramRows.js';
import { copyFields, once } from '../core/lazyFields.js';
import { SelectedRows } from '../core/selectedRows.js';
import { collectSourceIndices } from '../core/sourceIndices.js';
import type { HistogramPlotCommands } from './histogramCommands.js';
import type {
  HistogramBrushEvent,
  HistogramEngineEvents,
  HistogramLayoutChangeEvent,
} from './histogramEvents.js';
import type { HistogramOverlayDescriptor, HistogramOverlayKind } from './histogramOverlays.js';
import { registerHistogramLinkAccess, setHistogramSelectionInput } from './linkAdapter.js';
import type {
  HistogramBinding,
  HistogramEngineBackend,
  HistogramPlotInstance,
  HistogramPlotOptions,
  HistogramRendererLike,
} from './types.js';
import { histogramBinSizeForAdjustment, type HistogramCursorState, type HistogramRenderState } from './histogramState.js';

const DEFAULT_OVERLAY_CLASS = 'histogram-fast-engine-overlay';
const DEFAULT_SELECTION_SAMPLE_SIZE = 5;

interface PendingHistogramSelection {
  readonly bins: readonly HistogramBinDescriptor[];
  readonly binSizes: readonly HistogramBinSizeState[];
  /** Exact highlights when bin keys no longer identify the brushed rows. */
  readonly renderRows?: SelectedRows;
  readonly viewport: HistogramViewport;
}

interface HistogramEngineState {
  readonly aggregationProvider: HistogramEngineBackend['aggregationProvider'];
  readonly aggregation: HistogramAggregationSet;
  readonly preparedAggregationState?: HistogramAggregationPreparedState;
  readonly binSizes: readonly HistogramBinSizeState[];
  readonly deferMembership: boolean;
  readonly lastSelection: HistogramSelectionEvent | null;
  /** Keep the original window and bin geometry until the host requests the rows. */
  readonly pendingSelection?: PendingHistogramSelection;
  readonly options: HistogramPlotOptions;
  readonly selectionFilters: readonly HistogramSelectionFilter[];
  readonly selectedRows: SelectedRows;
  /** Its y ranges can wait for missing counts, see `fitViewport`. */
  readonly viewport: HistogramViewport;
}

export function createHistogramEngine(
  hostElement: HTMLElement,
  options: HistogramPlotOptions,
  backend: HistogramEngineBackend,
): HistogramPlotInstance {
  const emitter = createEmitter<HistogramEngineEvents>();
  const disposables = new DisposableStack();
  const bindingDisposables = new DisposableStack();
  const document = hostElement.ownerDocument ?? globalThis.document;
  if (!document) {
    throw new Error('Histogram plot requires a DOM document.');
  }

  let disposed = false;
  let state = createInitialState(options, backend);
  let renderer: HistogramRendererLike | null = null;
  let renderState: HistogramRenderState = 'idle';
  let renderStateMessage: string | undefined;
  let firstRenderReported = false;
  let activePlotId: string | null = null;
  let cursorState: HistogramCursorState = 'default';
  let overlays: readonly HistogramOverlayDescriptor[] = [];
  let activeHover: HistogramHoverEvent | null = null;
  let activeHoverBin: HistogramRendererHoverBin | null = null;
  let hoverClearPending = false;
  let activeMeasurement: HistogramMeasurementEvent | null = null;
  /** The aggregation whose missing counts bring the next frame. */
  let awaited: HistogramAggregationSet | null = null;

  const previousHostClassName = hostElement.className;
  const previousHostInlinePosition = hostElement.style.position;
  if (state.options.hostClassName ?? backend.hostClassName) {
    hostElement.classList.add(
      ...splitClassNames(state.options.hostClassName ?? backend.hostClassName),
    );
  }
  hostElement.style.position ||= 'relative';

  const canvas = document.createElement('canvas');
  canvas.className = state.options.canvasClassName ?? backend.canvasClassName;
  canvas.setAttribute('aria-label', state.options.canvasLabel ?? backend.canvasLabel);
  canvas.dataset.renderer = backend.canvasRenderer;
  canvas.dataset.testid = 'histogram-fast-engine-canvas';
  Object.assign(canvas.style, {
    display: 'block',
    height: '100%',
    inset: '0',
    position: 'absolute',
    width: '100%',
  });

  const overlayElement = document.createElement('div');
  overlayElement.className = state.options.overlayClassName ?? DEFAULT_OVERLAY_CLASS;
  overlayElement.dataset.testid = 'histogram-fast-engine-overlay';
  Object.assign(overlayElement.style, {
    inset: '0',
    pointerEvents: 'none',
    position: 'absolute',
  });

  hostElement.append(canvas, overlayElement);
  disposables.defer(() => {
    bindingDisposables.dispose();
    backend.aggregationProvider.dispose();
    destroyRenderer();
    releaseCanvasContext(canvas);
    canvas.remove();
    overlayElement.remove();
    hostElement.className = previousHostClassName;
    hostElement.style.position = previousHostInlinePosition;
  });

  function emitRenderState(nextState: HistogramRenderState, message?: string): void {
    if (disposed) {
      return;
    }
    if (renderState === nextState && renderStateMessage === message) {
      return;
    }
    renderState = nextState;
    renderStateMessage = message;
    const event = message === undefined ? { state: nextState } : { message, state: nextState };
    emitter.emit('renderstate', event);
    emitter.emit('renderstatechange', event);
  }

  function emitMetrics(metrics: HistogramMetricsEvent): void {
    if (disposed) {
      return;
    }
    const event =
      metrics.at === undefined
        ? {
            ...metrics,
            at: performance.now(),
          }
        : metrics;
    state.options.onMetrics?.(event);
    emitter.emit('metrics', event);
    if (event.phase === 'render' && !firstRenderReported) {
      firstRenderReported = true;
      emitRenderState('ready');
    }
  }

  function getCurrentLayout(): HistogramLayout {
    const rect = getHostLayoutRect();
    return createHistogramLayout(state.options.spec, {
      focusedSubplotId: state.options.focusedSubplotId,
      heightCssPx: rect.height,
      widthCssPx: rect.width,
    });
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
    return rect;
  }

  function buildRendererOptions(): HistogramRendererOptions {
    return {
      ...getDrawn(),
      canvas,
      devicePixelRatio: globalThis.devicePixelRatio || 1,
      hoverBin: activeHoverBin,
      layout: getCurrentLayout(),
      onMetrics: emitMetrics,
      selectedBinKeys: getRenderableSelectedBinKeys(state),
      theme: state.options.theme,
    };
  }

  /** What the bars look like now. The counts of many rows follow a little later, and nobody waits for them. */
  function getDrawn(): Pick<HistogramRendererOptions, 'aggregation' | 'viewport'> {
    const { aggregation, viewport } = state;
    const pending = getPendingCounts(aggregation);
    if (pending === null) return { aggregation, viewport };
    if (awaited !== aggregation) {
      awaited = aggregation;
      const isCurrent = () => !disposed && state.aggregation === aggregation;
      void pending.wait(isCurrent).then(() => {
        if (!isCurrent()) return;
        if (!previewsAggregation) {
          renderer?.update({ ...getDrawn(), selectedBinKeys: getRenderableSelectedBinKeys(state) });
          renderer?.render();
        }
        if (estimatedViewports.has(state.viewport)) emitLayoutChange('binsizes');
      });
    }
    return { aggregation: pending.estimate, viewport: getEstimatedViewport(viewport) };
  }

  function createRenderer(): void {
    if (disposed || renderer !== null) {
      return;
    }
    emitRenderState('rendering');
    firstRenderReported = backend.asynchronousReady === true;
    backend.assertAvailable?.(state.options);
    renderer = backend.createRenderer(buildRendererOptions(), state.options, {
      onContextLost(detail) {
        void detail;
        emitter.emit('contextlost', {});
        emitRenderState(
          'rendering',
          backend.contextLostMessage ?? 'Renderer context lost; waiting for restore.',
        );
      },
      onContextRestored(detail) {
        void detail;
        emitter.emit('contextrestored', {});
        emitRenderState('ready');
      },
      onError(error) {
        handleSetupError(error, backend.setupErrorMessage ?? 'Unknown histogram renderer error.');
      },
      onReady() {
        emitRenderState('ready');
      },
    });
    if (backend.asynchronousReady !== true) emitRenderState('ready');
  }

  function destroyRenderer(): void {
    renderer?.dispose();
    renderer = null;
  }

  function resizeRenderer(): void {
    if (disposed || renderer === null) {
      return;
    }
    renderer.update({
      devicePixelRatio: globalThis.devicePixelRatio || 1,
      layout: getCurrentLayout(),
    });
    renderer.render();
  }

  function handleSetupError(error: unknown, fallback: string): void {
    const message = error instanceof Error ? error.message : fallback;
    emitRenderState('error', message);
  }

  if (backend.attachContextLifecycle !== undefined) {
    disposables.add(
      backend.attachContextLifecycle(canvas, {
        onLost(event) {
          if (disposed) return;
          emitter.emit('contextlost', { originalEvent: event });
          emitRenderState('rendering', backend.contextLostMessage);
          destroyRenderer();
        },
        onRestored(event) {
          if (disposed) return;
          emitter.emit('contextrestored', { originalEvent: event });
          try {
            createRenderer();
            // The new canvas is empty.
            resizeRenderer();
          } catch (error) {
            handleSetupError(
              error,
              backend.contextRestoreErrorMessage ??
                'Unknown histogram renderer restore error.',
            );
          }
        },
      }),
    );
  }

  function emitLayoutChange(reason: HistogramLayoutChangeEvent['reason']): void {
    if (disposed) return;
    emitter.emit('layoutchange', { layout: getCurrentLayout(), reason });
  }

  disposables.add(
    createResizeLifecycle(hostElement, (event) => {
      if (disposed) {
        return;
      }
      renderer?.update({
        devicePixelRatio: event.devicePixelRatio,
        layout: getCurrentLayout(),
      });
      // Resizing can clear the canvas, and the first resize is the first frame.
      renderer?.render();
      emitLayoutChange('resize');
    }),
  );

  const commands: HistogramPlotCommands = {
    clearHover() {
      commitHover(null, null);
    },
    clearOverlays(kind?: HistogramOverlayKind) {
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
    clearSelection(kind = 'replace') {
      if (disposed) {
        return null;
      }
      commands.clearOverlays('committed-selection');
      return commitSelection({
        durationMs: 0,
        kind,
        result: createProgrammaticSelectionResult({ sourceIndices: [], tool: 'programmatic' }),
        selectedRows: SelectedRows.none,
      });
    },
    getBinAtPoint(pointerCssX, pointerCssY) {
      if (disposed) {
        return null;
      }
      const columns = state.options.columns;
      const hit = locateHistogramBinAtPixel({
        aggregation: state.aggregation,
        canvasX: pointerCssX,
        canvasY: pointerCssY,
        ids: columns?.ids,
        layout: getCurrentLayout(),
        sampleSize: DEFAULT_SELECTION_SAMPLE_SIZE,
        viewport: state.viewport,
      });
      if (!hit?.bin.membership?.sourceIndicesAvailable || !columns?.sourceIndex) return hit;
      const getSampleIds = once(() => materializeSampleIds(
        readHistogramBinRows(hit.subplot, hit.binIndex, { isOrdered: true, limit: DEFAULT_SELECTION_SAMPLE_SIZE }), columns,
      ));
      return { ...hit, binRef: copyFields(hit.binRef, { get sampleIds() { return getSampleIds(); } }) };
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
    getPlotRectAtPoint(pointerCssX, pointerCssY) {
      return findHistogramPlotRectAtPoint(
        getCurrentLayout().plotRects,
        pointerCssX,
        pointerCssY,
      );
    },
    getRenderSnapshot() {
      const rect = getHostLayoutRect();
      return {
        aggregation: state.aggregation,
        canvas: {
          cssHeight: rect.height,
          cssWidth: rect.width,
          devicePixelRatio: globalThis.devicePixelRatio || 1,
          height: canvas.height,
          width: canvas.width,
        },
        hoverBin: activeHoverBin,
        layout: getCurrentLayout(),
        renderState,
        renderStateMessage,
      };
    },
    getLayout() {
      return getCurrentLayout();
    },
    getSpec() {
      return state.options.spec;
    },
    getDataViewport() {
      const aggregation = state.options.columns === undefined
        ? state.aggregation
        : state.aggregationProvider.build(state.options.columns, {
            binSizes: state.binSizes,
            includeMembership: false,
            needsOnlyCounts: true,
            plotSpec: state.options.spec,
            preparedState: state.preparedAggregationState,
          } as HistogramBuildRequest);
      return createDefaultHistogramViewport(aggregation);
    },
    getStateSnapshot() {
      const { selectedRows } = state;
      return {
        activeSubplotId: activePlotId,
        aggregation: state.aggregation,
        axisMode: state.options.axisMode ?? 'xy',
        binSizes: state.binSizes,
        cursor: cursorState,
        focusedSubplotId: state.options.focusedSubplotId ?? null,
        hover: activeHover,
        measurement: activeMeasurement,
        mode: state.options.mode ?? 'select',
        overlays,
        render: commands.getRenderSnapshot(),
        selectionFilters: state.selectionFilters,
        get selectedSourceIndices() { return selectedRows.getList(); },
        viewport: state.viewport,
      };
    },
    emitBrushEvent(event: HistogramBrushEvent) {
      if (disposed) {
        return;
      }
      emitter.emit(brushEventNameForPhase(event.phase), event as never);
    },
    emitGesture(event) {
      if (!disposed) emitter.emit('gesture', event);
    },
    hoverAtPoint(request) {
      if (disposed) {
        return null;
      }
      const startedAt = performance.now();
      const hit = commands.getBinAtPoint(request.pointerCssX, request.pointerCssY);
      const hover =
        hit === null
          ? null
          : {
              bin: enrichHistogramBinRefSource(hit.binRef),
              canvasPoint: hit.canvasPoint,
              candidateCount: hit.bin.totalCount,
              durationMs: Math.max(0, performance.now() - startedAt),
              pinned: request.pinned ?? false,
              source: request.source,
            };
      const hoverBin =
        hit === null
          ? null
          : {
              binIndex: hit.binIndex,
              subplotId: hit.subplot.subplotId,
            };
      commitHover(hover, hoverBin, 'pointer');
      if (hover !== null) {
        commands.setActivePlot(hover.bin.bin.subplotId, 'pointer');
      }
      emitMetrics({
        at: performance.now(),
        detail: JSON.stringify({
          binIndex: hit?.binIndex ?? null,
          operation: 'bin-hover-lookup',
          source: hover?.source ?? 'none',
          subplotId: hit?.subplot.subplotId ?? null,
        }),
        durationMs: Math.max(0, performance.now() - startedAt),
        phase: 'hover',
      });
      return hover;
    },
    panFromDrag(request) {
      if (disposed) {
        return null;
      }
      const startedAt = performance.now();
      const result = panHistogramViewportFromDrag({
        axisMode: request.axisMode,
        currentPointerCssX: request.currentPointerCssX,
        currentPointerCssY: request.currentPointerCssY,
        layout: getCurrentLayout(),
        startPointerCssX: request.startPointerCssX,
        startPointerCssY: request.startPointerCssY,
        startViewport: request.startViewport,
        subplotId: request.subplotId,
      });
      if (result === null) {
        return null;
      }
      commands.setViewport(result.viewport, 'drag', 'preview');
      emitMetrics({
        at: performance.now(),
        detail: JSON.stringify({
          axisMode: request.axisMode ?? 'xy',
          deltaX: result.deltaX,
          deltaY: result.deltaY,
          operation: 'drag-pan',
          subplotId: result.subplotId,
          updateCount: request.updateCount ?? 0,
        }),
        durationMs: Math.max(0, performance.now() - startedAt),
        phase: 'interaction',
      });
      return result;
    },
    materializeSelectionSourceIndices() {
      if (disposed || state.lastSelection === null) {
        return null;
      }
      const selection = materializeSelectionFromState();
      if (selection === null) {
        return null;
      }
      state = rebuildStateAggregation(state, {
        includeMembership:
          !state.deferMembership &&
          !aggregationHasPendingMembership(state.aggregation),
      });
      renderer?.update({ ...getDrawn(), selectedBinKeys: getRenderableSelectedBinKeys(state) });
      renderer?.render();
      state.options.onSelectionChange?.(selection);
      emitter.emit('selectionchange', selection);
      return selection;
    },
    materializeVisibleMembership() {
      if (disposed) {
        return null;
      }
      const aggregation = materializeCurrentAggregationMembership();
      return aggregation;
    },
    render() {
      if (disposed) {
        return null;
      }
      return renderer?.render() ?? null;
    },
    requestBinSizeAdjust(request) {
      if (disposed) {
        return;
      }
      const binSize = request.binSize ?? histogramBinSizeForAdjustment(state, request.subplotId);
      emitter.emit('binsizeadjustrequest', {
        binSize,
        delta: request.delta,
        source: request.source ?? 'command',
        subplotId: request.subplotId ?? binSize?.subplotId,
      });
    },
    requestViewportUndo(source = 'command') {
      if (disposed) {
        return;
      }
      emitter.emit('viewportundorequest', { source });
    },
    queryBinsInLasso(request) {
      if (disposed) {
        return null;
      }
      return selectHistogramBinsInPolygon({
        aggregation: state.aggregation,
        ids: state.options.columns?.ids,
        layout: getCurrentLayout(),
        materializeSourceIndices: false,
        points: request.points,
        sampleSize: DEFAULT_SELECTION_SAMPLE_SIZE,
        subplotId: request.subplotId,
        viewport: state.viewport,
      });
    },
    queryBinsInRectangle(request) {
      if (disposed) {
        return null;
      }
      return selectHistogramBinsInBounds({
        aggregation: state.aggregation,
        bounds: request.bounds,
        ids: state.options.columns?.ids,
        layout: getCurrentLayout(),
        materializeSourceIndices: false,
        sampleSize: DEFAULT_SELECTION_SAMPLE_SIZE,
        subplotId: request.subplotId,
        viewport: state.viewport,
      });
    },
    resize() {
      resizeRenderer();
      emitLayoutChange('resize');
    },
    selectBins(request) {
      if (disposed) {
        return null;
      }
      const startedAt = performance.now();
      // Resolve an earlier gesture before adding rows. Only the completed
      // append should reach selection listeners.
      if (request.kind === 'append') materializeSelectionFromState();
      if (request.sourceIndices === undefined && (request.binIndices?.length || request.binDescriptors?.length)) {
        materializeCurrentAggregationMembership(false);
      }
      const result = createProgrammaticSelectionResult({
        binDescriptors: request.binDescriptors,
        binIndices: request.binIndices,
        sourceIndices: request.sourceIndices,
        subplotId: request.subplotId,
        tool: 'programmatic',
      });
      return commitSelection({
        durationMs: Math.max(0, performance.now() - startedAt),
        kind: request.kind ?? 'replace',
        nextFilters: createProgrammaticHistogramSelectionFilters(result.binDescriptors),
        result,
        rows: request.sourceIndices === undefined ? undefined : result.sourceIndices,
        selectedRows: result.selectedRows,
      });
    },
    selectLasso(request) {
      if (disposed) {
        return null;
      }
      const startedAt = performance.now();
      const result = selectHistogramBinsInPolygon({
        aggregation: state.aggregation,
        ids: state.options.columns?.ids,
        kind: request.kind,
        layout: getCurrentLayout(),
        materializeSourceIndices: false,
        points: request.points,
        sampleSize: DEFAULT_SELECTION_SAMPLE_SIZE,
        subplotId: request.subplotId,
        viewport: state.viewport,
      });
      return commitSelection({
        durationMs: Math.max(0, performance.now() - startedAt),
        kind: result.kind,
        nextFilters: createHistogramLassoSelectionFilters(result, request.points),
        result,
        selectedRows: result.sourceIndicesAvailable ? SelectedRows.none : null,
      });
    },
    selectRectangle(request) {
      if (disposed) {
        return null;
      }
      const startedAt = performance.now();
      const result = selectHistogramBinsInBounds({
        aggregation: state.aggregation,
        bounds: request.bounds,
        ids: state.options.columns?.ids,
        kind: request.kind,
        layout: getCurrentLayout(),
        materializeSourceIndices: false,
        sampleSize: DEFAULT_SELECTION_SAMPLE_SIZE,
        subplotId: request.subplotId,
        viewport: state.viewport,
      });
      return commitSelection({
        durationMs: Math.max(0, performance.now() - startedAt),
        kind: result.kind,
        nextFilters: createHistogramRectangleSelectionFilters(result, request.bounds),
        result,
        selectedRows: result.sourceIndicesAvailable ? SelectedRows.none : null,
      });
    },
    setBinSizes(request) {
      if (disposed) {
        return null;
      }
      if (!binSizesChanged(state.binSizes, request.binSizes)) {
        return state.aggregation;
      }
      prepareSelectionHighlights(state.viewport, request.binSizes);
      state = updateStateForBinSizes(state, request.binSizes, {
        materializeMembership: request.materializeMembership ?? true,
      });
      commitHover(null, null);
      renderer?.update({
        ...getDrawn(),
        devicePixelRatio: globalThis.devicePixelRatio || 1,
        hoverBin: activeHoverBin,
        layout: getCurrentLayout(),
        selectedBinKeys: getRenderableSelectedBinKeys(state),
        theme: state.options.theme,
      });
      // Draw before layoutchange, so axes listeners never sit over stale bars.
      renderer?.render();
      emitLayoutChange('binsizes');
      return state.aggregation;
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
    setMeasurement(measurement) {
      if (disposed || activeMeasurement === measurement) {
        return;
      }
      const nextMeasurement = enrichHistogramMeasurementEvent(measurement);
      activeMeasurement = nextMeasurement;
      state.options.onMeasurementChange?.(nextMeasurement);
      emitter.emit('measurementchange', nextMeasurement);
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
    setViewport(
      viewport: HistogramViewport,
      reason: HistogramViewportChangeReason = 'programmatic',
      phase: HistogramViewportChangePhase = 'commit',
    ) {
      if (disposed) {
        return;
      }
      const fallback = fitViewport(state.aggregation, createDefaultHistogramViewport);
      const normalizedViewport = normalizeHistogramViewport(viewport, fallback);
      const aggregationViewport = state.options.viewport ?? state.viewport;
      const aggregationDependsOnViewport =
        shouldUseViewportBoundAggregation(state) &&
        viewportChangeAffectsAggregation(aggregationViewport, normalizedViewport);
      if (phase === 'commit' && aggregationDependsOnViewport) {
        prepareSelectionHighlights(normalizedViewport, state.binSizes);
        const next = rebuildStateAggregation(state, {
          includeMembership: reason === 'programmatic' && !state.deferMembership,
          viewport: normalizedViewport,
        });
        reconcileHover(next);
        state = next;
      } else {
        state = {
          ...state,
          options:
            phase === 'commit'
              ? {
                  ...state.options,
                  viewport: normalizedViewport,
                }
              : state.options,
          viewport: normalizedViewport,
        };
      }
      if (phase === 'commit') {
        state = {
          ...state,
          options: {
            ...state.options,
            viewport: state.viewport,
          },
        };
      }
      renderer?.update({
        ...getDrawn(), hoverBin: activeHoverBin, selectedBinKeys: getRenderableSelectedBinKeys(state),
      });
      renderer?.render();
      state.options.onViewportChange?.(state.viewport, reason, phase);
      emitter.emit('viewportchange', { phase, reason, viewport: state.viewport });
    },
    zoomAtPointer(request) {
      if (disposed) {
        return null;
      }
      const startedAt = performance.now();
      const result = zoomHistogramViewportAtPointer({
        axisMode: request.axisMode,
        deltaMode: request.deltaMode,
        deltaY: request.deltaY,
        layout: getCurrentLayout(),
        pointerCssX: request.pointerCssX,
        pointerCssY: request.pointerCssY,
        viewport: state.viewport,
      });
      if (result === null) {
        return null;
      }
      commands.setViewport(result.viewport, 'wheel');
      emitMetrics({
        at: performance.now(),
        detail: JSON.stringify({
          axisMode: request.axisMode ?? 'xy',
          browserDeltaY: request.deltaY,
          operation: 'wheel-zoom',
          scale: result.scale,
          subplotId: result.subplotId,
        }),
        durationMs: Math.max(0, performance.now() - startedAt),
        phase: 'interaction',
      });
      return result;
    },
    zoomToRectangle(request) {
      if (disposed) {
        return null;
      }
      const startedAt = request.startedAt ?? performance.now();
      const result = zoomHistogramViewportToRectangle({
        axisMode: request.axisMode,
        axisModeStrategy: request.axisModeStrategy,
        currentPointerCssX: request.currentPointerCssX,
        currentPointerCssY: request.currentPointerCssY,
        plotRect: request.plotRect,
        startPointerCssX: request.startPointerCssX,
        startPointerCssY: request.startPointerCssY,
        viewport: state.viewport,
      });
      if (result === null) {
        return null;
      }
      commands.setViewport(result.viewport, 'rectangle-zoom');
      emitMetrics({
        at: performance.now(),
        detail: JSON.stringify({
          axisMode: resolveHistogramRectangleZoomEffectiveAxisMode(request),
          operation: 'rectangle-zoom',
          rectHeight: result.zoomRect.heightCssPx,
          rectWidth: result.zoomRect.widthCssPx,
          subplotId: result.subplotId,
        }),
        durationMs: Math.max(0, performance.now() - startedAt),
        phase: 'interaction',
      });
      return result;
    },
  };

  const instance: HistogramPlotInstance = {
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
    update(partialOptions: Partial<HistogramPlotOptions>) {
      const rows = getRows(partialOptions, 'selectedSourceIndices');
      // The state has its own rows, and a copy of the options would list them.
      const changes = extendWithRows({}, partialOptions);
      delete changes.selectedSourceIndices;
      const rowCount = (partialOptions.columns ?? state.options.columns)?.ids.length;
      applyUpdate(changes, rows === undefined ? undefined : {
        isRepeated: false,
        rows: rows instanceof RowList && rows.rowCount === rowCount ? readMaskedRows(rows, state.selectedRows) : readSelectedRows(listRows(rows), state.selectedRows),
      });
    },
    use(binding: HistogramBinding) {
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

  /** Repeated rows are the ones of the last selection that are visible now. */
  function applyUpdate(
    partialOptions: Partial<HistogramPlotOptions>, given?: { readonly isRepeated: boolean; readonly rows: SelectedRows },
  ): void {
      if (disposed) {
        return;
      }
      // A replacement or growing stream can change which rows belong to a bin.
      // Resolve against the old rows unless the caller supplies the new selection.
      const dataChanged =
        (partialOptions.columns !== undefined && partialOptions.columns !== state.options.columns) ||
        (partialOptions.spec !== undefined && partialOptions.spec !== state.options.spec);
      if (state.pendingSelection && given === undefined && dataChanged) {
        materializeSelectionFromState();
      }
      if (given?.isRepeated && state.lastSelection !== null) {
        state = {
          ...state,
          lastSelection: copyFields(state.lastSelection, describeRows(given.rows, partialOptions.columns ?? state.options.columns)),
          pendingSelection: undefined,
        };
      }
      const selectedRows = given?.rows ?? state.selectedRows;
      const selectionChanged = given !== undefined && !given.isRepeated &&
        ((state.pendingSelection !== undefined && dataChanged) || !state.selectedRows.equals(selectedRows));
      const committed = state.options.viewport ?? state.viewport;
      if (state.pendingSelection && !selectionChanged && (partialOptions.viewport || partialOptions.binSizes)) {
        prepareSelectionHighlights(
          normalizeHistogramViewport(partialOptions.viewport, committed),
          partialOptions.binSizes ?? state.binSizes,
        );
      }
      // An unrelated host update during a drag must not commit the preview.
      // The visible coordinates may differ from the window used for binning.
      const preview = committed !== state.viewport && partialOptions.viewport === undefined;
      const next = reconcileState(preview ? { ...state, viewport: committed } : state, partialOptions, {
        dataChanged, isSelectionGiven: given !== undefined, selectedRows, selectionChanged,
      });
      // Reconcile the pointer hit before a controlled source reset can erase it.
      // Hosts may send both the new bins and the reset in one update.
      if (dataChanged || next.aggregation !== state.aggregation) {
        reconcileHover(next, partialOptions.aggregation);
      }
      if (partialOptions.hoverSourceIndex !== undefined) {
        activeHover = null;
        activeHoverBin = null;
      }
      state = preview ? { ...next, viewport: normalizeHistogramViewport(state.viewport, next.viewport) } : next;
      renderer?.update({
        ...getDrawn(),
        devicePixelRatio: globalThis.devicePixelRatio || 1,
        hoverBin: activeHoverBin,
        layout: getCurrentLayout(),
        selectedBinKeys: getRenderableSelectedBinKeys(state),
        theme: state.options.theme,
      });
      renderer?.render();
      emitLayoutChange('update');
  }

  let previewsAggregation = false;
  let dataAggregation: HistogramAggregationSet | null = null;
  registerHistogramLinkAccess(instance, {
    dropSelection() {
      state = { ...state, lastSelection: null, pendingSelection: undefined, selectionFilters: [] };
    },
    getDrawnViewport: () => getDrawn().viewport,
    getParameters: () => state.options.spec.parameters,
    getSelectedRows: () => state.selectedRows,
    hasSelection: () => state.lastSelection !== null,
    previewAggregation(aggregation) {
      if (disposed || (aggregation === null && !previewsAggregation)) return;
      previewsAggregation = aggregation !== null;
      renderer?.update(aggregation === null ? getDrawn() : { aggregation });
      renderer?.render();
    },
    readDataViewport(onRead) {
      const aggregation = state.options.columns === undefined ? state.aggregation : buildAggregation(state, { includeMembership: false, needsOnlyCounts: true });
      dataAggregation = aggregation;
      const pending = getPendingCounts(aggregation);
      const read = () => { if (!disposed) onRead(createDefaultHistogramViewport(aggregation)); };
      if (pending === null) return void read();
      return pending.wait(() => !disposed && dataAggregation === aggregation).then(() => { if (pending.isDone) read(); });
    },
    update: applyUpdate,
  });

  try {
    createRenderer();
  } catch (error) {
    handleSetupError(error, backend.setupErrorMessage ?? 'Unknown histogram renderer setup error.');
  }

  return instance;

  function reconcileHover(next: HistogramEngineState, override?: HistogramAggregationSet): void {
    if (!activeHover || !activeHoverBin) return;
    const before = state.options.columns;
    const after = next.options.columns;
    const { subplotId, binIndex } = activeHoverBin;
    // A shifted window can clip different rows from the same bin, even
    // with an unchanged count. Compare against the last committed range.
    const from = (state.options.viewport ?? state.viewport).subplotById[subplotId]?.x;
    const to = next.viewport.subplotById[subplotId]?.x;
    const sameBins = from?.min === to?.min && from?.max === to?.max &&
      state.options.spec === next.options.spec && next.aggregation !== override &&
      !binSizesChanged(state.binSizes, next.binSizes);
    // A style-only projection retains row membership, but has a new color stack.
    if (sameBins && before && after && before.activeMask === after.activeMask &&
      histogramIndexKey(before) === histogramIndexKey(after)) {
      const bin = next.aggregation.subplots.find((s) => s.subplotId === subplotId)?.bins[binIndex];
      if (bin && bin.totalCount === activeHover.candidateCount &&
        createBinDescriptorKey(bin.descriptor) === createBinDescriptorKey(activeHover.bin.bin)) {
        if (before !== after) {
          activeHover = { ...activeHover, bin: copyFields(activeHover.bin, { get stack() { return bin.stack; } }) };
        }
        return;
      }
    }
    // A controlled update is silent. The next miss or clear must still
    // dismiss a tooltip opened before the data changed.
    hoverClearPending = true;
    activeHover = null;
    activeHoverBin = null;
  }

  function commitHover(
    hover: HistogramHoverEvent | null,
    hoverBin: HistogramRendererHoverBin | null,
    reason: 'binding' | 'command' | 'pointer' | 'programmatic' = 'command',
  ): void {
    if (disposed || (!hoverClearPending && areHoverEventsEquivalent(activeHover, hover))) {
      return;
    }
    hoverClearPending = false;
    activeHover = hover;
    activeHoverBin = hoverBin;
    renderer?.update({ hoverBin });
    renderer?.render();
    if (hover !== null) {
      commands.setActivePlot(hover.bin.bin.subplotId, reason);
    }
    state.options.onHoverChange?.(hover);
    emitter.emit('hoverchange', hover);
  }

  function enrichHistogramMeasurementEvent(
    measurement: HistogramMeasurementEvent | null,
  ): HistogramMeasurementEvent | null {
    if (measurement === null) {
      return null;
    }
    return {
      current:
        measurement.current === null
          ? null
          : enrichHistogramBinRefSource(measurement.current),
      reference: enrichHistogramBinRefSource(measurement.reference),
    };
  }

  function enrichHistogramBinRefSource<T extends HistogramBinRef>(binRef: T): T {
    if (binRef.source !== undefined) {
      return binRef;
    }
    const parameter = state.options.spec.parameters.find(
      (candidate) => candidate.key === binRef.bin.parameterKey,
    );
    const source =
      parameter?.source ??
      (binRef.bin.table === undefined
        ? undefined
        : { tableKey: binRef.bin.table, fieldKey: binRef.bin.parameterKey });
    return source === undefined ? binRef : copyFields(binRef, { source }) as unknown as T;
  }

  function commitSelection(input: {
    readonly durationMs: number;
    readonly kind: HistogramSelectionKind;
    readonly nextFilters?: readonly HistogramSelectionFilter[];
    readonly result: HistogramSelectionResult;
    /** Rows that the application selected itself. */
    readonly rows?: Uint32Array;
    /** Null while nobody has looked for the rows of the bins. */
    readonly selectedRows: SelectedRows | null;
  }): HistogramSelectionEvent {
    const renderedRows = state.pendingSelection?.renderRows ?? state.selectedRows;
    // Deferred gestures can share one lookup while their window stays the same.
    if (input.kind === 'append' && state.pendingSelection && selectionWindowChanged(state.pendingSelection)) {
      materializeSelectionFromState();
    }
    const previousState = state;
    const mergedBinDescriptors =
      input.kind === 'append'
        ? mergeBinDescriptors(
            previousState.lastSelection?.binDescriptors,
            input.result.binDescriptors,
          )
        : input.result.binDescriptors;
    const isAvailable = input.selectedRows !== null;
    const deferred = isAvailable ? [] : input.result.binDescriptors;
    const pendingSelectionBins = input.kind === 'append'
      ? mergeBinDescriptors(previousState.pendingSelection?.bins, deferred)
      : deferred;
    const added = input.selectedRows ?? SelectedRows.none;
    const selectedRows = input.kind === 'append' ? previousState.selectedRows.merge(added) : added;
    const selectionFilters =
      input.kind === 'append'
        ? [...previousState.selectionFilters, ...(input.nextFilters ?? [])]
        : input.nextFilters ?? [];
    state = {
      ...previousState,
      lastSelection: null,
      pendingSelection: pendingSelectionBins.length ? {
        bins: pendingSelectionBins,
        binSizes: previousState.binSizes,
        viewport: previousState.options.viewport ?? previousState.viewport,
      } : undefined,
      selectionFilters,
      selectedRows,
    };
    const { columns } = state.options;
    const getSampleIds = once(() => input.kind === 'append' && isAvailable && !pendingSelectionBins.length
      ? materializeSampleIds(selectedRows.getFirst(DEFAULT_SELECTION_SAMPLE_SIZE), columns)
      : input.result.sampleIds);
    const event: HistogramSelectionEvent = addRowMask({
      binDescriptors: mergedBinDescriptors,
      durationMs: input.durationMs,
      filters: selectionFilters,
      kind: input.kind,
      get sampleIds() { return getSampleIds(); },
      selectedBinCount: mergedBinDescriptors.length,
      selectedSourceCount: resolveSelectionSourceCount(
        previousState,
        input,
        selectedRows,
      ),
      get sourceIndices() { return selectedRows.getList(); },
      sourceIndicesAvailable: isAvailable && !pendingSelectionBins.length,
      sourceIndicesStatus: isAvailable && pendingSelectionBins.length
        ? 'unavailable'
        : input.result.sourceIndicesStatus,
      subplotId: resolveSelectionSubplotId(mergedBinDescriptors),
      tool: input.result.tool,
      viewport: state.viewport,
    }, () => runNow(selectedRows.findMask()));
    state = {
      ...state,
      lastSelection: event,
    };
    const rowsChanged = renderedRows !== selectedRows && (renderedRows.count > 0 || selectedRows.count > 0);
    if (event.sourceIndicesAvailable || rowsChanged) {
      state = rebuildStateAggregation(state, {
        includeMembership:
          !state.deferMembership &&
          !aggregationHasPendingMembership(state.aggregation),
      });
    }
    renderer?.update({ ...getDrawn(), selectedBinKeys: getRenderableSelectedBinKeys(state) });
    renderer?.render();
    setHistogramSelectionInput(event, {
      bins: input.result.binDescriptors, continues: previousState.lastSelection !== null, rows: input.rows,
    });
    state.options.onSelectionChange?.(event);
    emitter.emit('selectionchange', event);
    emitMetrics({
      at: performance.now(),
      detail: JSON.stringify({
        candidateBinCount: input.result.candidateBinCount,
        selectedBinCount: event.selectedBinCount,
        selectedSourceCount: event.selectedSourceCount,
        tool: event.tool,
      }),
      durationMs: input.durationMs,
      phase: 'selection',
      selectedBinCount: event.selectedBinCount,
      selectedSourceCount: event.selectedSourceCount,
    });
    return event;
  }

  function createHistogramRectangleSelectionFilters(
    result: HistogramSelectionResult,
    bounds: HistogramPixelBounds,
  ): readonly HistogramSelectionFilter[] {
    const target = resolveHistogramSelectionFilterTarget(result);
    if (target === null) {
      return [];
    }
    const ranges = histogramPixelBoundsToSelectionRanges(target.plotRect, bounds);
    if (ranges === null) {
      return [];
    }
    return [
      {
        binDescriptors: result.binDescriptors,
        dimensions: [
          createHistogramSelectionDimension(
            target.parameterKey,
            ranges.value,
            result.binDescriptors,
          ),
        ],
        parameterKey: target.parameterKey,
        ranges,
        shape: 'rectangle',
        ...withOptionalHistogramSource(
          resolveHistogramSelectionSource(target.parameter, result.binDescriptors),
        ),
        subplotId: target.subplotId,
      },
    ];
  }

  function createHistogramLassoSelectionFilters(
    result: HistogramSelectionResult,
    points: readonly HistogramPoint[],
  ): readonly HistogramSelectionFilter[] {
    const target = resolveHistogramSelectionFilterTarget(result);
    const bounds = histogramPointBounds(points);
    if (target === null || bounds === null) {
      return [];
    }
    const ranges = histogramPixelBoundsToSelectionRanges(target.plotRect, bounds);
    if (ranges === null) {
      return [];
    }
    return [
      {
        binDescriptors: result.binDescriptors,
        dimensions: [
          createHistogramSelectionDimension(
            target.parameterKey,
            ranges.value,
            result.binDescriptors,
          ),
        ],
        parameterKey: target.parameterKey,
        points: points.map((point) => ({ x: point.x, y: point.y })),
        ranges,
        shape: 'lasso',
        ...withOptionalHistogramSource(
          resolveHistogramSelectionSource(target.parameter, result.binDescriptors),
        ),
        subplotId: target.subplotId,
      },
    ];
  }

  function createProgrammaticHistogramSelectionFilters(
    binDescriptors: readonly HistogramBinDescriptor[],
  ): readonly HistogramSelectionFilter[] {
    return binDescriptors.map((descriptor) => {
      const valueRange = normalizeHistogramRange({
        max: descriptor.max,
        min: descriptor.min,
      });
      return {
        binDescriptors: [descriptor],
        dimensions: [
          createHistogramSelectionDimension(descriptor.parameterKey, valueRange, [
            descriptor,
          ]),
        ],
        parameterKey: descriptor.parameterKey,
        ranges: {
          value: valueRange,
          x: valueRange,
        },
        shape: 'programmatic',
        ...withOptionalHistogramSource(
          resolveHistogramSelectionSource(
            getHistogramParameter(descriptor.parameterKey),
            [descriptor],
          ),
        ),
        subplotId: descriptor.subplotId,
      };
    });
  }

  function createHistogramSelectionDimension(
    parameterKey: string,
    range: HistogramRange,
    binDescriptors: readonly HistogramBinDescriptor[],
  ): HistogramSelectionFilter['dimensions'][number] {
    const parameter = getHistogramParameter(parameterKey);
    const values = getHistogramSelectedCategoricalValues(parameter, range, binDescriptors);
    const source = resolveHistogramSelectionSource(parameter, binDescriptors);
    return {
      axis: 'value',
      parameterKey,
      range,
      ...withOptionalHistogramSource(source),
      valueType: parameter?.kind ?? 'unknown',
      ...(values === undefined ? {} : { values }),
    };
  }

  function getHistogramParameter(parameterKey: string): HistogramParameterSpec | undefined {
    return state.options.spec.parameters.find((item) => item.key === parameterKey);
  }

  function resolveHistogramSelectionSource(
    parameter: HistogramParameterSpec | undefined,
    binDescriptors: readonly HistogramBinDescriptor[],
  ): HistogramSelectionSource | undefined {
    if (parameter?.source !== undefined) {
      return parameter.source;
    }
    const tableKey = resolveSingleHistogramTableKey(parameter, binDescriptors);
    return tableKey === undefined ? undefined : { tableKey };
  }

  function resolveSingleHistogramTableKey(
    parameter: HistogramParameterSpec | undefined,
    binDescriptors: readonly HistogramBinDescriptor[],
  ): string | undefined {
    const descriptorTables = new Set(
      binDescriptors
        .map((descriptor) => descriptor.table)
        .filter((table): table is string => table !== undefined),
    );
    if (descriptorTables.size === 1) {
      return [...descriptorTables][0];
    }
    if (descriptorTables.size > 1) {
      return undefined;
    }
    return parameter?.sourceTables?.length === 1 ? parameter.sourceTables[0] : undefined;
  }

  function withOptionalHistogramSource(
    source: HistogramSelectionSource | undefined,
  ): { readonly source?: HistogramSelectionSource } {
    return source === undefined ? {} : { source };
  }

  function getHistogramSelectedCategoricalValues(
    parameter: HistogramParameterSpec | undefined,
    range: HistogramRange,
    binDescriptors: readonly HistogramBinDescriptor[],
  ): HistogramSelectionFilter['dimensions'][number]['values'] | undefined {
    if (
      parameter === undefined ||
      (parameter.kind !== 'categorical' && parameter.kind !== 'boolean')
    ) {
      return undefined;
    }
    const categoriesByEncoded = new Map<number, HistogramSelectionCategoryValue>();
    for (const descriptor of binDescriptors) {
      if (descriptor.category === undefined) {
        continue;
      }
      categoriesByEncoded.set(descriptor.category.encoded, {
        encoded: descriptor.category.encoded,
        label: descriptor.category.label,
        value: descriptor.category.value,
      });
    }
    if (categoriesByEncoded.size === 0) {
      for (const category of parameter.categories ?? []) {
        if (category.encoded >= range.min && category.encoded <= range.max) {
          categoriesByEncoded.set(category.encoded, {
            encoded: category.encoded,
            label: category.label,
            value: category.value,
          });
        }
      }
    }
    return [...categoriesByEncoded.values()].sort(
      (first, second) => first.encoded - second.encoded,
    );
  }

  function resolveHistogramSelectionFilterTarget(
    result: HistogramSelectionResult,
  ): {
    parameter: HistogramParameterSpec | undefined;
    parameterKey: string;
    plotRect: HistogramPlotRect;
    subplotId: string;
  } | null {
    const subplotId = result.subplotId ?? result.binDescriptors[0]?.subplotId;
    if (subplotId === undefined) {
      return null;
    }
    const plotRect = getCurrentLayout().plotRects.find((candidate) => candidate.id === subplotId);
    if (plotRect === undefined) {
      return null;
    }
    const parameterKey =
      result.binDescriptors[0]?.parameterKey ??
      state.aggregation.subplots.find((subplot) => subplot.subplotId === subplotId)
        ?.parameterKey;
    if (parameterKey === undefined) {
      return null;
    }
    return {
      parameter: getHistogramParameter(parameterKey),
      parameterKey,
      plotRect,
      subplotId,
    };
  }

  function histogramPixelBoundsToSelectionRanges(
    plotRect: HistogramPlotRect,
    bounds: HistogramPixelBounds,
  ): HistogramSelectionFilter['ranges'] | null {
    const subplotViewport = state.viewport.subplotById[plotRect.id];
    if (subplotViewport === undefined) {
      return null;
    }
    const x = normalizeHistogramRange({
      max: histogramPixelToAxis(
        bounds.maxX,
        subplotViewport.x,
        plotRect.xCssPx,
        plotRect.xCssPx + plotRect.widthCssPx,
      ),
      min: histogramPixelToAxis(
        bounds.minX,
        subplotViewport.x,
        plotRect.xCssPx,
        plotRect.xCssPx + plotRect.widthCssPx,
      ),
    });
    const y = normalizeHistogramRange({
      max: histogramPixelToAxis(
        bounds.minY,
        subplotViewport.y,
        plotRect.yCssPx + plotRect.heightCssPx,
        plotRect.yCssPx,
      ),
      min: histogramPixelToAxis(
        bounds.maxY,
        subplotViewport.y,
        plotRect.yCssPx + plotRect.heightCssPx,
        plotRect.yCssPx,
      ),
    });
    return {
      value: x,
      x,
      y,
    };
  }

  function histogramPointBounds(points: readonly HistogramPoint[]): HistogramPixelBounds | null {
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
    return { maxX, maxY, minX, minY };
  }

  function normalizeHistogramRange(range: HistogramRange): HistogramRange {
    return {
      max: Math.max(range.min, range.max),
      min: Math.min(range.min, range.max),
    };
  }

  function createProgrammaticSelectionResult(input: {
    readonly binDescriptors?: readonly HistogramBinDescriptor[];
    readonly binIndices?: readonly number[];
    readonly sourceIndices?: Uint32Array | readonly number[];
    readonly subplotId?: string;
    readonly tool: 'programmatic';
  }): HistogramSelectionResult & { readonly selectedRows: SelectedRows | null } {
    const selectedBins = findSelectedBins(input, state.aggregation);
    const selectedRows = input.sourceIndices === undefined ? selectRowsOfBins(selectedBins) : readSelectedRows(input.sourceIndices);
    const { columns } = state.options;
    const rows = describeRows(selectedRows ?? SelectedRows.none, columns);
    return copyFields({
      binDescriptors: selectedBins.map((match) => match.bin.descriptor),
      candidateBinCount: getReadyBins(state.aggregation).metrics.binCount,
      kind: 'replace' as const,
      selectedBinCount: selectedBins.length,
      selectedRows,
      subplotId: input.subplotId,
      tool: input.tool,
      viewport: state.viewport,
    }, selectedRows === null ? { ...rows, sourceIndicesAvailable: false, sourceIndicesStatus: 'unavailable' as const } : rows);
  }

  /** Null when the rows of a bin are unknown, as for bars with only a count. */
  function selectRowsOfBins(
    selectedBins: ReadonlyArray<{
      readonly bin: HistogramBinHit['bin'];
      readonly binIndex: number;
      readonly subplot: HistogramBinHit['subplot'];
    }>,
  ): SelectedRows | null {
    const lists: Uint32Array[] = [];
    let selected = SelectedRows.none;
    for (const subplot of new Set(selectedBins.map((match) => match.subplot))) {
      const matches = selectedBins.filter((match) => match.subplot === subplot);
      if (!matches.every(({ bin }) => bin.membership?.sourceIndicesAvailable)) return null;
      const rows = selectHistogramBins(subplot, new Set(matches.map(({ binIndex }) => binIndex)));
      if (rows !== null) selected = selected.merge(rows);
      else for (const { bin, binIndex } of matches) {
        const sourceIndices = readHistogramBinRows(subplot, binIndex, { isOrdered: false, limit: Infinity });
        if (sourceIndices.length < bin.membership!.count) return null;
        lists.push(sourceIndices);
      }
    }
    return lists.length === 0 ? selected : selected.merge(SelectedRows.fromList(collectSourceIndices(lists)));
  }

  function findSelectedBins(input: {
    readonly binDescriptors?: readonly HistogramBinDescriptor[];
    readonly binIndices?: readonly number[];
    readonly subplotId?: string;
  }, aggregation: HistogramAggregationSet): ReadonlyArray<{
    readonly bin: HistogramBinHit['bin'];
    readonly binIndex: number;
    readonly subplot: HistogramBinHit['subplot'];
  }> {
    if (!input.binDescriptors?.length && !input.binIndices?.length) return [];
    const descriptorKeys =
      input.binDescriptors === undefined
        ? null
        : new Set(input.binDescriptors.map(createBinDescriptorKey));
    const binIndexSet =
      input.binIndices === undefined ? null : new Set(input.binIndices.map(Math.floor));
    const matches: Array<{
      readonly bin: HistogramBinHit['bin'];
      readonly binIndex: number;
      readonly subplot: HistogramBinHit['subplot'];
    }> = [];
    for (const subplot of aggregation.subplots) {
      if (input.subplotId !== undefined && subplot.subplotId !== input.subplotId) {
        continue;
      }
      for (let binIndex = 0; binIndex < subplot.bins.length; binIndex += 1) {
        const bin = subplot.bins[binIndex];
        if (bin === undefined) {
          continue;
        }
        const selectedByIndex = binIndexSet?.has(binIndex) ?? false;
        const selectedByDescriptor =
          descriptorKeys?.has(createBinDescriptorKey(bin.descriptor)) ?? false;
        if (selectedByIndex || selectedByDescriptor) {
          matches.push({ bin, binIndex, subplot });
        }
      }
    }
    return matches;
  }

  function selectionWindowChanged(
    selection: PendingHistogramSelection,
    viewport = state.options.viewport ?? state.viewport,
    binSizes = state.binSizes,
    visibleOnly = false,
  ): boolean {
    const scope = state.aggregationProvider.binSizeScope;
    const resized = binSizesChanged(selection.binSizes, binSizes);
    const before = resized && createBinSizeLookup(selection.binSizes, scope === 'parameter');
    const after = resized && createBinSizeLookup(binSizes, scope === 'parameter');
    return selection.bins.some((bin) => {
      const next = viewport.subplotById[bin.subplotId]?.x;
      if (visibleOnly && (!next || next.max < bin.min || next.min > bin.max)) return false;
      const original = selection.viewport.subplotById[bin.subplotId]?.x;
      if (original?.min !== next?.min || original?.max !== next?.max) return true;
      if (!before || !after) return false;
      // A custom provider may inherit or otherwise reinterpret any setting.
      return scope === undefined || getRequestedBinSize(before, bin.subplotId, bin.parameterKey) !==
        getRequestedBinSize(after, bin.subplotId, bin.parameterKey);
    });
  }

  function prepareSelectionHighlights(
    viewport: HistogramViewport,
    binSizes: readonly HistogramBinSizeState[],
  ): void {
    const pending = state.pendingSelection;
    if (!pending || pending.renderRows || !shouldUseViewportBoundAggregation(state)) return;
    // A clipped bin can gain rows under the same key. A new bin width can
    // remove the key entirely. Keep offscreen gestures and previews lazy.
    if (!selectionWindowChanged(pending, viewport, binSizes, true)) return;
    const renderRows = resolvePendingRows(pending);
    if (renderRows) {
      // Controlled callers may echo the pending event. Keep the public
      // selection unchanged until materialization or the next append.
      state = { ...state, pendingSelection: { ...pending, renderRows } };
    }
  }

  function resolvePendingRows(pending: PendingHistogramSelection): SelectedRows | null {
    if (pending.renderRows) return pending.renderRows;
    const aggregation = selectionWindowChanged(pending) && shouldUseViewportBoundAggregation(state)
      ? buildAggregationForState({ ...state, binSizes: pending.binSizes }, {
          includeMembership: true, viewport: pending.viewport,
        })
      : materializeCurrentAggregationMembership(false);
    const bins = findSelectedBins({ binDescriptors: pending.bins }, aggregation);
    if (bins.length !== pending.bins.length) return null;
    const rows = selectRowsOfBins(bins);
    return rows && state.selectedRows.merge(rows);
  }

  function materializeSelectionFromState(): HistogramSelectionEvent | null {
    const previousSelection = state.lastSelection;
    if (previousSelection === null || previousSelection.sourceIndicesAvailable) return previousSelection;
    const selectedRows = state.pendingSelection
      ? resolvePendingRows(state.pendingSelection)
      : state.selectedRows;
    if (!selectedRows) return previousSelection;
    const selection: HistogramSelectionEvent = copyFields(
      previousSelection, copyFields(describeRows(selectedRows, state.options.columns), { viewport: state.viewport }),
    );
    state = {
      ...state,
      lastSelection: selection,
      pendingSelection: undefined,
      selectedRows,
    };
    return selection;
  }

  function materializeCurrentAggregationMembership(render = true): HistogramAggregationSet {
    if (state.options.columns === undefined || state.options.spec.mode !== 'histogram') {
      return state.aggregation;
    }
    if (!aggregationHasPendingMembership(state.aggregation)) {
      return state.aggregation;
    }
    const aggregation = buildAggregationForState(state, {
      includeMembership: true,
      viewport: state.options.viewport,
    });
    state = { ...state, aggregation, options: { ...state.options, aggregation } };
    if (!render) return aggregation;
    renderer?.update({ ...getDrawn(), selectedBinKeys: getRenderableSelectedBinKeys(state) });
    renderer?.render();
    return state.aggregation;
  }
}

function createInitialState(
  options: HistogramPlotOptions,
  backend: HistogramEngineBackend,
): HistogramEngineState {
  const selectedRows = readSelectedRows(options.selectedSourceIndices ?? []);
  const binSizes = options.binSizes ?? [];
  const preparedAggregationState = createPreparedAggregationState(
    options,
    backend.aggregationProvider,
  );
  const { aggregationProvider } = backend;
  const deferMembership = backend.deferMembership === true;
  const aggregation = options.aggregation ?? buildAggregation(
    { aggregationProvider, binSizes, options, preparedAggregationState, selectedRows },
    { includeMembership: !deferMembership, viewport: options.viewport },
  );
  const viewport = fitViewport(aggregation, (bars) => normalizeHistogramViewport(options.viewport, createDefaultHistogramViewport(bars)));
  return {
    aggregationProvider,
    aggregation,
    lastSelection: null,
    preparedAggregationState,
    binSizes,
    deferMembership,
    options: {
      ...options,
      aggregation,
      binSizes,
      viewport,
    },
    selectionFilters: [],
    selectedRows,
    viewport,
  };
}

function reconcileState(
  previous: HistogramEngineState,
  partialOptions: Partial<HistogramPlotOptions>,
  changes: {
    readonly dataChanged: boolean;
    readonly isSelectionGiven: boolean;
    readonly selectedRows: SelectedRows;
    readonly selectionChanged: boolean;
  },
): HistogramEngineState {
  const options = { ...previous.options, ...partialOptions };
  const binSizes = partialOptions.binSizes ?? previous.binSizes;
  const resized = binSizesChanged(previous.binSizes, binSizes);
  const { dataChanged, isSelectionGiven, selectedRows, selectionChanged } = changes;
  const preparedAggregationState = dataChanged
    ? createPreparedAggregationState(options, previous.aggregationProvider)
    : previous.preparedAggregationState;
  const provisionalViewport =
    partialOptions.viewport === undefined
      ? previous.viewport
      : normalizeHistogramViewport(partialOptions.viewport, previous.viewport);
  const ignoreAggregationOverride =
    partialOptions.aggregation !== undefined &&
    shouldUseViewportBoundAggregationForOptions(options) &&
    partialOptions.columns !== undefined &&
    partialOptions.spec !== undefined;
  const aggregationOverride = ignoreAggregationOverride
    ? undefined
    : partialOptions.aggregation;
  let nextState: HistogramEngineState = {
    aggregationProvider: previous.aggregationProvider,
    aggregation: aggregationOverride ?? previous.aggregation,
    binSizes,
    deferMembership: previous.deferMembership,
    lastSelection: selectionChanged ? null : previous.lastSelection,
    pendingSelection: selectionChanged ? undefined : previous.pendingSelection,
    options,
    preparedAggregationState,
    selectionFilters: selectionChanged ? [] : previous.selectionFilters,
    selectedRows,
    viewport: provisionalViewport,
  };
  const needsAggregationRebuild =
    aggregationOverride === undefined &&
    (dataChanged ||
      resized ||
      isSelectionGiven ||
      partialOptions.hoverSourceIndex !== undefined ||
      (partialOptions.viewport !== undefined &&
        viewportChangeAffectsAggregation(previous.options.viewport ?? previous.viewport, provisionalViewport)));
  if (needsAggregationRebuild) {
    nextState = rebuildStateAggregation(nextState, {
      includeMembership: !nextState.deferMembership,
      viewport: provisionalViewport,
    });
  }
  // Reading heights that nobody has set would count all rows at once.
  const viewport = resized && partialOptions.viewport === undefined ? fitViewportToBinSizes(previous, nextState)
    : partialOptions.viewport === undefined && nextState.aggregation === previous.aggregation ? previous.viewport
    : normalizeHistogramViewport(partialOptions.viewport ?? previous.viewport, fitViewport(nextState.aggregation, createDefaultHistogramViewport));
  nextState = {
    ...nextState,
    options: {
      ...options,
      aggregation: nextState.aggregation,
      binSizes,
      viewport,
    },
    viewport,
  };
  if (
    aggregationOverride === undefined &&
    shouldUseViewportBoundAggregation(nextState) &&
    viewportChangeAffectsAggregation(provisionalViewport, viewport)
  ) {
    nextState = rebuildStateAggregation(nextState, {
      includeMembership: !nextState.deferMembership,
      viewport,
    });
  }
  return {
    ...nextState,
    options: {
      ...nextState.options,
      aggregation: nextState.aggregation,
      binSizes: nextState.binSizes,
      viewport: nextState.viewport,
    },
  };
}

const estimatedViewports = new WeakMap<HistogramViewport, HistogramViewport>();

/** The viewport to draw while its y ranges wait for counts. */
function getEstimatedViewport(viewport: HistogramViewport): HistogramViewport {
  return estimatedViewports.get(viewport) ?? viewport;
}

/** A viewport that fits the counts. While some are missing, its y ranges only count when somebody reads them. */
function fitViewport(
  aggregation: HistogramAggregationSet, fit: (aggregation: HistogramAggregationSet) => HistogramViewport, fitEstimate = fit,
): HistogramViewport {
  const pending = getPendingCounts(aggregation);
  if (pending === null) return fit(aggregation);
  const estimate = fitEstimate(pending.estimate);
  const read = once(() => fit(pending.getHeights()).subplotById);
  const viewport: HistogramViewport = {
    subplotById: Object.fromEntries(Object.entries(estimate.subplotById).map(([id, { x }]) => [id, { x, get y() { return read()[id]!.y; } }])),
  };
  estimatedViewports.set(viewport, estimate);
  return viewport;
}

/** Bars of another width have other heights. */
function fitViewportToBinSizes(previous: HistogramEngineState, next: HistogramEngineState): HistogramViewport {
  const fit = (aggregation: HistogramAggregationSet, viewport: HistogramViewport) => {
    const fallback = createDefaultHistogramViewport(aggregation);
    return normalizeHistogramViewport(resetViewportYForChangedBinSizes({ ...previous, viewport }, { ...next, aggregation }, fallback), fallback);
  };
  return fitViewport(
    next.aggregation, (aggregation) => fit(aggregation, previous.viewport),
    (aggregation) => fit(aggregation, getEstimatedViewport(previous.viewport)),
  );
}

function compareBinSizeRequests(
  previous: HistogramEngineState,
  next: HistogramEngineState,
  inheritByParameter: boolean,
) {
  const before = createBinSizeLookup(previous.binSizes, inheritByParameter);
  const after = createBinSizeLookup(next.binSizes, inheritByParameter);
  return (old: HistogramSubplotBins, current: HistogramSubplotBins) =>
    getRequestedBinSize(before, old.subplotId, old.parameterKey) !==
    getRequestedBinSize(after, current.subplotId, current.parameterKey);
}

function resetViewportYForChangedBinSizes(
  previous: HistogramEngineState,
  next: HistogramEngineState,
  fallback: HistogramViewport,
): HistogramViewport {
  const priorSubplots = new Map(previous.aggregation.subplots.map((subplot) => [subplot.subplotId, subplot]));
  const scope = next.aggregationProvider.binSizeScope;
  let requestChanged: ReturnType<typeof compareBinSizeRequests> | undefined;
  let inheritedChanged: ReturnType<typeof compareBinSizeRequests> | undefined;
  const subplotById = { ...fallback.subplotById };
  for (const subplot of next.aggregation.subplots) {
    const id = subplot.subplotId;
    const prior = previous.viewport.subplotById[id];
    const fitted = fallback.subplotById[id];
    if (!prior || !fitted) continue;
    const old = priorSubplots.get(id);
    let changed = false;
    if (old?.continuousBinResolution && subplot.continuousBinResolution) {
      changed = old.continuousBinResolution.requestedBinSize !== subplot.continuousBinResolution.requestedBinSize;
    } else if (old && !subplot.bins[0]?.descriptor.category) {
      // Providers may omit resolution metadata. Compare the requests on
      // both sides so adding or removing metadata alone never resets zoom.
      requestChanged ??= compareBinSizeRequests(previous, next, scope === 'parameter');
      changed = requestChanged(old, subplot);
      if (scope === undefined) {
        // A wrapper may inherit a sibling's width. When the two policies
        // disagree, use the actual bin grid to avoid resetting unrelated zoom.
        inheritedChanged ??= compareBinSizeRequests(previous, next, true);
        if (changed !== inheritedChanged(old, subplot)) {
          const first = old.bins[0]?.descriptor;
          const current = subplot.bins[0]?.descriptor;
          changed = old.binCount !== subplot.binCount || first?.min !== current?.min || first?.max !== current?.max;
        }
      }
    }
    subplotById[id] = changed ? { x: prior.x, y: fitted.y } : prior;
  }
  return { subplotById };
}

function binSizesChanged(
  previous: readonly HistogramBinSizeState[],
  next: readonly HistogramBinSizeState[],
): boolean {
  // Order matters for inherited widths and repeated settings.
  if (previous === next) return false;
  return previous.length !== next.length || previous.some((a, index) => {
    const b = next[index]!;
    return a.binSize !== b.binSize || a.mode !== b.mode ||
      a.parameterKey !== b.parameterKey || a.subplotId !== b.subplotId;
  });
}

function createPreparedAggregationState(
  options: Pick<HistogramPlotOptions, 'columns' | 'spec'>,
  aggregationProvider: HistogramEngineBackend['aggregationProvider'],
): HistogramAggregationPreparedState | undefined {
  if (!shouldUseViewportBoundAggregationForOptions(options) || options.columns === undefined) {
    return undefined;
  }
  return aggregationProvider.prepare(options.columns, options.spec);
}

function buildAggregation(
  state: Pick<
    HistogramEngineState, 'aggregationProvider' | 'binSizes' | 'options' | 'pendingSelection' | 'preparedAggregationState' | 'selectedRows'
  >,
  { includeMembership, needsOnlyCounts, viewport }: {
    readonly includeMembership: boolean;
    readonly needsOnlyCounts?: boolean;
    readonly viewport?: HistogramViewport;
  },
): HistogramAggregationSet {
  const { columns, hoverSourceIndex, spec } = state.options;
  if (columns === undefined) {
    throw new Error('Histogram plot requires either aggregation or columns.');
  }
  const startedAt = performance.now();
  const selectedRows = state.pendingSelection?.renderRows ?? state.selectedRows;
  const request: HistogramBuildRequest = {
    binSizes: state.binSizes,
    canWait: true,
    hoverSourceIndex,
    includeMembership,
    needsOnlyCounts,
    plotSpec: spec,
    preparedState: state.preparedAggregationState,
    selectedRows,
    get selectedSourceIndices() { return selectedRows.getList(); },
    viewport: shouldUseViewportBoundAggregationForOptions(state.options) ? viewport : undefined,
  };
  return withBuildMs(state.aggregationProvider.build(columns, request), performance.now() - startedAt);
}

function buildAggregationForState(
  state: HistogramEngineState,
  options: {
    readonly includeMembership: boolean;
    readonly viewport?: HistogramViewport;
  },
): HistogramAggregationSet {
  if (state.options.columns === undefined) return state.options.aggregation ?? state.aggregation;
  return buildAggregation(state, { ...options, viewport: options.viewport ?? state.viewport });
}

function rebuildStateAggregation(
  state: HistogramEngineState,
  options: {
    readonly includeMembership: boolean;
    readonly viewport?: HistogramViewport;
  },
): HistogramEngineState {
  const viewport = options.viewport ?? state.options.viewport ?? state.viewport;
  const aggregation = buildAggregationForState(state, { ...options, viewport });
  return {
    ...state,
    aggregation,
    options: {
      ...state.options,
      aggregation,
      viewport,
    },
    viewport: options.viewport ?? state.viewport,
  };
}

function updateStateForBinSizes(
  state: HistogramEngineState,
  binSizes: readonly HistogramBinSizeState[],
  options: {
    readonly materializeMembership: boolean;
  },
): HistogramEngineState {
  const provisionalState: HistogramEngineState = {
    ...state,
    binSizes,
    options: {
      ...state.options,
      binSizes,
    },
  };
  const aggregatedState = rebuildStateAggregation(provisionalState, {
    includeMembership: options.materializeMembership,
    viewport: provisionalState.viewport,
  });
  const normalizedViewport = fitViewportToBinSizes(state, aggregatedState);
  if (!viewportChangeAffectsAggregation(provisionalState.viewport, normalizedViewport)) {
    return {
      ...aggregatedState,
      options: {
        ...aggregatedState.options,
        aggregation: aggregatedState.aggregation,
        binSizes,
        viewport: normalizedViewport,
      },
      viewport: normalizedViewport,
    };
  }
  return rebuildStateAggregation(
    {
      ...aggregatedState,
      options: {
        ...aggregatedState.options,
        aggregation: aggregatedState.aggregation,
        binSizes,
        viewport: normalizedViewport,
      },
      viewport: normalizedViewport,
    },
    {
      includeMembership: options.materializeMembership,
      viewport: normalizedViewport,
    },
  );
}

function shouldUseViewportBoundAggregation(
  state: HistogramEngineState,
): boolean {
  return shouldUseViewportBoundAggregationForOptions(state.options);
}

function shouldUseViewportBoundAggregationForOptions(
  options: Pick<HistogramPlotOptions, 'columns' | 'spec'>,
): boolean {
  return options.columns !== undefined && options.spec.mode === 'histogram';
}

function normalizeSourceIndices(
  sourceIndices?: Uint32Array | readonly number[],
): Uint32Array {
  if (sourceIndices === undefined || sourceIndices.length === 0) {
    return new Uint32Array(0);
  }
  if (sourceIndices instanceof Uint32Array) return collectSourceIndices([sourceIndices]);
  const values = new Uint32Array(sourceIndices.length);
  let length = 0;
  for (const rawValue of sourceIndices) {
    const value = Math.floor(rawValue);
    if (Number.isSafeInteger(value) && value >= 0) values[length++] = value;
  }
  return collectSourceIndices([values.subarray(0, length)]);
}

/** Rows of the application, or the known ones when it returns them. */
function readSelectedRows(sourceIndices: Uint32Array | readonly number[], known?: SelectedRows): SelectedRows {
  if (sourceIndices.length === 0) return SelectedRows.none;
  return known?.isListedAs(sourceIndices) ? known : SelectedRows.fromList(normalizeSourceIndices(sourceIndices));
}

/** Rows that an application selects as a mask. */
function readMaskedRows({ count, mask }: RowList, known: SelectedRows): SelectedRows {
  if (count === 0) return SelectedRows.none;
  const rows = SelectedRows.fromMask(mask, count);
  return known.equals(rows) ? known : rows;
}

type SelectionRowFields = Pick<
  HistogramSelectionEvent, 'sampleIds' | 'selectedSourceCount' | 'sourceIndices' | 'sourceIndicesAvailable' | 'sourceIndicesStatus'
>;

/** What an event says about its rows. They are looked up when somebody reads them. */
function describeRows(rows: SelectedRows, columns: HistogramPlotOptions['columns']): SelectionRowFields & { readonly sampleIds: readonly string[] } {
  const getSampleIds = once(() => materializeSampleIds(rows.getFirst(DEFAULT_SELECTION_SAMPLE_SIZE), columns));
  return addRowMask({
    get sampleIds() { return getSampleIds(); },
    selectedSourceCount: rows.count,
    get sourceIndices() { return rows.getList(); },
    sourceIndicesAvailable: true,
    sourceIndicesStatus: 'available',
  }, () => runNow(rows.findMask()));
}

function resolveSelectionSourceCount(
  state: HistogramEngineState,
  input: {
    readonly kind: HistogramSelectionKind;
    readonly result: HistogramSelectionResult;
    readonly selectedRows: SelectedRows | null;
  },
  selectedRows: SelectedRows,
): number {
  if (input.selectedRows !== null) {
    // External bars may only supply counts. Keep those counts when appending
    // explicit rows, without treating their IDs as a complete selection.
    const unresolved = input.kind === 'append' && state.pendingSelection
      ? Math.max(0, (state.lastSelection?.selectedSourceCount ?? 0) - state.selectedRows.count)
      : 0;
    return selectedRows.count + unresolved;
  }
  if (input.kind !== 'append') {
    return input.result.selectedSourceCount;
  }
  return (state.lastSelection?.selectedSourceCount ?? state.selectedRows.count) +
    input.result.selectedSourceCount;
}

function getRenderableSelectedBinKeys(
  state: HistogramEngineState,
): readonly string[] {
  if (!shouldUseViewportBoundAggregation(state)) {
    return state.lastSelection?.binDescriptors.map(createBinDescriptorKey) ?? [];
  }
  const pending = state.pendingSelection;
  return pending && !pending.renderRows ? pending.bins.map(createBinDescriptorKey) : [];
}

function aggregationHasPendingMembership(
  aggregation: HistogramAggregationSet,
): boolean {
  return aggregation.subplots.some(
    (subplot) => subplot.sourceIndicesState === 'pending',
  );
}

function viewportChangeAffectsAggregation(
  first: HistogramViewport,
  second: HistogramViewport,
): boolean {
  const firstEntries = Object.entries(first.subplotById);
  if (firstEntries.length !== Object.keys(second.subplotById).length) {
    return true;
  }
  return firstEntries.some(([subplotId, firstSubplot]) => {
    const secondSubplot = second.subplotById[subplotId];
    return (
      secondSubplot === undefined ||
      firstSubplot.x.min !== secondSubplot.x.min ||
      firstSubplot.x.max !== secondSubplot.x.max
    );
  });
}

// Keep at most five row hints per sparse column. A host may refill the
// typed array, so validate the hint against its current contents on every hit.
const sampleRows = new WeakMap<Uint32Array, number[]>();

function findSampleRow(sourceIndex: Uint32Array, source: number, slot: number): number {
  const offset = source - sourceIndex[0]!;
  if (sourceIndex[offset] === source) return offset;
  const rows = sampleRows.get(sourceIndex) ?? [];
  const previous = rows[slot];
  if (previous !== undefined && sourceIndex[previous] === source) return previous;
  const row = sourceIndex.indexOf(source);
  if (row < 0) return row;
  rows[slot] = row;
  sampleRows.set(sourceIndex, rows);
  return row;
}

function materializeSampleIds(
  sourceIndices: Uint32Array,
  columns: HistogramPlotOptions['columns'],
): readonly string[] {
  if (!columns?.ids || sourceIndices.length === 0) {
    return [];
  }
  const { ids, sourceIndex } = columns;
  const sampleIds: string[] = [];
  for (
    let index = 0;
    index < sourceIndices.length && sampleIds.length < DEFAULT_SELECTION_SAMPLE_SIZE;
    index += 1
  ) {
    const source = sourceIndices[index]!;
    let id = ids[source];
    // Keep source-ordered IDs first. Only reverse-lookup the sample, never
    // every missing index in a large programmatic selection.
    if (id === undefined && sourceIndex && sourceIndex[source] !== source && index < DEFAULT_SELECTION_SAMPLE_SIZE) {
      const row = findSampleRow(sourceIndex, source, index);
      if (row >= 0) id = ids[row];
    }
    if (id !== undefined) {
      sampleIds.push(id);
    }
  }
  return sampleIds;
}

function mergeBinDescriptors(
  previous: readonly HistogramBinDescriptor[] | undefined,
  next: readonly HistogramBinDescriptor[],
): readonly HistogramBinDescriptor[] {
  if (previous === undefined || previous.length === 0) {
    return next;
  }
  if (next.length === 0) {
    return previous;
  }
  const merged = new Map<string, HistogramBinDescriptor>();
  for (const descriptor of previous) {
    merged.set(createBinDescriptorKey(descriptor), descriptor);
  }
  for (const descriptor of next) {
    merged.set(createBinDescriptorKey(descriptor), descriptor);
  }
  return [...merged.values()];
}

function resolveSelectionSubplotId(
  binDescriptors: readonly HistogramBinDescriptor[],
): string | undefined {
  const first = binDescriptors[0]?.subplotId;
  if (first === undefined) {
    return undefined;
  }
  return binDescriptors.every((descriptor) => descriptor.subplotId === first)
    ? first
    : undefined;
}

function createBinDescriptorKey(descriptor: HistogramBinDescriptor): string {
  return [
    descriptor.subplotId,
    descriptor.parameterKey,
    descriptor.index,
    descriptor.min,
    descriptor.max,
    descriptor.table ?? '',
    descriptor.source ?? '',
  ].join('\u0000');
}

function areHoverEventsEquivalent(
  previous: HistogramHoverEvent | null,
  next: HistogramHoverEvent | null,
): boolean {
  if (previous === next) {
    return true;
  }
  if (previous === null || next === null) {
    return false;
  }
  return (
    createBinDescriptorKey(previous.bin.bin) === createBinDescriptorKey(next.bin.bin) &&
    previous.source === next.source &&
    previous.pinned === next.pinned
  );
}

function normalizeDisposable(
  disposable: Disposable | (() => void) | void,
): Disposable {
  if (typeof disposable === 'function') {
    return toDisposable(disposable);
  }
  return disposable ?? toDisposable(() => {});
}

function splitClassNames(className: string): string[] {
  return className.split(/\s+/).filter(Boolean);
}
