import type { GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import type { HistogramClientViewBinding } from '../core/clientView.js';
import type { AggregationBackend } from '../../plot-engine/core/aggregationWasm.js';
import type { Disposable, Unsubscribe } from '../../plot-engine/core/index.js';
import type {
  HistogramAggregationPreparedState,
  HistogramAggregationRequest,
  HistogramAggregationSet,
  HistogramBinSizeState,
  HistogramColumns,
  HistogramHoverEvent,
  HistogramMeasurementEvent,
  HistogramMetricsEvent,
  HistogramPlotSpec,
  HistogramRendererRenderMetrics,
  HistogramRendererOptions,
  HistogramRendererTheme,
  HistogramRendererUpdate,
  HistogramSelectionEvent,
  HistogramViewport,
  HistogramViewportChangePhase,
  HistogramViewportChangeReason,
  HistogramWebglRendererOptions,
} from '../core/index.js';
import type { HistogramPlotCommands } from './histogramCommands.js';
import type {
  HistogramEngineEventName,
  HistogramEngineEvents,
} from './histogramEvents.js';
import type { HistogramInteractionMode } from './histogramState.js';

export interface HistogramRendererLike extends Disposable {
  render(): HistogramRendererRenderMetrics | null;
  update(update: HistogramRendererUpdate): void;
}

export interface HistogramAggregationProvider extends Disposable {
  /** Scope of named widths. Omit for a custom policy to keep deferred selections exact. */
  readonly binSizeScope?: 'parameter' | 'subplot';
  build(
    columns: HistogramColumns,
    request: HistogramAggregationRequest,
  ): HistogramAggregationSet;
  prepare(
    columns: HistogramColumns,
    spec: Pick<HistogramPlotSpec, 'parameters'>,
  ): HistogramAggregationPreparedState;
}

export interface HistogramEngineContextLifecycleHandlers {
  onLost(event?: Event): void;
  onRestored(event?: Event): void;
}

export interface HistogramEngineRendererLifecycleHandlers {
  onContextLost(detail?: string): void;
  onContextRestored(detail?: string): void;
  onError(error: unknown): void;
  onReady(): void;
}

export interface HistogramEngineBackend {
  readonly aggregationProvider: HistogramAggregationProvider;
  readonly asynchronousReady?: boolean;
  readonly canvasClassName: string;
  readonly canvasLabel: string;
  readonly canvasRenderer: string;
  readonly deferMembership?: boolean;
  readonly hostClassName: string;
  attachContextLifecycle?(
    canvas: HTMLCanvasElement,
    handlers: HistogramEngineContextLifecycleHandlers,
  ): Disposable;
  assertAvailable?(options: HistogramPlotOptions): void;
  createRenderer(
    options: HistogramRendererOptions,
    plotOptions: HistogramPlotOptions,
    lifecycle: HistogramEngineRendererLifecycleHandlers,
  ): HistogramRendererLike;
  readonly contextLostMessage?: string;
  readonly contextRestoreErrorMessage?: string;
  readonly setupErrorMessage?: string;
}

export type HistogramRendererFactory = (
  options: HistogramWebglRendererOptions,
) => HistogramRendererLike;

export interface HistogramPlotOptions {
  /** Creation-only preference. Unsupported inputs retain exact TypeScript computation. */
  aggregationBackend?: AggregationBackend;
  /** Creation-only pipeline over resident source rows. */
  clientView?: HistogramClientViewBinding;
  /** Counts you computed yourself. The chart then does not count the rows. */
  aggregation?: HistogramAggregationSet;
  /** For bindings of your own. The default gestures take their axes from `gestures`. */
  axisMode?: 'x' | 'xy' | 'y';
  /** Bin size per subplot. Chosen from the data without it. */
  binSizes?: readonly HistogramBinSizeState[];
  /** CSS class of the canvas. */
  canvasClassName?: string;
  /** Accessible name of the canvas. */
  canvasLabel?: string;
  /** The data. Columns are used as they are and must not be changed afterwards. */
  columns?: HistogramColumns;
  /** Shows only this subplot. */
  focusedSubplotId?: string | null;
  /** Behaves as if WebGL2 were missing, to test your fallback. */
  forceWebglUnavailable?: boolean;
  /** CSS class of the element the chart creates. */
  hostClassName?: string;
  /** Source row shown as hovered. */
  hoverSourceIndex?: number | null;
  /** Called with every `hoverchange`. */
  onHoverChange?: (event: HistogramHoverEvent | null) => void;
  /** Called with every `measurementchange`. */
  onMeasurementChange?: (event: HistogramMeasurementEvent | null) => void;
  /** Called with every `metrics`. */
  onMetrics?: (event: HistogramMetricsEvent) => void;
  /** Called with every `selectionchange`. */
  onSelectionChange?: (event: HistogramSelectionEvent) => void;
  /** Called with every `viewportchange`. */
  onViewportChange?: (
    viewport: HistogramViewport,
    reason: HistogramViewportChangeReason,
    phase: HistogramViewportChangePhase,
  ) => void;
  /** CSS class of the overlay element. */
  overlayClassName?: string;
  /** Keeps the last frame readable, for example for screenshots. Costs speed. */
  preserveDrawingBuffer?: boolean;
  rendererFactory?: HistogramRendererFactory;
  /** Source rows shown as selected. */
  selectedSourceIndices?: Uint32Array | readonly number[];
  /** Parameters and subplots to show. */
  spec: HistogramPlotSpec;
  /** Colors of the background, bars, selection and hover. */
  theme?: HistogramRendererTheme;
  /** The default gestures only read `'lasso'`: selecting then draws a free shape. The other values are for bindings of your own. */
  mode?: HistogramInteractionMode;
  /** Visible range of each subplot. Fits the data without it. */
  viewport?: HistogramViewport;
}

export type HistogramBinding =
  | ((plot: HistogramPlotInstance) => Disposable | (() => void) | void)
  | {
      attach(plot: HistogramPlotInstance): Disposable | (() => void) | void;
    };

export interface HistogramPlotInstance extends Disposable {
  /** GPU behind the built-in WebGL2 renderer. */
  getGpuInfo?(): GpuInfo;
  /** Aggregation counters of the built-in providers. The neutral `createHistogramPlot` sets it on both renderers. */
  getAggregationDiagnostics?(): import('./aggregationProvider.js').HistogramAggregationDiagnostics;
  readonly canvas: HTMLCanvasElement;
  readonly commands: HistogramPlotCommands;
  readonly hostElement: HTMLElement;
  readonly overlayElement: HTMLDivElement;
  dispose(): void;
  on<K extends HistogramEngineEventName>(
    event: K,
    handler: (payload: HistogramEngineEvents[K]) => void,
  ): Unsubscribe;
  update(options: Partial<Omit<HistogramPlotOptions, 'aggregationBackend' | 'clientView'>>): void;
  use(binding: HistogramBinding): Disposable;
}
