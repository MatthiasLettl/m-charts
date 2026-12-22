import type {
  BrushDefaultAction,
  BrushEventBase,
  BrushNumericRange,
  PlotGestureEvent,
} from '../../plot-engine/core/index.js';
import type {
  FastScatterEncodedAxis,
  FastScatterHeatmapPalette,
  FastScatterHoverEvent,
  FastScatterLayout,
  FastScatterMeasurementEvent,
  FastScatterMetricsEvent,
  FastScatterPlotSpec,
  FastScatterSelectionEvent,
  FastScatterViewport,
  FastScatterViewportChangeReason,
  FastScatterViewportChangePhase,
  FastScatterVisualizationMode,
} from '../core/index.js';
import type { FastScatterAxisMode } from '../core/index.js';
import type { FastScatterOverlayDescriptor } from './scatterOverlays.js';
import type {
  FastScatterReferenceLineChangeEvent,
  FastScatterReferenceLineCreateRequestEvent,
  FastScatterReferenceLineHoverEvent,
} from './scatterReferenceLines.js';
import type { FastScatterCursorState, FastScatterRenderState } from './scatterState.js';

export interface FastScatterRenderStateEvent {
  message?: string;
  state: FastScatterRenderState;
}

export interface FastScatterViewportChangeEvent {
  phase: FastScatterViewportChangePhase;
  reason: FastScatterViewportChangeReason;
  viewport: FastScatterViewport;
}

/**
 * The viewport of a frame the renderer just drew. WebGPU can draw previews a
 * frame or more after `viewportchange`; overlays that must line up with the
 * points during drags, like the default axes, follow this event instead.
 */
export interface FastScatterViewportRenderEvent {
  viewport: FastScatterViewport;
}

/** Current geometry plus the inputs that axes and other overlays draw from. */
export interface FastScatterLayoutSnapshot extends FastScatterLayout {
  /** Encoded axis metadata from the plotted columns, keyed by column. */
  readonly axisByColumn?: Readonly<Record<string, FastScatterEncodedAxis>>;
  readonly focusedPlotId: string | null;
  readonly spec: FastScatterPlotSpec;
  /** Last committed or previewed viewport. */
  readonly viewport: FastScatterViewport;
  readonly xKey?: string;
}

export interface FastScatterLayoutChangeEvent {
  layout: FastScatterLayoutSnapshot;
  /**
   * `resize` for host size changes, `update` for `update()` options that move
   * axes, `data` when appended batches change columns or axis metadata.
   */
  reason: 'data' | 'resize' | 'update';
}

export interface FastScatterActivePlotChangeEvent {
  plotId: string | null;
  previousPlotId: string | null;
  reason: 'binding' | 'command' | 'pointer' | 'programmatic';
}

export interface FastScatterCursorChangeEvent {
  cursor: FastScatterCursorState;
  previousCursor: FastScatterCursorState;
  reason: 'binding' | 'command' | 'pointer' | 'programmatic';
}

export interface FastScatterOverlayChangeEvent {
  overlays: readonly FastScatterOverlayDescriptor[];
  reason: 'clear' | 'replace' | 'set';
}

export interface FastScatterPointSizeAdjustRequestEvent {
  delta: number;
  mode: FastScatterVisualizationMode;
  pointSizeScale?: number;
  source: 'command' | 'keyboard' | 'wheel';
}

export interface FastScatterHeatmapBinSizeAdjustRequestEvent {
  delta: number;
  heatmapBinSizePx?: number;
  palette?: FastScatterHeatmapPalette;
  source: 'command' | 'keyboard' | 'wheel';
}

export interface FastScatterViewportUndoRequestEvent {
  source: 'command' | 'keyboard' | 'pointer';
}

export type FastScatterBrushDefaultAction = Extract<
  BrushDefaultAction,
  'none' | 'select' | 'zoom'
>;

export interface FastScatterBrushTarget {
  axisMode: FastScatterAxisMode;
  xParameterKey?: string;
  parameterKey: string;
  plotId: string;
  yKey: string;
}

export interface FastScatterBrushRange {
  parameter?: BrushNumericRange;
  /** Lasso outline in data coordinates. */
  points?: readonly { readonly x: number; readonly y: number }[];
  x?: BrushNumericRange;
  y?: BrushNumericRange;
}

export type FastScatterBrushEvent = BrushEventBase<
  FastScatterBrushTarget,
  FastScatterBrushRange,
  FastScatterBrushDefaultAction
>;

export interface FastScatterContextEvent {
  originalEvent?: Event;
}

export interface FastScatterEngineEvents {
  activeplotchange: FastScatterActivePlotChangeEvent;
  brushcancel: FastScatterBrushEvent & { phase: 'cancel' };
  brushcommit: FastScatterBrushEvent & { phase: 'commit' };
  brushpreview: FastScatterBrushEvent & { phase: 'preview' };
  brushstart: FastScatterBrushEvent & { phase: 'start' };
  contextlost: FastScatterContextEvent;
  contextrestored: FastScatterContextEvent;
  cursorchange: FastScatterCursorChangeEvent;
  /** Gestures that the default bindings map to `'event'`. */
  gesture: PlotGestureEvent;
  heatmapbinsizeadjustrequest: FastScatterHeatmapBinSizeAdjustRequestEvent;
  hoverchange: FastScatterHoverEvent | null;
  layoutchange: FastScatterLayoutChangeEvent;
  measurementchange: FastScatterMeasurementEvent | null;
  metrics: FastScatterMetricsEvent;
  overlaychange: FastScatterOverlayChangeEvent;
  pointsizeadjustrequest: FastScatterPointSizeAdjustRequestEvent;
  referencelinechange: FastScatterReferenceLineChangeEvent;
  referencelinecreaterequest: FastScatterReferenceLineCreateRequestEvent;
  referencelinehoverchange: FastScatterReferenceLineHoverEvent | null;
  renderstate: FastScatterRenderStateEvent;
  renderstatechange: FastScatterRenderStateEvent;
  selectionchange: FastScatterSelectionEvent;
  viewportchange: FastScatterViewportChangeEvent;
  viewportrender: FastScatterViewportRenderEvent;
  viewportundorequest: FastScatterViewportUndoRequestEvent;
}

export type FastScatterEngineEventName = keyof FastScatterEngineEvents & string;
