import type { PlotGestureEvent } from '../../plot-engine/core/index.js';
import type { XySelectionKind } from '../../xy-plot/core/types.js';
import type { XyCssPoint, XyCssRect } from '../../xy-plot/engine/overlays.js';
import type {
  MapBounds, MapHoverEvent, MapLegendItem, MapMarker, MapMeasurementEvent, MapPosition, MapSelectionEvent, MapViewport, ResolvedMapViewport,
} from '../core/types.js';
import type {
  MapBrushEvent, MapLayoutSnapshot, MapMarkerChangeEvent, MapSizeAdjustRequestEvent, MapViewportChangePhase, MapViewportChangeReason,
} from './mapEvents.js';
import type { MapOverlayDescriptor, MapOverlayKind } from './mapOverlays.js';
import type { MapCursorState, MapRenderSnapshot, MapStateSnapshot } from './mapState.js';

type CommandReason = 'binding' | 'command' | 'pointer' | 'programmatic';

export type MapLassoSelectionRequest = {
  /** `replace` by default. */
  kind?: XySelectionKind;
} & (
  | {
    /** Outline in degrees. */
    points: readonly MapPosition[];
  }
  | {
    /** Outline on the screen, which also fits rows with an altitude. */
    pixelPoints: readonly XyCssPoint[];
  }
);

export type MapRectangleSelectionRequest = {
  /** `replace` by default. */
  kind?: XySelectionKind;
} & (
  | {
    /** `x.max` is above 180 for an area that crosses the antimeridian. */
    bounds: MapBounds;
  }
  | {
    /** Rectangle on the screen, which also fits a turned or tilted map. */
    rect: XyCssRect;
  }
);

export interface MapAnimationOptions {
  /** 0 by default. Users who ask for less motion never see one. */
  readonly durationMs?: number;
}

export interface MapFitOptions extends MapAnimationOptions {
  /** Default 16. Only matters for a small area. */
  readonly maxZoom?: number;
  /** Space around the area in CSS pixels. Default 32. */
  readonly padding?: number;
}

export interface MapViewportMove {
  /** Degrees to add to the compass direction at the top, which turns the map to the left. */
  readonly bearingDelta?: number;
  /** The place on the ground below this point of the start view moves to `to`. */
  readonly from: { readonly x: number; readonly y: number };
  readonly phase?: MapViewportChangePhase;
  /** Degrees to tilt the map. */
  readonly pitchDelta?: number;
  readonly reason?: MapViewportChangeReason;
  /** The current view by default. */
  readonly startViewport?: MapViewport;
  readonly to?: { readonly x: number; readonly y: number };
  /** 1 doubles the scale. Without it, a move turns a small globe by its distance, and the ground may not follow exactly. */
  readonly zoomDelta?: number;
}

export interface MapPlotCommands {
  /** Moves a row to the middle without changing the scale. Null for a row without a position. */
  centerRow(request: MapAnimationOptions & { sourceIndex: number }): ResolvedMapViewport | null;
  /** Removes the hover and emits `hoverchange` with `null`. */
  clearHover(reason?: CommandReason): void;
  /** Removes all overlays, or only those of one kind. */
  clearOverlays(kind?: MapOverlayKind): void;
  /** Removes all pinned points. */
  clearPointMarkers(): void;
  /** Clears the selection and emits `selectionchange`. */
  clearSelection(kind?: XySelectionKind): MapSelectionEvent | null;
  /** Emits a brush event. Custom bindings use it to report a drag. */
  emitBrushEvent(event: MapBrushEvent): void;
  /** Emits `gesture`. The default bindings call it for gestures mapped to `'event'`. */
  emitGesture(event: PlotGestureEvent): void;
  /** Shows an area, or all rows without one. Null while there is nothing to show. */
  fitBounds(bounds?: MapBounds | null, options?: MapFitOptions): ResolvedMapViewport | null;
  /** The canvas the chart draws on. */
  getCanvas(): HTMLCanvasElement;
  /** The area of all visible positions. Null without any. */
  getDataBounds(): MapBounds | null;
  /** The element the chart was created in. */
  getHostElement(): HTMLElement;
  /** Current size and position of the map, in CSS pixels. */
  getLayout(): MapLayoutSnapshot;
  /** Label and color of every layer, or of every series in it. */
  getLegend(): readonly MapLegendItem[];
  /** The markers set with `setMarkers`. */
  getMarkers(): readonly MapMarker[];
  /** The element above the canvas for your own HTML. */
  getOverlayElement(): HTMLDivElement;
  /** The overlays set with `setOverlays`. */
  getOverlays(): readonly MapOverlayDescriptor[];
  /** What the last frame drew: viewport, sizes and render state. */
  getRenderSnapshot(): MapRenderSnapshot;
  /** The current state: viewport, selection, hover and options. */
  getStateSnapshot(): MapStateSnapshot;
  /** The visible area, for example to load only its data. Null while only the sky is visible. */
  getVisibleBounds(): MapBounds | null;
  /** Finds the row at a point, shows it as hovered and emits `hoverchange`. */
  hoverAtPoint(request: {
    pointerCssX: number;
    pointerCssY: number;
    source: Exclude<MapHoverEvent['source'], 'programmatic'>;
  }): MapHoverEvent | null;
  /** Changes position, scale, direction and tilt in one step, like two fingers do. */
  moveViewport(move: MapViewportMove): ResolvedMapViewport | null;
  /** Moves the visible range by a drag, starting from the range at its start. */
  panFromDrag(request: {
    currentPointerCssX: number;
    currentPointerCssY: number;
    startPointerCssX: number;
    startPointerCssY: number;
    startViewport: MapViewport;
  }): ResolvedMapViewport | null;
  /** Place of a position on the screen. `visible` is false behind the globe and the camera. */
  project(position: MapPosition, altitudeMeters?: number): { readonly visible: boolean; readonly xCssPx: number; readonly yCssPx: number };
  /** Draws now instead of on the next frame. */
  render(): void;
  /** Emits `sizeadjustrequest`. */
  requestSizeAdjust(request: Pick<MapSizeAdjustRequestEvent, 'delta'> & Partial<MapSizeAdjustRequestEvent>): void;
  /** Emits `viewportundorequest`. The application keeps the earlier views. */
  requestViewportUndo(source?: 'command' | 'keyboard' | 'pointer'): void;
  /** Measures the host again. Size changes are normally noticed on their own. */
  resize(): void;
  /** Sideways turns the map around its center, up and down tilts it. */
  rotateFromDrag(request: {
    currentPointerCssX: number;
    currentPointerCssY: number;
    startPointerCssX: number;
    startPointerCssY: number;
    startViewport: MapViewport;
  }): ResolvedMapViewport | null;
  /** Selects before it returns. The page waits meanwhile, see `selectLassoAsync`. */
  selectLasso(request: MapLassoSelectionRequest): MapSelectionEvent | null;
  /**
   * Selects the same rows as `selectLasso` without blocking the page. Resolves
   * with null and leaves the current selection alone when `signal` aborts, or
   * when the selection changes in another way or the plot is disposed before
   * the rows are known.
   */
  selectLassoAsync(request: MapLassoSelectionRequest & { signal?: AbortSignal }): Promise<MapSelectionEvent | null>;
  /** Selects before it returns. The page waits meanwhile, see `selectRectangleAsync`. */
  selectRectangle(request: MapRectangleSelectionRequest): MapSelectionEvent | null;
  /** Like `selectLassoAsync`, for a rectangle. */
  selectRectangleAsync(request: MapRectangleSelectionRequest & { signal?: AbortSignal }): Promise<MapSelectionEvent | null>;
  /** Sets the mouse cursor over the chart. */
  setCursorState(cursor: MapCursorState, reason?: CommandReason): void;
  /** Shows a source row as hovered, or none with `null`. */
  setHoverSourceIndex(sourceIndex: number | null): void;
  /** Moves a marker until the application sets its markers again. */
  setMarkerPosition(request: {
    /** Emits `markerchange`. */
    emit?: boolean;
    id: string;
    phase?: MapMarkerChangeEvent['phase'];
    position: MapPosition;
    previousPosition?: MapPosition;
    source?: MapMarkerChangeEvent['source'];
  }): boolean;
  /** Replaces the markers. */
  setMarkers(markers: readonly MapMarker[]): void;
  /** Shows a distance. `pointer` in CSS pixels tells which copy of the world it is on, when there is more than one. */
  setMeasurement(measurement: MapMeasurementEvent | null, pointer?: { readonly x: number; readonly y: number }): void;
  /** Replaces your overlays, such as lines, regions and labels. */
  setOverlays(overlays: readonly MapOverlayDescriptor[], reason?: 'replace' | 'set'): void;
  /** An animated change ends with one `commit`. */
  setViewport(
    viewport: MapBounds | MapViewport,
    reason?: MapViewportChangeReason,
    phase?: MapViewportChangePhase,
    options?: MapAnimationOptions,
  ): void;
  /** Pins a row, or removes its pin. Returns whether it is pinned now. */
  togglePointMarker(request: { sourceIndex: number }): boolean;
  /** The place below a point of the screen. Null in the sky and next to the globe. */
  unproject(xCssPx: number, yCssPx: number): MapPosition | null;
  /** Zooms by a wheel step around a point. */
  zoomAtPointer(request: {
    deltaMode: number;
    deltaY: number;
    phase?: MapViewportChangePhase;
    pointerCssX: number;
    pointerCssY: number;
  }): ResolvedMapViewport | null;
  /** Shows a rectangle of the screen as large as possible. Null when it is too small. */
  zoomToRectangle(request: MapAnimationOptions & {
    currentPointerCssX: number;
    currentPointerCssY: number;
    startPointerCssX: number;
    startPointerCssY: number;
  }): ResolvedMapViewport | null;
}
