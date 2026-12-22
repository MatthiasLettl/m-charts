import type { GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import type { FastScatterClientViewBinding } from '../core/clientView.js';
import type { AggregationBackend } from '../../plot-engine/core/aggregationWasm.js';
import type { SelectScatterRowsOnGpu } from '../core/asyncSelection.js';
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
  finishDataAppend?(): Promise<void> | void;
  getAggregation?(): FastScatterAggregationSet | null;
  isPointRendered?(pointIndex: number, plotId: string): boolean;
  playEasterEgg?(options?: FastScatterEasterEggPlaybackOptions): boolean;
  /** @internal Find the rows inside a shape on the GPU. */
  selectRows?: SelectScatterRowsOnGpu;
  updateViewport?(
    viewport: FastScatterViewport,
    context: FastScatterRendererViewportUpdateContext,
  ): void;
}

/** Internal renderer handoff used by additive streaming adapters. */
export interface FastScatterRendererAppendOptions {
  readonly capacity: number;
  readonly columns: FastScatterControllerOptions['columns'];
  readonly maxPointSize?: number;
  /** Packed style words for only the appended `[startPoint, columns.length)` range. */
  readonly packedStyles?: Uint32Array;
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
  canvasClassName?: string;
  canvasLabel?: string;
  hostClassName?: string;
  navigatorCssPx?: number;
  overlayClassName?: string;
  onReferenceLineChange?: (event: FastScatterReferenceLineChangeEvent) => void;
  onReferenceLineCreateRequest?: (
    event: FastScatterReferenceLineCreateRequestEvent,
  ) => void;
  onReferenceLineHoverChange?: (
    event: FastScatterReferenceLineHoverEvent | null,
  ) => void;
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
  /** Creation-only. Omit on the legacy WebGL2 factory for complete, owned aggregate memberships. */
  aggregationBackend?: AggregationBackend;
  /** Creation-only pipeline over resident source rows. */
  clientView?: FastScatterClientViewBinding;
  forceWebglUnavailable?: boolean;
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
  readonly canvas: HTMLCanvasElement;
  readonly commands: FastScatterPlotCommands;
  readonly hostElement: HTMLElement;
  readonly overlayElement: HTMLDivElement;
  dispose(): void;
  on<K extends FastScatterEngineEventName>(
    event: K,
    handler: (payload: FastScatterEngineEvents[K]) => void,
  ): Unsubscribe;
  update(options: Partial<Omit<FastScatterPlotOptions, 'aggregationBackend' | 'clientView'>>): void;
  use(binding: FastScatterBinding): Disposable;
}
