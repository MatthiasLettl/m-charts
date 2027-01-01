import { defineRows, getRows } from '../../client-data-view/core/rowList.js';
import { runNow } from '../../plot-engine/core/rowWork.js';
import { ScatterAggregationProvider } from './aggregationProvider.js';
import { COLOR_COLUMNS, FORM_COLUMNS } from './pointStyles.js';
import type { FastScatterPlotRect } from './transforms.js';
import type { FastScatterAggregationRequest, FastScatterAggregationSet, FastScatterControllerOptions, FastScatterPlotSpec } from './types.js';

/** The pointer finds nothing in more rows that wait for their picture, as the page would stand still for their counts. */
export const MAX_WAITING_ROWS = 2_000_000;

/** Where the columns have what a picture needs, see `OwnArrays`. */
export const getColumnPaths = ({ plots }: FastScatterPlotSpec): readonly (readonly string[])[] =>
  [['activeMask'], ['sourceIndex'], ['x'], ...plots.map(({ yKey }) => ['y', yKey])];

/** The styles that a picture needs. Cells and bubbles have their colors from their counts. */
export function getStyleKeys({ visualizationMode }: FastScatterControllerOptions): readonly (readonly string[])[] {
  return visualizationMode === 'bubble' || visualizationMode === 'heatmap' ? [] : [['colorFormat', ...COLOR_COLUMNS], FORM_COLUMNS];
}

/** Counts of rows that an application asks for before their picture is there. */
export class WaitingCounts {
  private known: { readonly aggregation: FastScatterAggregationSet; readonly options: FastScatterControllerOptions } | null = null;

  forget(): void {
    this.known = null;
  }

  get(options: FastScatterControllerOptions): FastScatterAggregationSet | null {
    return this.known !== null && hasSameCounts(this.known.options, options) ? this.known.aggregation : null;
  }

  /** `next` has the same rows in other arrays. */
  move(options: FastScatterControllerOptions, next: FastScatterControllerOptions): void {
    const aggregation = this.get(options);
    if (aggregation !== null) this.known = { aggregation, options: next };
  }

  count(options: FastScatterControllerOptions, mode: 'bubble' | 'heatmap', getPlotRects: (options: FastScatterControllerOptions) => readonly FastScatterPlotRect[]): void {
    if (options.aggregation !== undefined || this.get(options) !== null) return;
    const request = createAggregationRequest(options, mode, getPlotRects(options));
    this.known = { aggregation: runNow(new ScatterAggregationProvider().start(options.columns, request)), options };
  }
}

/** Whether the counts are the same, as after another row under the pointer. A new size forgets them. */
function hasSameCounts(known: FastScatterControllerOptions, next: FastScatterControllerOptions): boolean {
  return known === next || (getRows(known, 'selectedSourceIndices') === getRows(next, 'selectedSourceIndices') && ([
    'aggregation', 'columns', 'focusedPlotId', 'heatmapBinSizePx', 'navigatorCssPx', 'spec', 'viewport', 'visualizationMode',
  ] as const).every((key) => known[key] === next[key]));
}

export function createAggregationRequest(
  options: FastScatterControllerOptions, mode: 'bubble' | 'heatmap', plotRects: readonly FastScatterPlotRect[],
): FastScatterAggregationRequest {
  const common = {
    hoverSourceIndex: null,
    subplots: options.spec.plots.flatMap((plot, index) => {
      const rect = plotRects[index];
      const yRange = options.viewport.yByPlot[plot.id];
      return rect === undefined || yRange === undefined
        ? []
        : [{ plotHeightPx: rect.heightCssPx, plotId: plot.id, plotWidthPx: rect.widthCssPx, yKey: plot.yKey, yRange }];
    }),
    xRange: options.viewport.x,
  };
  return defineRows(mode === 'bubble' ? { ...common, mode } : {
    ...common, mode, heatBinPx: normalizeHeatmapBinSize(options.heatmapBinSizePx),
  }, 'selectedSourceIndices', getRows(options, 'selectedSourceIndices') ?? new Uint32Array(0));
}

function normalizeHeatmapBinSize(value: number | undefined): number {
  return value === undefined || !Number.isFinite(value)
    ? 12
    : Math.max(1, Math.floor(value));
}
