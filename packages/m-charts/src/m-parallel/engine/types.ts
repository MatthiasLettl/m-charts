import type { GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import type { ParallelInspectionQuery } from '../core/inspection.js';
import type { MarkedRows } from '../core/markedRows.js';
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
  ParallelWebgpuPackedPage,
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
  /** @internal Called instead of `dispose` when other rows come. The picture stays until the renderer for them replaces it, which also gives the canvas its size. */
  retire?(): void;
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
  /** @internal Shows rows that a stream has added at the end. Returns false if they need a call of `draw`. */
  appendRows?(buffers: ParallelBuffers, packedPages: readonly ParallelWebgpuPackedPage[]): boolean;
  /** @internal Resolves when the picture shows all rows. */
  settle?(): Promise<void>;
  updateAxisViewports?(
    axisViewports: ParallelAxisViewports,
    options?: { phase: 'commit' | 'preview' },
  ): void;
  updateBrushIntervals?(brushIntervals: ParallelBrushIntervals): void;
  /** @internal Shows the rows inside of brushes that are still being dragged instead of the selected ones, until it gets null. */
  previewBrushes?(brushIntervals: ParallelBrushIntervals | null): void;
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
  /** @internal The same for rows that nothing has listed yet. */
  setHoverRows?(buffers: ParallelBuffers, rows: MarkedRows): ParallelWebgl2HoverUpdateMetrics;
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
  /** Creation-only pipeline over resident source rows. Of the buffers, only the order of the axes can change afterwards. */
  clientView?: ParallelClientViewBinding;
  /** Visible range per axis. An axis without one shows all of its data. */
  axisViewports?: ParallelAxisViewports;
  /** CSS class of the canvas with the lines. */
  baseCanvasClassName?: string;
  /** Accessible name of the canvas with the lines. */
  baseCanvasLabel?: string;
  baseCanvasRenderer?: string;
  /** Bins along each axis in the density modes. Default: one per row of pixels. Creation-only. */
  binResolution?: number;
  /** The data, prepared with `createParallelPlotBuffers`. */
  buffers: ParallelBuffers;
  /** Maximum directly rendered adjacent-axis segments before `auto` switches to hybrid. Creation-only. */
  directSegmentLimit?: number;
  /** Behaves as if WebGL2 were missing, to test your fallback. */
  forceWebglUnavailable?: boolean;
  /** CSS class of the element the chart creates. */
  hostClassName?: string;
  /** CSS class of the canvas with the hovered line. */
  hoverCanvasClassName?: string;
  hoverVisualMode?: 'canvas2d-hover-overlay' | 'webgl2-hover-overlay-canvas';
  hoverRendererFactory?: ParallelFastHoverRendererFactory;
  /** Multiplies the opacity of all lines. */
  lineOpacityScale?: number;
  /** Called with every `metrics`. */
  onMetrics?: (event: ParallelFastRendererMetricsEvent) => void;
  /** Keeps the last frame readable, for example for screenshots. Costs speed. */
  preserveDrawingBuffer?: boolean;
  /** Selected ranges per axis. */
  brushIntervals?: ParallelBrushIntervals;
  /** Row shown in detail. */
  inspection?: ParallelFastInspectionState | null;
  /** Highlights `preselectedSourceIndices`. */
  preselectedOverlayEnabled?: boolean;
  /** Source rows to highlight before the user filters. */
  preselectedSourceIndices?: Uint32Array;
  rendererFactory?: ParallelFastRendererFactory;
  rendererKind?: ParallelFastRendererKind;
  /** Controls automatic direct/density selection. Creation-only. */
  renderMode?: ParallelRenderMode;
  /** Lines that stand for all rows where WebGL2 cannot count them. Otherwise the counts hold every row. Creation-only. */
  representativeRecordLimit?: number;
  /** Source rows shown as selected. */
  selectedSourceIndices?: Uint32Array;
  /** Waits this long before drawing a new selection, so fast changes are drawn once. Default: 0. */
  selectedVisualUpdateDelayMs?: number;
  skipWebglContextLifecycle?: boolean;
  /** Defers initial brush selection until an asynchronous renderer is ready. */
  deferSelectionUntilRenderer?: boolean;
  /** Colors of the background, lines and selection. */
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
