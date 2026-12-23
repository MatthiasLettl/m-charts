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
  heatmapbinsizeadjustrequest: FastScatterHeatmapBinSizeAdjustRequestEvent;
  hoverchange: FastScatterHoverEvent | null;
  measurementchange: FastScatterMeasurementEvent | null;
  metrics: FastScatterMetricsEvent;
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
