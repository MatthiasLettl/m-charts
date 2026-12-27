import {
  createLinkHistory, getVisibleLinkedRowList, hasPositionalRows, registerLinkAdapter, type LinkGesture,
} from '../../client-data-view/core/linkAdapter.js';
import { defineRows, extendWithRows, RowList } from '../../client-data-view/core/rowList.js';
import { combineRowMasks, createRowMask, type RowMask } from '../../client-data-view/core/rowMask.js';
import type { ClientDataView } from '../../client-data-view/index.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import { disposeAll, toDisposable } from '../../plot-engine/core/disposable.js';
import { getSelectionInput, hasOwnSelection, setLinkedSelection } from '../../xy-plot/engine/selectionState.js';
import { createTableViewReader, type TableClientViewBinding } from '../core/clientView.js';
import { createDefaultTableSpec, getTableRowCount } from '../core/columns.js';
import type { TableColumns, TablePlotSpec } from '../core/types.js';
import { getTableInternals } from './createTableEngine.js';
import type { TablePlotInstance, TablePlotOptions, TablePlotUpdateOptions } from './types.js';

const streamedRows = new WeakMap<TableClientViewBinding, (columns: TableColumns) => void>();

/** @internal Shows the rows of `columns`, which the view of a stream has already. */
export function appendToTableBinding(clientView: TableClientViewBinding, columns: TableColumns): void {
  streamedRows.get(clientView)!(columns);
}

/** @internal Connects the client view of a table, or does nothing without one. */
export function prepareTableBinding(options: TablePlotOptions): {
  readonly columns: TableColumns;
  readonly spec?: TablePlotSpec;
  attach(plot: TablePlotInstance): void;
} {
  const { clientView } = options;
  let { columns } = options;
  if (clientView === undefined) return { attach() {}, columns, spec: options.spec };
  const { fieldByKey, view } = clientView;
  const read = createTableViewReader(clientView, columns);
  let spec: TablePlotSpec = options.spec ?? createDefaultTableSpec(columns);
  let evaluation = read(spec);
  // Set by a plot link.
  let highlight: RowMask | null = null;
  return {
    attach(plot) {
      // The fields of the spec can change, so the check reads them each time.
      plot.use(() => view.validateWith((next) => {
        const fields = spec.columns.flatMap(({ key }) => key === undefined ? [] : [fieldByKey?.[key] ?? key]);
        validateFields(next, getTableRowCount(columns), fields);
      }));
      streamedRows.set(clientView, (added) => {
        const before = evaluation;
        columns = added;
        evaluation = read(spec, columns);
        getTableInternals(plot).append(evaluation.columns, continues(evaluation.source, before.source));
      });
      const update = plot.update.bind(plot);
      const refresh = (changes: TablePlotUpdateOptions = {}) => {
        evaluation = read(spec, columns);
        const linked = highlight === null ? {} : defineRows({}, 'selectedSourceIndices', getVisibleLinkedRowList(highlight, evaluation.activeMask, getTableRowCount(columns)));
        update(extendWithRows(extendWithRows(linked, changes), { columns: evaluation.columns, spec }));
      };
      plot.update = (options) => {
        // A copy would list the rows of a linked selection.
        const changes: { -readonly [Key in keyof TablePlotUpdateOptions]: TablePlotUpdateOptions[Key] } = extendWithRows({}, options);
        const { columns: next } = changes;
        delete changes.columns;
        if (next !== undefined && next !== columns) {
          throw new TypeError('Table source columns are immutable while clientView is attached; recreate the view and plot for a new dataset.');
        }
        if (changes.spec === undefined || changes.spec === spec) {
          update(changes);
          return;
        }
        const before = spec;
        spec = changes.spec;
        try {
          refresh(changes);
        } catch (error) {
          spec = before;
          throw error;
        }
      };
      plot.use(() => view.on('change', () => refresh()));
      registerTableLink(plot, columns, view, () => getTableRowCount(columns), (rows) => {
        highlight = rows;
        if (rows !== null) getTableInternals(plot).setLinkedRows(rows);
        setLinkedSelection(plot, rows !== null);
      });
    },
    columns: evaluation.columns,
    spec,
  };
}

function validateFields(next: Parameters<Parameters<ClientDataView['validateWith']>[0]>[0], rowCount: number, fields: readonly string[]): void {
  if (next.metrics.rowCount !== rowCount) throw new TypeError('Client view must retain source row identities.');
  for (const key of fields) {
    if (!Object.hasOwn(next.fields, key)) throw new TypeError(`Cannot remove plotted client field "${key}" while a chart is attached.`);
  }
}

/** Selected rows filter the other charts of a plot link, and theirs filter the table. */
function registerTableLink(
  plot: TablePlotInstance, { sourceIndex }: TableColumns, view: ClientDataView, getRowCount: () => number, setHighlight: (rows: RowMask | null) => void,
): void {
  if (!hasPositionalRows(sourceIndex)) return;
  const history = createLinkHistory();
  plot.on('selectionchange', (event) => {
    const { continues = false, rows = createRowMask(event.sourceIndices, getRowCount()) } = getSelectionInput(event) ?? {};
    history.add({ kind: event.kind, known: true, rows: () => rows }, continues);
  });
  registerLinkAdapter(plot, {
    clear: () => { plot.commands.clearSelection(); },
    getSelection: () => hasOwnSelection(plot) ? history.get() : null,
    observe(listener) {
      const subscriptions = [
        plot.on('brushpreview', ({ defaultAction, range, selectionKind = 'replace' }) => {
          if (defaultAction !== 'select' || range === undefined) return;
          const gesture: LinkGesture = { kind: selectionKind, rows: () => getTableInternals(plot).createPositionMask(range.min, range.max + 1) };
          listener.preview(gesture);
        }),
        plot.on('brushcancel', ({ defaultAction }) => {
          if (defaultAction === 'select') listener.cancel();
        }),
        history.listen(listener),
        plot.use(() => toDisposable(() => listener.dispose())),
      ];
      return toDisposable(() => disposeAll(subscriptions));
    },
    get rowCount() { return getRowCount(); },
    setHighlight,
    showSelection(rows) {
      plot.update(defineRows({}, 'selectedSourceIndices', new RowList(combineRowMasks(rows, view.evaluate().activeMask, 'intersect'), getRowCount())));
    },
    view,
  });
}
