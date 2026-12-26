import { validateBinding } from '../../client-data-view/core/validateBinding.js';
import { getVisibleLinkedRowList } from '../../client-data-view/core/linkAdapter.js';
import { defineRows, extendWithRows } from '../../client-data-view/core/rowList.js';
import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { boundColumns, retainColumnIndexes } from '../core/columnCache.js';
import type { XyClientViewBinding, XyClientViewEvaluation } from '../core/clientView.js';
import type { XyColumns } from '../core/index.js';
import { setLinkedSelection } from './selectionState.js';
import { registerXyLink, type XyLinkShape } from './linkAdapter.js';
import type { XyEngineOptions, XyPlotInstance } from './types.js';

export interface XyClientViewSetup<Options extends XyEngineOptions, Plot extends XyPlotInstance> {
  readonly clientView: XyClientViewBinding;
  /** Starts the error about replaced columns, for example `Scatter`. */
  readonly name: string;
  readonly options: Options;
  readonly source: XyColumns;
  /** Reads the view. `options` carry the latest `update`. */
  evaluate(options: Options): XyClientViewEvaluation;
  /** Options that depend on the evaluation. */
  getDerivedOptions?(evaluation: XyClientViewEvaluation, options: Options): Partial<Options>;
  /** Whether a changed option needs another evaluation. */
  needsEvaluation(changed: Partial<Options>, options: Options): boolean;
  readAggregates?(plot: Plot, columns: XyColumns, shape: XyLinkShape): (() => RowMask) | null;
}

/** Shows a client view in a plot and connects it to plot links. */
export function bindClientView<Options extends XyEngineOptions, Plot extends XyPlotInstance>(
  { clientView, evaluate, getDerivedOptions, name, needsEvaluation, options: initial, readAggregates, source }:
    XyClientViewSetup<Options, Plot>,
) {
  const { columns } = initial;
  let options = initial;
  const evaluateBound = () => {
    const next = evaluate(options);
    boundColumns.add(next.interactionColumns);
    return next;
  };
  let evaluation = evaluateBound();
  // Set by a plot link.
  let highlight: RowMask | null = null;
  const fields = Object.keys(columns.y).map((key) => clientView.yFieldByKey?.[key] ?? key);
  fields.push(clientView.xField ?? columns.xKey ?? 'x');
  return {
    initial: evaluation,
    initialOptions: getDerivedOptions?.(evaluation, options),
    attach(plot: Plot, apply?: (next: XyClientViewEvaluation) => void) {
      plot.use(() => validateBinding(clientView.view, columns.x.length, fields));
      plot.use(() => retainColumnIndexes(source));
      const update = plot.update.bind(plot);
      const refresh = (mutable: Partial<XyEngineOptions> = {}) => {
        evaluation = evaluateBound();
        const linked = highlight === null ? {} :
          defineRows({}, 'selectedSourceIndices', getVisibleLinkedRowList(highlight, evaluation.activeMask, columns.x.length));
        update(extendWithRows(extendWithRows(linked, mutable), {
          columns: evaluation.interactionColumns, ...getDerivedOptions?.(evaluation, options),
        }));
        apply?.(evaluation);
      };
      plot.update = (changes: Partial<XyEngineOptions>) => {
        const { columns: next } = changes;
        const mutable = extendWithRows({}, changes);
        delete mutable.columns;
        if (next !== undefined && next !== columns) {
          throw new TypeError(`${name} source columns are immutable while clientView is attached; recreate the view and plot for a new dataset.`);
        }
        const isStale = needsEvaluation(mutable as Partial<Options>, options);
        const known = extendWithRows({}, mutable) as Partial<Options>;
        // A selection is no part of the view, so that nothing has to list its rows here.
        delete known.selectedSourceIndices;
        for (const [key, value] of Object.entries(known)) if (value === undefined) delete known[key as keyof Options];
        options = { ...options, ...known };
        if (isStale) refresh(mutable);
        else update(extendWithRows(mutable, getDerivedOptions?.(evaluation, options) ?? {}));
      };
      plot.use(() => clientView.view.on('change', () => refresh()));
      registerXyLink(plot, {
        getColumns: () => evaluation.interactionColumns,
        readAggregates: readAggregates && ((shape) => readAggregates(plot, evaluation.interactionColumns, shape)),
        setHighlight(rows) {
          highlight = rows;
          setLinkedSelection(plot, rows !== null);
        },
        view: clientView.view,
      });
    },
  };
}
