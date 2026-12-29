import { createScatterGlWithStyles } from '../m-scatter/engine/createScatterPlot.js';
import { readStylePages } from './scatterStyles.js';
import type { ScatterPlotInstance as ScatterInstance } from '../m-scatter/engine/index.js';
import { lookThroughColumns } from '../m-histogram/core/histogramRows.js';
import { createHistogramPlot as createHistogramGl, type HistogramPlotInstance as HistogramInstance } from '../m-histogram/engine/index.js';
import { mountParallelGl } from '../m-parallel/engine/createParallelPlot.js';
import type { ParallelPlotInstance as ParallelInstance } from '../m-parallel/engine/index.js';
import { createScatterWebgpuPlot, resolveScatterStyleColumns } from '../m-scatter-webgpu/engine/createScatterWebgpuPlot.js';
import { createHistogramWebgpuPlot } from '../m-histogram-webgpu/engine/createHistogramWebgpuPlot.js';
import { createParallelWebgpuPlot } from '../m-parallel-webgpu/engine/createParallelWebgpuPlot.js';
import { createLinePlot as createLineGl } from '../m-line/engine/createLinePlot.js';
import type { LinePlotInstance as LineInstance } from '../m-line/engine/types.js';
import { createLineWebgpuPlot } from '../m-line-webgpu/engine/createLineWebgpuPlot.js';
import type { LineWebgpuPlotOptions } from '../m-line-webgpu/engine/types.js';
import { createMapPlot as createMapGl } from '../m-map/engine/createMapPlot.js';
import type { MapPlotInstance as MapInstance } from '../m-map/engine/types.js';
import { createMapWebgpuPlot } from '../m-map-webgpu/engine/createMapWebgpuPlot.js';
import type { MapWebgpuPlotOptions } from '../m-map-webgpu/engine/types.js';
import type { ScatterWebgpuPlotOptions } from '../m-scatter-webgpu/engine/types.js';
import type { HistogramWebgpuPlotInstance, HistogramWebgpuPlotOptions } from '../m-histogram-webgpu/engine/types.js';
import type { ParallelWebgpuPlotInstance, ParallelWebgpuPlotOptions } from '../m-parallel-webgpu/engine/types.js';
import type { ParallelDensityDiagnostics } from '../m-parallel/core/density.js';
import { mountPlot, validateRenderer, type RendererInfo, type RendererOptions } from './renderer.js';

// Custom renderer factories belong to the fixed-backend engines. The neutral
// entry accepts data and tuning options that can survive a startup retry.
export type PlotOptions<T> = RendererOptions & Omit<T,
  'rendererFactory' | 'hoverRendererFactory' | 'skipWebglContextLifecycle' |
  'deferSelectionUntilRenderer' | 'rendererKind' | 'baseCanvasRenderer' | 'hoverVisualMode'
>;

export type ScatterPlotOptions = PlotOptions<ScatterWebgpuPlotOptions>;
export type LinePlotOptions = PlotOptions<LineWebgpuPlotOptions>;
export type MapPlotOptions = PlotOptions<MapWebgpuPlotOptions>;
export type HistogramPlotOptions = PlotOptions<HistogramWebgpuPlotOptions>;
export type ParallelPlotOptions = PlotOptions<ParallelWebgpuPlotOptions>;

export type ScatterPlotInstance = ScatterInstance & RendererInfo;
export type LinePlotInstance = LineInstance & RendererInfo;
export type MapPlotInstance = MapInstance & RendererInfo;
export type HistogramPlotInstance = HistogramInstance & RendererInfo;
/** Both renderers report the same parallel render-mode fields. */
export type ParallelPlotDiagnostics = ReturnType<RendererInfo['getDiagnostics']> &
  Pick<ParallelDensityDiagnostics, 'binCount' | 'densityVisible' | 'renderMode'>;
export type ParallelPlotInstance = ParallelInstance & Omit<RendererInfo, 'getDiagnostics'> & {
  getDiagnostics(): ParallelPlotDiagnostics;
};

export async function createScatterPlot(host: HTMLElement, options: ScatterPlotOptions): Promise<ScatterPlotInstance> {
  const { renderer, signal, ...rest } = options;
  const settings = { ...rest, aggregationBackend: rest.aggregationBackend ?? 'auto' };
  return mountPlot<ScatterInstance>({ renderer, signal }, settings.columns,
    () => createScatterWebgpuPlot(host, settings),
    () => {
      const { columns, packedStyles, indexedStyle } = settings;
      if (packedStyles && 'createPages' in packedStyles) {
        return readStylePages(columns, packedStyles, signal).then((styled) => {
          signal?.throwIfAborted();
          return createScatterGlWithStyles(host, settings, styled);
        });
      }
      return createScatterGlWithStyles(host, settings, resolveScatterStyleColumns(columns, packedStyles, indexedStyle));
    },
  );
}

/** The first picture of lines comes from a sample, which one core reads quickly. */
const MIN_LINE_ROWS_TO_WAIT = 2 ** 25;

/** Lines and filled areas over a shared X axis. */
export async function createLinePlot(host: HTMLElement, options: LinePlotOptions): Promise<LinePlotInstance> {
  const { renderer, signal, ...settings } = options;
  return mountPlot<LineInstance>({ minRowsToWait: MIN_LINE_ROWS_TO_WAIT, renderer, signal }, settings.columns,
    () => createLineWebgpuPlot(host, settings),
    () => createLineGl(host, settings),
  );
}

/** Points, paths and directions on a map, with or without a basemap below. */
export async function createMapPlot(host: HTMLElement, options: MapPlotOptions): Promise<MapPlotInstance> {
  const { renderer, signal, ...settings } = options;
  return mountPlot<MapInstance>({ renderer, signal }, settings.columns,
    () => createMapWebgpuPlot(host, settings),
    () => createMapGl(host, settings),
  );
}

export async function createHistogramPlot(host: HTMLElement, options: HistogramPlotOptions): Promise<HistogramPlotInstance> {
  const { renderer, signal, ...rest } = options;
  validateRenderer(renderer);
  signal?.throwIfAborted();
  const settings = { ...rest, aggregationBackend: rest.aggregationBackend ?? 'auto' };
  const { aggregationBackend, columns, spec } = settings;
  const forget = columns !== undefined && spec.mode === 'histogram' && aggregationBackend === 'auto' ? await lookThroughColumns(columns, spec) : null;
  return describeHistogram(await mountPlot<HistogramInstance>({ renderer, signal }, columns,
    () => countLikeWebgl(createHistogramWebgpuPlot(host, settings)),
    () => createHistogramGl(host, settings),
  ).finally(() => forget?.()));
}

// These functions stay as long as their plot. Inside of the ones above they would also keep its first columns.

/** Exposes the same aggregation counters on both renderers. */
function countLikeWebgl(plot: HistogramWebgpuPlotInstance) {
  return Object.assign(plot, { getAggregationDiagnostics: () => plot.getWebgpuDiagnostics().aggregation });
}

function describeHistogram(plot: HistogramPlotInstance): HistogramPlotInstance {
  // A plot can switch between raw columns and supplied bars on update.
  // The provider's last computation then describes the previous dataset.
  const getDiagnostics = plot.getDiagnostics;
  plot.getDiagnostics = () => {
    const diagnostics = getDiagnostics();
    return plot.commands.getRenderSnapshot().aggregation.mode === 'bar'
      ? { ...diagnostics, aggregationBackend: 'external' }
      : diagnostics;
  };
  return plot;
}

export async function createParallelPlot(host: HTMLElement, options: ParallelPlotOptions): Promise<ParallelPlotInstance> {
  const { renderer, signal, ...rest } = options;
  const settings = { ...rest, aggregationBackend: rest.aggregationBackend ?? 'auto' };
  return describeParallel(await mountPlot<ParallelInstance>({ renderer, signal }, settings.buffers,
    () => createParallelWebgpuPlot(host, settings),
    () => mountParallelGl(host, settings),
  ));
}

function describeParallel(plot: ParallelInstance & RendererInfo): ParallelPlotInstance {
  const getDiagnostics = plot.getDiagnostics;
  return Object.assign(plot, {
    getDiagnostics: (): ParallelPlotDiagnostics => {
      const { binCount, densityVisible, renderMode } = plot.renderer === 'webgpu'
        ? (plot as unknown as ParallelWebgpuPlotInstance).getWebgpuDiagnostics()
        : plot.getDensityDiagnostics!();
      return { ...getDiagnostics(), binCount, densityVisible, renderMode };
    },
  });
}
