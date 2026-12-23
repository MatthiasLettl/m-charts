import type {
  BrushDefaultAction, BrushEventBase, BrushNumericRange, PlotGestureEvent,
} from '../../plot-engine/core/index.js';
import type {
  XyAxisMode, XyEncodedAxis, XyHoverEvent, XyLayout, XyMeasurementEvent, XyMetricsEvent, XyPlotSpec,
  XySelectionEvent, XyViewport, XyViewportChangePhase, XyViewportChangeReason,
} from '../core/index.js';
import type { XyOverlayDescriptor } from './overlays.js';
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
  readonly spec: XyPlotSpec;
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
  /** Every column of a subplot with several lines. */
  yKeys?: readonly string[];
}

export interface XyBrushRange {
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
  activeplotchange: XyActivePlotChangeEvent;
  brushcancel: XyBrushEvent & { phase: 'cancel' };
  brushcommit: XyBrushEvent & { phase: 'commit' };
  brushpreview: XyBrushEvent & { phase: 'preview' };
  brushstart: XyBrushEvent & { phase: 'start' };
  contextlost: XyContextEvent;
  contextrestored: XyContextEvent;
  cursorchange: XyCursorChangeEvent;
  /** Gestures that the default bindings map to `'event'`. */
  gesture: PlotGestureEvent;
  hoverchange: XyHoverEvent | null;
  layoutchange: XyLayoutChangeEvent;
  measurementchange: XyMeasurementEvent | null;
  metrics: XyMetricsEvent;
  overlaychange: XyOverlayChangeEvent;
  referencelinechange: XyReferenceLineChangeEvent;
  referencelinecreaterequest: XyReferenceLineCreateRequestEvent;
  referencelinehoverchange: XyReferenceLineHoverEvent | null;
  renderstate: XyRenderStateEvent;
  renderstatechange: XyRenderStateEvent;
  selectionchange: XySelectionEvent;
  viewportchange: XyViewportChangeEvent;
  viewportrender: XyViewportRenderEvent;
  viewportundorequest: XyViewportUndoRequestEvent;
}

export type XyEngineEventName = keyof XyEngineEvents & string;
