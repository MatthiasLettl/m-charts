import { validateBinding } from '../../client-data-view/core/validateBinding.js';
import { evaluateParallelClientView } from '../core/clientView.js';
import { getVisibleLinkedRows } from '../../client-data-view/core/linkAdapter.js';
import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { registerParallelLink } from './linkAdapter.js';
import type { ParallelFastPlotInstance, ParallelFastPlotOptions } from './types.js';

export function prepareParallelBinding(options: ParallelFastPlotOptions) {
  const { buffers, clientView } = options;
  if (!clientView) return;
  let theme = options.theme;
  const evaluate = () => evaluateParallelClientView(
    clientView, buffers, theme?.lineColor.map((v) => Math.round(v * 255)),
  );
  let evaluation = evaluate();
  // Set by a plot link.
  let highlight: RowMask | null = null;
  const fields = buffers.axisOrder.map((key) => clientView.fieldByAxis?.[key] ?? key);
  return {
    initial: evaluation.buffers,
    diagnostics: () => ({
      ...evaluation.metrics, revision: evaluation.revision, sourceStyleMode: evaluation.sourceStyleMode,
    }),
    attach(plot: ParallelFastPlotInstance) {
      plot.use(() => validateBinding(clientView.view, buffers.recordCount, fields));
      const update = plot.update.bind(plot);
      const apply = (mutable: Parameters<typeof update>[0] = {}) => {
        evaluation = evaluate();
        const snapshot = plot.commands.getStateSnapshot();
        update({
          brushIntervals: snapshot.brush.brushIntervals,
          axisViewports: snapshot.axisViewports,
          selectedSourceIndices: highlight === null
            ? snapshot.selectedSourceIndices : getVisibleLinkedRows(highlight, evaluation.activeMask),
          inspection: null,
          ...mutable, buffers: evaluation.buffers,
        });
      };
      plot.update = ({ buffers: next, ...mutable }) => {
        if (next !== undefined && next !== buffers) {
          throw new TypeError('Parallel source buffers are immutable while clientView is attached; recreate the view and plot for a new dataset.');
        }
        if (mutable.theme !== undefined && mutable.theme !== theme) {
          theme = mutable.theme;
          apply(mutable);
        } else update(mutable);
      };
      plot.use(() => clientView.view.on('change', () => apply()));
      registerParallelLink(plot, {
        getBuffers: () => evaluation.buffers,
        setHighlight(rows) { highlight = rows; },
        view: clientView.view,
      });
    },
  };
}
