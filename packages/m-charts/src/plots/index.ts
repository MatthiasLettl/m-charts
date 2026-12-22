/** Framework-free plots. Existing backend-specific entry points remain synchronous. */
export { createHistogramPlot, createParallelPlot, createScatterPlot } from './factories.js';
export type {
  HistogramPlotInstance, HistogramPlotOptions, ParallelPlotDiagnostics, ParallelPlotInstance, ParallelPlotOptions,
  ScatterPlotInstance, ScatterPlotOptions,
} from './factories.js';
export type { PlotRenderer, RendererInfo, RendererOptions, ResolvedPlotRenderer } from './renderer.js';
export type { PlotGestureEvent } from '../plot-engine/core/gestures.js';
export type { AggregationBackend, ResolvedAggregationBackend } from '../plot-engine/core/aggregationWasm.js';

export { createDefaultScatterAxes, createDefaultScatterBindings } from '../m-scatter/engine/index.js';
export type {
  DefaultScatterAxes, DefaultScatterAxesOptions, DefaultScatterAxesTickContext, DefaultScatterBindingsOptions, ScatterGestureMap,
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

export { createDefaultHistogramAxes, createDefaultHistogramBindings } from '../m-histogram/engine/index.js';
export type {
  DefaultHistogramAxes, DefaultHistogramAxesOptions, DefaultHistogramAxisSubplot, DefaultHistogramAxisTickContext,
  DefaultHistogramBindingsOptions, HistogramGestureMap, HistogramLayoutChangeEvent, HistogramPlotCommands,
} from '../m-histogram/engine/index.js';
export {
  createDefaultHistogramViewport, createHistogramClientDataSet, createHistogramClientDataView, normalizeHistogramBarSeries,
} from '../m-histogram/core/index.js';
export type {
  HistogramBarSeries, HistogramClientViewBinding, HistogramColumns, HistogramLayout, HistogramPlotSpec, HistogramViewport,
} from '../m-histogram/core/index.js';

export { createDefaultParallelAxes, createDefaultParallelBindings, createParallelDomBrushHitTest } from '../m-parallel/engine/index.js';
export type {
  DefaultParallelAxes, DefaultParallelAxesOptions, DefaultParallelBindingsOptions, ParallelLayout, ParallelLayoutChangeEvent,
  ParallelGestureMap, ParallelPlotCommands,
} from '../m-parallel/engine/index.js';
export {
  createParallelClientDataSet, createParallelClientDataView, createParallelWebgpuBuffers as createParallelPlotBuffers,
} from '../m-parallel/core/index.js';
export type {
  ParallelAxisDomains, ParallelAxisViewports, ParallelBrushIntervals, ParallelBuffers, ParallelClientViewBinding, ParallelColumns,
} from '../m-parallel/core/index.js';
export { createClientDataView, type ClientDataView } from '../client-data-view/index.js';

export * from './streaming.js';

export * from '../plot-link/index.js';
