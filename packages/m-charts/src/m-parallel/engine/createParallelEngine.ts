import {
  DisposableStack,
  createEmitter,
  createResizeLifecycle,
  createWebGlContextLifecycle,
  normalizeBrushNumericRange,
  snapshotBrushModifiers,
  toDisposable,
  type Disposable,
  type InputModifiers,
} from '../../plot-engine/core/index.js';
import { addRowMask, extendWithRows, getRows } from '../../client-data-view/core/rowList.js';
import { continues, markAppended } from '../../plot-engine/core/appendedRows.js';
import { releaseCanvasContext } from '../../plot-engine/core/canvasContext.js';
import { addBrushedRows, getMarkedRows } from '../core/brushSelection.js';
import { boundParallelBuffers } from '../core/keptLineCounts.js';
import {
  normalizeParallelBrushIntervals,
  selectParallelRecordIdsByBrushes,
} from '../core/index.js';
import type {
  ParallelActiveBrushInterval,
  ParallelAxisViewports,
  ParallelBrushIntervals,
  ParallelFastAxisMetadata,
  ParallelParameter,
  ParallelWebgpuPackedPage,
  ParallelWebgl2HoverDrawMetrics,
  ParallelWebgl2HoverUpdateMetrics,
  ParallelWebgl2RendererDrawMetrics,
} from '../core/index.js';
import { getInspectedRows, getListedRows, listRows } from '../core/inspection.js';
import { MarkedRows } from '../core/markedRows.js';
import type { ParallelBrushSelectionResult, ParallelBuffers, ParallelWebgl2SelectedUpdateMetrics } from '../core/index.js';
import type { ParallelFastTheme } from '../core/webglSegmentRenderer.js';
import type {
  ParallelFastBrushCommandOptions,
  ParallelFastAxisViewportCommandOptions,
  ParallelFastInspectionCommandOptions,
  ParallelFastLineOpacityAdjustCommandOptions,
  ParallelFastPlotCommands,
} from './parallelCommands.js';
import type {
  ParallelFastEngineEvents,
  ParallelFastBrushEvent,
  ParallelFastLayout,
  ParallelFastLineOpacityAdjustment,
  ParallelFastRendererMetricsEvent,
  ParallelFastSelectionChangeEvent,
  ParallelFastSelectionFilter,
} from './parallelEvents.js';
import type {
  ParallelFastOverlayDescriptor,
  ParallelFastOverlayKind,
} from './parallelOverlays.js';
import {
  resolveLineOpacityScale,
  type ParallelFastRenderSnapshot,
  type ParallelFastRenderState,
  type ParallelFastStateSnapshot,
} from './parallelState.js';
import type {
  ParallelFastBinding,
  ParallelFastHoverRendererLike,
  ParallelFastHoverVisualState,
  ParallelFastInspectionState,
  ParallelFastPlotInstance,
  ParallelFastPlotOptions,
  ParallelFastRendererLike,
} from './types.js';

const DEFAULT_BASE_CANVAS_CLASS = 'parallel-fast-engine-canvas';
const DEFAULT_BASE_CANVAS_LABEL = 'Parallel coordinate canvas';
const DEFAULT_HOST_CLASS = 'parallel-fast-engine-host';
const DEFAULT_HOVER_CANVAS_CLASS = 'parallel-fast-engine-hover-canvas';

const explicitSelections = new WeakSet<object>();

/**
 * @internal The application selected these rows with a command. Other events
 * report brushes, repeat them for new visible rows or echo a controlled option.
 */
export function isExplicitParallelSelection(event: object): boolean {
  return explicitSelections.has(event);
}

/** @internal What a stream does with its plot. */
export interface ParallelStreamTarget {
  /**
   * Shows buffers with the same rows and more of them at the end. Axes, selection and history stay.
   * Returns false if the renderer has to start over for that.
   */
  append(buffers: ParallelBuffers, packedPages: readonly ParallelWebgpuPackedPage[]): boolean;
  /** Resolves when the picture shows all rows. */
  settle(): Promise<void>;
}

interface ParallelEngineInternals {
  getSelectedRows(): MarkedRows;
  /** Like the command, for rows that nobody has to list. */
  selectRows(rows: MarkedRows): void;
  /** Without `selected`, the selection stays. */
  update(options: Partial<ParallelFastPlotOptions>, selected?: MarkedRows): void;
}

const internals = new WeakMap<ParallelFastPlotInstance, ParallelEngineInternals>();

/** @internal */
export function getParallelInternals(plot: ParallelFastPlotInstance): ParallelEngineInternals {
  return internals.get(plot)!;
}

const streamTargets = new WeakMap<ParallelFastPlotInstance, ParallelStreamTarget>();

/** @internal */
export function getParallelStreamTarget(plot: ParallelFastPlotInstance): ParallelStreamTarget {
  return streamTargets.get(plot)!;
}

/** The renderers of this library take rows without a list. */
type EngineRenderer = Omit<ParallelFastRendererLike, 'updateClientViewBuffers'> & {
  updateClientViewBuffers?(buffers: ParallelBuffers, selected?: MarkedRows): Promise<void>;
  updateSelectedRows?(selected: MarkedRows): ParallelWebgl2SelectedUpdateMetrics;
  findBrushedRows?(buffers: ParallelBuffers, brushIntervals: ParallelBrushIntervals): MarkedRows | null;
};

export interface ParallelEngineDependencies {
  attachContextLifecycle?: (
    canvas: HTMLCanvasElement,
    callbacks: {
      onLost(event: Event): void;
      onRestored(event: Event): void;
    },
  ) => Disposable;
  hoverRendererFactory?: NonNullable<
    ParallelFastPlotOptions['hoverRendererFactory']
  >;
  useLegacyInspection?: boolean | (() => boolean);
  selectByBrushes?: typeof selectParallelRecordIdsByBrushes;
  rendererFactory?: NonNullable<ParallelFastPlotOptions['rendererFactory']>;
}

export function createParallelEngine(
  hostElement: HTMLElement,
  options: ParallelFastPlotOptions,
  dependencies: ParallelEngineDependencies = {},
): ParallelFastPlotInstance {
  const selectByBrushes = dependencies.selectByBrushes ?? selectParallelRecordIdsByBrushes;
  const emitter = createEmitter<ParallelFastEngineEvents>();
  const disposables = new DisposableStack();
  const bindingDisposables = new DisposableStack();
  const document = hostElement.ownerDocument ?? globalThis.document;
  if (!document) {
    throw new Error('Parallel fast plot requires a DOM document.');
  }

  let disposed = false;
  /** The canvases that wait for the graphics card. It gives each one back on its own. */
  const lostCanvases = new Set<HTMLCanvasElement>();
  let optionsState = normalizeOptions(options);
  let selected = readSelectedRows(options, options.buffers.recordCount) ?? MarkedRows.list(new Uint32Array(0));
  let renderer: EngineRenderer | null = null;
  let hoverRenderer: ParallelFastHoverRendererLike | null = null;
  let renderState: ParallelFastRenderState = 'idle';
  let renderStateMessage: string | undefined;
  let firstReadyReported = false;
  let rendererGeneration = 0;
  let setupStartedAt = 0;
  let animationFrame = 0;
  let selectedVisualAnimationFrame = 0;
  let selectedVisualTimeout: ReturnType<typeof globalThis.setTimeout> | null = null;
  let hoverState: ParallelFastHoverVisualState = {
    dimBackground: false,
    sourceIndex: null,
  };
  /** The rows of `hoverState`, listed or not. */
  let hoverRows: MarkedRows | undefined;
  /** Whether the canvas still shows the rows before, which the hovered ones do not belong to. */
  let keepsPicture = false;
  let brushIntervals: ParallelBrushIntervals = cloneBrushIntervals(
    optionsState.brushIntervals,
  );
  let activeBrushes = getActiveBrushes(brushIntervals, optionsState.buffers);
  let inspection: ParallelFastInspectionState | null = optionsState.inspection;
  let overlays: readonly ParallelFastOverlayDescriptor[] = [];
  let hasAppliedPreselectedVisual = false;
  let hasAppliedSelectedVisual = false;
  let selectionRequestSequence = 0;
  /** The last request that a renderer has not answered yet. */
  let openSelectionRequest: number | null = null;
  /** The rows of the brushes and the data that they come from. */
  let brushed: { buffers: ParallelBuffers; rows: MarkedRows } | null = null;
  let axisViewports = cloneAxisViewports(optionsState.axisViewports);
  let axisViewportPreviewOrigin: ParallelAxisViewports | null = null;
  // The committed brushes while a gesture previews other ones.
  let committedBrushIntervals: ParallelBrushIntervals | null = null;
  const axisViewportHistory: ParallelAxisViewports[] = [];

  if (activeBrushes.length > 0 && !optionsState.deferSelectionUntilRenderer) {
    const initialSelection = selectByBrushes(
      optionsState.buffers,
      brushIntervals,
    );
    activeBrushes = initialSelection.activeBrushes;
    selected = getMarkedRows(initialSelection);
    brushed = { buffers: optionsState.buffers, rows: selected };
  }

  const previousHostClassName = hostElement.className;
  const previousHostInlinePosition = hostElement.style.position;
  if (optionsState.hostClassName) {
    hostElement.classList.add(...splitClassNames(optionsState.hostClassName));
  }
  ensurePositionedHost(hostElement);

  const canvas = document.createElement('canvas');
  canvas.className = optionsState.baseCanvasClassName;
  canvas.setAttribute('aria-label', optionsState.baseCanvasLabel);
  canvas.dataset.renderer = optionsState.baseCanvasRenderer;
  Object.assign(canvas.style, {
    display: 'block',
    height: '100%',
    inset: '0',
    position: 'absolute',
    width: '100%',
  });

  const hoverCanvas = document.createElement('canvas');
  hoverCanvas.className = optionsState.hoverCanvasClassName;
  hoverCanvas.setAttribute('aria-hidden', 'true');
  Object.assign(hoverCanvas.style, {
    display: 'block',
    height: '100%',
    inset: '0',
    pointerEvents: 'none',
    position: 'absolute',
    width: '100%',
  });

  hostElement.append(canvas, hoverCanvas);
  disposables.defer(() => {
    bindingDisposables.dispose();
    cancelScheduledRender();
    cancelScheduledSelectedVisualUpdate();
    destroyRenderers();
    releaseCanvasContext(canvas);
    releaseCanvasContext(hoverCanvas);
    canvas.remove();
    hoverCanvas.remove();
    hostElement.className = previousHostClassName;
    hostElement.style.position = previousHostInlinePosition;
  });

  function emitRenderState(state: ParallelFastRenderState, message?: string): void {
    if (disposed) {
      return;
    }
    if (renderState === state && renderStateMessage === message) {
      return;
    }
    renderState = state;
    renderStateMessage = message;
    const event = message === undefined ? { state } : { message, state };
    emitter.emit('renderstate', event);
    emitter.emit('renderstatechange', event);
  }

  function emitMetrics(metrics: ParallelFastRendererMetricsEvent): void {
    if (disposed) {
      return;
    }
    optionsState.onMetrics?.(metrics);
    emitter.emit('metrics', metrics);
  }

  function emitOverlayChange(reason: 'clear' | 'replace' | 'set' = 'set'): void {
    emitter.emit('overlaychange', {
      activeBrushes,
      brushIntervals,
      inspection,
      kinds: overlays.map((overlay) => overlay.kind),
      overlays,
      reason,
    });
  }

  function replaceOverlayKinds(
    kinds: readonly ParallelFastOverlayKind[],
    nextOverlays: readonly ParallelFastOverlayDescriptor[],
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
    emitOverlayChange(reason);
  }

  function syncBrushOverlay(reason: 'clear' | 'replace' | 'set' = 'set'): void {
    if (activeBrushes.length === 0) {
      replaceOverlayKinds(['axis-brush'], [], 'clear');
      return;
    }
    replaceOverlayKinds(
      ['axis-brush'],
      [
        {
          activeBrushes,
          brushIntervals,
          id: 'axis-brush',
          kind: 'axis-brush',
        },
      ],
      reason,
    );
  }

  function syncInspectionOverlay(reason: 'clear' | 'replace' | 'set' = 'set'): void {
    if (inspection === null) {
      replaceOverlayKinds(['inspection'], [], 'clear');
      return;
    }
    replaceOverlayKinds(
      ['inspection'],
      [
        {
          id: 'inspection',
          inspection,
          kind: 'inspection',
        },
      ],
      reason,
    );
  }

  function setBrushState(
    nextBrushIntervals: ParallelBrushIntervals,
    phase: 'preview' | 'commit',
    options: ParallelFastBrushCommandOptions | undefined,
  ): void {
    committedBrushIntervals = phase === 'preview' ? committedBrushIntervals ?? brushIntervals : null;
    brushIntervals = cloneBrushIntervals(nextBrushIntervals);
    optionsState = { ...optionsState, brushIntervals };
    activeBrushes = getActiveBrushes(brushIntervals, optionsState.buffers);
    // The picture can follow a preview, while the committed rows stay the same until the gesture ends.
    if (phase === 'preview') renderer?.previewBrushes?.(brushIntervals);
    if (
      phase === 'commit' &&
      (activeBrushes.length === 0 || renderer?.selectByBrushes === undefined)
    ) {
      renderer?.updateBrushIntervals?.(brushIntervals);
    }
    const reason = options?.reason ?? 'set';
    const source = options?.source ?? 'command';
    const event = createParallelBrushEvent({
      activeBrushes,
      brushIntervals,
      reason,
      modifiers: options?.modifiers,
      phase,
      source,
    });
    if (phase === 'preview') {
      emitter.emit('brushpreview', event);
    } else {
      emitter.emit('brushcommit', event as ParallelFastBrushEvent & { phase: 'commit' });
      emitter.emit('brushchange', event);
    }
    if (phase === 'commit') {
      computeAndCommitSelection(brushIntervals, reason, source, {
        scheduleVisualUpdate: true,
      });
    }
    syncBrushOverlay();
  }

  function cancelBrushPreview(options: ParallelFastBrushCommandOptions | undefined): void {
    if (disposed || committedBrushIntervals === null) return;
    brushIntervals = committedBrushIntervals;
    committedBrushIntervals = null;
    optionsState = { ...optionsState, brushIntervals };
    activeBrushes = getActiveBrushes(brushIntervals, optionsState.buffers);
    endBrushPreview();
    emitter.emit('brushcancel', {
      ...createParallelBrushEvent({
        activeBrushes,
        brushIntervals,
        modifiers: options?.modifiers,
        phase: 'preview',
        reason: options?.reason ?? 'set',
        source: options?.source ?? 'command',
      }),
      phase: 'cancel',
    });
    syncBrushOverlay();
  }

  /** Shows the selected rows again, unless a brush is still being dragged. */
  function endBrushPreview(): void {
    if (committedBrushIntervals === null) renderer?.previewBrushes?.(null);
  }

  function computeSelectionForBrushIntervals(
    nextBrushIntervals: ParallelBrushIntervals,
  ): ParallelBrushSelectionResult | Promise<ParallelBrushSelectionResult> {
    const activeSelectionBrushes = getActiveBrushes(nextBrushIntervals, optionsState.buffers);
    if (activeSelectionBrushes.length === 0) {
      return { activeBrushes: activeSelectionBrushes, selectedCount: 0, sourceIndexCreationMs: 0, sourceIndices: new Uint32Array(0) };
    }
    return renderer?.selectByBrushes?.(optionsState.buffers, nextBrushIntervals) ??
      selectByBrushes(optionsState.buffers, nextBrushIntervals);
  }

  function computeAndCommitSelection(
    nextBrushIntervals: ParallelBrushIntervals,
    reason: NonNullable<ParallelFastBrushCommandOptions['reason']>,
    source: NonNullable<ParallelFastBrushCommandOptions['source']>,
    options: { scheduleVisualUpdate: boolean },
  ): void {
    const requestSequence = ++selectionRequestSequence;
    // A brush without rows changes the picture too, and some renderers show the rows of a brush on their own.
    hasAppliedSelectedVisual = true;
    const selectionBrushIntervals = cloneBrushIntervals(nextBrushIntervals);
    const startedAt = performance.now();
    const { buffers } = optionsState;
    const selectionResult = computeSelectionForBrushIntervals(
      selectionBrushIntervals,
    );
    if (selectionResult instanceof Promise) {
      openSelectionRequest = requestSequence;
      void selectionResult.then(
        (result) => {
          if (disposed || requestSequence !== selectionRequestSequence) return;
          openSelectionRequest = null;
          brushed = { buffers, rows: getMarkedRows(result) };
          commitSelectionResult(
            result,
            performance.now() - startedAt,
            selectionBrushIntervals,
            reason,
            source,
            options,
          );
          endBrushPreview();
          selectAppendedRows();
        },
        (error: unknown) => {
          if (disposed || requestSequence !== selectionRequestSequence) return;
          openSelectionRequest = null;
          handleSetupError(error, 'Parallel selection failed.');
        },
      );
      return;
    }
    brushed = { buffers, rows: getMarkedRows(selectionResult) };
    commitSelectionResult(
      selectionResult,
      performance.now() - startedAt,
      selectionBrushIntervals,
      reason,
      source,
      options,
    );
  }

  /** Looks for rows of the brushes among those that a stream has added since. */
  function selectAppendedRows(): void {
    const { buffers } = optionsState;
    const intervals = committedBrushIntervals ?? brushIntervals;
    // A renderer can still be looking.
    if (openSelectionRequest === selectionRequestSequence || brushed === null) return;
    if (selected !== brushed.rows || getActiveBrushes(intervals, buffers).length === 0) {
      // The app has selected other rows, and nothing needs the data from before any more.
      brushed = null;
      return;
    }
    const { buffers: previous, rows } = brushed;
    if (previous.recordCount >= buffers.recordCount) return;
    const startedAt = performance.now();
    const result = addBrushedRows(buffers, intervals, previous, rows);
    brushed.buffers = buffers;
    if (result === null) return;
    brushed.rows = getMarkedRows(result);
    if (continues(buffers, previous)) markAppended(brushed.rows, rows);
    commitSelectionResult(
      result, performance.now() - startedAt, cloneBrushIntervals(intervals), 'set', 'command', { scheduleVisualUpdate: false });
    hasAppliedSelectedVisual = true;
    showSelectedRows();
  }

  function commitSelectionResult(
    selectionResult: ParallelBrushSelectionResult,
    computeMs: number,
    selectionBrushIntervals: ParallelBrushIntervals,
    reason: NonNullable<ParallelFastBrushCommandOptions['reason']>,
    source: NonNullable<ParallelFastBrushCommandOptions['source']>,
    options: { scheduleVisualUpdate: boolean },
  ): void {
    const rows = selected = getMarkedRows(selectionResult);
    emitter.emit('selectionchange', addRowMask({
      activeBrushes: selectionResult.activeBrushes,
      brushIntervals: selectionBrushIntervals,
      computeMs,
      filters: createParallelSelectionFilters(
        selectionResult.activeBrushes,
        optionsState.buffers,
      ),
      reason,
      selectedCount: selectionResult.selectedCount,
      source,
      sourceIndexCreationMs: selectionResult.sourceIndexCreationMs ?? null,
      get sourceIndices() { return rows.rows; },
    }, () => rows.mask));
    if (options.scheduleVisualUpdate) {
      scheduleSelectedVisualUpdate();
    }
  }

  function setAxisViewportState(
    nextAxisViewports: ParallelAxisViewports,
    commandOptions: ParallelFastAxisViewportCommandOptions | undefined,
  ): void {
    const phase = commandOptions?.phase ?? 'commit';
    const reason = commandOptions?.reason ?? 'set';
    const source = commandOptions?.source ?? 'command';
    const normalized = normalizeAxisViewports(
      nextAxisViewports,
      optionsState.buffers,
    );
    if (phase === 'preview' && axisViewportPreviewOrigin === null) {
      axisViewportPreviewOrigin = cloneAxisViewports(axisViewports);
    }
    if (phase === 'commit' && reason !== 'undo' && reason !== 'stream') {
      axisViewportHistory.push(
        axisViewportPreviewOrigin ?? cloneAxisViewports(axisViewports),
      );
      if (axisViewportHistory.length > 32) axisViewportHistory.shift();
    }
    if (phase === 'commit') axisViewportPreviewOrigin = null;
    axisViewports = normalized;
    optionsState = { ...optionsState, axisViewports };
    renderer?.updateAxisViewports?.(axisViewports, { phase });
    hoverRenderer?.updateAxisViewports?.(axisViewports);
    scheduleRender();
    const event = { axisViewports, phase, reason, source } as const;
    emitter.emit(
      phase === 'preview' ? 'axisviewportpreview' : 'axisviewportchange',
      event,
    );
  }

  function emitProgrammaticSelectionChange(
    source: NonNullable<ParallelFastBrushCommandOptions['source']>,
    explicit = false,
  ): void {
    const rows = selected;
    // A brush that is still being dragged selects nothing yet.
    const committed = committedBrushIntervals ?? brushIntervals;
    const committedBrushes = getActiveBrushes(committed, optionsState.buffers);
    const event: ParallelFastSelectionChangeEvent = addRowMask({
      activeBrushes: committedBrushes,
      brushIntervals: committed,
      computeMs: 0,
      filters: createParallelSelectionFilters(committedBrushes, optionsState.buffers),
      reason: 'set',
      selectedCount: rows.count,
      source,
      sourceIndexCreationMs: null,
      get sourceIndices() { return rows.rows; },
    }, () => rows.mask);
    if (explicit) explicitSelections.add(event);
    emitter.emit('selectionchange', event);
  }

  function setInspectionState(
    nextInspection: ParallelFastInspectionState | null,
    options: ParallelFastInspectionCommandOptions | undefined,
  ): void {
    inspection = nextInspection;
    optionsState = { ...optionsState, inspection };
    syncHoverVisualToInspection(nextInspection);
    emitter.emit('inspectionchange', {
      inspection,
      lookupSource: options?.lookupSource ?? 'none',
      resolveMs: options?.resolveMs ?? null,
      source: options?.source ?? 'command',
    });
    syncInspectionOverlay(nextInspection === null ? 'clear' : 'set');
  }

  function syncHoverVisualToInspection(
    nextInspection: ParallelFastInspectionState | null,
  ): void {
    const rows = nextInspection === null ? undefined : getInspectedRows(nextInspection);
    applyHoverVisualState({ dimBackground: rows !== undefined && rows.count > 0, sourceIndex: nextInspection?.recordIndex ?? null }, rows);
  }

  function emitLineOpacityAdjustmentRequest(
    adjustment: ParallelFastLineOpacityAdjustment,
    options: ParallelFastLineOpacityAdjustCommandOptions | undefined,
  ): void {
    emitter.emit('lineopacityadjustrequest', {
      adjustment,
      currentScale: optionsState.lineOpacityScale,
      source: options?.source ?? 'command',
    });
  }

  function createRenderers(): void {
    // Streams can still update buffers and selection during a context loss.
    // Rebuild once with the latest state when WebGL2 is available again.
    if (disposed || lostCanvases.has(canvas) || renderer !== null) {
      return;
    }
    emitRenderState('rendering');
    firstReadyReported = false;
    hasAppliedPreselectedVisual = false;
    hasAppliedSelectedVisual = false;

    setupStartedAt = performance.now();
    const generation = ++rendererGeneration;
    const isCurrentGeneration = () =>
      !disposed && generation === rendererGeneration;
    const rendererFactory =
      optionsState.rendererFactory ?? dependencies.rendererFactory;
    if (rendererFactory === undefined || getHoverRendererFactory() === undefined) {
      throw new Error('Parallel engine renderer dependencies are missing.');
    }
    renderer = rendererFactory(
      canvas,
      optionsState.buffers,
      {
        lineOpacityScale: optionsState.lineOpacityScale,
        preserveDrawingBuffer: optionsState.preserveDrawingBuffer,
        theme: optionsState.theme,
      },
      {
        onContextLost(detail) {
          if (!isCurrentGeneration()) return;
          emitMetrics({
            rendererKind: optionsState.rendererKind,
            rendererState: 'rendering',
          });
          emitter.emit('contextlost', detail === undefined ? {} : { detail });
          emitRenderState(
            'rendering',
            'Renderer context lost; waiting for restore.',
          );
        },
        onContextRestored(detail) {
          if (!isCurrentGeneration()) return;
          emitter.emit(
            'contextrestored',
            detail === undefined ? {} : { detail },
          );
          emitMetrics({
            rendererKind: optionsState.rendererKind,
            rendererState: 'ready',
          });
          emitRenderState('ready');
          scheduleRender();
        },
        onError(error) {
          if (!isCurrentGeneration()) return;
          handleSetupError(error, 'Unknown parallel renderer error.');
        },
        onMetrics(metrics) {
          if (!isCurrentGeneration()) return;
          emitMetrics(metrics);
        },
      },
    );
    renderer.updateAxisViewports?.(axisViewports);
    renderer.updateBrushIntervals?.(committedBrushIntervals ?? brushIntervals);
    if (committedBrushIntervals !== null) renderer.previewBrushes?.(brushIntervals);
    createHoverRenderer();
    // Hovering goes on after a lost context.
    canvas.style.opacity = hoverState.dimBackground && !keepsPicture ? '0.25' : '';
    if (hoverState.dimBackground && optionsState.rendererFactory) renderer.setHoverFocusActive(true);

    const rendererSetupMs = performance.now() - setupStartedAt;
    emitMetrics({
      densityBlendMode: renderer.setupMetrics.blendMode,
      densityMode: renderer.setupMetrics.densityMode,
      drawCallCount: 0,
      firstReadySignalMs: null,
      hoverVisualMode: optionsState.hoverVisualMode,
      hoverVisualUploadBytes: 0,
      lineAlpha: renderer.setupMetrics.lineAlpha,
      lineOpacityScale: renderer.setupMetrics.lineOpacityScale,
      lineSetSamplesMs: null,
      rendererKind: optionsState.rendererKind,
      rendererRedrawMs: null,
      rendererSetupMs,
      rendererState: 'rendering',
      rendererUploadMs: renderer.setupMetrics.uploadMs,
      selectedLineAlpha: renderer.setupMetrics.selectedLineAlpha,
      selectedLineSampleCount: 0,
      selectionVisualUpdateMs: null,
      sharedArrayBuffersUsed: false,
      webglSegmentCount: renderer.setupMetrics.segmentCount,
      webglVertexCount: renderer.setupMetrics.vertexCount,
    });
    applyPreselectedVisual();
    applySelectedVisual();
    scheduleRender();
    const createdRenderer = renderer;
    const interactiveRenderer = createdRenderer.interactive ?? createdRenderer.ready;
    void interactiveRenderer?.then(
      () => {
        if (!disposed && renderer === createdRenderer) {
          if (keepsPicture) {
            keepsPicture = false;
            canvas.style.opacity = hoverState.dimBackground ? '0.25' : '';
            showHoverRows();
          }
          scheduleRender();
        }
      },
      (error: unknown) => {
        if (!disposed && renderer === createdRenderer) {
          handleSetupError(
            error,
            'Unknown asynchronous parallel renderer setup error.',
          );
        }
      },
    );
    if (
      createdRenderer.ready !== undefined &&
      createdRenderer.ready !== interactiveRenderer
    ) {
      void createdRenderer.ready.then(
        () => {
          if (!disposed && renderer === createdRenderer) scheduleRender();
        },
        (error: unknown) => {
          if (!disposed && renderer === createdRenderer) {
            handleSetupError(
              error,
              'Unknown asynchronous parallel renderer completion error.',
            );
          }
        },
      );
    }
    const committed = committedBrushIntervals ?? brushIntervals;
    if (optionsState.deferSelectionUntilRenderer && getActiveBrushes(committed, optionsState.buffers).length > 0) {
      computeAndCommitSelection(committed, 'set', 'command', {
        scheduleVisualUpdate: true,
      });
    }
  }

  function getHoverRendererFactory() {
    return optionsState.hoverRendererFactory ?? dependencies.hoverRendererFactory;
  }

  function createHoverRenderer(): void {
    if (lostCanvases.has(hoverCanvas)) return;
    hoverRenderer = getHoverRendererFactory()?.(hoverCanvas, optionsState.buffers, {
      preserveDrawingBuffer: optionsState.preserveDrawingBuffer,
      theme: optionsState.theme,
    }) ?? null;
    hoverRenderer?.updateAxisViewports?.(axisViewports);
    if (!keepsPicture) showHoverRows();
  }

  function showHoverRows(): void {
    if (hoverRenderer !== null && (hoverState.sourceIndex !== null || hoverRows !== undefined)) setHoverRows(hoverRenderer);
  }

  function setHoverRows(target: ParallelFastHoverRendererLike) {
    const { buffers } = optionsState;
    if (hoverRows !== undefined && target.setHoverRows !== undefined) return target.setHoverRows(buffers, hoverRows);
    return hoverRows !== undefined && target.setHoverSourceIndices !== undefined
      ? target.setHoverSourceIndices(buffers, hoverRows.rows)
      : target.setHoverSourceIndex(buffers, hoverState.sourceIndex);
  }

  function destroyRenderers(isReplaced = false): void {
    rendererGeneration += 1;
    if (isReplaced && renderer?.retire) renderer.retire();
    else renderer?.dispose();
    hoverRenderer?.dispose();
    renderer = null;
    hoverRenderer = null;
  }

  function recreateRenderers(): void {
    cancelScheduledRender();
    const previous = renderer;
    destroyRenderers(true);
    keepsPicture = previous?.retire !== undefined;
    try {
      createRenderers();
    } catch (error) {
      handleSetupError(error, 'Unknown parallel-fast renderer setup error.');
    }
    if (renderer === null) previous?.dispose();
  }

  function drawNow(): {
    base: ParallelWebgl2RendererDrawMetrics | null;
    hover: ParallelWebgl2HoverDrawMetrics | null;
  } {
    if (disposed || renderer === null) {
      return { base: null, hover: null };
    }
    syncCanvasSize();
    const base = renderer.draw();
    const hover = hoverRenderer?.draw() ?? null;
    if (base !== null) {
      emitMetrics({
        drawCallCount: base.drawCallCount,
        hoverVisualRedrawMs: hover?.redrawMs ?? null,
        rendererKind: optionsState.rendererKind,
        rendererRedrawMs: base.redrawMs,
        rendererState: firstReadyReported ? 'ready' : 'rendering',
      });
      if (!firstReadyReported) {
        firstReadyReported = true;
        emitMetrics({
          firstReadySignalMs: performance.now() - setupStartedAt,
          rendererKind: optionsState.rendererKind,
          rendererState: 'ready',
        });
        emitRenderState('ready');
      }
    }
    return { base, hover };
  }

  function scheduleRender(): void {
    if (disposed || animationFrame !== 0) {
      return;
    }
    const raf = globalThis.requestAnimationFrame ?? ((callback: FrameRequestCallback) => {
      return globalThis.setTimeout(() => callback(performance.now()), 0);
    });
    animationFrame = raf(() => {
      animationFrame = 0;
      drawNow();
    });
  }

  function cancelScheduledRender(): void {
    if (animationFrame === 0) {
      return;
    }
    const cancel = globalThis.cancelAnimationFrame ?? globalThis.clearTimeout;
    cancel(animationFrame);
    animationFrame = 0;
  }

  function scheduleSelectedVisualUpdate(): void {
    cancelScheduledSelectedVisualUpdate();
    if (disposed) {
      return;
    }
    if (optionsState.selectedVisualUpdateDelayMs <= 0) {
      applySelectedVisual();
      return;
    }
    const requestFrame =
      globalThis.requestAnimationFrame ??
      ((callback: FrameRequestCallback) =>
        globalThis.setTimeout(() => callback(performance.now()), 0));
    selectedVisualAnimationFrame = requestFrame(() => {
      selectedVisualAnimationFrame = 0;
      selectedVisualTimeout = globalThis.setTimeout(() => {
        selectedVisualTimeout = null;
        applySelectedVisual();
      }, optionsState.selectedVisualUpdateDelayMs);
    });
  }

  function cancelScheduledSelectedVisualUpdate(): void {
    if (selectedVisualAnimationFrame !== 0) {
      const cancel = globalThis.cancelAnimationFrame ?? globalThis.clearTimeout;
      cancel(selectedVisualAnimationFrame);
      selectedVisualAnimationFrame = 0;
    }
    if (selectedVisualTimeout !== null) {
      globalThis.clearTimeout(selectedVisualTimeout);
      selectedVisualTimeout = null;
    }
  }

  function getLayout(): ParallelFastLayout {
    const rect = hostElement.getBoundingClientRect();
    const { axisOrder } = optionsState.buffers;
    const count = axisOrder.length;
    return {
      axisOrder,
      axisPositions: axisOrder.map((_, index) => (count <= 1 ? 0.5 : index / (count - 1))),
      height: Math.max(0, rect.height),
      width: Math.max(0, rect.width),
    };
  }

  function emitLayoutChange(reason: 'data' | 'resize'): void {
    if (!disposed) emitter.emit('layoutchange', { layout: getLayout(), reason });
  }

  function syncCanvasSize(): void {
    const rect = hostElement.getBoundingClientRect();
    const dpr = globalThis.devicePixelRatio || 1;
    const width = Math.max(1, Math.floor(Math.max(0, rect.width) * dpr));
    const height = Math.max(1, Math.floor(Math.max(0, rect.height) * dpr));
    // A new size clears the canvas, so that a picture that has to stay needs another moment for it.
    if (renderer?.retire === undefined) {
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
    }
    if (hoverCanvas.width !== width) {
      hoverCanvas.width = width;
    }
    if (hoverCanvas.height !== height) {
      hoverCanvas.height = height;
    }
  }

  function selectRows(rows: MarkedRows, source: ParallelFastBrushCommandOptions['source'] = 'command'): void {
    if (disposed) return;
    cancelScheduledSelectedVisualUpdate();
    selected = rows;
    setSelectedRows(source, true);
  }

  /** Rows of an app replace those of a brush that a renderer is still looking for. */
  function setSelectedRows(source: NonNullable<ParallelFastBrushCommandOptions['source']>, explicit = false): void {
    const isSelecting = openSelectionRequest === selectionRequestSequence;
    selectionRequestSequence += 1;
    emitProgrammaticSelectionChange(source, explicit);
    if (isSelecting) applySelectedVisual();
    else scheduleSelectedVisualUpdate();
  }

  function showSelectedRows(): ParallelWebgl2SelectedUpdateMetrics | undefined {
    const metrics = renderer?.updateSelectedRows?.(selected) ?? renderer?.updateSelectedSourceIndices(optionsState.buffers, selected.rows);
    endBrushPreview();
    return metrics;
  }

  function applySelectedVisual(): void {
    // The rows of a brush come with its picture.
    if (renderer === null || openSelectionRequest === selectionRequestSequence) {
      return;
    }
    if (selected.count === 0 && !hasAppliedSelectedVisual) return;
    hasAppliedSelectedVisual = true;
    const selectedMetrics = showSelectedRows()!;
    const drawMetrics = renderer.draw();
    emitMetrics({
      drawCallCount: drawMetrics?.drawCallCount,
      rendererKind: optionsState.rendererKind,
      rendererRedrawMs: drawMetrics?.redrawMs,
      rendererState: 'ready',
      selectedLineAlpha: selectedMetrics.selectedLineAlpha,
      selectedLineSampleCount: selectedMetrics.selectedVertexCount,
      selectedVisualBufferCreationMs: selectedMetrics.bufferCreationMs,
      selectedVisualGpuUploadMs: selectedMetrics.gpuUploadMs,
      selectedVisualMaskBuildMs: selectedMetrics.maskBuildMs,
      selectedVisualMaskGpuUploadMs: selectedMetrics.maskGpuUploadMs,
      selectedVisualRedrawMs: drawMetrics?.redrawMs ?? null,
      selectionVisualUpdateMs:
        selectedMetrics.updateMs + (drawMetrics?.redrawMs ?? 0),
    });
  }

  function applyPreselectedVisual(): void {
    if (renderer === null) {
      return;
    }
    if (
      !optionsState.preselectedOverlayEnabled &&
      !hasAppliedPreselectedVisual
    ) {
      return;
    }
    hasAppliedPreselectedVisual = true;
    renderer.updatePreselectedSourceIndices(
      optionsState.buffers,
      optionsState.preselectedOverlayEnabled
        ? optionsState.preselectedSourceIndices
        : new Uint32Array(0),
    );
    const drawMetrics = renderer.draw();
    emitMetrics({
      drawCallCount: drawMetrics?.drawCallCount,
      rendererKind: optionsState.rendererKind,
      rendererRedrawMs: drawMetrics?.redrawMs,
      rendererState: 'ready',
    });
  }

  function applyHoverVisualState(
    { dimBackground, sourceIndex }: ParallelFastHoverVisualState, rows: MarkedRows | undefined,
  ): ParallelWebgl2HoverUpdateMetrics | null {
    if (disposed) {
      return null;
    }
    const resolvedState: ParallelFastHoverVisualState = {
      dimBackground: dimBackground && rows !== undefined, sourceIndex, get sourceIndices() { return rows && listRows(rows); },
    };
    const previousState = hoverState;
    const sourceChanged = previousState.sourceIndex !== sourceIndex || hoverRows !== rows;
    if (renderer === null || keepsPicture) {
      // The next renderer or its first picture starts with it.
      hoverState = resolvedState;
      hoverRows = rows;
      return null;
    }

    const dimChanged = previousState.dimBackground !== resolvedState.dimBackground;
    if (!sourceChanged && !dimChanged) {
      const updateStartedAt = performance.now();
      return {
        baseRedrawMs: null,
        changed: false,
        gpuUploadMs: 0,
        hoverRecordIndex: previousState.sourceIndex,
        hoverSegmentCount: 0,
        hoverVertexCount: 0,
        skipped: true,
        updateMs: performance.now() - updateStartedAt,
        uploadBytes: 0,
      };
    }

    hoverState = resolvedState;
    hoverRows = rows;
    // Both built-in renderers can dim the base canvas without redrawing any rows.
    canvas.style.opacity = resolvedState.dimBackground ? '0.25' : '';
    // Without its canvas, the lines follow when the graphics card gives it back.
    const hoverMetrics = sourceChanged && hoverRenderer !== null
      ? setHoverRows(hoverRenderer)
      : {
          baseRedrawMs: null,
          changed: false,
          gpuUploadMs: 0,
          hoverRecordIndex: resolvedState.sourceIndex,
          hoverSegmentCount: 0,
          hoverVertexCount: 0,
          skipped: false,
          updateMs: 0,
          uploadBytes: 0,
        };
    let baseDrawMetrics: ParallelWebgl2RendererDrawMetrics | null = null;
    let baseRedrawMs: number | null = null;
    if (dimChanged && optionsState.rendererFactory &&
        renderer.setHoverFocusActive(resolvedState.dimBackground)) {
      baseDrawMetrics = renderer.draw();
      baseRedrawMs = baseDrawMetrics?.redrawMs ?? null;
      emitMetrics({
        drawCallCount: baseDrawMetrics?.drawCallCount,
        hoverVisualBaseRedrawMs: baseRedrawMs,
        rendererKind: optionsState.rendererKind,
        rendererRedrawMs: baseDrawMetrics?.redrawMs,
        rendererState: 'ready',
      });
    }
    const hoverDrawMetrics = hoverMetrics.changed ? hoverRenderer?.draw() ?? null : null;
    const result = {
      ...hoverMetrics,
      baseRedrawMs,
      changed: hoverMetrics.changed || dimChanged,
      skipped: !hoverMetrics.changed && !dimChanged,
      updateMs: hoverMetrics.updateMs + (baseRedrawMs ?? 0),
    };
    emitMetrics({
      hoverVisualBaseRedrawMs: result.baseRedrawMs,
      hoverVisualGpuUploadMs: result.gpuUploadMs,
      hoverVisualMode: optionsState.hoverVisualMode,
      hoverVisualRedrawMs: hoverDrawMetrics?.redrawMs ?? null,
      hoverVisualSkipped: result.skipped,
      hoverVisualUpdateMs:
        result.updateMs + (hoverDrawMetrics?.redrawMs ?? 0),
      hoverVisualUploadBytes: result.uploadBytes,
      rendererKind: optionsState.rendererKind,
      rendererState: 'ready',
    });
    emitter.emit('hovervisualchange', {
      drawMetrics: baseDrawMetrics,
      hoverDrawMetrics,
      hoverMetrics: result,
      state: hoverState,
    });
    return result;
  }

  function handleSetupError(error: unknown, fallback: string): void {
    const message = error instanceof Error ? error.message : fallback;
    emitMetrics({
      firstReadySignalMs: null,
      rendererKind: optionsState.rendererKind,
      rendererSetupMs: null,
      rendererState: 'error',
    });
    emitRenderState('error', message);
  }

  function getRenderSnapshot(): ParallelFastRenderSnapshot {
    const rect = hostElement.getBoundingClientRect();
    const snapshot: ParallelFastRenderSnapshot = {
      canvas: {
        cssHeight: rect.height,
        cssWidth: rect.width,
        devicePixelRatio: globalThis.devicePixelRatio || 1,
        height: canvas.height,
        width: canvas.width,
      },
      hoverCanvas: {
        height: hoverCanvas.height,
        width: hoverCanvas.width,
      },
      renderState,
    };
    if (renderStateMessage !== undefined) {
      snapshot.renderStateMessage = renderStateMessage;
    }
    return snapshot;
  }

  function getStateSnapshot(): ParallelFastStateSnapshot {
    const rows = selected;
    const expanded = optionsState.buffers.webglSegmentBuffers;
    const webgl = optionsState.rendererKind === 'webgl2-segments' ? renderer?.setupMetrics : undefined;
    const segmentCount = webgl?.segmentCount ?? expanded?.segmentCount ?? 0;
    return {
      bufferStats: {
        axisCount: optionsState.buffers.axisCount,
        recordCount: optionsState.buffers.recordCount,
        webglSegmentCount: segmentCount,
        webglVertexCount: webgl?.vertexCount ?? segmentCount * (expanded?.verticesPerSegment ?? 0),
      },
      buffers: optionsState.buffers,
      brush: {
        activeBrushes,
        brushIntervals,
      },
      axisViewports,
      hover: hoverState,
      inspection,
      lineOpacityScale: optionsState.lineOpacityScale,
      preselectedOverlayEnabled: optionsState.preselectedOverlayEnabled,
      preselectedSourceIndices: optionsState.preselectedSourceIndices,
      render: getRenderSnapshot(),
      selection: {
        selectedCount: rows.count,
        get sourceIndices() { return rows.rows; },
      },
      get selectedSourceIndices() { return rows.rows; },
    };
  }

  if (
    !optionsState.skipWebglContextLifecycle &&
    dependencies.attachContextLifecycle !== undefined
  ) {
    disposables.add(
      dependencies.attachContextLifecycle(canvas, {
        onLost(event) {
          if (disposed) return;
          lostCanvases.add(canvas);
          emitMetrics({ rendererKind: optionsState.rendererKind, rendererState: 'rendering' });
          emitter.emit('contextlost', { originalEvent: event });
          emitRenderState('rendering', 'WebGL2 context lost; waiting for restore.');
          destroyRenderers();
        },
        onRestored(event) {
          if (disposed) return;
          lostCanvases.delete(canvas);
          emitter.emit('contextrestored', { originalEvent: event });
          recreateRenderers();
        },
      }),
    );
    disposables.add(
      createWebGlContextLifecycle(hoverCanvas, {
        onLost() {
          lostCanvases.add(hoverCanvas);
          hoverRenderer?.dispose();
          hoverRenderer = null;
        },
        onRestored() {
          lostCanvases.delete(hoverCanvas);
          if (disposed || renderer === null) return;
          try {
            createHoverRenderer();
            scheduleRender();
          } catch (error) {
            handleSetupError(error, 'Unknown parallel-fast hover renderer setup error.');
          }
        },
      }),
    );
  }

  disposables.add(
    createResizeLifecycle(hostElement, () => {
      if (disposed) {
        return;
      }
      // A canvas that changes its size is empty, so the last picture stays until the next one is drawn.
      if (renderer === null) syncCanvasSize();
      scheduleRender();
      emitLayoutChange('resize');
    }),
  );

  const commands: ParallelFastPlotCommands = {
    getCanvas() {
      return canvas;
    },
    getHoverCanvas() {
      return hoverCanvas;
    },
    getHostElement() {
      return hostElement;
    },
    getLayout,
    getOverlays() {
      return overlays;
    },
    getRenderSnapshot,
    getStateSnapshot,
    cancelBrushPreview,
    clearBrushes(options) {
      setBrushState({}, 'commit', {
        reason: options?.reason ?? 'clear',
        source: options?.source,
      });
    },
    resetAxisViewports(options) {
      setAxisViewportState({}, {
        ...options,
        phase: 'commit',
        reason: 'reset',
      });
    },
    undoAxisViewport(options) {
      const previous = axisViewportHistory.pop();
      if (previous === undefined) return;
      setAxisViewportState(previous, {
        ...options,
        phase: 'commit',
        reason: 'undo',
      });
    },
    clearInspection(options) {
      setInspectionState(null, options);
    },
    clearOverlays(kind?: ParallelFastOverlayKind) {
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
      emitOverlayChange('clear');
    },
    commitBrushIntervals(nextBrushIntervals, options) {
      setBrushState(nextBrushIntervals, 'commit', options);
    },
    drawHover() {
      if (disposed || hoverRenderer === null) {
        return null;
      }
      const hover = hoverRenderer.draw();
      emitMetrics({
        hoverVisualMode: optionsState.hoverVisualMode,
        hoverVisualRedrawMs: hover?.redrawMs ?? null,
        rendererKind: optionsState.rendererKind,
        rendererState: renderState,
      });
      return hover;
    },
    emitBrushEvent(event) {
      if (disposed) {
        return;
      }
      if (event.phase === 'cancel') {
        emitter.emit('brushcancel', event);
        return;
      }
      if (event.phase === 'preview') {
        emitter.emit('brushpreview', event);
        return;
      }
      emitter.emit('brushcommit', event as ParallelFastBrushEvent & { phase: 'commit' });
      if (event.defaultAction !== 'none') {
        emitter.emit('brushchange', event);
      }
    },
    emitGesture(event) {
      if (!disposed) emitter.emit('gesture', event);
    },
    previewBrushIntervals(nextBrushIntervals, options) {
      setBrushState(nextBrushIntervals, 'preview', options);
    },
    render() {
      drawNow();
    },
    requestLineOpacityAdjustment(adjustment, options) {
      emitLineOpacityAdjustmentRequest(adjustment, options);
    },
    removeBrushInterval(axis, axisRangeIndex, options) {
      setBrushState(
        removeAxisBrushInterval(brushIntervals, axis, axisRangeIndex),
        'commit',
        {
          reason: options?.reason ?? 'remove',
          source: options?.source,
        },
      );
    },
    resolveInspectionAtPoint(query) {
      // Preserve the supplied hover index and the synchronous tie-break of
      // existing WebGL2 plots. It cannot answer queries in zoomed coordinates.
      const legacyInspection = dependencies.useLegacyInspection;
      const legacy = typeof legacyInspection === 'function' ? legacyInspection() : legacyInspection;
      if (legacy && optionsState.buffers.webglSegmentBuffers &&
          Object.values(axisViewports).every((viewport) => viewport == null)) return null;
      return renderer?.resolveInspection?.(query) ?? null;
    },
    resize() {
      if (disposed) {
        return;
      }
      syncCanvasSize();
      drawNow();
      emitLayoutChange('resize');
    },
    setHoverSourceIndex(sourceIndex) {
      return applyHoverVisualState({
        dimBackground: false,
        sourceIndex: normalizeSourceIndex(sourceIndex, optionsState.buffers.recordCount),
      }, undefined);
    },
    setHoverState(state) {
      return applyHoverVisualState({
        dimBackground: state.dimBackground,
        sourceIndex: normalizeSourceIndex(state.sourceIndex, optionsState.buffers.recordCount),
      }, state.sourceIndices && getListedRows(state.sourceIndices));
    },
    setInspection(nextInspection, options) {
      setInspectionState(nextInspection, options);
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
      emitOverlayChange(reason);
    },
    setPreselectedSourceIndices(sourceIndices) {
      if (disposed) {
        return;
      }
      optionsState = {
        ...optionsState,
        preselectedOverlayEnabled: true,
        preselectedSourceIndices: sourceIndices,
      };
      applyPreselectedVisual();
    },
    setAxisViewports(nextAxisViewports, commandOptions) {
      setAxisViewportState(nextAxisViewports, commandOptions);
    },
    setSelectedSourceIndices(sourceIndices, options) {
      selectRows(MarkedRows.list(sourceIndices), options?.source);
    },
    updateLineOpacityScale(lineOpacityScale) {
      if (disposed || renderer === null) {
        return null;
      }
      optionsState = {
        ...optionsState,
        lineOpacityScale: resolveLineOpacityScale({ lineOpacityScale }),
      };
      renderer.updateLineOpacityScale(optionsState.lineOpacityScale);
      const drawMetrics = renderer.draw();
      emitMetrics({
        drawCallCount: drawMetrics?.drawCallCount,
        lineOpacityScale: optionsState.lineOpacityScale,
        rendererKind: optionsState.rendererKind,
        rendererRedrawMs: drawMetrics?.redrawMs,
        rendererState: 'ready',
      });
      return drawMetrics;
    },
    updateTheme(theme) {
      if (disposed || renderer === null) {
        return { base: null, hover: null };
      }
      optionsState = { ...optionsState, theme };
      renderer.updateTheme(theme);
      hoverRenderer?.updateTheme(theme);
      const drawMetrics = renderer.draw();
      const hoverDrawMetrics = hoverRenderer?.draw() ?? null;
      emitMetrics({
        drawCallCount: drawMetrics?.drawCallCount,
        hoverVisualRedrawMs: hoverDrawMetrics?.redrawMs ?? null,
        rendererKind: optionsState.rendererKind,
        rendererRedrawMs: drawMetrics?.redrawMs,
        rendererState: 'ready',
      });
      return { base: drawMetrics, hover: hoverDrawMetrics };
    },
  };

  const instance: ParallelFastPlotInstance = {
    commands,
    dispose() {
      if (disposed) {
        return;
      }
      emitter.emit('dispose', { reason: 'dispose' });
      disposed = true;
      disposables.dispose();
      emitter.clear();
    },
    hostElement,
    on(event, handler) {
      return emitter.on(event, handler);
    },
    update(
      partialOptions: Partial<ParallelFastPlotOptions>,
      nextSelected = readSelectedRows(partialOptions, (partialOptions.buffers ?? optionsState.buffers).recordCount),
    ) {
      if (disposed) {
        return;
      }
      selected = nextSelected ?? selected;
      const previousBuffers = optionsState.buffers;
      const previousPreserveDrawingBuffer = optionsState.preserveDrawingBuffer;
      // Preselected rows that came with the buffers go with them.
      const isPreselectedByBuffers = optionsState.preselectedSourceIndices === previousBuffers.preselectedSourceIndices;
      const { buffers: { preselectedSourceIndices } = previousBuffers } = partialOptions;
      optionsState = normalizeOptions(extendWithRows(
        isPreselectedByBuffers ? extendWithRows(optionsState, { preselectedSourceIndices }) : optionsState, partialOptions,
      ));
      if (
        optionsState.buffers !== previousBuffers ||
        optionsState.preserveDrawingBuffer !== previousPreserveDrawingBuffer
      ) {
        if (previousBuffers.activeMask !== undefined && optionsState.buffers.activeMask !== undefined &&
          previousBuffers.recordCount === optionsState.buffers.recordCount &&
          // Client views only ever move their axes.
          (previousBuffers.axisOrder === optionsState.buffers.axisOrder || [previousBuffers, optionsState.buffers].every((buffers) => boundParallelBuffers.has(buffers))) &&
          optionsState.preserveDrawingBuffer === previousPreserveDrawingBuffer && renderer?.updateClientViewBuffers !== undefined) {
          cancelScheduledSelectedVisualUpdate();
          selectionRequestSequence += 1;
          brushIntervals = cloneBrushIntervals(optionsState.brushIntervals);
          activeBrushes = getActiveBrushes(brushIntervals, optionsState.buffers);
          axisViewports = cloneAxisViewports(optionsState.axisViewports);
          axisViewportPreviewOrigin = null;
          const requestedBuffers = optionsState.buffers;
          // Labels of moved axes do not wait for the picture.
          const hasMoved = previousBuffers.axisOrder !== requestedBuffers.axisOrder;
          const activeRenderer = renderer;
          if (inspection || hoverState.sourceIndex !== null || hoverRows !== undefined) {
            setInspectionState(null, { source: 'command' });
          }
          hoverRenderer?.updateAxisViewports?.(axisViewports);
          emitRenderState('rendering');
          // The rows of a brush change with the visible ones, so that one picture shows both.
          const committedNow = committedBrushIntervals ?? brushIntervals;
          const nextRows = getActiveBrushes(committedNow, requestedBuffers).length === 0
            ? selected : activeRenderer.findBrushedRows?.(requestedBuffers, committedNow) ?? getMarkedRows(selectByBrushes(requestedBuffers, committedNow));
          // New rows wait for the ones of this filter.
          brushed = null;
          void activeRenderer.updateClientViewBuffers!(requestedBuffers, nextRows).then(() => {
            if (disposed || !continues(optionsState.buffers, requestedBuffers) || renderer !== activeRenderer) return;
            activeRenderer.updateTheme(optionsState.theme);
            hoverRenderer?.updateTheme(optionsState.theme);
            activeRenderer.updateLineOpacityScale(optionsState.lineOpacityScale);
            activeRenderer.updateAxisViewports?.(axisViewports);
            // New rows must not commit a brush that is still being dragged.
            const committed = committedBrushIntervals ?? brushIntervals;
            const committedBrushes = getActiveBrushes(committed, optionsState.buffers);
            activeRenderer.updateBrushIntervals?.(committed);
            applyPreselectedVisual();
            if (committedBrushes.length === 0) {
              applySelectedVisual();
              emitProgrammaticSelectionChange('command');
            } else {
              computeAndCommitSelection(committed, 'set', 'command', {
                scheduleVisualUpdate: activeRenderer.selectByBrushes === undefined,
              });
            }
            syncBrushOverlay();
            emitRenderState('ready');
            scheduleRender();
            if (!hasMoved) emitLayoutChange('data');
          }, (error: unknown) => {
            if (!disposed && renderer === activeRenderer && optionsState.buffers === requestedBuffers) handleSetupError(error, 'Client-view buffer update failed.');
          });
          if (hasMoved) {
            syncBrushOverlay();
            emitLayoutChange('data');
          }
          return;
        }
        cancelScheduledSelectedVisualUpdate();
        // The hovered row can be another one now.
        hoverState = { dimBackground: false, sourceIndex: null };
        hoverRows = undefined;
        // A brush that is still being dragged stays a preview.
        const preview = partialOptions.brushIntervals === undefined && committedBrushIntervals !== null
          ? brushIntervals
          : null;
        if (preview !== null) optionsState = { ...optionsState, brushIntervals: committedBrushIntervals! };
        committedBrushIntervals = null;
        brushIntervals = cloneBrushIntervals(optionsState.brushIntervals);
        activeBrushes = getActiveBrushes(brushIntervals, optionsState.buffers);
        inspection = optionsState.inspection;
        axisViewports = cloneAxisViewports(optionsState.axisViewports);
        axisViewportPreviewOrigin = null;
        axisViewportHistory.length = 0;
        if (partialOptions.brushIntervals !== undefined) {
          const event = createParallelBrushEvent({
            activeBrushes,
            brushIntervals,
            phase: 'commit',
            reason: 'set',
            source: 'command',
          });
          emitter.emit('brushcommit', event as ParallelFastBrushEvent & { phase: 'commit' });
          emitter.emit('brushchange', event);
        }
        if (activeBrushes.length === 0 && nextSelected !== undefined && (optionsState.deferSelectionUntilRenderer ||
          (previousBuffers.activeMask !== undefined && optionsState.buffers.activeMask !== undefined))) {
          // These rows come with their selection. Other rows of a client view keep it, as `updateClientViewBuffers` does.
          selectionRequestSequence += 1;
          brushed = null;
          recreateRenderers();
          emitProgrammaticSelectionChange('command');
        } else if (optionsState.deferSelectionUntilRenderer) {
          selectionRequestSequence += 1;
          // The selected rows of the buffers before are other ones in these.
          selected = MarkedRows.list(new Uint32Array(0));
          recreateRenderers();
          if (activeBrushes.length === 0) {
            computeAndCommitSelection(brushIntervals, 'set', 'command', {
              scheduleVisualUpdate: false,
            });
          }
        } else {
          computeAndCommitSelection(brushIntervals, 'set', 'command', {
            scheduleVisualUpdate: false,
          });
          recreateRenderers();
        }
        if (preview !== null) {
          committedBrushIntervals = brushIntervals;
          brushIntervals = preview;
          optionsState = { ...optionsState, brushIntervals };
          activeBrushes = getActiveBrushes(brushIntervals, optionsState.buffers);
          renderer?.previewBrushes?.(brushIntervals);
        }
        syncBrushOverlay();
        syncInspectionOverlay();
        emitLayoutChange('data');
        return;
      }
      if (partialOptions.brushIntervals !== undefined) {
        setBrushState(optionsState.brushIntervals, 'commit', {
          reason: 'set',
          source: 'command',
        });
      }
      if (partialOptions.axisViewports !== undefined) {
        setAxisViewportState(optionsState.axisViewports, {
          phase: 'commit',
          reason: 'set',
          source: 'command',
        });
      }
      if (partialOptions.inspection !== undefined) {
        inspection = optionsState.inspection;
        syncHoverVisualToInspection(inspection);
        syncInspectionOverlay(inspection === null ? 'clear' : 'set');
      }
      if (partialOptions.theme !== undefined) {
        commands.updateTheme(optionsState.theme);
      }
      if (partialOptions.lineOpacityScale !== undefined) {
        commands.updateLineOpacityScale(optionsState.lineOpacityScale);
      }
      if (
        partialOptions.preselectedSourceIndices !== undefined ||
        partialOptions.preselectedOverlayEnabled !== undefined
      ) {
        applyPreselectedVisual();
      }
      if (nextSelected !== undefined) {
        cancelScheduledSelectedVisualUpdate();
        if (partialOptions.brushIntervals === undefined) {
          setSelectedRows('command');
        } else {
          emitProgrammaticSelectionChange('command');
          scheduleSelectedVisualUpdate();
        }
      }
    },
    use(binding: ParallelFastBinding): Disposable {
      if (disposed) {
        return toDisposable(() => {});
      }
      const cleanup =
        typeof binding === 'function' ? binding(instance) : binding.attach(instance);
      const disposable = toDisposableLike(cleanup);
      bindingDisposables.add(disposable);
      return disposable;
    },
  };

  internals.set(instance, {
    getSelectedRows: () => selected, selectRows, update: instance.update.bind(instance),
  });
  streamTargets.set(instance, {
    append(buffers, packedPages) {
      if (disposed) return true;
      const { buffers: { preselectedSourceIndices: known }, preselectedSourceIndices } = optionsState;
      const hasNewPreselected = preselectedSourceIndices === known && known.length !== buffers.preselectedSourceIndices.length;
      optionsState = {
        ...optionsState, buffers, ...(hasNewPreselected && { preselectedSourceIndices: buffers.preselectedSourceIndices }),
      };
      // Without a renderer, the next one starts with all rows.
      if (renderer !== null) {
        if (renderer.appendRows === undefined) recreateRenderers();
        else if (!renderer.appendRows(buffers, packedPages)) scheduleRender();
        if (hasNewPreselected) applyPreselectedVisual();
      }
      selectAppendedRows();
      emitLayoutChange('data');
      return renderer?.appendRows !== undefined;
    },
    async settle() {
      await renderer?.settle?.();
      if (renderState === 'error') throw new Error(renderStateMessage ?? 'Parallel stream render failed.');
    },
  });
  syncBrushOverlay('replace');
  syncInspectionOverlay('replace');

  try {
    createRenderers();
  } catch (error) {
    handleSetupError(error, 'Unknown parallel-fast renderer setup error.');
  }

  return instance;
}

function readSelectedRows(options: Partial<ParallelFastPlotOptions>, rowCount: number): MarkedRows | undefined {
  const rows = getRows(options, 'selectedSourceIndices');
  return rows && MarkedRows.given(rows, rowCount);
}

function normalizeOptions(given: ParallelFastPlotOptions): RequiredOptions {
  // The engine has these rows, and a copy would list them.
  const options = extendWithRows({}, given);
  delete options.selectedSourceIndices;
  return {
    ...options,
    baseCanvasClassName: options.baseCanvasClassName ?? DEFAULT_BASE_CANVAS_CLASS,
    baseCanvasLabel: options.baseCanvasLabel ?? DEFAULT_BASE_CANVAS_LABEL,
    baseCanvasRenderer: options.baseCanvasRenderer ?? 'webgl2-segments',
    axisViewports: options.axisViewports ?? {},
    brushIntervals: options.brushIntervals ?? {},
    forceWebglUnavailable: options.forceWebglUnavailable ?? false,
    hostClassName: options.hostClassName ?? DEFAULT_HOST_CLASS,
    hoverCanvasClassName: options.hoverCanvasClassName ?? DEFAULT_HOVER_CANVAS_CLASS,
    hoverVisualMode:
      options.hoverVisualMode ?? 'webgl2-hover-overlay-canvas',
    lineOpacityScale: resolveLineOpacityScale(options),
    inspection: options.inspection ?? null,
    preserveDrawingBuffer: options.preserveDrawingBuffer ?? false,
    preselectedOverlayEnabled: options.preselectedOverlayEnabled ?? false,
    preselectedSourceIndices:
      options.preselectedSourceIndices ?? options.buffers.preselectedSourceIndices,
    selectedVisualUpdateDelayMs: Math.max(0, normalizeFinite(options.selectedVisualUpdateDelayMs, 0)),
    deferSelectionUntilRenderer: options.deferSelectionUntilRenderer ?? false,
    rendererKind: options.rendererKind ?? 'webgl2-segments',
    skipWebglContextLifecycle: options.skipWebglContextLifecycle ?? false,
  };
}

function cloneBrushIntervals(
  brushIntervals: ParallelBrushIntervals,
): ParallelBrushIntervals {
  const next: ParallelBrushIntervals = {};
  for (const [axis, interval] of Object.entries(brushIntervals)) {
    if (interval === null || interval === undefined) {
      continue;
    }
    if (Array.isArray(interval)) {
      next[axis] = interval.map((range) => ({ max: range.max, min: range.min }));
    } else {
      const range = interval as { max: number; min: number };
      next[axis] = { max: range.max, min: range.min };
    }
  }
  return next;
}

function cloneAxisViewports(
  viewports: ParallelAxisViewports,
): ParallelAxisViewports {
  return Object.fromEntries(
    Object.entries(viewports)
      .filter((entry): entry is [string, { max: number; min: number }] =>
        entry[1] !== null && entry[1] !== undefined)
      .map(([axis, range]) => [axis, { max: range.max, min: range.min }]),
  );
}

function normalizeAxisViewports(
  viewports: ParallelAxisViewports,
  buffers: RequiredOptions['buffers'],
): ParallelAxisViewports {
  const result: ParallelAxisViewports = {};
  for (const axis of buffers.axisOrder) {
    const range = viewports[axis];
    const domain = buffers.domainsByAxis[axis];
    if (range === null || range === undefined || domain === undefined) continue;
    const min = Math.max(domain.min, Math.min(range.min, range.max));
    const max = Math.min(domain.max, Math.max(range.min, range.max));
    if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) continue;
    if (min === domain.min && max === domain.max) continue;
    result[axis] = { max, min };
  }
  return result;
}

function getActiveBrushes(
  brushIntervals: ParallelBrushIntervals,
  buffers: Pick<RequiredOptions['buffers'], 'axisOrder'>,
): readonly ParallelActiveBrushInterval[] {
  return normalizeParallelBrushIntervals(brushIntervals, buffers.axisOrder);
}

function removeAxisBrushInterval(
  currentBrushIntervals: ParallelBrushIntervals,
  parameter: ParallelParameter,
  axisRangeIndex: number,
): ParallelBrushIntervals {
  const currentRanges = getBrushRangesForAxis(currentBrushIntervals, parameter);
  if (axisRangeIndex < 0 || axisRangeIndex >= currentRanges.length) {
    return currentBrushIntervals;
  }
  const nextRanges = currentRanges.filter((_, index) => index !== axisRangeIndex);
  const nextBrushIntervals = { ...currentBrushIntervals };
  if (nextRanges.length === 0) {
    delete nextBrushIntervals[parameter];
  } else {
    nextBrushIntervals[parameter] = nextRanges;
  }
  return nextBrushIntervals;
}

function getBrushRangesForAxis(
  brushIntervals: ParallelBrushIntervals,
  parameter: ParallelParameter,
): { max: number; min: number }[] {
  const interval = brushIntervals[parameter];
  if (interval === null || interval === undefined) {
    return [];
  }
  if (Array.isArray(interval)) {
    return interval.map((range) => ({ max: range.max, min: range.min }));
  }
  const range = interval as { max: number; min: number };
  return [{ max: range.max, min: range.min }];
}

const EMPTY_BRUSH_MODIFIERS: InputModifiers = {
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
};

function createParallelBrushEvent({
  activeBrushes,
  brushIntervals,
  modifiers,
  phase,
  reason,
  source,
}: {
  activeBrushes: readonly ParallelActiveBrushInterval[];
  brushIntervals: ParallelBrushIntervals;
  modifiers?: InputModifiers;
  phase: 'preview' | 'commit';
  reason: ParallelFastBrushCommandOptions['reason'];
  source: NonNullable<ParallelFastBrushCommandOptions['source']>;
}): ParallelFastBrushEvent {
  const intervals = activeBrushes.map((brush) => ({
    axis: brush.parameter,
    axisRangeIndex: brush.axisRangeIndex,
    max: brush.max,
    min: brush.min,
    parameterKey: brush.parameter,
  }));
  const primaryBrush = activeBrushes.at(-1) ?? null;
  const primaryRange =
    primaryBrush === null
      ? undefined
      : normalizeBrushNumericRange({
          max: primaryBrush.max,
          min: primaryBrush.min,
        });
  return {
    activeBrushes,
    brushIntervals,
    defaultAction: 'select',
    modifiers: snapshotBrushModifiers(modifiers ?? EMPTY_BRUSH_MODIFIERS),
    phase,
    range:
      primaryRange === undefined
        ? { intervals }
        : {
            intervals,
            value: primaryRange,
          },
    reason: reason ?? 'set',
    shape: 'axis-range',
    source,
    target: {
      axis: primaryBrush?.parameter ?? null,
      axisRangeIndex: primaryBrush?.axisRangeIndex ?? null,
      parameterKey: primaryBrush?.parameter ?? null,
    },
  };
}

function createParallelSelectionFilters(
  activeBrushes: readonly ParallelActiveBrushInterval[],
  buffers: {
    axisMetadataByAxis?: Readonly<Record<ParallelParameter, ParallelFastAxisMetadata>>;
  },
): readonly ParallelFastSelectionFilter[] {
  return activeBrushes.map((brush) => {
    const axisMetadata = buffers.axisMetadataByAxis?.[brush.parameter];
    const values = getParallelSelectedCategoricalValues(axisMetadata, brush);
    return {
      axisRangeIndex: brush.axisRangeIndex,
      parameterKey: brush.parameter,
      range: {
        max: brush.max,
        min: brush.min,
      },
      ...(axisMetadata?.source === undefined ? {} : { source: axisMetadata.source }),
      valueType: axisMetadata?.kind ?? 'unknown',
      ...(values === undefined ? {} : { values }),
    };
  });
}

function getParallelSelectedCategoricalValues(
  axisMetadata: ParallelFastAxisMetadata | undefined,
  range: { max: number; min: number },
): ParallelFastSelectionFilter['values'] | undefined {
  if (
    axisMetadata === undefined ||
    (axisMetadata.kind !== 'categorical' && axisMetadata.kind !== 'boolean')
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
          ? coerceParallelBooleanCategoryValue(category.value)
          : category.value,
    }));
}

function coerceParallelBooleanCategoryValue(value: string): boolean | string {
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  return value;
}

function normalizeFinite(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function normalizeSourceIndex(sourceIndex: number | null, recordCount: number): number | null {
  if (sourceIndex === null) {
    return null;
  }
  const normalized = Math.floor(sourceIndex);
  return Number.isSafeInteger(normalized) && normalized >= 0 && normalized < recordCount
    ? normalized
    : null;
}

function splitClassNames(className: string): string[] {
  return className.split(/\s+/).filter(Boolean);
}

function ensurePositionedHost(hostElement: HTMLElement): void {
  if (hostElement.style.position) {
    return;
  }
  const view = hostElement.ownerDocument?.defaultView ?? globalThis.window;
  const getComputedStyle =
    view?.getComputedStyle?.bind(view) ?? globalThis.getComputedStyle;
  const computedPosition = getComputedStyle?.(hostElement).position ?? 'static';
  if (computedPosition === 'static') {
    hostElement.style.position = 'relative';
  }
}

function toDisposableLike(
  cleanup: Disposable | (() => void) | void,
): Disposable {
  if (cleanup === undefined) {
    return toDisposable(() => {});
  }
  return typeof cleanup === 'function' ? toDisposable(cleanup) : cleanup;
}

type RequiredOptions = Omit<
  ParallelFastPlotOptions,
  | 'baseCanvasClassName'
  | 'baseCanvasLabel'
  | 'baseCanvasRenderer'
  | 'axisViewports'
  | 'brushIntervals'
  | 'forceWebglUnavailable'
  | 'hostClassName'
  | 'hoverCanvasClassName'
  | 'hoverVisualMode'
  | 'inspection'
  | 'lineOpacityScale'
  | 'preserveDrawingBuffer'
  | 'preselectedOverlayEnabled'
  | 'preselectedSourceIndices'
  | 'selectedVisualUpdateDelayMs'
  | 'deferSelectionUntilRenderer'
  | 'rendererKind'
  | 'skipWebglContextLifecycle'
> & {
  axisViewports: ParallelAxisViewports;
  baseCanvasClassName: string;
  baseCanvasLabel: string;
  baseCanvasRenderer: string;
  brushIntervals: ParallelBrushIntervals;
  forceWebglUnavailable: boolean;
  hostClassName: string;
  hoverCanvasClassName: string;
  hoverVisualMode: 'canvas2d-hover-overlay' | 'webgl2-hover-overlay-canvas';
  inspection: ParallelFastInspectionState | null;
  lineOpacityScale: number;
  preserveDrawingBuffer: boolean;
  preselectedOverlayEnabled: boolean;
  preselectedSourceIndices: Uint32Array;
  selectedVisualUpdateDelayMs: number;
  deferSelectionUntilRenderer: boolean;
  rendererKind: import('./parallelEvents.js').ParallelFastRendererKind;
  skipWebglContextLifecycle: boolean;
  theme?: ParallelFastTheme;
};
