import { getSourceColumn } from '../../client-data-view/core/fieldDecoding.js';
import { resetColumnIndexes } from '../../xy-plot/core/columnCache.js';
import type { XyColumns } from '../../xy-plot/core/types.js';
import { bindClientView } from '../../xy-plot/engine/clientBinding.js';
import type { XyEngineOptions, XyPlotInstance } from '../../xy-plot/engine/types.js';
import { createMapViewSource, evaluateMapClientView, hasMapPoints } from '../core/clientView.js';
import { resetColumnRanges } from '../core/columnRange.js';
import type { MapColumns } from '../core/types.js';
import { getMapInternals, screenShapes } from './createMapEngine.js';
import type { MapPlotInstance, MapPlotOptions } from './types.js';

/** @internal Connects the client view of a map, or does nothing without one. */
export function prepareMapBinding(options: MapPlotOptions): {
  readonly columns: MapColumns;
  attach(plot: MapPlotInstance): void;
} {
  const { clientView, columns, spec } = options;
  if (clientView === undefined) {
    // A new plot may get arrays that were filled again.
    resetColumnIndexes(columns as XyColumns);
    return { attach() {}, columns };
  }
  // A point style must not turn into a line width when the application hides its points.
  const hasPoints = hasMapPoints(spec);
  const source = createMapViewSource(columns, hasPoints);
  resetColumnIndexes(source, true);
  resetColumnRanges([source.x, columns.series, ...Object.values(columns.y), ...Object.values(clientView.view.dataset.fields).map(getSourceColumn)]);
  const binding = bindClientView<XyEngineOptions, XyPlotInstance>({
    clientView,
    evaluate: (_, columns) => evaluateMapClientView(clientView, columns, hasPoints),
    name: 'Map',
    needsEvaluation: () => false,
    options: options as unknown as XyEngineOptions,
    // A preview reads the marks that are on the screen, like the selection does afterwards.
    readAggregates: (plot, _columns, { points = [] }) => () =>
      getMapInternals(plot).select(screenShapes.get(points) ?? { kind: 'ground', points }),
    readSource: (columns) => createMapViewSource(columns as MapColumns, hasPoints),
    source,
  });
  return {
    attach: (plot) => binding.attach(plot as unknown as XyPlotInstance),
    columns: binding.initial.interactionColumns as MapColumns,
  };
}
