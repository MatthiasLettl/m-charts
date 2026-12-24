import type {
  BrushDefaultAction,
  BrushEventBase,
  BrushNumericRange,
  BrushPhase,
  BrushInteractionSource,
  InputModifiers,
  PlotGestureEvent,
} from '../../plot-engine/core/index.js';
import type {
  ParallelActiveBrushInterval,
  ParallelAxisViewports,
  ParallelBrushIntervals,
  ParallelFastAxisKind,
  ParallelFastSelectionSource,
  ParallelParameter,
  ParallelWebgl2HoverDrawMetrics,
  ParallelWebgl2HoverUpdateMetrics,
  ParallelWebgl2RendererDrawMetrics,
} from '../core/index.js';
import type {
  ParallelFastHoverVisualState,
  ParallelFastInspectionState,
} from './types.js';
import type { ParallelFastRenderState } from './parallelState.js';
import type {
  ParallelFastOverlayDescriptor,
  ParallelFastOverlayKind,
} from './parallelOverlays.js';

export type ParallelFastRendererKind =
  | 'webgl2-segments'
  | 'webgpu-parallel-density';

export interface ParallelFastRendererMetricsEvent {
  densityBlendMode?: string;
  densityMode?: string;
  drawCallCount?: number;
  firstReadySignalMs?: number | null;
  hoverResolveMs?: number | null;
  hoverVisualBaseRedrawMs?: number | null;
  hoverVisualGpuUploadMs?: number | null;
  aggregationResolution?: number;
  densityBinCount?: number;
  directRecordCount?: number;
  hoverVisualMode?: 'canvas2d-hover-overlay' | 'webgl2-hover-overlay-canvas';
  hoverVisualRedrawMs?: number | null;
  hoverVisualSkipped?: boolean;
  hoverVisualUpdateMs?: number | null;
  hoverVisualUploadBytes?: number;
  lineAlpha?: number;
  lineOpacityScale?: number;
  lineSetSamplesMs?: number | null;
  rendererKind?: ParallelFastRendererKind;
  rendererRedrawMs?: number | null;
  rendererSetupMs?: number | null;
  rendererState?: ParallelFastRenderState;
  rendererUploadMs?: number | null;
  selectedLineAlpha?: number;
  selectedLineSampleCount?: number;
  selectedVisualBufferCreationMs?: number | null;
  selectedVisualGpuUploadMs?: number | null;
  selectedVisualMaskBuildMs?: number | null;
  selectedVisualMaskGpuUploadMs?: number | null;
  selectedVisualRedrawMs?: number | null;
  selectionVisualUpdateMs?: number | null;
  sharedArrayBuffersUsed?: boolean;
  webglSegmentCount?: number;
  webglVertexCount?: number;
  webgpuResidentBytes?: number;
  webgpuUploadBytes?: number;
}

export interface ParallelFastAxisViewportChangeEvent {
  axisViewports: ParallelAxisViewports;
  phase: 'preview' | 'commit';
  reason: 'pan' | 'reset' | 'set' | 'undo' | 'zoom' | 'stream' | 'fit';
  source: ParallelFastInteractionSource;
}

/** Plot geometry that framework-free axes and custom overlays align to. */
export interface ParallelFastLayout {
  /** Axes in drawing order. */
  axisOrder: readonly ParallelParameter[];
  /** Horizontal axis positions as fractions (0-1) of the plot width. */
  axisPositions: readonly number[];
  /** Plot host height in CSS pixels. */
  height: number;
  /** Plot host width in CSS pixels. */
  width: number;
}

export interface ParallelFastLayoutChangeEvent {
  layout: ParallelFastLayout;
  /** `resize`: the host size changed. `data`: buffers, axes or domains changed. */
  reason: 'data' | 'resize';
}

export interface ParallelFastRenderStateEvent {
  message?: string;
  state: ParallelFastRenderState;
}

export interface ParallelFastHoverVisualChangeEvent {
  drawMetrics: ParallelWebgl2RendererDrawMetrics | null;
  hoverDrawMetrics: ParallelWebgl2HoverDrawMetrics | null;
  hoverMetrics: ParallelWebgl2HoverUpdateMetrics | null;
  state: ParallelFastHoverVisualState;
}

export type ParallelFastInteractionSource = BrushInteractionSource;

export type ParallelFastBrushChangeReason =
  | 'clear'
  | 'create'
  | 'move'
  | 'remove'
  | 'resize-max'
  | 'resize-min'
  | 'set';

export type ParallelFastBrushPhase = Extract<BrushPhase, 'preview' | 'commit'>;

export type ParallelFastBrushDefaultAction = Extract<
  BrushDefaultAction,
  'none' | 'select'
>;

export interface ParallelFastBrushTarget {
  axis: ParallelParameter | null;
  axisRangeIndex: number | null;
  parameterKey: ParallelParameter | null;
}

export interface ParallelFastBrushRangeItem extends BrushNumericRange {
  axis: ParallelParameter;
  axisRangeIndex: number;
  parameterKey: ParallelParameter;
}

export interface ParallelFastBrushRange {
  intervals: readonly ParallelFastBrushRangeItem[];
  value?: BrushNumericRange;
}

export interface ParallelFastBrushEvent
  extends BrushEventBase<
    ParallelFastBrushTarget,
    ParallelFastBrushRange,
    ParallelFastBrushDefaultAction
  > {
  activeBrushes: readonly ParallelActiveBrushInterval[];
  brushIntervals: ParallelBrushIntervals;
  phase: ParallelFastBrushPhase;
  reason: ParallelFastBrushChangeReason;
  modifiers: InputModifiers;
  source: ParallelFastInteractionSource;
}

/**
 * A discarded brush gesture. The brushes are the ones that were committed before
 * it, or the discarded range with `defaultAction: 'none'`.
 */
export interface ParallelFastBrushCancelEvent extends Omit<ParallelFastBrushEvent, 'phase'> {
  phase: 'cancel';
}

export interface ParallelFastSelectionChangeEvent {
  activeBrushes: readonly ParallelActiveBrushInterval[];
  brushIntervals: ParallelBrushIntervals;
  computeMs: number;
  filters: readonly ParallelFastSelectionFilter[];
  reason: ParallelFastBrushChangeReason;
  selectedCount: number;
  source: ParallelFastInteractionSource;
  sourceIndexCreationMs: number | null;
  sourceIndices: Uint32Array;
}

export interface ParallelFastSelectionFilter {
  axisRangeIndex: number;
  parameterKey: ParallelParameter;
  range: {
    max: number;
    min: number;
  };
  source?: ParallelFastSelectionSource;
  valueType: ParallelFastAxisKind | 'unknown';
  values?: readonly ParallelFastSelectionCategoryValue[];
}

export interface ParallelFastSelectionCategoryValue {
  encoded: number;
  label: string;
  value: boolean | number | string;
}

export type ParallelFastInspectionLookupSource = 'fallback' | 'index' | 'none';

export interface ParallelFastInspectionChangeEvent {
  inspection: ParallelFastInspectionState | null;
  lookupSource: ParallelFastInspectionLookupSource;
  resolveMs: number | null;
  source: ParallelFastInteractionSource;
}

export interface ParallelFastOverlayChangeEvent {
  activeBrushes: readonly ParallelActiveBrushInterval[];
  brushIntervals: ParallelBrushIntervals;
  inspection: ParallelFastInspectionState | null;
  kinds: readonly ParallelFastOverlayKind[];
  overlays: readonly ParallelFastOverlayDescriptor[];
  reason: 'clear' | 'replace' | 'set';
}

export type ParallelFastLineOpacityAdjustment = 'decrease' | 'increase' | 'reset';

export interface ParallelFastLineOpacityAdjustRequestEvent {
  adjustment: ParallelFastLineOpacityAdjustment;
  currentScale: number;
  source: ParallelFastInteractionSource;
}

export interface ParallelFastContextEvent {
  detail?: string;
  originalEvent?: Event;
}

export interface ParallelFastDisposeEvent {
  reason: 'dispose';
}

export interface ParallelFastEngineEvents {
  /** The visible range of an axis changed. */
  axisviewportchange: ParallelFastAxisViewportChangeEvent;
  /** The visible range of an axis changes while the user drags. */
  axisviewportpreview: ParallelFastAxisViewportChangeEvent;
  /** The browser took the graphics context away. The chart restores itself. */
  contextlost: ParallelFastContextEvent;
  /** The graphics context is back and the chart was drawn again. */
  contextrestored: ParallelFastContextEvent;
  /** The chart was removed. */
  dispose: ParallelFastDisposeEvent;
  /** A drag was cancelled. The selection stays as it was. */
  brushcancel: ParallelFastBrushCancelEvent;
  /** The ranges on the axes changed. */
  brushchange: ParallelFastBrushEvent;
  /** A drag ended. */
  brushcommit: ParallelFastBrushEvent & { phase: 'commit' };
  /** A drag moved. */
  brushpreview: ParallelFastBrushEvent;
  /** The hovered line was drawn or removed. */
  hovervisualchange: ParallelFastHoverVisualChangeEvent;
  /** Gestures that the default bindings map to `'event'`. */
  gesture: PlotGestureEvent;
  /** The row shown in detail changed. */
  inspectionchange: ParallelFastInspectionChangeEvent;
  /** The size or position of the chart's areas changed. */
  layoutchange: ParallelFastLayoutChangeEvent;
  /** The user asked for stronger or fainter lines. */
  lineopacityadjustrequest: ParallelFastLineOpacityAdjustRequestEvent;
  /** Timings of the last draw, for diagnostics. */
  metrics: ParallelFastRendererMetricsEvent;
  /** The overlays changed. */
  overlaychange: ParallelFastOverlayChangeEvent;
  /** Same as `renderstatechange`. */
  renderstate: ParallelFastRenderStateEvent;
  /** Drawing started, finished or failed. */
  renderstatechange: ParallelFastRenderStateEvent;
  /** The selected rows changed. */
  selectionchange: ParallelFastSelectionChangeEvent;
}

export type ParallelFastEngineEventName = keyof ParallelFastEngineEvents & string;
