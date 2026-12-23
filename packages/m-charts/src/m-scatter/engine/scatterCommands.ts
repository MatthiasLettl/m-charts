import type {
  XyLassoSelectionRequest, XyPlotCommands, XyRectangleSelectionRequest,
} from '../../xy-plot/engine/commands.js';
import type {
  FastScatterAggregationSet, FastScatterEasterEggPlaybackOptions, FastScatterHeatmapPalette, FastScatterHoverEvent,
  FastScatterMeasurementEvent, FastScatterVisualizationMode,
} from '../core/index.js';
import type { FastScatterRenderSnapshot, FastScatterStateSnapshot } from './scatterState.js';

export interface FastScatterPlotCommands extends XyPlotCommands {
  getAggregation(): FastScatterAggregationSet | null;
  playEasterEgg(options?: FastScatterEasterEggPlaybackOptions): boolean;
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
  getRenderSnapshot(): FastScatterRenderSnapshot;
  getStateSnapshot(): FastScatterStateSnapshot;
  hoverAtPoint(request: {
    pointerCssX: number;
    pointerCssY: number;
    source: Exclude<FastScatterHoverEvent['source'], 'programmatic'>;
  }): FastScatterHoverEvent | null;
  setMeasurement(measurement: FastScatterMeasurementEvent | null): void;
}

export type FastScatterLassoSelectionRequest = XyLassoSelectionRequest & { yKey: string };

export type FastScatterRectangleSelectionRequest = XyRectangleSelectionRequest & { bounds: { yKey: string } };
