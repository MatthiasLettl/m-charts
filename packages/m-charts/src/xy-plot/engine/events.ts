import type {
  BrushDefaultAction, BrushEventBase, BrushNumericRange, PlotGestureEvent,
} from '../../plot-engine/core/index.js';
import type {
  XyAxisMode, XyEncodedAxis, XyHoverEvent, XyLayout, XyMeasurementEvent, XyMetricsEvent, XyPlotSpec,
  XySelectionEvent, XyViewport, XyViewportChangePhase, XyViewportChangeReason,
} from '../core/index.js';
import type { XyOverlayDescriptor } from './overlays.js';
import type { XyAxesSubplot } from '../core/yAxes.js';
import type { XyAxisShape } from '../core/axisSelection.js';
import type {
  XyReferenceLineChangeEvent, XyReferenceLineCreateRequestEvent, XyReferenceLineHoverEvent,
} from './referenceLines.js';
import type { XyCursorState, XyRenderState } from './state.js';

export interface XyRenderStateEvent {
  message?: string;
  state: XyRenderState;
}

export interface XyViewportChangeEvent {
  phase: XyViewportChangePhase;
  reason: XyViewportChangeReason;
  viewport: XyViewport;
}

/**
 * The viewport of a frame the renderer just drew. WebGPU can draw previews a
 * frame or more after `viewportchange`; overlays that must line up with the
 * points during drags, like the default axes, follow this event instead.
 */
export interface XyViewportRenderEvent {
  viewport: XyViewport;
}

/** Current geometry plus the inputs that axes and other overlays draw from. */
export interface XyLayoutSnapshot extends XyLayout {
  /** Encoded axis metadata from the plotted columns, keyed by column. */
  readonly axisByColumn?: Readonly<Record<string, XyEncodedAxis>>;
  readonly focusedPlotId: string | null;
  readonly spec: Omit<XyPlotSpec, 'plots'> & { readonly plots: readonly XyAxesSubplot[] };
  /** Last committed or previewed viewport. */
  readonly viewport: XyViewport;
  readonly xKey?: string;
}

export interface XyLayoutChangeEvent {
  layout: XyLayoutSnapshot;
  /**
   * `resize` for host size changes, `update` for `update()` options that move
   * axes, `data` when appended batches change columns or axis metadata.
   */
  reason: 'data' | 'resize' | 'update';
}

export interface XyActivePlotChangeEvent {
  plotId: string | null;
  previousPlotId: string | null;
  reason: 'binding' | 'command' | 'pointer' | 'programmatic';
}

export interface XyCursorChangeEvent {
  cursor: XyCursorState;
  previousCursor: XyCursorState;
  reason: 'binding' | 'command' | 'pointer' | 'programmatic';
}

export interface XyOverlayChangeEvent {
  overlays: readonly XyOverlayDescriptor[];
  reason: 'clear' | 'replace' | 'set';
}

export interface XyViewportUndoRequestEvent {
  source: 'command' | 'keyboard' | 'pointer';
}

export type XyBrushDefaultAction = Extract<
  BrushDefaultAction,
  'none' | 'select' | 'zoom'
>;

export interface XyBrushTarget {
  axisMode: XyAxisMode;
  xParameterKey?: string;
  parameterKey: string;
  plotId: string;
  yKey: string;
  /** Primary Y scale of the brush coordinates. */
  yAxisId?: string;
  /** Every column of a subplot with several lines. */
  yKeys?: readonly string[];
}

export interface XyBrushRange {
  /** One projection of the brush per named Y axis, in its own coordinates. */
  yAxes?: readonly XyAxisShape[];
  parameter?: BrushNumericRange;
  /** Lasso outline in data coordinates. */
  points?: readonly { readonly x: number; readonly y: number }[];
  x?: BrushNumericRange;
  y?: BrushNumericRange;
}

export type XyBrushEvent = BrushEventBase<
  XyBrushTarget,
  XyBrushRange,
  XyBrushDefaultAction
>;

export interface XyContextEvent {
  originalEvent?: Event;
}

export interface XyEngineEvents {
  /** Another subplot became active. */
  activeplotchange: XyActivePlotChangeEvent;
  /** A drag was cancelled. The selection stays as it was. */
  brushcancel: XyBrushEvent & { phase: 'cancel' };
  /** A drag ended. */
  brushcommit: XyBrushEvent & { phase: 'commit' };
  /** A drag moved. */
  brushpreview: XyBrushEvent & { phase: 'preview' };
  /** A drag started. */
  brushstart: XyBrushEvent & { phase: 'start' };
  /** The browser took the graphics context away. The chart restores itself. */
  contextlost: XyContextEvent;
  /** The graphics context is back and the chart was drawn again. */
  contextrestored: XyContextEvent;
  /** The mouse cursor over the chart changed. */
  cursorchange: XyCursorChangeEvent;
  /** Gestures that the default bindings map to `'event'`. */
  gesture: PlotGestureEvent;
  hoverchange: XyHoverEvent | null;
  /** The size or position of the chart's areas changed. */
  layoutchange: XyLayoutChangeEvent;
  /** The measurement changed or was removed (`null`). */
  measurementchange: XyMeasurementEvent | null;
  /** Timings of the last draw, for diagnostics. */
  metrics: XyMetricsEvent;
  /** The overlays changed. */
  overlaychange: XyOverlayChangeEvent;
  /** A reference line was moved. */
  referencelinechange: XyReferenceLineChangeEvent;
  /** The user asked for a new reference line. */
  referencelinecreaterequest: XyReferenceLineCreateRequestEvent;
  /** Another reference line is hovered, or none (`null`). */
  referencelinehoverchange: XyReferenceLineHoverEvent | null;
  /** Same as `renderstatechange`. */
  renderstate: XyRenderStateEvent;
  /** Drawing started, finished or failed. */
  renderstatechange: XyRenderStateEvent;
  /** The selected rows changed. */
  selectionchange: XySelectionEvent;
  /** The visible range changed, by the user or by a command. */
  viewportchange: XyViewportChangeEvent;
  /** A frame with a new visible range was drawn. Keep your own HTML in sync with it. */
  viewportrender: XyViewportRenderEvent;
  /** The user asked to go back to the previous range. */
  viewportundorequest: XyViewportUndoRequestEvent;
}

export type XyEngineEventName = keyof XyEngineEvents & string;
