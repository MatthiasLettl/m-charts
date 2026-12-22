import type { GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import type { ParallelInspectionQuery } from '../core/inspection.js';
import type { ParallelClientViewBinding } from '../core/clientView.js';
import type { AggregationBackend } from '../../plot-engine/core/aggregationWasm.js';
import type { Disposable, Unsubscribe } from '../../plot-engine/core/index.js';
import type {
  ParallelBrushIntervals,
  ParallelBuffers,
  ParallelAxisViewports,
  ParallelBrushSelectionResult,
  ParallelNearestRecordResult,
  ParallelWebgl2HoverDrawMetrics,
  ParallelWebgl2HoverOverlayRendererOptions,
  ParallelWebgl2HoverUpdateMetrics,
  ParallelWebgl2RendererDrawMetrics,
  ParallelWebgl2RendererSetupMetrics,
  ParallelWebgl2SegmentRendererOptions,
  ParallelWebgl2SelectedUpdateMetrics,
} from '../core/index.js';
import type { ParallelFastTheme, ParallelWebgl2DensityDiagnostics } from '../core/webglSegmentRenderer.js';
import type { ParallelRenderMode } from '../core/density.js';
import type {
  ParallelFastEngineEventName,
  ParallelFastEngineEvents,
  ParallelFastRendererMetricsEvent,
  ParallelFastRendererKind,
} from './parallelEvents.js';
import type { ParallelFastPlotCommands } from './parallelCommands.js';
import type { ParallelFastRenderState } from './parallelState.js';

export interface ParallelFastHoverVisualState {
  dimBackground: boolean;
  sourceIndex: number | null;
  sourceIndices?: Uint32Array;
}

export interface ParallelFastInspectionState extends ParallelNearestRecordResult {
  source: 'e2e-inspect-record' | 'local-nearest-segment';
}

export interface ParallelFastRendererLike {
  readonly interactive?: Promise<void>;
  readonly ready?: Promise<void>;
  readonly setupMetrics: ParallelWebgl2RendererSetupMetrics;
  dispose(): void;
  draw(): ParallelWebgl2RendererDrawMetrics | null;
  setHoverFocusActive(active: boolean): boolean;
  updateLineOpacityScale(lineOpacityScale: number): void;
  updatePreselectedSourceIndices(
    buffers: ParallelBuffers,
    preselectedSourceIndices: Uint32Array,
  ): void;
  updateSelectedSourceIndices(
    buffers: ParallelBuffers,
    selectedSourceIndices: Uint32Array,
  ): ParallelWebgl2SelectedUpdateMetrics;
  updateTheme(theme: ParallelFastTheme | undefined): void;
  /** @internal Optional resident-buffer update for creation-bound client views. */
  updateClientViewBuffers?(buffers: ParallelBuffers): Promise<void>;
  updateAxisViewports?(
    axisViewports: ParallelAxisViewports,
    options?: { phase: 'commit' | 'preview' },
  ): void;
  updateBrushIntervals?(brushIntervals: ParallelBrushIntervals): void;
  selectByBrushes?(
    buffers: ParallelBuffers,
    brushIntervals: ParallelBrushIntervals,
  ): Promise<ParallelBrushSelectionResult>;
  resolveInspection?(
    query: ParallelInspectionQuery,
  ): Promise<ParallelNearestRecordResult | null>;
}

export interface ParallelFastHoverRendererLike {
  clear?(): ParallelWebgl2HoverDrawMetrics | null;
  dispose(): void;
  draw(): ParallelWebgl2HoverDrawMetrics | null;
  setHoverSourceIndex(
    buffers: ParallelBuffers,
    sourceIndex: number | null,
  ): ParallelWebgl2HoverUpdateMetrics;
  setHoverSourceIndices?(
    buffers: ParallelBuffers,
    sourceIndices: Uint32Array,
  ): ParallelWebgl2HoverUpdateMetrics;
  updateTheme(theme: ParallelFastTheme | undefined): void;
  updateAxisViewports?(axisViewports: ParallelAxisViewports): void;
}

export interface ParallelFastRendererLifecycleHandlers {
  onContextLost(detail?: string): void;
  onContextRestored(detail?: string): void;
  onError(error: unknown): void;
  onMetrics(metrics: ParallelFastRendererMetricsEvent): void;
}

export type ParallelFastRendererFactory = (
  canvas: HTMLCanvasElement,
  buffers: ParallelBuffers,
  options: ParallelWebgl2SegmentRendererOptions,
  lifecycle: ParallelFastRendererLifecycleHandlers,
) => ParallelFastRendererLike;

export type ParallelFastHoverRendererFactory = (
  canvas: HTMLCanvasElement,
  buffers: ParallelBuffers,
  options: ParallelWebgl2HoverOverlayRendererOptions,
) => ParallelFastHoverRendererLike;

export interface ParallelFastPlotOptions {
  /** Creation-only preference. Unsupported inputs retain exact TypeScript computation. */
  aggregationBackend?: AggregationBackend;
  /** Creation-only pipeline over resident source rows. */
  clientView?: ParallelClientViewBinding;
  axisViewports?: ParallelAxisViewports;
  baseCanvasClassName?: string;
  baseCanvasLabel?: string;
  baseCanvasRenderer?: string;
  /** Pairwise screen-bin resolution of the density modes. Creation-only. */
  binResolution?: number;
  buffers: ParallelBuffers;
  /** Maximum directly rendered adjacent-axis segments before `auto` switches to hybrid. Creation-only. */
  directSegmentLimit?: number;
  forceWebglUnavailable?: boolean;
  hostClassName?: string;
  hoverCanvasClassName?: string;
  hoverVisualMode?: 'canvas2d-hover-overlay' | 'webgl2-hover-overlay-canvas';
  hoverRendererFactory?: ParallelFastHoverRendererFactory;
  lineOpacityScale?: number;
  onMetrics?: (event: ParallelFastRendererMetricsEvent) => void;
  preserveDrawingBuffer?: boolean;
  brushIntervals?: ParallelBrushIntervals;
  inspection?: ParallelFastInspectionState | null;
  preselectedOverlayEnabled?: boolean;
  preselectedSourceIndices?: Uint32Array;
  rendererFactory?: ParallelFastRendererFactory;
  rendererKind?: ParallelFastRendererKind;
  /** Controls automatic direct/density selection. Creation-only. */
  renderMode?: ParallelRenderMode;
  /** Maximum exact-style records overlaid in hybrid mode. Creation-only. */
  representativeRecordLimit?: number;
  selectedSourceIndices?: Uint32Array;
  selectedVisualUpdateDelayMs?: number;
  skipWebglContextLifecycle?: boolean;
  /** Defers initial brush selection until an asynchronous renderer is ready. */
  deferSelectionUntilRenderer?: boolean;
  theme?: ParallelFastTheme;
}

type ParallelFastCreationOnlyOption =
  | 'aggregationBackend'
  | 'binResolution'
  | 'clientView'
  | 'directSegmentLimit'
  | 'renderMode'
  | 'representativeRecordLimit';

export type ParallelFastBinding =
  | ((plot: ParallelFastPlotInstance) => Disposable | (() => void) | void)
  | {
      attach(plot: ParallelFastPlotInstance): Disposable | (() => void) | void;
    };

export interface ParallelFastPlotInstance extends Disposable {
  /** GPU behind the built-in WebGL2 renderer. */
  getGpuInfo?(): GpuInfo;
  /** Computation used by the built-in WebGL2 renderer. */
  getAggregationDiagnostics?(): { backend: 'rust-wasm' | 'typescript' };
  /** Render mode and density state of the built-in WebGL2 renderer. */
  getDensityDiagnostics?(): ParallelWebgl2DensityDiagnostics;
  readonly commands: ParallelFastPlotCommands;
  readonly hostElement: HTMLElement;
  dispose(): void;
  on<K extends ParallelFastEngineEventName>(
    event: K,
    handler: (payload: ParallelFastEngineEvents[K]) => void,
  ): Unsubscribe;
  update(options: Partial<Omit<ParallelFastPlotOptions, ParallelFastCreationOnlyOption>>): void;
  use(binding: ParallelFastBinding): Disposable;
}

export type {
  ParallelFastEngineEventName,
  ParallelFastEngineEvents,
  ParallelFastRenderState,
  ParallelFastRendererMetricsEvent,
};
