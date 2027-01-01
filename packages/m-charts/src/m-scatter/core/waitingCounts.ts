import { defineRows, getRows } from '../../client-data-view/core/rowList.js';
import type { OwnArrays } from '../../plot-engine/core/ownArrays.js';
import { runNow } from '../../plot-engine/core/rowWork.js';
import { isStyleGetter } from '../../xy-plot/core/styleColumns.js';
import { ScatterAggregationProvider } from './aggregationProvider.js';
import { invalidateScatterRows } from './sourceSelection.js';
import type { FastScatterPlotRect } from './transforms.js';
import type {
  FastScatterAggregationRequest, FastScatterAggregationSet, FastScatterControllerOptions, FastScatterPointColumns,
} from './types.js';

/** The pointer finds nothing in more rows that wait for their picture, as the page would stand still for their counts. */
export const MAX_WAITING_ROWS = 2_000_000;

const COLUMNS = ['activeMask', 'color', 'colorFormat', 'opacity', 'rotation', 'rotationRadians', 'shape', 'size', 'sourceIndex', 'x', 'xOrder', 'y'] as const;

/** Whether rows are arrays in plain objects, so that they can have copies while an application fills its arrays again. What getters, classes or proxies give can change at any time. */
export function hasPlainColumns({ columns, spec }: FastScatterControllerOptions): boolean {
  return isPlain(columns, COLUMNS) && isPlain(columns.y, spec.plots.map(({ yKey }) => yKey));
}

function isPlain<T extends object>(source: T, keys: readonly (keyof T & string)[]): boolean {
  const prototype: unknown = Object.getPrototypeOf(source);
  const properties = Object.getOwnPropertyDescriptors(source) as Record<string, PropertyDescriptor>;
  // Styles of a client view are written once something reads them, and then stay the same.
  return (prototype === Object.prototype || prototype === null) && Object.values(properties).every(({ get }) => get === undefined || isStyleGetter(get as () => unknown)) &&
    keys.every((key) => {
      const property = Object.hasOwn(properties, key) ? properties[key] : undefined;
      return property?.get !== undefined || property?.value === source[key];
    });
}

/** Columns that stay as they are while an application fills its arrays again. */
export function takeColumns(ownArrays: OwnArrays<FastScatterPointColumns>, given: FastScatterPointColumns): FastScatterPointColumns {
  const columns = ownArrays.take(given);
  // The array comes back later, with other numbers than the ones that were looked at.
  if (columns !== given && columns.sourceIndex !== undefined) invalidateScatterRows(ownArrays.getGiven(columns.sourceIndex));
  return columns;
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
