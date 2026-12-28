import { getSourceColumn } from '../../client-data-view/core/fieldDecoding.js';
import { validateBinding } from '../../client-data-view/core/validateBinding.js';
import { getVisibleLinkedRowList } from '../../client-data-view/core/linkAdapter.js';
import { defineRows, extendWithRows } from '../../client-data-view/core/rowList.js';
import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { boundColumns, resetColumnIndexes, retainColumnIndexes } from '../core/columnCache.js';
import { markAppended } from '../../plot-engine/core/appendedRows.js';
import { setXyValueRows, streamedViews, type XyClientViewBinding, type XyClientViewEvaluation } from '../core/clientView.js';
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
  /** The `source` of the columns of a stream, for charts that do not take them as they are. */
  readSource?(columns: XyColumns): XyColumns;
  /** Reads the view of `source`. `options` carry the latest `update`. */
  evaluate(options: Options, source: XyColumns): XyClientViewEvaluation;
  /** Options that depend on the evaluation. */
  getDerivedOptions?(evaluation: XyClientViewEvaluation, options: Options): Partial<Options>;
  /** Whether a changed option needs another evaluation. */
  needsEvaluation(changed: Partial<Options>, options: Options): boolean;
  readAggregates?(plot: Plot, columns: XyColumns, shape: XyLinkShape): (() => RowMask) | null;
}

const streamedRows = new WeakMap<XyClientViewBinding, (columns: XyColumns) => XyClientViewEvaluation>();

/** @internal The view of a stream has the rows of `columns` now. The chart gets them from the stream. */
export function appendToClientBinding(clientView: XyClientViewBinding, columns: XyColumns): XyClientViewEvaluation {
  return streamedRows.get(clientView)!(columns);
}

/** @internal What a stream does for another state of its view. */
export interface StreamWatcher {
  /** After the chart has got the rows. */
  follow(): void;
  /** The chart gets these options with the rows. */
  getOptions(evaluation: XyClientViewEvaluation): Partial<XyEngineOptions>;
}

/** @internal */
export const streamWatchers = new WeakMap<XyClientViewBinding, StreamWatcher>();

/** Shows a client view in a plot and connects it to plot links. */
export function bindClientView<Options extends XyEngineOptions, Plot extends XyPlotInstance>(
  { clientView, evaluate, getDerivedOptions, name, needsEvaluation, options: initial, readAggregates, readSource, source: initialSource }:
    XyClientViewSetup<Options, Plot>,
) {
  const { columns } = initial;
  let options = initial;
  let source = initialSource;
  const evaluateBound = () => {
    const next = evaluate(options, source);
    const { interactionColumns: shown } = next;
    boundColumns.add(shown);
    setXyValueRows(clientView, columns.xKey, shown);
    return next;
  };
  const xField = clientView.xField ?? columns.xKey ?? 'x';
  const shownX = clientView.view.dataset.fields[xField];
  /** What the view shows as X. */
  const mapped = { x: shownX === undefined ? columns.x : getSourceColumn(shownX) } as Pick<XyColumns, 'x'>;
  // A new plot may get arrays that were filled again.
  resetColumnIndexes(mapped, true);
  let evaluation = evaluateBound();
  // Set by a plot link.
  let highlight: RowMask | null = null;
  const fields = Object.keys(columns.y).map((key) => clientView.yFieldByKey?.[key] ?? key);
  fields.push(xField);
  if (streamedViews.has(clientView)) {
    streamedRows.set(clientView, (added) => {
      const next = readSource?.(added) ?? added;
      markAppended(next, source);
      source = next;
      return evaluation = evaluateBound();
    });
  }
  return {
    initial: evaluation,
    initialOptions: getDerivedOptions?.(evaluation, options),
    attach(plot: Plot, apply?: (next: XyClientViewEvaluation) => void) {
      plot.use(() => validateBinding(clientView.view, () => source.x.length, fields));
      plot.use(() => retainColumnIndexes(initialSource));
      plot.use(() => retainColumnIndexes(mapped));
      const update = plot.update.bind(plot);
      const refresh = (mutable: Partial<XyEngineOptions> = {}) => {
        evaluation = evaluateBound();
        const stream = streamWatchers.get(clientView);
        const linked = highlight === null ? {} :
          defineRows({}, 'selectedSourceIndices', getVisibleLinkedRowList(highlight, evaluation.activeMask, source.x.length));
        update(extendWithRows(extendWithRows(linked, mutable), {
          columns: evaluation.interactionColumns, ...getDerivedOptions?.(evaluation, options), ...stream?.getOptions(evaluation),
        }));
        apply?.(evaluation);
        stream?.follow();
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
