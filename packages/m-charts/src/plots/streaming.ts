import {
  mountScatterStream, type FastScatterWebgpuStreamingPlotOptions, type FastScatterWebgpuStreamingPlotInstance,
} from '../m-scatter-webgpu/adapters/streaming.js';
import {
  mountHistogramStream, type HistogramWebgpuStreamingPlotOptions, type HistogramWebgpuStreamingPlotInstance,
} from '../m-histogram-webgpu/adapters/streaming.js';
import {
  mountParallelStream, type ParallelWebgpuStreamingPlotOptions, type ParallelWebgpuStreamingPlotInstance,
} from '../m-parallel-webgpu/adapters/streaming.js';
import {
  mountLineStream, type LineStream, type LineWebgpuStreamingPlotOptions,
} from '../m-line-webgpu/adapters/streaming.js';
import {
  mountMapStream, type MapStream, type MapWebgpuStreamingPlotOptions,
} from '../m-map-webgpu/adapters/streaming.js';
import {
  createHistogramPlot, createLinePlot, createMapPlot, createParallelPlot, type PlotOptions,
  type HistogramPlotInstance, type LinePlotInstance, type MapPlotInstance, type ParallelPlotInstance, type ScatterPlotInstance,
} from './factories.js';
import { createScatterWebgpuPlot } from '../m-scatter-webgpu/engine/createScatterWebgpuPlot.js';
import { createScatterGlWithStyles } from '../m-scatter/engine/createScatterPlot.js';
import type { ScatterPlotInstance as ScatterInstance } from '../m-scatter/engine/index.js';
import { mountPlot, validateRenderer, type RendererOptions } from './renderer.js';

type Stream<Instance, Adapter extends { streaming: unknown; update: unknown }> =
  Omit<Instance, 'update'> & Pick<Adapter, 'streaming' | 'update'>;

export type ScatterStreamingPlotOptions = PlotOptions<Omit<FastScatterWebgpuStreamingPlotOptions,
  'packedStyles' | 'indexedStyle'>>;
export type LineStreamingPlotOptions = PlotOptions<LineWebgpuStreamingPlotOptions>;
export type MapStreamingPlotOptions = PlotOptions<MapWebgpuStreamingPlotOptions>;
export type HistogramStreamingPlotOptions = PlotOptions<Omit<HistogramWebgpuStreamingPlotOptions, 'clientView'>>;
export type ParallelStreamingPlotOptions = PlotOptions<Omit<ParallelWebgpuStreamingPlotOptions, 'clientView'>>;
export type ScatterStreamingPlotInstance = Stream<ScatterPlotInstance, FastScatterWebgpuStreamingPlotInstance>;
export type LineStreamingPlotInstance = LineStream<LinePlotInstance>;
export type MapStreamingPlotInstance = MapStream<MapPlotInstance>;
export type HistogramStreamingPlotInstance = Stream<HistogramPlotInstance, HistogramWebgpuStreamingPlotInstance>;
export type ParallelStreamingPlotInstance = Stream<ParallelPlotInstance, ParallelWebgpuStreamingPlotInstance>;

function checkStream(options: RendererOptions) {
  validateRenderer(options.renderer);
  if ('clientView' in options && options.clientView !== undefined) {
    throw new TypeError('clientView requires a resident dataset. A stream owns its growing source.');
  }
}

export async function createScatterStreamingPlot(
  host: HTMLElement, options: ScatterStreamingPlotOptions,
): Promise<ScatterStreamingPlotInstance> {
  validateRenderer(options.renderer);
  const { renderer, ...stream } = options;
  return mountScatterStream(host, stream, (element, settings, webglColumns) =>
    mountPlot<ScatterInstance>({ renderer, signal: options.signal }, settings.columns,
      () => createScatterWebgpuPlot(element, settings),
      () => createScatterGlWithStyles(element, {
        ...settings, aggregationBackend: settings.aggregationBackend ?? 'auto',
      }, webglColumns()),
    ));
}

/** Shows a line plot after the first batch and appends the later ones. */
export async function createLineStreamingPlot(
  host: HTMLElement, options: LineStreamingPlotOptions,
): Promise<LineStreamingPlotInstance> {
  validateRenderer(options.renderer);
  const { renderer, ...stream } = options;
  return mountLineStream(host, stream, (element, settings) =>
    createLinePlot(element, { ...settings, renderer, signal: options.signal }));
}

/** Shows a map after the first batch and appends the later ones. */
export async function createMapStreamingPlot(
  host: HTMLElement, options: MapStreamingPlotOptions,
): Promise<MapStreamingPlotInstance> {
  validateRenderer(options.renderer);
  const { renderer, ...stream } = options;
  return mountMapStream(host, stream, (element, settings) =>
    createMapPlot(element, { ...settings, renderer, signal: options.signal }));
}

export async function createHistogramStreamingPlot(
  host: HTMLElement, options: HistogramStreamingPlotOptions,
): Promise<HistogramStreamingPlotInstance> {
  checkStream(options);
  const { renderer, ...stream } = options;
  return mountHistogramStream(host, stream, (element, settings) =>
    createHistogramPlot(element, { ...settings, renderer, signal: options.signal }));
}

export async function createParallelStreamingPlot(
  host: HTMLElement, options: ParallelStreamingPlotOptions,
): Promise<ParallelStreamingPlotInstance> {
  checkStream(options);
  const { renderer, ...stream } = options;
  return mountParallelStream(host, stream, (element, settings) =>
    createParallelPlot(element, { ...settings, renderer, signal: options.signal }));
}

export {
  createFastScatterWebgpuStreamSourceFromRecordBatches as createScatterStreamSourceFromRecordBatches,
  createFastScatterJsonRecordBatchSource as createScatterJsonRecordBatchSource,
} from '../m-scatter-webgpu/adapters/streaming.js';
export type {
  FastScatterWebgpuStreamSource as ScatterStreamSource, FastScatterWebgpuStreamBatch as ScatterStreamBatch,
  FastScatterWebgpuLiveStreamProgress as ScatterStreamProgress,
  FastScatterWebgpuStreamingController as ScatterStreamingController,
} from '../m-scatter-webgpu/adapters/streaming.js';
export type {
  HistogramWebgpuStreamSource as HistogramStreamSource, HistogramWebgpuStreamBatch as HistogramStreamBatch,
  HistogramWebgpuStreamProgress as HistogramStreamProgress, HistogramWebgpuStreamingController as HistogramStreamingController,
} from '../m-histogram-webgpu/adapters/streaming.js';
export type {
  ParallelWebgpuStreamSource as ParallelStreamSource, ParallelWebgpuStreamBatch as ParallelStreamBatch,
  ParallelWebgpuStreamProgress as ParallelStreamProgress, ParallelWebgpuStreamingController as ParallelStreamingController,
} from '../m-parallel-webgpu/adapters/streaming.js';
export type {
  LineStreamBatch, LineStreamingController, LineStreamProgress, LineStreamSource,
} from '../m-line-webgpu/adapters/streaming.js';
export type {
  MapStreamBatch, MapStreamingController, MapStreamProgress, MapStreamSource,
} from '../m-map-webgpu/adapters/streaming.js';
