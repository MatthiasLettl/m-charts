import { evaluateXyLineView } from '../../xy-plot/core/clientView.js';
import { resetColumnIndexes } from '../../xy-plot/core/columnCache.js';
import { bindClientView } from '../../xy-plot/engine/clientBinding.js';
import type { XyEngineOptions, XyPlotInstance } from '../../xy-plot/engine/types.js';
import { createLineViewSource } from '../core/clientView.js';
import type { LineColumns } from '../core/types.js';
import type { LinePlotInstance, LinePlotOptions } from './types.js';

/** @internal Connects the client view of a line plot, or does nothing without one. */
export function prepareLineBinding(options: LinePlotOptions): {
  readonly columns: LineColumns;
  attach(plot: LinePlotInstance): void;
} {
  const { clientView, columns } = options;
  if (clientView === undefined) {
    // A new plot may get arrays that were filled again.
    resetColumnIndexes(columns);
    return { attach() {}, columns };
  }
  const source = createLineViewSource(columns);
  resetColumnIndexes(source, true);
  const binding = bindClientView<XyEngineOptions, XyPlotInstance>({
    clientView,
    evaluate: (_, columns) => evaluateXyLineView(clientView, columns),
    name: 'Line',
    needsEvaluation: () => false,
    options: options as unknown as XyEngineOptions,
    readSource: (columns) => createLineViewSource(columns as LineColumns),
    source,
  });
  return {
    attach: (plot) => binding.attach(plot as unknown as XyPlotInstance),
    columns: binding.initial.interactionColumns as LineColumns,
  };
}
