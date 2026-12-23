import type {
  FastScatterAggregationSet,
  FastScatterAxisMode,
  FastScatterDragPanResult,
  FastScatterEasterEggPlaybackOptions,
  FastScatterHoverEvent,
  FastScatterMeasurementEvent,
  FastScatterPlotRect,
  FastScatterRange,
  FastScatterRectangleZoomAxisModeStrategy,
  FastScatterRectangleZoomResult,
  FastScatterSelectionEvent,
  FastScatterSelectionKind,
  FastScatterSelectionPoint,
  FastScatterHeatmapPalette,
  FastScatterViewport,
  FastScatterViewportChangeReason,
  FastScatterViewportChangePhase,
  FastScatterVisualizationMode,
  FastScatterWheelZoomResult,
} from '../core/index.js';
import type { PlotGestureEvent } from '../../plot-engine/core/index.js';
import type { FastScatterOverlayDescriptor, FastScatterOverlayKind } from './scatterOverlays.js';
import type { FastScatterBrushEvent, FastScatterLayoutSnapshot } from './scatterEvents.js';
import type {
  FastScatterReferenceLine,
  FastScatterReferenceLineChangePhase,
  FastScatterReferenceLineChangeSource,
  FastScatterReferenceLineCreateRequestEvent,
  FastScatterReferenceLineHit,
  FastScatterReferenceLineHoverEvent,
} from './scatterReferenceLines.js';
import type {
  FastScatterCursorState,
  FastScatterRenderSnapshot,
  FastScatterStateSnapshot,
} from './scatterState.js';

// Types and not interfaces: they stay assignable to `Record<string, unknown>`.
export type FastScatterLassoSelectionRequest = {
  /** `replace` by default. */
  kind?: FastScatterSelectionKind;
  pixelPoints?: readonly { xCssPx: number; yCssPx: number }[];
  plotId: string;
  /** Outline in data coordinates. */
  points: readonly FastScatterSelectionPoint[];
  yKey: string;
};

export type FastScatterRectangleSelectionRequest = {
  bounds: {
    x: { max: number; min: number };
    y: { max: number; min: number };
    yKey: string;
  };
  /** `replace` by default. */
  kind?: FastScatterSelectionKind;
  plotId: string;
};

export interface FastScatterPlotCommands {
  clearHover(reason?: 'binding' | 'command' | 'pointer' | 'programmatic'): void;
  clearPointMarkers(): void;
  clearSelection(kind?: FastScatterSelectionKind): FastScatterSelectionEvent | null;
  clearOverlays(kind?: FastScatterOverlayKind): void;
  getAggregation(): FastScatterAggregationSet | null;
  getCanvas(): HTMLCanvasElement;
  getHostElement(): HTMLElement;
  getOverlayElement(): HTMLDivElement;
  getOverlays(): readonly FastScatterOverlayDescriptor[];
  getReferenceLineAtPoint(request: {
    draggableOnly?: boolean;
    hitToleranceCssPx?: number;
    pointerCssX: number;
    pointerCssY: number;
  }): FastScatterReferenceLineHit | null;
  getReferenceLines(): readonly FastScatterReferenceLine[];
  /** Plot, navigator and axis geometry for the current host size and options. */
  getLayout(): FastScatterLayoutSnapshot;
  getPlotRectAtPoint(pointerCssX: number, pointerCssY: number): FastScatterPlotRect | null;
  getPlotXKey(): string | null;
  getPlotYKey(plotId: string): string | null;
  getNavigatorRect(): FastScatterPlotRect | null;
  getNavigatorWindowPixels(widthCssPx: number): { leftCssPx: number; widthCssPx: number };
  getRenderSnapshot(): FastScatterRenderSnapshot;
  getStateSnapshot(): FastScatterStateSnapshot;
  emitBrushEvent(event: FastScatterBrushEvent): void;
  /** Emits `gesture`. Default bindings call it for gestures mapped to `'event'`. */
  emitGesture(event: PlotGestureEvent): void;
  playEasterEgg(options?: FastScatterEasterEggPlaybackOptions): boolean;
  render(): void;
  requestHeatmapBinSizeAdjust(request: {
    delta: number;
    heatmapBinSizePx?: number;
    palette?: FastScatterHeatmapPalette;
    source?: 'command' | 'keyboard' | 'wheel';
  }): void;
  requestPointSizeAdjust(request: {
    delta: number;
    mode?: FastScatterVisualizationMode;
    pointSizeScale?: number;
    source?: 'command' | 'keyboard' | 'wheel';
  }): void;
  requestViewportUndo(source?: 'command' | 'keyboard' | 'pointer'): void;
  resize(): void;
  setActivePlot(
    plotId: string | null,
    reason?: 'binding' | 'command' | 'pointer' | 'programmatic',
  ): void;
  setCursorState(
    cursor: FastScatterCursorState,
    reason?: 'binding' | 'command' | 'pointer' | 'programmatic',
  ): void;
  setHoverSourceIndex(sourceIndex: number | null): void;
  setOverlays(
    overlays: readonly FastScatterOverlayDescriptor[],
    reason?: 'replace' | 'set',
  ): void;
  requestReferenceLineCreate(request: {
    pointerCssX: number;
    pointerCssY: number;
    source?: 'pointer' | 'programmatic';
  }): FastScatterReferenceLineCreateRequestEvent | null;
  setReferenceLineHover(request: {
    detailsVisible?: boolean;
    hit: FastScatterReferenceLineHit;
    pointerCssX: number;
    pointerCssY: number;
  } | null): FastScatterReferenceLineHoverEvent | null;
  setReferenceLines(lines: readonly FastScatterReferenceLine[]): void;
  setReferenceLineValue(request: {
    emit?: boolean;
    id: string;
    phase?: FastScatterReferenceLineChangePhase;
    previousValue?: number;
    source?: FastScatterReferenceLineChangeSource;
    value: number;
  }): boolean;
  togglePointMarker(request: { sourceIndex: number }): boolean;
  setViewport(
    viewport: FastScatterViewport,
    reason?: FastScatterViewportChangeReason,
    phase?: FastScatterViewportChangePhase,
  ): void;
  panFromDrag(request: {
    axisMode: FastScatterAxisMode;
    currentPointerCssX: number;
    currentPointerCssY: number;
    plotId: string;
    startPointerCssX: number;
    startPointerCssY: number;
    startViewport: FastScatterViewport;
    updateCount?: number;
  }): FastScatterDragPanResult | null;
  hoverAtPoint(request: {
    pointerCssX: number;
    pointerCssY: number;
    source: Exclude<FastScatterHoverEvent['source'], 'programmatic'>;
  }): FastScatterHoverEvent | null;
  dragNavigator(request: {
    currentPointerCssX: number;
    edge: 'max' | 'min' | null;
    startPointerCssX: number;
    startWindow: FastScatterRange;
    updateCount?: number;
    widthCssPx: number;
  }): FastScatterRange | null;
  setMeasurement(measurement: FastScatterMeasurementEvent | null): void;
  /** Selects before it returns. The page waits meanwhile, see `selectLassoAsync`. */
  selectLasso(request: FastScatterLassoSelectionRequest): FastScatterSelectionEvent | null;
  /**
   * Selects the same rows as `selectLasso` without blocking the page, on the
   * GPU with the WebGPU renderer. Resolves with null and leaves the current
   * selection alone when `signal` aborts, or when the selection changes in
   * another way or the plot is disposed before the rows are known.
   */
  selectLassoAsync(
    request: FastScatterLassoSelectionRequest & { signal?: AbortSignal },
  ): Promise<FastScatterSelectionEvent | null>;
  /** Selects before it returns. The page waits meanwhile, see `selectRectangleAsync`. */
  selectRectangle(request: FastScatterRectangleSelectionRequest): FastScatterSelectionEvent | null;
  /** Like `selectLassoAsync`, for a rectangle in data coordinates. */
  selectRectangleAsync(
    request: FastScatterRectangleSelectionRequest & { signal?: AbortSignal },
  ): Promise<FastScatterSelectionEvent | null>;
  zoomToRectangle(request: {
    axisMode: FastScatterAxisMode;
    axisModeStrategy?: FastScatterRectangleZoomAxisModeStrategy;
    currentPointerCssX: number;
    currentPointerCssY: number;
    plotRect: FastScatterPlotRect;
    startPointerCssX: number;
    startPointerCssY: number;
    startedAt?: number;
  }): FastScatterRectangleZoomResult | null;
  zoomAtPointer(request: {
    axisMode: FastScatterAxisMode;
    deltaMode: number;
    deltaX?: number;
    deltaY: number;
    pointerCssX: number;
    pointerCssY: number;
    phase?: FastScatterViewportChangePhase;
  }): FastScatterWheelZoomResult | null;
}
