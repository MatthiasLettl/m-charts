import { validateBinding } from '../../client-data-view/core/validateBinding.js';
import { getVisibleLinkedRows } from '../../client-data-view/core/linkAdapter.js';
import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { boundScatterColumns, resetScatterIndexes, retainScatterIndexes } from '../core/columnCache.js';
import { evaluateFastScatterClientView, type FastScatterClientViewEvaluation } from '../core/clientView.js';
import { setScatterLinkedSelection } from './createScatterEngine.js';
import { registerScatterLink } from './linkAdapter.js';
import type { FastScatterPlotInstance, FastScatterPlotOptions } from './types.js';

export function prepareScatterBinding(options: FastScatterPlotOptions, source = options.columns) {
  const { columns, clientView } = options;
  // A remount may reuse storage from a disposed plot. Clear stale order
  // before the initial projection or renderer can consult it.
  resetScatterIndexes(source, clientView !== undefined);
  if (!clientView) return;
  let { theme, hoverIndex } = options;
  const evaluate = () => {
    const next = evaluateFastScatterClientView(clientView, source, theme?.defaultPointColor);
    boundScatterColumns.add(next.interactionColumns);
    return next;
  };
  let evaluation = evaluate();
  // Set by a plot link.
  let highlight: RowMask | null = null;
  const effectiveIndex = () => evaluation.transformedX || evaluation.transformedYKeys.size > 0 ? undefined : hoverIndex;
  const fields = Object.keys(columns.y).map((key) => clientView.yFieldByKey?.[key] ?? key);
  fields.push(clientView.xField ?? columns.xKey ?? 'x');
  return {
    initial: evaluation,
    hoverIndex: effectiveIndex(),
    attach(plot: FastScatterPlotInstance, apply?: (next: FastScatterClientViewEvaluation) => void) {
      plot.use(() => validateBinding(clientView.view, columns.x.length, fields));
      plot.use(() => retainScatterIndexes(source));
      const update = plot.update.bind(plot);
      const refresh = (mutable: Parameters<typeof update>[0] = {}) => {
        evaluation = evaluate();
        update({
          ...(highlight === null ? {} : {
            selectedSourceIndices: getVisibleLinkedRows(highlight, evaluation.activeMask),
          }),
          ...mutable,
          columns: evaluation.interactionColumns,
          hoverIndex: effectiveIndex(),
        });
        apply?.(evaluation);
      };
      plot.update = ({ columns: next, ...mutable }) => {
        if (next !== undefined && next !== columns) {
          throw new TypeError('Scatter source columns are immutable while clientView is attached; recreate the view and plot for a new dataset.');
        }
        if (mutable.hoverIndex !== undefined) hoverIndex = mutable.hoverIndex;
        if (mutable.theme !== undefined && mutable.theme !== theme) {
          theme = mutable.theme;
          refresh(mutable);
        } else update({ ...mutable, hoverIndex: effectiveIndex() });
      };
      plot.use(() => clientView.view.on('change', () => refresh()));
      registerScatterLink(plot, {
        getColumns: () => evaluation.interactionColumns,
        setHighlight(rows) {
          highlight = rows;
          setScatterLinkedSelection(plot, rows !== null);
        },
        view: clientView.view,
      });
    },
  };
}
