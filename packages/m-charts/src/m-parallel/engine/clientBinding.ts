import type { ParallelBuffers } from '../core/buffers.js';
import { getValueRows } from '../../client-data-view/core/formulaColumn.js';
import { validateBinding } from '../../client-data-view/core/validateBinding.js';
import { evaluateParallelClientView, type ParallelClientViewBinding } from '../core/clientView.js';
import { hasMovedAxes } from '../core/movedAxes.js';
import { MarkedRows } from '../core/markedRows.js';
import { extendWithRows, getRows } from '../../client-data-view/core/rowList.js';
import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { getParallelInternals, getParallelStreamTarget } from './createParallelEngine.js';
import { registerParallelLink } from './linkAdapter.js';
import type { ParallelFastPlotInstance, ParallelFastPlotOptions } from './types.js';

const streamedRows = new WeakMap<ParallelClientViewBinding, (buffers: ParallelBuffers) => boolean>();

/** @internal Shows the rows of `buffers`, which the view of a stream has already. Returns what the plot returns for new rows. */
export function appendToParallelBinding(clientView: ParallelClientViewBinding, buffers: ParallelBuffers): boolean {
  return streamedRows.get(clientView)!(buffers);
}

export function prepareParallelBinding(options: ParallelFastPlotOptions) {
  const { clientView } = options;
  let { buffers } = options;
  if (!clientView) return;
  let given = buffers;
  let theme = options.theme;
  const evaluate = () => evaluateParallelClientView(
    clientView, buffers, theme?.lineColor.map((v) => Math.round(v * 255)),
  );
  let evaluation = evaluate();
  // Set by a plot link.
  let highlight: RowMask | null = null;
  // The plot keeps a running preview by itself. Setting its brushes would commit them.
  let previewsBrushes = false;
  // Set while the plot gets its own brushes again.
  let repeatsBrushes = false;
  const fields = buffers.axisOrder.map((key) => clientView.fieldByAxis?.[key] ?? key);
  return {
    initial: evaluation.buffers,
    diagnostics: () => ({
      ...evaluation.metrics, revision: evaluation.revision, sourceStyleMode: evaluation.sourceStyleMode,
    }),
    attach(plot: ParallelFastPlotInstance) {
      plot.use(() => validateBinding(clientView.view, () => buffers.recordCount, fields));
      const { getSelectedRows, update } = getParallelInternals(plot);
      streamedRows.set(clientView, (added) => {
        buffers = added;
        evaluation = evaluate();
        return getParallelStreamTarget(plot).append(evaluation.buffers, []);
      });
      plot.on('brushpreview', () => { previewsBrushes = true; });
      plot.on('brushcommit', () => { previewsBrushes = false; });
      plot.on('brushcancel', () => { previewsBrushes = false; });
      const apply = (mutable: Parameters<typeof update>[0] = {}) => {
        const previous = evaluation.buffers;
        evaluation = evaluate();
        const snapshot = plot.commands.getStateSnapshot();
        repeatsBrushes = true;
        const given = getRows(mutable, 'selectedSourceIndices');
        const selected = given ? MarkedRows.given(given, buffers.recordCount)
          : highlight === null ? getSelectedRows() : MarkedRows.linked(highlight, evaluation.activeMask, buffers.recordCount);
        try { update(extendWithRows({
          ...(previewsBrushes ? {} : { brushIntervals: snapshot.brush.brushIntervals }),
          axisViewports: snapshot.axisViewports,
          inspection: null,
        }, extendWithRows(mutable, { buffers: evaluation.buffers })), selected); } finally { repeatsBrushes = false; }
        // The brushes stay on the axes, so other values mean other rows.
        const read = (shown: ParallelBuffers) => buffers.axisOrder.map((axis) => shown.rawValuesByAxis[axis]!).flatMap((values) => [values, getValueRows(shown, [values])]);
        const values = read(evaluation.buffers);
        if (read(previous).some((before, index) => before !== values[index])) link.selectBrushesAgain();
      };
      plot.update = (options) => {
        const { buffers: next = given } = options;
        // A copy would list the rows of a mask.
        const mutable = extendWithRows({}, options);
        delete mutable.buffers;
        const isMoved = next !== given;
        if (isMoved) {
          if (!hasMovedAxes(next, buffers)) {
            throw new TypeError('Parallel source buffers are immutable while clientView is attached, except for the order of the axes; recreate the view and plot for a new dataset.');
          }
          given = next;
          // These may still have the rows in the order of before.
          buffers = { ...next, webglSegmentBuffers: undefined, webgpuPackedData: undefined };
        }
        if (isMoved || (mutable.theme !== undefined && mutable.theme !== theme)) {
          theme = mutable.theme ?? theme;
          const { brushIntervals } = mutable;
          delete mutable.brushIntervals;
          // New brushes are a commit of their own, also next to a new theme or order.
          if (brushIntervals !== undefined) update({ brushIntervals });
          apply(mutable);
        } else update(mutable);
      };
      plot.use(() => clientView.view.on('change', () => apply()));
      const link = registerParallelLink(plot, {
        getBuffers: () => evaluation.buffers,
        repeatsBrushes: () => repeatsBrushes,
        setHighlight(rows) { highlight = rows; },
        view: clientView.view,
      });
    },
  };
}
