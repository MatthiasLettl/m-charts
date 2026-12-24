import type {
  XyLassoSelectionRequest, XyPlotCommands, XyRectangleSelectionRequest,
} from '../../xy-plot/engine/commands.js';
import type {
  FastScatterAggregationSet, FastScatterEasterEggPlaybackOptions, FastScatterHeatmapPalette, FastScatterHoverEvent,
  FastScatterMeasurementEvent, FastScatterSelectionEvent, FastScatterVisualizationMode,
} from '../core/index.js';
import type { FastScatterRenderSnapshot, FastScatterStateSnapshot } from './scatterState.js';

export interface FastScatterPlotCommands extends XyPlotCommands {
  /** The counts behind the heatmap or bubbles, or `null`. */
  getAggregation(): FastScatterAggregationSet | null;
  /** Plays the hidden animation. Returns whether it started. */
  playEasterEgg(options?: FastScatterEasterEggPlaybackOptions): boolean;
  /** Emits `heatmapbinsizeadjustrequest`. Your app sets the new cell size. */
  requestHeatmapBinSizeAdjust(request: {
    delta: number;
    heatmapBinSizePx?: number;
    palette?: FastScatterHeatmapPalette;
    source?: 'command' | 'keyboard' | 'wheel';
  }): void;
  /** Emits `pointsizeadjustrequest`. Your app sets the new point size. */
  requestPointSizeAdjust(request: {
    delta: number;
    mode?: FastScatterVisualizationMode;
    pointSizeScale?: number;
    source?: 'command' | 'keyboard' | 'wheel';
  }): void;
  /** What the last frame drew: viewport, sizes and render state. */
  getRenderSnapshot(): FastScatterRenderSnapshot;
  /** The current state: viewport, selection, hover and options. */
  getStateSnapshot(): FastScatterStateSnapshot;
  /** Finds the row at a point, shows it as hovered and emits `hoverchange`. */
  hoverAtPoint(request: {
    pointerCssX: number;
    pointerCssY: number;
    source: Exclude<FastScatterHoverEvent['source'], 'programmatic'>;
  }): FastScatterHoverEvent | null;
  /** Shows a measurement, or removes it with `null`. */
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
