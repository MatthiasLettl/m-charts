import { validateBinding } from '../../client-data-view/core/validateBinding.js';
import { getClientViewFilterMask } from '../../client-data-view/core/controller.js';
import { extendWithRows } from '../../client-data-view/core/rowList.js';
import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { evaluateHistogramClientView, type HistogramClientViewBinding } from '../core/clientView.js';
import { resolveHistogramRendererTheme } from '../core/renderer.js';
import { SelectedRows } from '../core/selectedRows.js';
import type { HistogramColumns } from '../core/types.js';
import { getHistogramLinkAccess, getVisibleRows, registerHistogramLink } from './linkAdapter.js';
import type { HistogramPlotInstance, HistogramPlotOptions } from './types.js';

const streamedRows = new WeakMap<HistogramClientViewBinding, (columns: HistogramColumns, changes: Partial<HistogramPlotOptions>) => void>();

/** @internal Shows the rows of `columns`, which the view of a stream has already. */
export function appendToHistogramBinding(clientView: HistogramClientViewBinding, columns: HistogramColumns, changes: Partial<HistogramPlotOptions>): void {
  streamedRows.get(clientView)!(columns, changes);
}

export function prepareHistogramBinding(options: HistogramPlotOptions) {
  const { clientView } = options;
  let { columns } = options;
  if (!clientView) return;
  if (!columns || options.spec.mode !== 'histogram') {
    throw new TypeError('Histogram clientView requires raw columns in histogram mode; pre-aggregated bars have no row pipeline.');
  }

  let sourceSpec = options.spec;
  let theme = options.theme;
  const source = columns;
  const evaluate = () => evaluateHistogramClientView(
    clientView, columns!, resolveHistogramRendererTheme(theme).defaultBarColor.map((v) => Math.round(v * 255)),
  );
  let evaluation = evaluate();
  // Set by a plot link. Own filters of the view reset another selection, a row mask keeps it.
  let highlight: RowMask | null = null;
  let filterMask = getClientViewFilterMask(clientView.view);
  const projectSpec = () => ({
    ...sourceSpec,
    parameters: sourceSpec.parameters.map((parameter) => {
      const projected = evaluation.columns.parameters?.find((p) => p.key === parameter.key);
      const original = source.parameters?.find((p) => p.key === parameter.key);
      return projected && projected !== original ? { ...projected, label: parameter.label } : parameter;
    }),
  });
  let spec = projectSpec();
  const fields = Object.keys(source.valuesByParameter).map((key) => clientView.fieldByParameter?.[key] ?? key);
  return {
    initial: { columns: evaluation.columns, spec, aggregation: undefined },
    diagnostics: () => ({
      ...evaluation.metrics, revision: evaluation.revision, sourceStyleMode: evaluation.sourceStyleMode,
    }),
    attach(plot: HistogramPlotInstance) {
      plot.use(() => validateBinding(clientView.view, () => columns!.ids.length, fields));
      const update = plot.update.bind(plot);
      streamedRows.set(clientView, (added, changes) => {
        columns = added;
        filterMask = getClientViewFilterMask(clientView.view);
        evaluation = evaluate();
        spec = projectSpec();
        // Selected bars go on in new rows.
        getHistogramLinkAccess(plot).update({ ...changes, columns: evaluation.columns, spec },
          highlight === null ? undefined : { isRepeated: true, rows: getVisibleRows(highlight, evaluation.activeMask) });
      });
      plot.update = (options) => {
        const { aggregation, columns: nextColumns, spec: nextSpec } = options;
        // A copy would list the rows of a mask.
        const mutable = extendWithRows({}, options);
        for (const key of ['aggregation', 'columns', 'spec'] as const) delete mutable[key];
        if (nextColumns !== undefined && nextColumns !== columns) {
          throw new TypeError('Histogram source columns are immutable while clientView is attached; recreate the view and plot for a new dataset.');
        }
        if (aggregation !== undefined) throw new TypeError('An aggregation override is unavailable while clientView is attached.');
        if (nextSpec !== undefined) {
          if (nextSpec.mode !== 'histogram' || nextSpec.parameters.some((p) => !Object.hasOwn(source.valuesByParameter, p.key))) {
            throw new TypeError('Client histogram specs require resident raw parameters.');
          }
          sourceSpec = nextSpec;
          spec = projectSpec();
        }
        if (mutable.theme !== undefined && mutable.theme !== theme) {
          theme = mutable.theme;
          evaluation = evaluate();
          update(extendWithRows(mutable, { columns: evaluation.columns, spec }));
        } else {
          update(nextSpec === undefined ? mutable : extendWithRows(mutable, { spec }));
        }
      };
      plot.use(() => clientView.view.on('change', () => {
        const previous = evaluation;
        const previousFilterMask = filterMask;
        filterMask = getClientViewFilterMask(clientView.view);
        evaluation = evaluate();
        if (previous.fields !== evaluation.fields) spec = projectSpec();
        const dataChanged = previous.columns.valuesByParameter !== evaluation.columns.valuesByParameter ||
          previous.activeMask !== evaluation.activeMask;
        const maskOnly = previousFilterMask === filterMask &&
          previous.columns.valuesByParameter === evaluation.columns.valuesByParameter;
        getHistogramLinkAccess(plot).update({ columns: evaluation.columns, spec, ...(dataChanged && { hoverSourceIndex: null }) },
          !dataChanged ? undefined
            : highlight !== null ? { isRepeated: true, rows: getVisibleRows(highlight, evaluation.activeMask) }
            : maskOnly ? undefined : { isRepeated: false, rows: SelectedRows.none });
        plot.commands.render();
      }));
      registerHistogramLink(plot, {
        getColumns: () => evaluation.columns,
        setHighlight(rows) { highlight = rows; },
        view: clientView.view,
      });
    },
  };
}
