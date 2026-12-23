import type { XyRenderSnapshot, XyStateSnapshot } from '../../xy-plot/engine/state.js';
import type { FastScatterAggregationSet, FastScatterMeasurementEvent, FastScatterVisualizationMode } from '../core/index.js';

export interface FastScatterRenderSnapshot extends XyRenderSnapshot {
  aggregation: FastScatterAggregationSet | null;
}

export interface FastScatterStateSnapshot extends XyStateSnapshot {
  heatmapBinSizePx?: number;
  measurement: FastScatterMeasurementEvent | null;
  pointSizeScale?: number;
  render: FastScatterRenderSnapshot;
  visualizationMode: FastScatterVisualizationMode;
}

export type {
  XyRenderState as FastScatterRenderState,
  XyCursorState as FastScatterCursorState,
} from '../../xy-plot/engine/state.js';
