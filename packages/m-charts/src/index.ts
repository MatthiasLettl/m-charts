/**
 * One import for everything: the renderer-neutral plots API, default bindings and
 * axes, data helpers, client data views, and all public types. Bundlers keep only
 * what you import.
 *
 * Where two modules export the same name, the root keeps the renderer-neutral
 * plots API (`createScatterPlot`, `createLinePlot`, `createMapPlot`, `createHistogramPlot`, `createParallelPlot`,
 * `createTablePlot`).
 * Renderer-specific versions stay reachable through the namespaces below and the
 * existing subpath entries.
 */
export * from './plot-engine/index.js';
export * from './plot-engine-webgpu/index.js';
export * from './client-data-view/index.js';
export * from './m-scatter/index.js';
export * from './m-scatter-webgpu/index.js';
export * from './m-line/index.js';
export * from './m-line-webgpu/index.js';
export * from './m-map/index.js';
export * from './m-map-webgpu/index.js';
export * from './m-histogram/index.js';
export * from './m-histogram-webgpu/index.js';
export * from './m-parallel/index.js';
export * from './m-parallel-webgpu/index.js';
export * from './m-table/index.js';
export * from './plots/index.js';

// Resolve names that several modules export.
export {
  createHistogramPlot, createLinePlot, createMapPlot, createParallelPlot, createParallelPlotBuffers, createScatterPlot, createTablePlot,
  createTableStreamingPlot,
} from './plots/index.js';
export type {
  HistogramPlotInstance, HistogramPlotOptions, LinePlotInstance, LinePlotOptions, MapPlotInstance, MapPlotOptions, ParallelPlotInstance,
  ParallelPlotOptions, ScatterPlotInstance, ScatterPlotOptions, TablePlotInstance, TablePlotOptions,
} from './plots/index.js';
export { createFastScatterPlot } from './m-scatter/index.js';
export { createParallelFastPlot } from './m-parallel/index.js';
export type { FastPlotRecordIdentity, FastPlotTableInput } from './m-scatter/index.js';

// Namespaced access, unchanged from earlier releases.
export * as PlotEngine from './plot-engine/index.js';
export * as PlotEngineWebgpu from './plot-engine-webgpu/index.js';
export * as ClientDataView from './client-data-view/index.js';
export * as MScatter from './m-scatter/index.js';
export * as MScatterWebgpu from './m-scatter-webgpu/index.js';
export * as MLine from './m-line/index.js';
export * as MLineWebgpu from './m-line-webgpu/index.js';
export * as MMap from './m-map/index.js';
export * as MMapWebgpu from './m-map-webgpu/index.js';
export * as MParallel from './m-parallel/index.js';
export * as MParallelWebgpu from './m-parallel-webgpu/index.js';
export * as MHistogram from './m-histogram/index.js';
export * as MHistogramWebgpu from './m-histogram-webgpu/index.js';
export * as MTable from './m-table/index.js';
