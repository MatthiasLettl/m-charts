import type { XyEngineEvents } from '../../xy-plot/engine/events.js';
import type {
  FastScatterHeatmapPalette, FastScatterHoverEvent, FastScatterMeasurementEvent, FastScatterMetricsEvent, FastScatterVisualizationMode,
} from '../core/index.js';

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

export interface FastScatterEngineEvents extends XyEngineEvents {
  /** The user asked for larger or smaller heatmap cells. */
  heatmapbinsizeadjustrequest: FastScatterHeatmapBinSizeAdjustRequestEvent;
  /** Another row is hovered, or none (`null`). */
  hoverchange: FastScatterHoverEvent | null;
  /** The measurement changed or was removed (`null`). */
  measurementchange: FastScatterMeasurementEvent | null;
  /** Timings of the last draw, for diagnostics. */
  metrics: FastScatterMetricsEvent;
  /** The user asked for larger or smaller points. */
  pointsizeadjustrequest: FastScatterPointSizeAdjustRequestEvent;
}

export type FastScatterEngineEventName = keyof FastScatterEngineEvents & string;

export type {
  XyRenderStateEvent as FastScatterRenderStateEvent,
  XyViewportChangeEvent as FastScatterViewportChangeEvent,
  XyViewportRenderEvent as FastScatterViewportRenderEvent,
  XyLayoutSnapshot as FastScatterLayoutSnapshot,
  XyLayoutChangeEvent as FastScatterLayoutChangeEvent,
  XyActivePlotChangeEvent as FastScatterActivePlotChangeEvent,
  XyCursorChangeEvent as FastScatterCursorChangeEvent,
  XyOverlayChangeEvent as FastScatterOverlayChangeEvent,
  XyViewportUndoRequestEvent as FastScatterViewportUndoRequestEvent,
  XyBrushDefaultAction as FastScatterBrushDefaultAction,
  XyBrushTarget as FastScatterBrushTarget,
  XyBrushRange as FastScatterBrushRange,
  XyBrushEvent as FastScatterBrushEvent,
  XyContextEvent as FastScatterContextEvent,
} from '../../xy-plot/engine/events.js';
