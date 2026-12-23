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
  /** All columns of the subplot when omitted. */
  yKey?: string;
};

export type XyRectangleSelectionRequest = {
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
  clearHover(reason?: 'binding' | 'command' | 'pointer' | 'programmatic'): void;
  clearPointMarkers(): void;
  clearSelection(kind?: XySelectionKind): XySelectionEvent | null;
  clearOverlays(kind?: XyOverlayKind): void;
  getCanvas(): HTMLCanvasElement;
  getHostElement(): HTMLElement;
  getOverlayElement(): HTMLDivElement;
  getOverlays(): readonly XyOverlayDescriptor[];
  getReferenceLineAtPoint(request: {
    draggableOnly?: boolean;
    hitToleranceCssPx?: number;
    pointerCssX: number;
    pointerCssY: number;
  }): XyReferenceLineHit | null;
  getReferenceLines(): readonly XyReferenceLine[];
  /** Plot, navigator and axis geometry for the current host size and options. */
  getLayout(): XyLayoutSnapshot;
  getPlotRectAtPoint(pointerCssX: number, pointerCssY: number): XyPlotRect | null;
  getPlotXKey(): string | null;
  getPlotYKey(plotId: string): string | null;
  /** Every column of a subplot, which can show several lines. */
  getPlotYKeys?(plotId: string): readonly string[];
  getNavigatorRect(): XyPlotRect | null;
  getNavigatorWindowPixels(widthCssPx: number): { leftCssPx: number; widthCssPx: number };
  getRenderSnapshot(): XyRenderSnapshot;
  getStateSnapshot(): XyStateSnapshot;
  emitBrushEvent(event: XyBrushEvent): void;
  /** Emits `gesture`. Default bindings call it for gestures mapped to `'event'`. */
  emitGesture(event: PlotGestureEvent): void;
  render(): void;
  requestViewportUndo(source?: 'command' | 'keyboard' | 'pointer'): void;
  resize(): void;
  setActivePlot(
    plotId: string | null,
    reason?: 'binding' | 'command' | 'pointer' | 'programmatic',
  ): void;
  setCursorState(
    cursor: XyCursorState,
    reason?: 'binding' | 'command' | 'pointer' | 'programmatic',
  ): void;
  setHoverSourceIndex(sourceIndex: number | null): void;
  setOverlays(
    overlays: readonly XyOverlayDescriptor[],
    reason?: 'replace' | 'set',
  ): void;
  requestReferenceLineCreate(request: {
    pointerCssX: number;
    pointerCssY: number;
    source?: 'pointer' | 'programmatic';
  }): XyReferenceLineCreateRequestEvent | null;
  setReferenceLineHover(request: {
    detailsVisible?: boolean;
    hit: XyReferenceLineHit;
    pointerCssX: number;
    pointerCssY: number;
  } | null): XyReferenceLineHoverEvent | null;
  setReferenceLines(lines: readonly XyReferenceLine[]): void;
  setReferenceLineValue(request: {
    emit?: boolean;
    id: string;
    phase?: XyReferenceLineChangePhase;
    previousValue?: number;
    source?: XyReferenceLineChangeSource;
    value: number;
  }): boolean;
  togglePointMarker(request: { sourceIndex: number }): boolean;
  setViewport(
    viewport: XyViewport,
    reason?: XyViewportChangeReason,
    phase?: XyViewportChangePhase,
  ): void;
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
  dragNavigator(request: {
    currentPointerCssX: number;
    edge: 'max' | 'min' | null;
    startPointerCssX: number;
    startWindow: XyRange;
    updateCount?: number;
    widthCssPx: number;
  }): XyRange | null;
  setMeasurement(measurement: XyMeasurementEvent | null): void;
  /** Selects before it returns. The page waits meanwhile, see `selectLassoAsync`. */
  selectLasso(request: XyLassoSelectionRequest): XySelectionEvent | null;
  /**
   * Selects the same rows as `selectLasso` without blocking the page, on the
   * GPU with the WebGPU renderer. Resolves with null and leaves the current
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
