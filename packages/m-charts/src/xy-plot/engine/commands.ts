import type { PlotGestureEvent } from '../../plot-engine/core/index.js';
import type {
  XyAxisMode, XyDragPanResult, XyHoverEvent, XyMeasurementEvent, XyPlotRect, XyRange, XyRectangleZoomAxisModeStrategy,
  XyRectangleZoomResult, XySelectionEvent, XySelectionKind, XySelectionPoint, XyViewport, XyViewportChangePhase,
  XyViewportChangeReason, XyWheelZoomResult,
} from '../core/index.js';
import type { XyBrushEvent, XyLayoutSnapshot } from './events.js';
import type { XyOverlayDescriptor, XyOverlayKind } from './overlays.js';
import type {
  XyReferenceLine, XyReferenceLineChangePhase, XyReferenceLineChangeSource, XyReferenceLineCreateRequestEvent,
  XyReferenceLineHit, XyReferenceLineHoverEvent,
} from './referenceLines.js';
import type { XyCursorState, XyRenderSnapshot, XyStateSnapshot } from './state.js';

// Types and not interfaces: they stay assignable to `Record<string, unknown>`.
export type XyLassoSelectionRequest = {
  /** `replace` by default. */
  kind?: XySelectionKind;
  pixelPoints?: readonly { xCssPx: number; yCssPx: number }[];
  plotId: string;
  /** Outline in data coordinates. */
  points: readonly XySelectionPoint[];
  /** Limit the shape to this Y axis, using its own coordinates. Omit to project it from the primary axis across all scales. */
  yAxisId?: string;
  /** All columns of the subplot when omitted. */
  yKey?: string;
};

/** @internal A pointer gesture also limits the search to the visible part of the plotted outline. */
export type XyPointerLasso = XyLassoSelectionRequest & {
  plotBounds?: XyRectangleSelectionRequest['bounds'];
};

export type XyRectangleSelectionRequest = {
  /** Limit the shape to this Y axis, using its own coordinates. Omit to project it from the primary axis across all scales. */
  yAxisId?: string;
  bounds: {
    x: { max: number; min: number };
    y: { max: number; min: number };
    /** All columns of the subplot when omitted. */
    yKey?: string;
  };
  /** `replace` by default. */
  kind?: XySelectionKind;
  plotId: string;
};

export interface XyPlotCommands {
  /** Removes the hover and emits `hoverchange` with `null`. */
  clearHover(reason?: 'binding' | 'command' | 'pointer' | 'programmatic'): void;
  /** Removes all pinned points. */
  clearPointMarkers(): void;
  /** Clears the selection and emits `selectionchange`. */
  clearSelection(kind?: XySelectionKind): XySelectionEvent | null;
  /** Removes all overlays, or only those of one kind. */
  clearOverlays(kind?: XyOverlayKind): void;
  /** The canvas the chart draws on. */
  getCanvas(): HTMLCanvasElement;
  /** The element the chart was created in. */
  getHostElement(): HTMLElement;
  /** The element above the canvas for your own HTML. */
  getOverlayElement(): HTMLDivElement;
  /** All current overlays: boxes while dragging, reference lines and those from `setOverlays`. */
  getOverlays(): readonly XyOverlayDescriptor[];
  /** The reference line under a point, or `null`. */
  getReferenceLineAtPoint(request: {
    draggableOnly?: boolean;
    hitToleranceCssPx?: number;
    pointerCssX: number;
    pointerCssY: number;
  }): XyReferenceLineHit | null;
  /** The current reference lines. */
  getReferenceLines(): readonly XyReferenceLine[];
  /** Plot, navigator and axis geometry for the current host size and options. */
  getLayout(): XyLayoutSnapshot;
  /** The subplot under a point, or `null`. */
  getPlotRectAtPoint(pointerCssX: number, pointerCssY: number): XyPlotRect | null;
  /** Name of the x column. */
  getPlotXKey(): string | null;
  /** Name of the y column of a subplot. */
  getPlotYKey(plotId: string): string | null;
  /** Every column of a subplot, which can show several lines. */
  getPlotYKeys?(plotId: string, yAxisId?: string): readonly string[];
  /** Position of the navigator below the chart, or `null` when it is off. */
  getNavigatorRect(): XyPlotRect | null;
  /** Position and width of the visible range inside the navigator. */
  getNavigatorWindowPixels(widthCssPx: number): { leftCssPx: number; widthCssPx: number };
  /** What the last frame drew: viewport, sizes and render state. */
  getRenderSnapshot(): XyRenderSnapshot;
  getStateSnapshot(): XyStateSnapshot;
  /** Emits a brush event. Custom bindings use it to report a drag. */
  emitBrushEvent(event: XyBrushEvent): void;
  /** Emits `gesture`. Default bindings call it for gestures mapped to `'event'`. */
  emitGesture(event: PlotGestureEvent): void;
  /** Draws now instead of on the next frame. */
  render(): void;
  /** Emits `viewportundorequest`. Your app keeps the history and sets the range. */
  requestViewportUndo(source?: 'command' | 'keyboard' | 'pointer'): void;
  /** Measures the host again. Size changes are normally noticed on their own. */
  resize(): void;
  /** Sets the subplot that keyboard and tools act on. */
  setActivePlot(
    plotId: string | null,
    reason?: 'binding' | 'command' | 'pointer' | 'programmatic',
  ): void;
  /** Sets the mouse cursor over the chart. */
  setCursorState(
    cursor: XyCursorState,
    reason?: 'binding' | 'command' | 'pointer' | 'programmatic',
  ): void;
  /** Shows a source row as hovered, or none with `null`. */
  setHoverSourceIndex(sourceIndex: number | null): void;
  /** Replaces your overlays, such as lines, regions and labels. */
  setOverlays(
    overlays: readonly XyOverlayDescriptor[],
    reason?: 'replace' | 'set',
  ): void;
  /** Emits `referencelinecreaterequest`. Your app adds the line. */
  requestReferenceLineCreate(request: {
    pointerCssX: number;
    pointerCssY: number;
    source?: 'pointer' | 'programmatic';
  }): XyReferenceLineCreateRequestEvent | null;
  /** Shows a reference line as hovered. */
  setReferenceLineHover(request: {
    detailsVisible?: boolean;
    hit: XyReferenceLineHit;
    pointerCssX: number;
    pointerCssY: number;
  } | null): XyReferenceLineHoverEvent | null;
  /** Replaces the reference lines. */
  setReferenceLines(lines: readonly XyReferenceLine[]): void;
  /** Moves a reference line. */
  setReferenceLineValue(request: {
    emit?: boolean;
    id: string;
    phase?: XyReferenceLineChangePhase;
    previousValue?: number;
    source?: XyReferenceLineChangeSource;
    value: number;
  }): boolean;
  /** Pins a row, or removes its pin. Returns whether it is pinned now. */
  togglePointMarker(request: { sourceIndex: number }): boolean;
  /** Shows this range and emits `viewportchange`. */
  setViewport(
    viewport: XyViewport,
    reason?: XyViewportChangeReason,
    phase?: XyViewportChangePhase,
  ): void;
  /** Moves the visible range by a drag, starting from the range at its start. */
  panFromDrag(request: {
    axisMode: XyAxisMode;
    currentPointerCssX: number;
    currentPointerCssY: number;
    plotId: string;
    startPointerCssX: number;
    startPointerCssY: number;
    startViewport: XyViewport;
    updateCount?: number;
  }): XyDragPanResult | null;
  hoverAtPoint(request: {
    pointerCssX: number;
    pointerCssY: number;
    source: Exclude<XyHoverEvent['source'], 'programmatic'>;
  }): XyHoverEvent | null;
  /** Moves or resizes the visible range by a drag in the navigator. */
  dragNavigator(request: {
    currentPointerCssX: number;
    edge: 'max' | 'min' | null;
    startPointerCssX: number;
    startWindow: XyRange;
    updateCount?: number;
    widthCssPx: number;
  }): XyRange | null;
  /** Shows a measurement, or removes it with `null`. */
  setMeasurement(measurement: XyMeasurementEvent | null): void;
  /** Selects before it returns. The page waits meanwhile, see `selectLassoAsync`. */
  selectLasso(request: XyLassoSelectionRequest): XySelectionEvent | null;
  /**
   * Selects the same rows as `selectLasso` without blocking the page. Large
   * scatter plots use the GPU for it with WebGPU. Resolves with null and leaves the current
   * selection alone when `signal` aborts, or when the selection changes in
   * another way or the plot is disposed before the rows are known.
   */
  selectLassoAsync(
    request: XyLassoSelectionRequest & { signal?: AbortSignal },
  ): Promise<XySelectionEvent | null>;
  /** Selects before it returns. The page waits meanwhile, see `selectRectangleAsync`. */
  selectRectangle(request: XyRectangleSelectionRequest): XySelectionEvent | null;
  /** Like `selectLassoAsync`, for a rectangle in data coordinates. */
  selectRectangleAsync(
    request: XyRectangleSelectionRequest & { signal?: AbortSignal },
  ): Promise<XySelectionEvent | null>;
  /** Zooms to a dragged rectangle. */
  zoomToRectangle(request: {
    axisMode: XyAxisMode;
    axisModeStrategy?: XyRectangleZoomAxisModeStrategy;
    currentPointerCssX: number;
    currentPointerCssY: number;
    plotRect: XyPlotRect;
    startPointerCssX: number;
    startPointerCssY: number;
    startedAt?: number;
  }): XyRectangleZoomResult | null;
  /** Zooms by a wheel step around a point. */
  zoomAtPointer(request: {
    axisMode: XyAxisMode;
    deltaMode: number;
    deltaX?: number;
    deltaY: number;
    pointerCssX: number;
    pointerCssY: number;
    phase?: XyViewportChangePhase;
  }): XyWheelZoomResult | null;
}
