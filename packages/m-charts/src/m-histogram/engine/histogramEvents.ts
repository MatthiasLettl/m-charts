import type {
  BrushDefaultAction,
  BrushEventBase,
  BrushNumericRange,
  PlotGestureEvent,
} from '../../plot-engine/core/index.js';
import type {
  HistogramBinDescriptor,
  HistogramLayout,
  HistogramBinSizeState,
  HistogramHoverEvent,
  HistogramMeasurementEvent,
  HistogramMetricsEvent,
  HistogramSelectionEvent,
  HistogramViewport,
  HistogramViewportChangePhase,
  HistogramViewportChangeReason,
} from '../core/index.js';
import type { HistogramOverlayDescriptor } from './histogramOverlays.js';
import type { HistogramCursorState, HistogramRenderState } from './histogramState.js';

export interface HistogramRenderStateEvent {
  readonly message?: string;
  readonly state: HistogramRenderState;
}

export interface HistogramViewportChangeEvent {
  readonly phase: HistogramViewportChangePhase;
  readonly reason: HistogramViewportChangeReason;
  readonly viewport: HistogramViewport;
}

/** Emitted after a resize, an `update()` or a bin size change, which can move plot rects or ranges. */
export interface HistogramLayoutChangeEvent {
  readonly layout: HistogramLayout;
  readonly reason: 'binsizes' | 'resize' | 'update';
}

export interface HistogramActivePlotChangeEvent {
  readonly plotId: string | null;
  readonly previousPlotId: string | null;
  readonly reason: 'binding' | 'command' | 'pointer' | 'programmatic';
}

export interface HistogramCursorChangeEvent {
  readonly cursor: HistogramCursorState;
  readonly previousCursor: HistogramCursorState;
  readonly reason: 'binding' | 'command' | 'pointer' | 'programmatic';
}

export interface HistogramOverlayChangeEvent {
  readonly overlays: readonly HistogramOverlayDescriptor[];
  readonly reason: 'clear' | 'replace' | 'set';
}

export interface HistogramBinSizeAdjustRequestEvent {
  readonly binSize?: HistogramBinSizeState;
  readonly delta: number;
  readonly source: 'command' | 'keyboard' | 'wheel';
  readonly subplotId?: string;
}

export interface HistogramViewportUndoRequestEvent {
  readonly source: 'command' | 'keyboard' | 'pointer';
}

export type HistogramBrushDefaultAction = Extract<
  BrushDefaultAction,
  'none' | 'select' | 'zoom'
>;

export interface HistogramBrushTarget {
  readonly parameterKey: string;
  readonly subplotId: string;
}

export interface HistogramBrushRange {
  readonly bins?: readonly HistogramBinDescriptor[];
  readonly value?: BrushNumericRange;
  readonly x?: BrushNumericRange;
  readonly y?: BrushNumericRange;
}

export type HistogramBrushEvent = BrushEventBase<
  HistogramBrushTarget,
  HistogramBrushRange,
  HistogramBrushDefaultAction
>;

export interface HistogramContextEvent {
  readonly originalEvent?: Event;
}

export interface HistogramEngineEvents {
  /** Another subplot became active. */
  activeplotchange: HistogramActivePlotChangeEvent;
  /** The user asked for larger or smaller bins. */
  binsizeadjustrequest: HistogramBinSizeAdjustRequestEvent;
  /** A drag was cancelled. The selection stays as it was. */
  brushcancel: HistogramBrushEvent & { phase: 'cancel' };
  /** A drag ended. */
  brushcommit: HistogramBrushEvent & { phase: 'commit' };
  /** A drag moved. */
  brushpreview: HistogramBrushEvent & { phase: 'preview' };
  /** A drag started. */
  brushstart: HistogramBrushEvent & { phase: 'start' };
  /** The browser took the graphics context away. The chart restores itself. */
  contextlost: HistogramContextEvent;
  /** The graphics context is back and the chart was drawn again. */
  contextrestored: HistogramContextEvent;
  /** The mouse cursor over the chart changed. */
  cursorchange: HistogramCursorChangeEvent;
  /** Gestures that the default bindings map to `'event'`. */
  gesture: PlotGestureEvent;
  /** Another bar is hovered, or none (`null`). */
  hoverchange: HistogramHoverEvent | null;
  /** The size or position of the chart's areas changed. */
  layoutchange: HistogramLayoutChangeEvent;
  /** The measurement changed or was removed (`null`). */
  measurementchange: HistogramMeasurementEvent | null;
  /** Timings of the last draw, for diagnostics. */
  metrics: HistogramMetricsEvent;
  /** The overlays changed. */
  overlaychange: HistogramOverlayChangeEvent;
  /** Same as `renderstatechange`. */
  renderstate: HistogramRenderStateEvent;
  /** Drawing started, finished or failed. */
  renderstatechange: HistogramRenderStateEvent;
  /** The selected rows changed. */
  selectionchange: HistogramSelectionEvent;
  /** The visible range changed, by the user or by a command. */
  viewportchange: HistogramViewportChangeEvent;
  /** The user asked to go back to the previous range. */
  viewportundorequest: HistogramViewportUndoRequestEvent;
}

export type HistogramEngineEventName = keyof HistogramEngineEvents & string;
