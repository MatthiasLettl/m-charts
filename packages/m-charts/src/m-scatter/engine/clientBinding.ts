import { bindClientView } from '../../xy-plot/engine/clientBinding.js';
import { resetScatterIndexes } from '../core/columnCache.js';
import { evaluateFastScatterClientView } from '../core/clientView.js';
import { readHeatmapShape } from './linkAdapter.js';
import type { FastScatterPlotInstance, FastScatterPlotOptions } from './types.js';

export function prepareScatterBinding(options: FastScatterPlotOptions, source = options.columns) {
  const { clientView } = options;
  // A remount may reuse storage from a disposed plot. Clear stale order
  // before the initial projection or renderer can consult it.
  resetScatterIndexes(source, clientView !== undefined);
  if (!clientView) return;
  return bindClientView<FastScatterPlotOptions, FastScatterPlotInstance>({
    clientView,
    evaluate: ({ theme }, columns) => evaluateFastScatterClientView(clientView, columns, theme?.defaultPointColor),
    getDerivedOptions: ({ transformedX, transformedYKeys }, { hoverIndex }) => ({
      hoverIndex: transformedX || transformedYKeys.size > 0 ? undefined : hoverIndex,
    }),
    name: 'Scatter',
    needsEvaluation: ({ theme }, current) => theme !== undefined && theme !== current.theme,
    options,
    readAggregates: readHeatmapShape,
    source,
  });
}
