import { getValueRows } from '../../client-data-view/core/formulaColumn.js';
import { getStreamGate } from '../../client-data-view/core/streamGate.js';
import type { ClientDataView } from '../../client-data-view/core/types.js';
import { combineRowMasks, createRowMask, getCombinedRowMask, getRowMaskCount, rowMaskLength, type RowMask } from '../../client-data-view/core/rowMask.js';
import { disposeAll, toDisposable } from '../../plot-engine/core/disposable.js';
import {
  createLinkHistory, hasPositionalRows, limitRows, objectKey, registerLinkAdapter, type LinkGesture, type LinkRange, type LinkSelectionKind, type LinkSteps,
} from '../../client-data-view/core/linkAdapter.js';
import {
  createBinSearch, createHistogramBinLayout, createHistogramBinsKey, createHistogramRowBins, createHistogramTile, type HistogramBinLayout,
} from '../core/linkTile.js';
import { getReadyBins } from '../core/aggregation.js';
import type {
  HistogramAggregationSet, HistogramBinDescriptor, HistogramColumns, HistogramParameterSpec, HistogramSelectionEvent, HistogramViewport,
} from '../core/index.js';
import { histogramColorKey } from '../core/histogramRows.js';
import { SelectedRows } from '../core/selectedRows.js';
import { runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import type { HistogramBrushEvent } from './histogramEvents.js';
import type { HistogramPlotInstance, HistogramPlotOptions } from './types.js';

/** @internal What the link needs from the engine beyond its public commands. */
export interface HistogramLinkAccess {
  /** Forget the selected bins without an event, before an option replaces the selection. */
  dropSelection(): void;
  /** The visible range as the chart shows it now. The y ranges of its state can wait for missing counts. */
  getDrawnViewport(): HistogramViewport;
  getParameters(): readonly HistogramParameterSpec[];
  getSelectedRows(): SelectedRows;
  /** Whether a gesture or command made the current selection. */
  hasSelection(): boolean;
  /** Draw other counts without changing the plot's state. Null draws the state again. */
  previewAggregation(aggregation: HistogramAggregationSet | null): void;
  /** Like the command `getDataViewport`, but nobody waits for the counts of many rows. A later call can take the place of one that has to wait. */
  readDataViewport(onRead: (viewport: HistogramViewport) => void): Promise<void> | undefined;
  /** Like the method of the plot, with rows that nobody has to list. Repeated ones are the visible rows of the last selection. */
  update(options: Partial<HistogramPlotOptions>, given?: { readonly isRepeated: boolean; readonly rows: SelectedRows }): void;
}

const access = new WeakMap<HistogramPlotInstance, HistogramLinkAccess>();

/** @internal */
export function registerHistogramLinkAccess(plot: HistogramPlotInstance, value: HistogramLinkAccess): void {
  access.set(plot, value);
}

/** @internal */
export function getHistogramLinkAccess(plot: HistogramPlotInstance): HistogramLinkAccess {
  return access.get(plot)!;
}

/** @internal */
export function getDrawnHistogramViewport(plot: HistogramPlotInstance): HistogramViewport {
  return access.get(plot)?.getDrawnViewport() ?? plot.commands.getStateSnapshot().viewport;
}

/** @internal The rows of a linked selection that a chart shows. */
export function getVisibleRows(selection: RowMask, activeMask: RowMask): SelectedRows {
  const visible = getCombinedRowMask(selection, activeMask, 'intersect');
  return SelectedRows.fromMask(visible, getRowMaskCount(visible));
}

/** What one command or gesture added. Rows given by the application take the place of the bins. */
interface HistogramSelectionInput {
  readonly bins: readonly HistogramBinDescriptor[];
  /** Whether a gesture or command made the selection before. */
  readonly continues: boolean;
  readonly rows?: Uint32Array;
}

const selectionInputs = new WeakMap<HistogramSelectionEvent, HistogramSelectionInput>();

/** @internal */
export function setHistogramSelectionInput(event: HistogramSelectionEvent, input: HistogramSelectionInput): void {
  selectionInputs.set(event, input);
}

/** @internal */
export function registerHistogramLink(plot: HistogramPlotInstance, options: {
  readonly view: ClientDataView;
  getColumns(): HistogramColumns;
  setHighlight(rows: RowMask | null): void;
}): void {
  const engine = access.get(plot);
  const getRowCount = () => options.getColumns().ids.length;
  if (engine === undefined || !hasPositionalRows(options.getColumns().sourceIndex)) return;

  const { getParameters } = engine;
  const getSubplots = () => getReadyBins(plot.commands.getStateSnapshot().aggregation).subplots;

  function findParameter({ parameterKey }: HistogramBinLayout): HistogramParameterSpec | undefined {
    return options.getColumns().valuesByParameter[parameterKey] && getParameters().find(({ key }) => key === parameterKey);
  }

  /** The rows that have a value in the bars. */
  const getRows = ({ parameterKey }: HistogramBinLayout, columns = options.getColumns()) => getValueRows(columns, [columns.valuesByParameter[parameterKey]]);

  function* createBins(subplot: HistogramBinLayout, shown: RowMask | null): RowWork<LinkSteps> {
    const parameter = findParameter(subplot);
    return parameter === undefined ? new Int16Array(getRowCount()).fill(-1) : yield* createHistogramRowBins(options.getColumns(), parameter, subplot, shown);
  }

  function getRange(subplot: HistogramBinLayout): LinkRange {
    const shown = getRows(subplot);
    return {
      dimension: {
        createSteps: () => createBins(subplot, shown),
        key: JSON.stringify([createHistogramBinsKey(options.getColumns(), subplot), objectKey(shown)]),
        stepCount: subplot.bins.length,
        values: options.getColumns().valuesByParameter[subplot.parameterKey] ?? [],
      },
    };
  }

  /** Marks of the selected bins by subplot. */
  function findBins(descriptors: readonly HistogramBinDescriptor[]) {
    const result: { marks: Uint8Array; subplot: HistogramBinLayout }[] = [];
    for (const subplot of getSubplots()) {
      const marks = new Uint8Array(subplot.bins.length);
      const start = subplot.bins[0]?.descriptor.index ?? 0;
      let found = false;
      for (const { index, subplotId } of descriptors) {
        if (subplotId !== subplot.subplotId || marks[index - start] === undefined) continue;
        marks[index - start] = 1;
        found = true;
      }
      if (found) result.push({ marks, subplot: createHistogramBinLayout(subplot) });
    }
    return result;
  }

  function createGesture(descriptors: readonly HistogramBinDescriptor[], kind: LinkSelectionKind): LinkGesture {
    const found = findBins(descriptors);
    const only = found.length === 1 ? found[0] : undefined;
    const searches = found.flatMap(({ marks, subplot }) => {
      const parameter = findParameter(subplot);
      if (parameter === undefined) return [];
      const search = createBinSearch(options.getColumns(), parameter, subplot, new Set([...marks.keys()].filter((bin) => marks[bin] === 1)));
      return (columns: HistogramColumns, first = 0) => {
        const shown = getRows(subplot, columns);
        return limitRows(search(columns, first), shown && shown.subarray(first >>> 5));
      };
    });
    const findRows = (columns: HistogramColumns, first?: number) => searches.map((search) => search(columns, first))
      .reduce((left, right) => combineRowMasks(left, right, 'union'), new Uint32Array(rowMaskLength(columns.ids.length - (first ?? 0))));
    return {
      keepEmpty: descriptors.length > 0,
      kind,
      range: only && {
        ...getRange(only.subplot), exact: { matches: () => true, partialSteps: [] }, steps: collectRuns(only.marks),
      },
      rows: () => findRows(options.getColumns()),
      selectNew: (first, rowCount) => findRows(getStreamGate<HistogramColumns>(plot)!.readRows(rowCount), first),
    };
  }

  function readPreview(event: HistogramBrushEvent): LinkGesture {
    const { cssGeometry: geometry, selectionKind = 'replace', target: { subplotId } } = event;
    const result = geometry?.shape === 'rectangle'
      ? plot.commands.queryBinsInRectangle({
          bounds: {
            maxX: geometry.rect.xCssPx + geometry.rect.widthCssPx,
            maxY: geometry.rect.yCssPx + geometry.rect.heightCssPx,
            minX: geometry.rect.xCssPx,
            minY: geometry.rect.yCssPx,
          },
          subplotId,
        })
      : geometry?.shape === 'lasso'
        ? plot.commands.queryBinsInLasso({
            points: geometry.points.map((point) => ({ x: point.xCssPx, y: point.yCssPx })), subplotId,
          })
        : null;
    return createGesture(result?.binDescriptors ?? event.range?.bins ?? [], selectionKind);
  }

  function readSelection({ kind }: HistogramSelectionEvent, { bins, rows }: HistogramSelectionInput): LinkGesture {
    return rows === undefined ? createGesture(bins, kind) : { kind, known: true, rows: () => createRowMask(rows, getRowCount()) };
  }

  const history = createLinkHistory();
  let highlight: RowMask | null = null;
  let seen: HistogramSelectionEvent | undefined;
  plot.on('selectionchange', (event) => {
    // The plot repeats an event, or a copy with its rows, when it looks them up.
    const input = event === seen ? undefined : selectionInputs.get(event);
    seen = event;
    if (input !== undefined) history.add(readSelection(event, input), input.continues);
  });

  const getSelection = () => engine.hasSelection() ? history.get() : null;

  registerLinkAdapter(plot, {
    clear() {
      const { selectionFilters } = plot.commands.getStateSnapshot();
      const own = getSelection();
      // Other plots can hide all of its rows.
      if (engine.getSelectedRows().count > 0 || selectionFilters.length > 0 || own?.keepEmpty ||
        own?.rows().some((word) => word !== 0)) plot.commands.clearSelection();
    },
    getRanges: (name) => getSubplots()
      .filter((subplot) => name === undefined || subplot.subplotId === name).map(getRange),
    getSelection,
    observe(listener) {
      const subscriptions = [
        plot.on('brushstart', (event) => {
          if (event.defaultAction === 'select') listener.start(event.target.subplotId);
        }),
        plot.on('brushpreview', (event) => {
          if (event.defaultAction === 'select') listener.preview(readPreview(event));
        }),
        plot.on('brushcancel', (event) => {
          if (event.defaultAction === 'select') listener.cancel();
        }),
        history.listen(listener),
        plot.use(() => toDisposable(() => listener.dispose())),
      ];
      return toDisposable(() => disposeAll(subscriptions));
    },
    get rowCount() { return getRowCount(); },
    setHighlight(rows) {
      highlight = rows;
      options.setHighlight(rows);
    },
    showSelection(rows) {
      engine.dropSelection();
      engine.update({}, { isRepeated: false, rows: getVisibleRows(rows, options.view.evaluate().activeMask) });
    },
    tiles: {
      clearPreview: () => engine.previewAggregation(null),
      createTile(request) {
        const selected = engine.getSelectedRows();
        return createHistogramTile({
          aggregation: plot.commands.getStateSnapshot().aggregation,
          columns: options.getColumns(),
          parameters: getParameters(),
          // A preview can also show selected rows that are hidden at the moment.
          selected: highlight ?? (selected.count === 0 ? null : runNow(selected.findMask()) ?? createRowMask(selected.getList(), getRowCount())),
          show: (aggregation) => engine.previewAggregation(aggregation),
        }, request);
      },
      getLayoutKey: () => JSON.stringify([
        getSubplots().map((subplot) => createHistogramBinsKey(options.getColumns(), subplot)),
        objectKey(histogramColorKey(options.getColumns())),
        objectKey(highlight ?? engine.getSelectedRows()),
      ]),
    },
    view: options.view,
  });
}

function collectRuns(marks: Uint8Array): (readonly [number, number])[] {
  const runs: (readonly [number, number])[] = [];
  let start = -1;
  for (let index = 0; index <= marks.length; index += 1) {
    if (marks[index] === 1) {
      if (start < 0) start = index;
    } else if (start >= 0) {
      runs.push([start, index]);
      start = -1;
    }
  }
  return runs;
}
