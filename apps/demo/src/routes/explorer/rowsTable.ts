import {
  createDefaultTableBindings, createRowMask, createTableClientDataView, createTablePlot,
  type TableColumns, type TableColumnState, type TableSort, type TableViewport,
} from '@matthiaslettl/m-charts';

import type { TableColumn } from '../../data/explorerTable.ts';
import { trackZoom } from '../../state/zoomSteps.ts';
import { getTableOptions } from './gestures.ts';
import { bindControls, type ExplorerPlot, type ParallelView, type PlotSetup } from './plots.ts';

const HOME: TableViewport = { left: 0, rowHeight: 28, rows: null, top: 0 };
const NS_PER_MS = 1_000_000n;

/** What the visitor did with the columns and rows. */
export interface TableView {
  readonly layout: readonly TableColumnState[];
  readonly sort: readonly TableSort[];
  readonly isZoomed: boolean;
  readonly viewport: TableViewport;
}
/** The table and the parallel coordinates take turns. Each keeps the view of the other one. */
export interface RowsView {
  readonly parallel?: ParallelView;
  readonly table?: TableView;
}

function describeAxis({ categories, domain, key, kind, label, origin = 0, unit }: TableColumn) {
  const base = { columnKey: key, domain, parameterName: label, title: label, ...(unit !== undefined && { unit }) };
  if (kind === 'category') {
    return { ...base, categories: (categories ?? []).map((name, encoded) => ({ encoded, label: name, value: name })), kind: 'categorical' as const };
  }
  if (kind !== 'time') return { ...base, encodedOffset: origin, kind: 'numeric' as const };
  const start = BigInt(Math.round(origin)) * NS_PER_MS;
  return { ...base, datetimeOriginNs: String(start), datetimeOriginNsBigInt: start, epochNsValues: [], kind: 'datetime-ns' as const };
}

/** All values of the rows as text. What is selected here gets marked in every chart. */
export async function createRowsTable(host: HTMLElement, setup: PlotSetup, kept?: RowsView): Promise<ExplorerPlot<RowsView>> {
  const { colors, controls, ids, onDetails, onZoom, selection, signal, t, table } = setup;
  const columns: TableColumns = {
    axisByColumn: Object.fromEntries(table.columns.map((column) => [column.key, describeAxis(column)])), ids, rowCount: table.rowCount,
    values: Object.fromEntries(table.columns.map(({ key, values }) => [key, values])),
    ...(colors === null ? {} : { color: colors, colorFormat: 'rgba8' as const }),
  };
  const before = kept?.table;
  const plot = await createTablePlot(host, {
    checkboxes: true, clientView: { view: createTableClientDataView({ columns }) }, columnLayout: before?.layout ?? [], columns,
    label: t('All values of a row'), locale: t.locale, selectAllLabel: t('Select all rows'), signal, sort: before?.sort ?? [],
    ...(before && { viewport: before.viewport }),
  });
  const { commands } = plot;
  const zoom = trackZoom<TableViewport>(HOME, before?.isZoomed ? before.viewport : HOME, (view) => commands.setViewport(view), onZoom);
  // Scrolling is no zoom step, but the next one starts from there.
  zoom.change({ phase: 'commit', reason: 'scroll' }, commands.getStateSnapshot().viewport);
  plot.on('viewportchange', (event) => zoom.change(event, event.viewport));
  plot.on('viewportundorequest', zoom.undo);
  plot.on('hoverchange', (hover) => onDetails(hover === null ? null : { count: 1, row: hover.point.sourceIndex, type: 'rows' }));
  // The page merges selections of all charts, and then marks the rows here as well.
  plot.on('selectionchange', ({ sourceIndices }) => selection.commit({ id: 'table', rows: createRowMask(sourceIndices, table.rowCount) }, 'replace'));
  // A click on a box must not lose the selected rows that a filter hides.
  const unmark = selection.show((_, getAll) => plot.update({ selectedSourceIndices: getAll() }));
  return {
    connect: (link) => link.connect('table', plot, { filters: false }),
    dispose() {
      unmark();
      plot.dispose();
    },
    forgetDetails: () => commands.clearHover(),
    getView() {
      const { columnLayout, sort, viewport } = commands.getStateSnapshot();
      return { ...kept, table: { isZoomed: zoom.get() !== undefined, layout: columnLayout, sort, viewport } };
    },
    instance: plot,
    resetZoom: zoom.reset,
    setControls: bindControls(controls, (next) => plot.use(createDefaultTableBindings(getTableOptions(next)))),
    // Its rows have one size.
    setLook: () => {},
    // Its colors follow the text of the page.
    setTheme: () => plot.update({ theme: undefined }),
    steps: null,
  };
}
