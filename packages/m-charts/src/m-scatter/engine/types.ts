import type { GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import type { FastScatterClientViewBinding } from '../core/clientView.js';
import type { AggregationBackend } from '../../plot-engine/core/aggregationWasm.js';
import type { Disposable, Unsubscribe } from '../../plot-engine/core/index.js';
import type {
  FastScatterDataDomain,
  FastScatterClientViewEvaluation,
  FastScatterAggregationSet,
  FastScatterController,
  FastScatterControllerOptions,
  FastScatterEasterEggPlaybackOptions,
  FastScatterRendererOptions,
  FastScatterWebglRendererOptions,
  FastScatterViewport,
  FastScatterViewportChangePhase,
  FastScatterViewportChangeReason,
} from '../core/index.js';
import type { FastScatterPlotCommands } from './scatterCommands.js';
import type {
  FastScatterEngineEventName,
  FastScatterEngineEvents,
} from './scatterEvents.js';
import type {
  FastScatterReferenceLine,
  FastScatterReferenceLineChangeEvent,
  FastScatterReferenceLineCreateRequestEvent,
  FastScatterReferenceLineHoverEvent,
} from './scatterReferenceLines.js';

export interface FastScatterRendererLike extends FastScatterController {
  applyClientView?(evaluation: FastScatterClientViewEvaluation): Promise<void> | void;
  appendData?(options: FastScatterRendererAppendOptions): Promise<void> | void;
  /** Finishes the counts of the current view and rows before it returns, if they are not ready. */
  completeAggregation?(): void;
  /** @internal The same for rows that still wait for their picture, and nothing without such rows. */
  completeWaitingAggregation?(): void;
  finishDataAppend?(): Promise<void> | void;
  getAggregation?(): FastScatterAggregationSet | null;
  isPointRendered?(pointIndex: number, plotId: string): boolean;
  playEasterEgg?(options?: FastScatterEasterEggPlaybackOptions): boolean;
  settle?(): Promise<void> | null;
  updateViewport?(
    viewport: FastScatterViewport,
    context: FastScatterRendererViewportUpdateContext,
  ): void;
}

/** Internal renderer handoff used by additive streaming adapters. */
export interface FastScatterRendererAppendOptions {
  readonly capacity: number;
  /** The view of all rows. `columns` are the ones that it shows. */
  readonly clientView?: FastScatterClientViewEvaluation;
  readonly columns: FastScatterControllerOptions['columns'];
  readonly maxPointSize?: number;
  /** Packed style words for only the appended `[startPoint, columns.length)` range. */
  readonly packedStyles?: Uint32Array;
  /** The columns behind `clientView`. */
  readonly sourceColumns?: FastScatterControllerOptions['columns'];
  readonly startPoint: number;
}

export interface FastScatterRendererViewportUpdateContext {
  generation: number;
  phase: FastScatterViewportChangePhase;
  reason: FastScatterViewportChangeReason;
}

export type FastScatterRendererFactory = (
  options: FastScatterWebglRendererOptions,
) => FastScatterRendererLike;

export interface FastScatterEngineOptions extends FastScatterControllerOptions {
  /** CSS class of the canvas. */
  canvasClassName?: string;
  /** Accessible name of the canvas. */
  canvasLabel?: string;
  /** CSS class of the element the chart creates. */
  hostClassName?: string;
  navigatorCssPx?: number;
  /** CSS class of the overlay element. */
  overlayClassName?: string;
  /** Called with every `referencelinechange`. */
  onReferenceLineChange?: (event: FastScatterReferenceLineChangeEvent) => void;
  /** Called with every `referencelinecreaterequest`. */
  onReferenceLineCreateRequest?: (
    event: FastScatterReferenceLineCreateRequestEvent,
  ) => void;
  /** Called with every `referencelinehoverchange`. */
  onReferenceLineHoverChange?: (
    event: FastScatterReferenceLineHoverEvent | null,
  ) => void;
  /** Vertical lines at an x value. The user can move the draggable ones. */
  referenceLines?: readonly FastScatterReferenceLine[];
  /** Optional prepared domain used to avoid rescanning appended columns. */
  dataDomain?: FastScatterDataDomain;
}

export interface FastScatterEngineContextLifecycleHandlers {
  onLost(event?: Event): void;
  onRestored(event?: Event): void;
}

export interface FastScatterEngineRendererLifecycleHandlers {
  onContextLost(detail?: string): void;
  onContextRestored(detail?: string): void;
  onError(error: unknown): void;
  onReady(): void;
}

export interface FastScatterEngineBackend {
  readonly asynchronousReady?: boolean;
  readonly canvasClassName: string;
  readonly canvasLabel: string;
  readonly canvasRenderer: string;
  readonly hostClassName: string;
  attachContextLifecycle?(
    canvas: HTMLCanvasElement,
    handlers: FastScatterEngineContextLifecycleHandlers,
  ): Disposable;
  assertAvailable?(options: FastScatterEngineOptions): void;
  createRenderer(
    options: FastScatterRendererOptions,
    plotOptions: FastScatterEngineOptions,
    lifecycle: FastScatterEngineRendererLifecycleHandlers,
  ): FastScatterRendererLike;
  readonly contextLostMessage?: string;
  readonly contextRestoreErrorMessage?: string;
  readonly setupErrorMessage?: string;
}

export interface FastScatterPlotOptions extends FastScatterEngineOptions {
  /** Accepted for compatibility. Has no effect: rows are counted without WebAssembly, which is faster. */
  aggregationBackend?: AggregationBackend;
  /** Creation-only pipeline over resident source rows. */
  clientView?: FastScatterClientViewBinding;
  /** Behaves as if WebGL2 were missing, to test your fallback. */
  forceWebglUnavailable?: boolean;
  /** Keeps the last frame readable, for example for screenshots. Costs speed. */
  preserveDrawingBuffer?: boolean;
  rendererFactory?: FastScatterRendererFactory;
}

export type FastScatterBinding =
  | ((plot: FastScatterPlotInstance) => Disposable | (() => void) | void)
  | {
      attach(plot: FastScatterPlotInstance): Disposable | (() => void) | void;
    };

export interface FastScatterPlotInstance extends Disposable {
  /** GPU behind the built-in WebGL2 renderer. */
  getGpuInfo?(): GpuInfo;
  /** Computation used by the built-in WebGL2 renderer. */
  getAggregationDiagnostics?(): ReturnType<import('../core/renderer.js').FastScatterWebglRenderer['getAggregationDiagnostics']> | undefined;
  /** The canvas the chart draws on. */
  readonly canvas: HTMLCanvasElement;
  /** Everything you can ask the chart to do. */
  readonly commands: FastScatterPlotCommands;
  /** The element the chart was created in. */
  readonly hostElement: HTMLElement;
  /** The element above the canvas for your own HTML. */
  readonly overlayElement: HTMLDivElement;
  /** Removes the chart and frees its memory. */
  dispose(): void;
  /** Listens to an event. Returns a function that stops listening. */
  on<K extends FastScatterEngineEventName>(
    event: K,
    handler: (payload: FastScatterEngineEvents[K]) => void,
  ): Unsubscribe;
  /** Changes options. Only what you pass changes. */
  update(options: Partial<Omit<FastScatterPlotOptions, 'aggregationBackend' | 'clientView'>>): void;
  /** Adds mouse, touch and keyboard bindings. Returns a disposable that removes them. */
  use(binding: FastScatterBinding): Disposable;
}
