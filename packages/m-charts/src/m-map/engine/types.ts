import type { Disposable, Unsubscribe } from '../../plot-engine/core/index.js';
import type { GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import type { XyContextLifecycleHandlers, XyRendererLifecycleHandlers } from '../../xy-plot/engine/types.js';
import type { MapBasemap } from '../core/basemap.js';
import type { MapClientViewBinding } from '../core/clientView.js';
import type { MapRenderer, MapRendererOptions } from '../core/renderer.js';
import type {
  MapBounds, MapColumns, MapHoverEvent, MapLooks, MapMarker, MapMeasurementEvent, MapMetricsEvent, MapPlotSpec, MapSelectionEvent, MapViewport,
  ResolvedMapViewport,
} from '../core/types.js';
import type { MapPlotCommands } from './mapCommands.js';
import type {
  MapEngineEventName, MapEngineEvents, MapMarkerChangeEvent, MapViewportChangePhase, MapViewportChangeReason,
} from './mapEvents.js';
import type { MapSelectionMode } from './mapState.js';

export interface MapEngineOptions extends MapLooks {
  /** A map below the data, see `createMapLibreBasemap`. Creation-only. Empty by default. */
  basemap?: MapBasemap;
  /** CSS class of the canvas. */
  canvasClassName?: string;
  /** Accessible name of the canvas. */
  canvasLabel?: string;
  /** The data. Columns are used as they are and must not be changed afterwards. */
  columns: MapColumns;
  /** CSS class of the element the chart creates. */
  hostClassName?: string;
  /** Source row shown as hovered. */
  hoverSourceIndex?: number | null;
  /** Places with a pin above the data. */
  markers?: readonly MapMarker[];
  /** Default 22, or the limit of the basemap. */
  maxZoom?: number;
  /** Default 0, or the limit of the basemap. On a globe it applies at the equator and falls towards the poles, so that the smallest size stays the same. */
  minZoom?: number;
  /** What a selection gesture draws. Default `select`, a rectangle. */
  mode?: MapSelectionMode;
  /** Called with every `hoverchange`. */
  onHoverChange?: (hover: MapHoverEvent | null) => void;
  /** Called with every `markerchange`. */
  onMarkerChange?: (event: MapMarkerChangeEvent) => void;
  /** Called with every `measurementchange`. */
  onMeasurementChange?: (measurement: MapMeasurementEvent | null) => void;
  /** Called with every `metrics`. */
  onMetrics?: (metrics: MapMetricsEvent) => void;
  /** Called with every `selectionchange`. */
  onSelectionChange?: (selection: MapSelectionEvent) => void;
  /** Called with every `viewportchange`. */
  onViewportChange?: (
    viewport: ResolvedMapViewport, reason: MapViewportChangeReason, phase: MapViewportChangePhase,
  ) => void;
  /** CSS class of the overlay element. */
  overlayClassName?: string;
  /** Source rows shown as selected. */
  selectedSourceIndices?: Uint32Array;
  /** What to draw: subplots, axes and layers. */
  spec: MapPlotSpec;
  /** The view of the basemap by default, or all rows without a basemap. */
  viewport?: MapBounds | MapViewport;
}

export interface MapPlotOptions extends MapEngineOptions {
  /** Creation-only pipeline over resident source rows. */
  clientView?: MapClientViewBinding;
  /** Keeps the pixels for `toDataURL()`. WebGL2 only. */
  preserveDrawingBuffer?: boolean;
}

export type MapPlotUpdateOptions = Partial<Omit<
  MapEngineOptions, 'basemap' | 'canvasClassName' | 'canvasLabel' | 'hostClassName' | 'overlayClassName'
>>;

export type MapBinding =
  | ((plot: MapPlotInstance) => Disposable | (() => void) | void)
  | { attach(plot: MapPlotInstance): Disposable | (() => void) | void };

export interface MapPlotInstance extends Disposable {
  readonly canvas: HTMLCanvasElement;
  readonly commands: MapPlotCommands;
  readonly hostElement: HTMLElement;
  readonly overlayElement: HTMLDivElement;
  dispose(): void;
  /** GPU behind the WebGL2 renderer. */
  getGpuInfo?(): GpuInfo;
  on<K extends MapEngineEventName>(event: K, handler: (payload: MapEngineEvents[K]) => void): Unsubscribe;
  update(options: MapPlotUpdateOptions): void;
  use(binding: MapBinding): Disposable;
}

/** @internal What a renderer brings to the engine. */
export interface MapEngineBackend {
  readonly asynchronousReady?: boolean;
  readonly canvasClassName: string;
  readonly canvasLabel: string;
  readonly canvasRenderer: string;
  readonly contextLostMessage?: string;
  readonly hostClassName: string;
  attachContextLifecycle?(canvas: HTMLCanvasElement, handlers: XyContextLifecycleHandlers): Disposable;
  createRenderer(options: MapRendererOptions, lifecycle: XyRendererLifecycleHandlers): MapRenderer;
}
