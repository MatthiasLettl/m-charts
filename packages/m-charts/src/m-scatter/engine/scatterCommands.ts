import type {
  XyLassoSelectionRequest, XyPlotCommands, XyRectangleSelectionRequest,
} from '../../xy-plot/engine/commands.js';
import type {
  FastScatterAggregationSet, FastScatterEasterEggPlaybackOptions, FastScatterHeatmapPalette, FastScatterHoverEvent,
  FastScatterMeasurementEvent, FastScatterSelectionEvent, FastScatterVisualizationMode,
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
  /** Selects before it returns. The page waits meanwhile, see `selectLassoAsync`. */
  selectLasso(request: FastScatterLassoSelectionRequest): FastScatterSelectionEvent | null;
  /**
   * Selects the same rows as `selectLasso` without blocking the page, on the
   * GPU with the WebGPU renderer. Resolves with null and leaves the current
   * selection alone when `signal` aborts, or when the selection changes in
   * another way or the plot is disposed before the rows are known.
   */
  selectLassoAsync(
    request: FastScatterLassoSelectionRequest & { signal?: AbortSignal },
  ): Promise<FastScatterSelectionEvent | null>;
  /** Selects before it returns. The page waits meanwhile, see `selectRectangleAsync`. */
  selectRectangle(request: FastScatterRectangleSelectionRequest): FastScatterSelectionEvent | null;
  /** Like `selectLassoAsync`, for a rectangle in data coordinates. */
  selectRectangleAsync(
    request: FastScatterRectangleSelectionRequest & { signal?: AbortSignal },
  ): Promise<FastScatterSelectionEvent | null>;
}

export type FastScatterLassoSelectionRequest = XyLassoSelectionRequest & { yKey: string };

export type FastScatterRectangleSelectionRequest = XyRectangleSelectionRequest & { bounds: { yKey: string } };
