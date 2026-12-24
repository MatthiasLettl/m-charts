import { prepareTableBinding } from './clientBinding.js';
import { createTableEngine } from './createTableEngine.js';
import type { TablePlotInstance, TablePlotOptions } from './types.js';

/**
 * Rows and columns as a table. `createTablePlot` of `m-charts/plots` is the same
 * table with the asynchronous start of the other charts.
 */
export function createTablePlot(hostElement: HTMLElement, options: TablePlotOptions): TablePlotInstance {
  const { clientView: _clientView, ...engineOptions } = options;
  void _clientView;
  const binding = prepareTableBinding(options);
  const plot = createTableEngine(hostElement, { ...engineOptions, columns: binding.columns, ...(binding.spec && { spec: binding.spec }) });
  binding.attach(plot);
  return plot;
}
