/** Framework-free plots. Existing backend-specific entry points remain synchronous. */
export { createHistogramPlot, createParallelPlot, createScatterPlot } from './factories.js';
export type {
  HistogramPlotInstance, HistogramPlotOptions, ParallelPlotInstance, ParallelPlotOptions,
  ScatterPlotInstance, ScatterPlotOptions,
} from './factories.js';
export type { PlotRenderer, RendererInfo, RendererOptions, ResolvedPlotRenderer } from './renderer.js';
export type { AggregationBackend, ResolvedAggregationBackend } from '../plot-engine/core/aggregationWasm.js';

export { createDefaultScatterAxes, createDefaultScatterBindings } from '../m-scatter/engine/index.js';
export type {
  DefaultScatterAxesOptions, DefaultScatterAxesTickContext, DefaultScatterBindingsOptions,
  ScatterLayoutChangeEvent, ScatterLayoutSnapshot, ScatterPlotCommands, ScatterReferenceLine,
} from '../m-scatter/engine/index.js';
export {
  calculateScatterDomain, createDefaultScatterViewport, createScatterBuffers, encodeScatterSchemaRows,
  createFastScatterClientDataView as createScatterClientDataView,
  createFastScatterClientDataSet as createScatterClientDataSet,
} from '../m-scatter/core/index.js';
export type {
  FastScatterPointColumns as ScatterPointColumns, ScatterPlotSpec, ScatterDataDomain, ScatterViewport,
  FastScatterClientViewBinding as ScatterClientViewBinding,
} from '../m-scatter/core/index.js';

export { createDefaultHistogramBindings } from '../m-histogram/engine/index.js';
export type { DefaultHistogramBindingsOptions, HistogramPlotCommands } from '../m-histogram/engine/index.js';
export {
  createDefaultHistogramViewport, createHistogramClientDataSet, createHistogramClientDataView, normalizeHistogramBarSeries,
} from '../m-histogram/core/index.js';
export type { HistogramBarSeries, HistogramClientViewBinding, HistogramColumns, HistogramPlotSpec, HistogramViewport } from '../m-histogram/core/index.js';

export { createDefaultParallelBindings, createParallelDomBrushHitTest } from '../m-parallel/engine/index.js';
export type { DefaultParallelBindingsOptions, ParallelPlotCommands } from '../m-parallel/engine/index.js';
export {
  createParallelClientDataSet, createParallelClientDataView, createParallelWebgpuBuffers as createParallelPlotBuffers,
} from '../m-parallel/core/index.js';
export type {
  ParallelAxisDomains, ParallelAxisViewports, ParallelBrushIntervals, ParallelBuffers, ParallelClientViewBinding, ParallelColumns,
} from '../m-parallel/core/index.js';
export { createClientDataView, type ClientDataView } from '../client-data-view/index.js';

export * from './streaming.js';
