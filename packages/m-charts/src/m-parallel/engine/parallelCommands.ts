import type { ParallelInspectionQuery } from '../core/inspection.js';
import type { InputModifiers, PlotGestureEvent } from '../../plot-engine/core/index.js';
import type {
  ParallelBrushIntervals,
  ParallelAxisViewports,
  ParallelParameter,
  ParallelWebgl2HoverDrawMetrics,
  ParallelWebgl2HoverUpdateMetrics,
  ParallelWebgl2RendererDrawMetrics,
} from '../core/index.js';
import type { ParallelFastTheme } from '../core/webglSegmentRenderer.js';
import type {
  ParallelFastHoverVisualState,
  ParallelFastInspectionState,
} from './types.js';
import type { ParallelFastRenderSnapshot, ParallelFastStateSnapshot } from './parallelState.js';
import type {
  ParallelFastBrushChangeReason,
  ParallelFastBrushCancelEvent,
  ParallelFastBrushEvent,
  ParallelFastInteractionSource,
  ParallelFastInspectionLookupSource,
  ParallelFastLayout,
  ParallelFastLineOpacityAdjustment,
} from './parallelEvents.js';
import type {
  ParallelFastOverlayDescriptor,
  ParallelFastOverlayKind,
} from './parallelOverlays.js';

export interface ParallelFastBrushCommandOptions {
  modifiers?: InputModifiers;
  reason?: ParallelFastBrushChangeReason;
  source?: ParallelFastInteractionSource;
}

export interface ParallelFastInspectionCommandOptions {
  lookupSource?: ParallelFastInspectionLookupSource;
  resolveMs?: number | null;
  source?: ParallelFastInteractionSource;
}

export interface ParallelFastLineOpacityAdjustCommandOptions {
  source?: ParallelFastInteractionSource;
}

export interface ParallelFastSelectionCommandOptions {
  source?: ParallelFastInteractionSource;
}

export interface ParallelFastAxisViewportCommandOptions {
  phase?: 'preview' | 'commit';
  reason?: 'pan' | 'reset' | 'set' | 'undo' | 'zoom' | 'stream' | 'fit';
  source?: ParallelFastInteractionSource;
}

export interface ParallelFastPlotCommands {
  /** The canvas the chart draws on. */
  getCanvas(): HTMLCanvasElement;
  /** The second canvas that shows the hovered line. */
  getHoverCanvas(): HTMLCanvasElement;
  /** The element the chart was created in. */
  getHostElement(): HTMLElement;
  /** Current host size and axis positions. Changes emit `layoutchange`. */
  getLayout(): ParallelFastLayout;
  /** All current overlays: boxes while dragging and those from `setOverlays`. */
  getOverlays(): readonly ParallelFastOverlayDescriptor[];
  /** What the last frame drew: viewport, sizes and render state. */
  getRenderSnapshot(): ParallelFastRenderSnapshot;
  /** The current state: viewport, selection, hover and options. */
  getStateSnapshot(): ParallelFastStateSnapshot;
  /** Removes all ranges from the axes. */
  clearBrushes(options?: ParallelFastBrushCommandOptions): void;
  /** Shows the full range of every axis again. */
  resetAxisViewports(options?: ParallelFastAxisViewportCommandOptions): void;
  /** Goes back to the previous axis ranges. */
  undoAxisViewport(options?: ParallelFastAxisViewportCommandOptions): void;
  /** Removes the row shown in detail. */
  clearInspection(options?: ParallelFastInspectionCommandOptions): void;
  /** Removes all overlays, or only those of one kind. */
  clearOverlays(kind?: ParallelFastOverlayKind): void;
  /** Sets the ranges on the axes and selects the matching rows. */
  commitBrushIntervals(
    brushIntervals: ParallelBrushIntervals,
    options?: ParallelFastBrushCommandOptions,
  ): void;
  /** Draws only the hovered line again. */
  drawHover(): ParallelWebgl2HoverDrawMetrics | null;
  /** Emits a brush event. Custom bindings use it to report a drag. */
  emitBrushEvent(event: ParallelFastBrushEvent | ParallelFastBrushCancelEvent): void;
  /** Emits `gesture`. Default bindings call it for gestures mapped to `'event'`. */
  emitGesture(event: PlotGestureEvent): void;
  /** Drop a brush preview and show the committed brushes again. The selection does not change. */
  cancelBrushPreview(options?: ParallelFastBrushCommandOptions): void;
  /** Shows ranges while the user drags, without a final selection. */
  previewBrushIntervals(
    brushIntervals: ParallelBrushIntervals,
    options?: ParallelFastBrushCommandOptions,
  ): void;
  /** Draws now instead of on the next frame. */
  render(): void;
  /** Emits a request for stronger or fainter lines. Your app applies it. */
  requestLineOpacityAdjustment(
    adjustment: ParallelFastLineOpacityAdjustment,
    options?: ParallelFastLineOpacityAdjustCommandOptions,
  ): void;
  /** Removes one range from an axis. */
  removeBrushInterval(
    axis: ParallelParameter,
    axisRangeIndex: number,
    options?: ParallelFastBrushCommandOptions,
  ): void;
  /** Finds the line nearest to a point. */
  resolveInspectionAtPoint(query: ParallelInspectionQuery): Promise<import('../core/index.js').ParallelNearestRecordResult | null> | null;
  /** Measures the host again. Size changes are normally noticed on their own. */
  resize(): void;
  /** Shows a source row as hovered, or none with `null`. */
  setHoverSourceIndex(sourceIndex: number | null): ParallelWebgl2HoverUpdateMetrics | null;
  /** Sets the hovered row and how it is drawn. */
  setHoverState(state: ParallelFastHoverVisualState): ParallelWebgl2HoverUpdateMetrics | null;
  /** Shows a row in detail, or none with `null`. */
  setInspection(
    inspection: ParallelFastInspectionState | null,
    options?: ParallelFastInspectionCommandOptions,
  ): void;
  /** Replaces your overlays, such as lines, regions and labels. */
  setOverlays(
    overlays: readonly ParallelFastOverlayDescriptor[],
    reason?: 'replace' | 'set',
  ): void;
  /** Highlights these source rows. */
  setPreselectedSourceIndices(sourceIndices: Uint32Array): void;
  /** Sets the visible range of one or more axes. */
  setAxisViewports(
    axisViewports: ParallelAxisViewports,
    options?: ParallelFastAxisViewportCommandOptions,
  ): void;
  /** Shows these source rows as selected. */
  setSelectedSourceIndices(
    sourceIndices: Uint32Array,
    options?: ParallelFastSelectionCommandOptions,
  ): void;
  /** Changes how strong the lines are drawn. */
  updateLineOpacityScale(lineOpacityScale: number): ParallelWebgl2RendererDrawMetrics | null;
  /** Changes the colors and draws again. */
  updateTheme(theme: ParallelFastTheme | undefined): {
    base: ParallelWebgl2RendererDrawMetrics | null;
    hover: ParallelWebgl2HoverDrawMetrics | null;
  };
}
