import type { Rows } from '../../client-data-view/core/rowList.js';
import type { RowMask } from '../../client-data-view/core/rowMask.js';
import type { Disposable, Unsubscribe } from '../../plot-engine/core/index.js';
import type {
  XyAxisMode, XyColumns, XyDataDomain, XyHoverEvent, XyInteractionMode, XyMeasurementEvent, XyMetricsEvent, XyPlotRect,
  XyPlotSpec, XyRange, XySelectionEvent, XySelectionPoint, XyViewport, XyViewportChangePhase, XyViewportChangeReason,
} from '../core/index.js';
import type { XyClientViewEvaluation } from '../core/clientView.js';
import type { XyPlotCommands } from './commands.js';
import type { XyEngineEventName, XyEngineEvents } from './events.js';
import type {
  XyReferenceLine, XyReferenceLineChangeEvent, XyReferenceLineCreateRequestEvent, XyReferenceLineHoverEvent,
} from './referenceLines.js';

/** Options that the engine and the renderer of every chart with an X and a Y axis share. */
export interface XyControllerOptions {
  /** For bindings of your own. The default gestures take their axes from `gestures`. */
  axisMode: XyAxisMode;
  columns: XyColumns;
  /** Shows only this subplot. */
  focusedPlotId?: string | null;
  /** Source row shown as hovered. */
  hoverSourceIndex?: number | null;
  /** The default gestures only read `'lasso'`: selecting then draws a free shape. The other values are for bindings of your own. */
  mode: XyInteractionMode;
  /** Height reserved below the plots for the navigator, in CSS pixels. Defaults to 36. */
  navigatorCssPx?: number;
  onHoverChange?: (hover: XyHoverEvent | null) => void;
  /** Called with every `measurementchange`. */
  onMeasurementChange?: (measurement: XyMeasurementEvent | null) => void;
  /** Called with every `metrics`. */
  onMetrics?: (metrics: XyMetricsEvent) => void;
  /** Called with every `selectionchange`. */
  onSelectionChange?: (selection: XySelectionEvent) => void;
  /** Called with every `viewportchange`. */
  onViewportChange?: (
    viewport: XyViewport, reason: XyViewportChangeReason, phase: XyViewportChangePhase,
  ) => void;
  /** @internal Renderer hook: called after a frame for `viewport` was submitted to the canvas. */
  /** Called with every `viewportrender`. */
  onViewportRender?: (viewport: XyViewport) => void;
  /** Source rows shown as selected. */
  selectedSourceIndices?: Uint32Array;
  spec: XyPlotSpec;
  /** Visible x range and the y range of each subplot. */
  viewport: XyViewport;
}

export interface XyEngineOptions extends XyControllerOptions {
  /** CSS class of the canvas. */
  canvasClassName?: string;
  /** Accessible name of the canvas. */
  canvasLabel?: string;
  /** Optional prepared domain used to avoid rescanning appended columns. */
  dataDomain?: XyDataDomain;
  /** CSS class of the element the chart creates. */
  hostClassName?: string;
  /** Called with every `referencelinechange`. */
  onReferenceLineChange?: (event: XyReferenceLineChangeEvent) => void;
  /** Called with every `referencelinecreaterequest`. */
  onReferenceLineCreateRequest?: (event: XyReferenceLineCreateRequestEvent) => void;
  /** Called with every `referencelinehoverchange`. */
  onReferenceLineHoverChange?: (event: XyReferenceLineHoverEvent | null) => void;
  /** CSS class of the overlay element. */
  overlayClassName?: string;
  /** Vertical lines at an x value. The user can move the draggable ones. */
  referenceLines?: readonly XyReferenceLine[];
}

export interface XyRendererOptions extends XyControllerOptions {
  canvas: HTMLCanvasElement;
}

export interface XyRendererAppendOptions {
  readonly capacity: number;
  /** The view of all rows. `columns` are the ones that it shows. */
  readonly clientView?: XyClientViewEvaluation;
  readonly columns: XyColumns;
  readonly maxPointSize?: number;
  /** Packed style words for only the appended `[startPoint, columns.length)` range. */
  readonly packedStyles?: Uint32Array;
  /** The columns behind `clientView`. */
  readonly sourceColumns?: XyColumns;
  readonly startPoint: number;
}

export interface XyRendererLike {
  appendData?(options: XyRendererAppendOptions): Promise<void> | void;
  dispose(): void;
  finishDataAppend?(): Promise<void> | void;
  render(): void;
  resize(widthCssPx: number, heightCssPx: number, devicePixelRatio: number): void;
  /** Work on a change of the rows so far, which more rows have to wait for. Null without any. */
  settle?(): Promise<void> | null;
  update(options: Partial<XyControllerOptions>): void;
  updateViewport?(viewport: XyViewport, context: {
    generation: number; phase: XyViewportChangePhase; reason: XyViewportChangeReason;
  }): void;
}

export interface XyContextLifecycleHandlers {
  onLost(event?: Event): void;
  onRestored(event?: Event): void;
}

export interface XyRendererLifecycleHandlers {
  onContextLost(detail?: string): void;
  onContextRestored(detail?: string): void;
  onError(error: unknown): void;
  onReady(): void;
}

/** What a renderer brings to the engine. */
export interface XyEngineBackend<Options extends XyEngineOptions, RendererOptions extends XyRendererOptions, Renderer extends XyRendererLike> {
  readonly asynchronousReady?: boolean;
  readonly canvasClassName: string;
  readonly canvasLabel: string;
  readonly canvasRenderer: string;
  readonly contextLostMessage?: string;
  readonly contextRestoreErrorMessage?: string;
  readonly hostClassName: string;
  readonly setupErrorMessage?: string;
  assertAvailable?(options: Options): void;
  attachContextLifecycle?(canvas: HTMLCanvasElement, handlers: XyContextLifecycleHandlers): Disposable;
  createRenderer(options: RendererOptions, plotOptions: Options, lifecycle: XyRendererLifecycleHandlers): Renderer;
}

export type XyBinding =
  | ((plot: XyPlotInstance) => Disposable | (() => void) | void)
  | { attach(plot: XyPlotInstance): Disposable | (() => void) | void };

export interface XyPlotInstance extends Disposable {
  readonly canvas: HTMLCanvasElement;
  readonly commands: XyPlotCommands;
  readonly hostElement: HTMLElement;
  readonly overlayElement: HTMLDivElement;
  dispose(): void;
  on<K extends XyEngineEventName>(event: K, handler: (payload: XyEngineEvents[K]) => void): Unsubscribe;
  update(options: Partial<XyEngineOptions>): void;
  use(binding: XyBinding): Disposable;
}

/** What a chart can read and do inside the engine. */
export interface XyChartContext<Options extends XyEngineOptions, Renderer extends XyRendererLike> {
  emit(event: string, payload: unknown): void;
  getOptions(): Options;
  getPlotRects(): XyPlotRect[];
  getRenderer(): Renderer | null;
  isDisposed(): boolean;
}

export interface XyChartHover {
  readonly hover: XyHoverEvent | null;
  /** Reported with a `hover` metric when set. */
  readonly metrics?: { readonly detail: Record<string, unknown>; readonly durationMs: number };
}

export type XyChartShape =
  | { readonly plotId: string; readonly points: readonly XySelectionPoint[] }
  | { readonly plotId: string; readonly x: XyRange; readonly y: XyRange };

export interface XyChartSelection {
  readonly candidateCount: number;
  readonly mode: string;
  readonly rows: Rows;
  /** Also the rows that a client view hides. */
  readonly shapeRows?: RowMask;
}

/** What one chart type adds to the shared engine. */
export interface XyChart<Options extends XyEngineOptions, Renderer extends XyRendererLike> {
  /** Starts error messages, for example `Fast scatter`. */
  readonly name: string;
  readonly overlayClassName: string;
  /** Starts the test ids of the canvas and the overlay. */
  readonly testId: string;
  /** False while no single points are drawn that could get a marker. */
  canMarkPoints?(options: Options): boolean;
  /** Commands that only this chart has. */
  commands?(context: XyChartContext<Options, Renderer>): object;
  /** Supply missing axis ranges when opening a saved view or changing a subplot. */
  completeViewport?(options: Options, previous?: Options): XyViewport;
  /** A stream added rows. The ones before them are the same. */
  extendColumns?(previous: XyColumns, next: XyColumns): void;
  getFallbackRect?(hostElement: HTMLElement): DOMRect | undefined;
  /** Tells apart hovers of the same row. */
  getHoverKey?(hover: XyHoverEvent): string;
  /** Distance of the visual center of a point from its position. */
  getMarkerOffset?(options: Options, row: number): { xCssPx: number; yCssPx: number };
  /** Columns that a subplot shows on its Y axis. */
  getYKeys(plot: XyPlotSpec['plots'][number], yKey?: string): readonly string[];
  hoverAtPoint(
    request: { pointerCssX: number; pointerCssY: number; source: 'measure' | 'shift-hover' },
    context: XyChartContext<Options, Renderer>,
  ): XyChartHover;
  /** Describes a row that the app chose. By default the first column with a value in it. */
  hoverAtRow?(row: number, plotId: string, context: XyChartContext<Options, Renderer>): XyHoverEvent | null;
  /** Builds what a fast hover needs, or returns null when it is there. */
  prepareHover?(
    plotId: string, context: XyChartContext<Options, Renderer>, pointer: { pointerCssX: number; pointerCssY: number },
  ): Promise<unknown> | null;
  /** Selects what is drawn instead of single rows. Null means the rows inside the shape. */
  selectAggregates?(shape: XyChartShape, context: XyChartContext<Options, Renderer>): XyChartSelection | null;
  /** The same without blocking the page. Null once `isCurrent` is false. */
  selectAggregatesAsync?(
    shape: XyChartShape, context: XyChartContext<Options, Renderer>, isCurrent: () => boolean,
  ): Promise<XyChartSelection | null>;
  /** Another one means that a selection of the same shape can have other rows. */
  selectionMode?(options: Options): string;
  showsAggregates?(context: XyChartContext<Options, Renderer>): boolean;
  /** Additional fields of `getRenderSnapshot` and `getStateSnapshot`. */
  renderSnapshot?(context: XyChartContext<Options, Renderer>): object;
  stateSnapshot?(options: Options): object;
}
