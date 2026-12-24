import type { BrushEventBase, PlotGestureEvent } from '../../plot-engine/core/index.js';
import type { XyEncodedAxis } from '../../xy-plot/core/encodedAxis.js';
import type { XyRange, XyViewportChangePhase, XyViewportChangeReason } from '../../xy-plot/core/types.js';
import type { XyBrushDefaultAction, XyContextEvent, XyRenderStateEvent, XyViewportUndoRequestEvent } from '../../xy-plot/engine/events.js';
import type {
  MapHoverEvent, MapMarker, MapMeasurementEvent, MapMetricsEvent, MapPlotSpec, MapPosition, MapSelectionEvent, ResolvedMapViewport,
} from '../core/types.js';
import type { MapOverlayDescriptor } from './mapOverlays.js';
import type { MapCursorState } from './mapState.js';

export type MapViewportChangePhase = XyViewportChangePhase;
/** `basemap` for a map that moved on its own. */
export type MapViewportChangeReason = Exclude<XyViewportChangeReason, 'navigator'> | 'basemap' | 'rotate';

export interface MapViewportChangeEvent {
  phase: MapViewportChangePhase;
  reason: MapViewportChangeReason;
  viewport: ResolvedMapViewport;
}

/** The view of a frame that the renderer just drew. Elements above the map follow this event. */
export interface MapViewportRenderEvent {
  viewport: ResolvedMapViewport;
}

export interface MapLayoutSnapshot {
  /** Encoded metadata from the plotted columns, keyed by column. */
  readonly axisByColumn?: Readonly<Record<string, XyEncodedAxis>>;
  readonly heightCssPx: number;
  readonly spec: MapPlotSpec;
  readonly viewport: ResolvedMapViewport;
  readonly widthCssPx: number;
}

export interface MapLayoutChangeEvent {
  layout: MapLayoutSnapshot;
  /** `data` for appended batches, `resize` for the host and `update` for `update()`. */
  reason: 'data' | 'resize' | 'update';
}

export interface MapCursorChangeEvent {
  cursor: MapCursorState;
  previousCursor: MapCursorState;
  reason: 'binding' | 'command' | 'pointer' | 'programmatic';
}

export interface MapOverlayChangeEvent {
  overlays: readonly MapOverlayDescriptor[];
  reason: 'clear' | 'replace' | 'set';
}

export interface MapSizeAdjustRequestEvent {
  /** 1 asks for larger points and wider lines, -1 for smaller ones. */
  delta: number;
  sizeScale: number;
  source: 'command' | 'keyboard' | 'wheel';
}

export interface MapBrushTarget {
  readonly parameterKey: string;
  readonly plotId: string;
  readonly xParameterKey: string;
  readonly yKey: string;
}

export interface MapBrushRange {
  readonly parameter: XyRange;
  /** Outline in degrees. */
  readonly points: readonly MapPosition[];
  readonly x: XyRange;
  readonly y: XyRange;
}

export type MapBrushEvent = BrushEventBase<MapBrushTarget, MapBrushRange, XyBrushDefaultAction>;

export interface MapMarkerChangeEvent {
  readonly id: string;
  /** With the new position. */
  readonly marker: MapMarker;
  readonly phase: 'cancel' | 'commit' | 'preview' | 'start';
  readonly previousPosition: MapPosition;
  readonly source: 'keyboard' | 'pointer' | 'programmatic';
}

export interface MapEngineEvents {
  /** A drag was cancelled. The selection stays as it was. */
  brushcancel: MapBrushEvent & { phase: 'cancel' };
  /** A drag ended. */
  brushcommit: MapBrushEvent & { phase: 'commit' };
  /** A drag moved. */
  brushpreview: MapBrushEvent & { phase: 'preview' };
  /** A drag started. */
  brushstart: MapBrushEvent & { phase: 'start' };
  /** The browser took the graphics context away. The chart restores itself. */
  contextlost: XyContextEvent;
  /** The graphics context is back and the chart was drawn again. */
  contextrestored: XyContextEvent;
  /** The mouse cursor over the chart changed. */
  cursorchange: MapCursorChangeEvent;
  /** Gestures that the default bindings map to `'event'`. */
  gesture: PlotGestureEvent;
  /** Another row is hovered, or none (`null`). */
  hoverchange: MapHoverEvent | null;
  /** The size or position of the chart's areas changed. */
  layoutchange: MapLayoutChangeEvent;
  /** A marker is being moved or was moved. */
  markerchange: MapMarkerChangeEvent;
  /** The measurement changed or was removed (`null`). */
  measurementchange: MapMeasurementEvent | null;
  /** Timings of the last draw, for diagnostics. */
  metrics: MapMetricsEvent;
  /** The overlays changed. */
  overlaychange: MapOverlayChangeEvent;
  /** Same as `renderstatechange`. */
  renderstate: XyRenderStateEvent;
  /** Drawing started, finished or failed. */
  renderstatechange: XyRenderStateEvent;
  /** The selected rows changed. */
  selectionchange: MapSelectionEvent;
  /** The user asked for larger or smaller points. */
  sizeadjustrequest: MapSizeAdjustRequestEvent;
  /** The visible range changed, by the user or by a command. */
  viewportchange: MapViewportChangeEvent;
  /** A frame with a new visible range was drawn. Keep your own HTML in sync with it. */
  viewportrender: MapViewportRenderEvent;
  /** The user asked to go back to the previous range. */
  viewportundorequest: XyViewportUndoRequestEvent;
}

export type MapEngineEventName = keyof MapEngineEvents & string;

export type {
  XyContextEvent as MapContextEvent,
  XyRenderStateEvent as MapRenderStateEvent,
  XyViewportUndoRequestEvent as MapViewportUndoRequestEvent,
} from '../../xy-plot/engine/events.js';
