/** Framework-free plots. Existing backend-specific entry points remain synchronous. */
export { createHistogramPlot, createLinePlot, createMapPlot, createParallelPlot, createScatterPlot } from './factories.js';
export type {
  HistogramPlotInstance, HistogramPlotOptions, LinePlotInstance, LinePlotOptions, MapPlotInstance, MapPlotOptions,
  ParallelPlotDiagnostics, ParallelPlotInstance, ParallelPlotOptions, ScatterPlotInstance, ScatterPlotOptions,
} from './factories.js';
export { createTablePlot, createTableStreamingPlot } from './table.js';
export type {
  TablePlotInstance, TablePlotOptions, TableRendererInfo, TableStreamingPlotInstance, TableStreamingPlotOptions,
} from './table.js';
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

export { createDefaultLineAxes, createDefaultLineBindings } from '../m-line/engine/index.js';
export type {
  DefaultLineAxes, DefaultLineAxesOptions, DefaultLineAxesTickContext, DefaultLineBindingsOptions, LineGestureMap,
  LineLayoutChangeEvent, LineLayoutSnapshot, LinePlotCommands, LineReferenceLine, LineWidthAdjustRequestEvent,
} from '../m-line/engine/index.js';
export {
  calculateLineDomain, createDefaultLineViewport, createLineClientDataSet, createLineClientDataView,
  DEFAULT_LINE_COLORS, DEFAULT_LINE_COLORS_DARK, stepLineWidthScale,
} from '../m-line/core/index.js';
export type {
  LineClientViewBinding, LineColor, LineColumns, LineDash, LineHoverEvent, LineHoverValue, LineLegendItem, LinePlotSpec,
  LineSeriesSpec, LineSpec, LineSubplotSpec, LineTheme, LineViewport, LineVisualizationMode, LineYAxisSpec,
} from '../m-line/core/index.js';

export { createDefaultMapBindings, createDefaultMapOverlays, createMapMeasurement, MAP_GESTURES } from '../m-map/engine/index.js';
export type {
  DefaultMapBindingsOptions, DefaultMapOverlaysOptions, MapGestureMap, MapGesturePreset, MapLayoutChangeEvent, MapLayoutSnapshot,
  MapMarkerChangeEvent, MapOverlayDescriptor, MapPlotCommands, MapSizeAdjustRequestEvent, MapViewportChangeEvent,
} from '../m-map/engine/index.js';
export {
  calculateMapDomain, createMapClientDataSet, createMapClientDataView, DEFAULT_MAP_COLORS, DEFAULT_MAP_COLORS_DARK, measureMapBearing,
  measureMapDistance, moveMapPosition, stepMapSizeScale,
} from '../m-map/core/index.js';
export type {
  MapBasemap, MapBasemapHandlers, MapBounds, MapCameraState, MapClientViewBinding, MapColor, MapColumns, MapDash, MapGlobeMatrices, MapHoverEvent, MapLayerSpec,
  MapLegendItem, MapLineLayer, MapMarker, MapMeasurementEvent, MapPlotSpec, MapPointLayer, MapPosition, MapProjection, MapRayLayer,
  MapSegmentLayer, MapSelectionEvent, MapSeriesSpec, MapShape, MapTheme, MapViewport,
} from '../m-map/core/index.js';
export { createMapLibreBasemap } from '../m-map/adapters/index.js';
export type { MapLibreMap } from '../m-map/adapters/index.js';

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

export { createDefaultTableBindings, TABLE_CELL_GESTURES, TABLE_CHECKBOX_GESTURES, TABLE_GESTURES, TABLE_HEADER_GESTURES } from '../m-table/engine/index.js';
export type {
  DefaultTableBindingsOptions, TableBinding, TableBrushEvent, TableCellRequest, TableColumnLayoutChangeEvent, TableColumnPlace, TableCopyEvent, TableGestureMap,
  TableGesturePreset, TableHeaderGestureMap, TableLayoutChangeEvent, TableLayoutSnapshot, TablePlotCommands, TableRowRequest,
  TableRowsChangeEvent, TableSortChangeEvent, TableStateSnapshot, TableTextOptions, TableViewportChangeEvent, TableViewportRenderEvent,
} from '../m-table/engine/index.js';
export { createDefaultTableSpec, createTableClientDataSet, createTableClientDataView, createTableColumns } from '../m-table/core/index.js';
export type {
  TableAlign, TableCell, TableCellAddress, TableCellRange, TableCellSelectionEvent, TableCellStyle, TableClientViewBinding, TableColumnKind, TableColumns,
  TableColumnSpec, TableColumnState, TableColumnValues,
  TableElementCell, TableFont, TableHoverEvent, TablePlotSpec, TableRowColor, TableRowRef, TableRowSet, TableSelectionEvent, TableSort, TableTheme, TableViewport,
} from '../m-table/core/index.js';
export type { TableStreamBatch, TableStreamClientView, TableStreamingController, TableStreamProgress, TableStreamSource } from '../m-table/adapters/index.js';
export { createClientDataView, type ClientDataView } from '../client-data-view/index.js';

export * from './streaming.js';
export { readColumnBatches, type ColumnBatch, type ColumnBatchOptions } from '../plot-engine/core/columnBatches.js';

export * from '../plot-link/index.js';
