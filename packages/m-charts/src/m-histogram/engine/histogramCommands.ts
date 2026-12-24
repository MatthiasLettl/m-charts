import type {
  HistogramAggregationSet,
  HistogramAxisMode,
  HistogramBinDescriptor,
  HistogramBinHit,
  HistogramBinSizeState,
  HistogramDragPanResult,
  HistogramHoverEvent,
  HistogramLayout,
  HistogramMeasurementEvent,
  HistogramPixelBounds,
  HistogramPlotRect,
  HistogramPlotSpec,
  HistogramPoint,
  HistogramRectangleZoomAxisModeStrategy,
  HistogramRectangleZoomResult,
  HistogramRendererRenderMetrics,
  HistogramSelectionResult,
  HistogramSelectionEvent,
  HistogramSelectionKind,
  HistogramViewport,
  HistogramViewportChangePhase,
  HistogramViewportChangeReason,
  HistogramWheelZoomResult,
} from '../core/index.js';
import type { PlotGestureEvent } from '../../plot-engine/core/index.js';
import type { HistogramOverlayDescriptor, HistogramOverlayKind } from './histogramOverlays.js';
import type {
  HistogramBrushEvent,
  HistogramBinSizeAdjustRequestEvent,
  HistogramViewportUndoRequestEvent,
} from './histogramEvents.js';
import type { HistogramCursorState, HistogramRenderSnapshot, HistogramStateSnapshot } from './histogramState.js';

export interface HistogramPlotCommands {
  /** Removes the hover and emits `hoverchange` with `null`. */
  clearHover(reason?: 'binding' | 'command' | 'pointer' | 'programmatic'): void;
  /** Removes all overlays, or only those of one kind. */
  clearOverlays(kind?: HistogramOverlayKind): void;
  /** Clears the selection and emits `selectionchange`. */
  clearSelection(kind?: HistogramSelectionKind): HistogramSelectionEvent | null;
  /** The bar under a point, or `null`. */
  getBinAtPoint(pointerCssX: number, pointerCssY: number): HistogramBinHit | null;
  /** The canvas the chart draws on. */
  getCanvas(): HTMLCanvasElement;
  /** The element the chart was created in. */
  getHostElement(): HTMLElement;
  /** The element above the canvas for your own HTML. */
  getOverlayElement(): HTMLDivElement;
  /** Current CSS-pixel layout of the host and its subplot rects. */
  getLayout(): HistogramLayout;
  /** All current overlays: boxes while dragging and those from `setOverlays`. */
  getOverlays(): readonly HistogramOverlayDescriptor[];
  /** The subplot under a point, or `null`. */
  getPlotRectAtPoint(pointerCssX: number, pointerCssY: number): HistogramPlotRect | null;
  /** What the last frame drew: viewport, sizes and render state. */
  getRenderSnapshot(): HistogramRenderSnapshot;
  /** Full-data fit bounds at the current bin sizes, without changing the viewport. */
  getDataViewport(): HistogramViewport;
  /** The plot spec currently in use, including any `update({ spec })`. */
  getSpec(): HistogramPlotSpec;
  /** The current state: viewport, selection, hover and options. */
  getStateSnapshot(): HistogramStateSnapshot;
  /** Emits a brush event. Custom bindings use it to report a drag. */
  emitBrushEvent(event: HistogramBrushEvent): void;
  /** Emits `gesture`. Default bindings call it for gestures mapped to `'event'`. */
  emitGesture(event: PlotGestureEvent): void;
  /** Finds the bar at a point, shows it as hovered and emits `hoverchange`. */
  hoverAtPoint(request: {
    pinned?: boolean;
    pointerCssX: number;
    pointerCssY: number;
    source: Exclude<HistogramHoverEvent['source'], 'programmatic'>;
  }): HistogramHoverEvent | null;
  /** Moves the visible range by a drag, starting from the range at its start. */
  panFromDrag(request: {
    axisMode?: HistogramAxisMode;
    currentPointerCssX: number;
    currentPointerCssY: number;
    startPointerCssX: number;
    startPointerCssY: number;
    startViewport: HistogramViewport;
    subplotId: string;
    updateCount?: number;
  }): HistogramDragPanResult | null;
  /** Lists the source rows of the selected bars. */
  materializeSelectionSourceIndices(): HistogramSelectionEvent | null;
  /** Lists the source rows of every visible bar. Costs time and memory on large data. */
  materializeVisibleMembership(): HistogramAggregationSet | null;
  /** The bars inside a lasso, without selecting them. */
  queryBinsInLasso(request: {
    points: readonly HistogramPoint[];
    subplotId?: string;
  }): HistogramSelectionResult | null;
  /** The bars inside a rectangle, without selecting them. */
  queryBinsInRectangle(request: {
    bounds: HistogramPixelBounds;
    subplotId?: string;
  }): HistogramSelectionResult | null;
  /** Draws now instead of on the next frame. */
  render(): HistogramRendererRenderMetrics | null;
  /** Emits `binsizeadjustrequest`. Your app decides on the new bin size. */
  requestBinSizeAdjust(request: {
    binSize?: HistogramBinSizeAdjustRequestEvent['binSize'];
    delta: number;
    source?: HistogramBinSizeAdjustRequestEvent['source'];
    subplotId?: string;
  }): void;
  /** Emits `viewportundorequest`. Your app keeps the history and sets the range. */
  requestViewportUndo(source?: HistogramViewportUndoRequestEvent['source']): void;
  /** Measures the host again. Size changes are normally noticed on their own. */
  resize(): void;
  /** Selects bars by index, descriptor or source rows. */
  selectBins(request: {
    binDescriptors?: readonly HistogramBinDescriptor[];
    binIndices?: readonly number[];
    kind?: HistogramSelectionKind;
    sourceIndices?: Uint32Array | readonly number[];
    subplotId?: string;
  }): HistogramSelectionEvent | null;
  /** Selects the bars inside a lasso. */
  selectLasso(request: {
    kind?: HistogramSelectionKind;
    points: readonly HistogramPoint[];
    subplotId?: string;
  }): HistogramSelectionEvent | null;
  /** Selects the bars inside a rectangle. */
  selectRectangle(request: {
    bounds: HistogramPixelBounds;
    kind?: HistogramSelectionKind;
    subplotId?: string;
  }): HistogramSelectionEvent | null;
  /** Changes the bin sizes and counts again. */
  setBinSizes(request: {
    binSizes: readonly HistogramBinSizeState[];
    materializeMembership?: boolean;
  }): HistogramAggregationSet | null;
  /** Sets the subplot that keyboard and tools act on. */
  setActivePlot(
    plotId: string | null,
    reason?: 'binding' | 'command' | 'pointer' | 'programmatic',
  ): void;
  /** Sets the mouse cursor over the chart. */
  setCursorState(
    cursor: HistogramCursorState,
    reason?: 'binding' | 'command' | 'pointer' | 'programmatic',
  ): void;
  /** Shows a measurement, or removes it with `null`. */
  setMeasurement(measurement: HistogramMeasurementEvent | null): void;
  /** Replaces your overlays, such as lines, regions and labels. */
  setOverlays(
    overlays: readonly HistogramOverlayDescriptor[],
    reason?: 'replace' | 'set',
  ): void;
  /** Shows this range and emits `viewportchange`. */
  setViewport(
    viewport: HistogramViewport,
    reason?: HistogramViewportChangeReason,
    phase?: HistogramViewportChangePhase,
  ): void;
  /** Zooms by a wheel step around a point. */
  zoomAtPointer(request: {
    axisMode?: HistogramAxisMode;
    deltaMode: number;
    deltaY: number;
    pointerCssX: number;
    pointerCssY: number;
  }): HistogramWheelZoomResult | null;
  /** Zooms to a dragged rectangle. */
  zoomToRectangle(request: {
    axisMode?: HistogramAxisMode;
    axisModeStrategy?: HistogramRectangleZoomAxisModeStrategy;
    currentPointerCssX: number;
    currentPointerCssY: number;
    plotRect: HistogramPlotRect;
    startPointerCssX: number;
    startPointerCssY: number;
    startedAt?: number;
  }): HistogramRectangleZoomResult | null;
}
