import type { ClientDataView } from '../../client-data-view/core/types.js';
import { combineRowMasks, createRowMask, rowMaskToIndices, type RowMask } from '../../client-data-view/core/rowMask.js';
import { disposeAll, toDisposable } from '../../plot-engine/core/disposable.js';
import {
  createLinkHistory, hasPositionalRows, objectKey, registerLinkAdapter, type LinkGesture, type LinkRange, type LinkSelectionKind,
} from '../../client-data-view/core/linkAdapter.js';
import {
  createHistogramBinLayout, createHistogramBinsKey, createHistogramRowBins, createHistogramTile, type HistogramBinLayout,
} from '../core/linkTile.js';
import type {
  HistogramAggregationSet, HistogramBinDescriptor, HistogramColumns, HistogramParameterSpec, HistogramSelectionEvent,
} from '../core/index.js';
import type { HistogramBrushEvent } from './histogramEvents.js';
import type { HistogramPlotInstance } from './types.js';

/** @internal What the link needs from the engine beyond its public commands. */
export interface HistogramLinkAccess {
  /** Forget the selected bins without an event, before an option replaces the selection. */
  dropSelection(): void;
  getParameters(): readonly HistogramParameterSpec[];
  /** Whether a gesture or command made the current selection. */
  hasSelection(): boolean;
  /** Draw other counts without changing the plot's state. Null draws the state again. */
  previewAggregation(aggregation: HistogramAggregationSet | null): void;
}

const access = new WeakMap<HistogramPlotInstance, HistogramLinkAccess>();

/** @internal */
export function registerHistogramLinkAccess(plot: HistogramPlotInstance, value: HistogramLinkAccess): void {
  access.set(plot, value);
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
  const rowCount = options.getColumns().ids.length;
  if (engine === undefined || !hasPositionalRows(options.getColumns().sourceIndex)) return;

  const { getParameters } = engine;
  const getAggregation = () => plot.commands.getStateSnapshot().aggregation;

  function getBins(subplot: HistogramBinLayout) {
    const parameter = getParameters().find((candidate) => candidate.key === subplot.parameterKey);
    return parameter === undefined || options.getColumns().valuesByParameter[parameter.key] === undefined
      ? new Int16Array(rowCount).fill(-1)
      : createHistogramRowBins(options.getColumns(), parameter, subplot);
  }

  function getRange(subplot: HistogramBinLayout): LinkRange {
    return {
      dimension: {
        createSteps: () => getBins(subplot),
        key: createHistogramBinsKey(options.getColumns(), subplot),
        stepCount: subplot.bins.length,
        values: options.getColumns().valuesByParameter[subplot.parameterKey] ?? [],
      },
    };
  }

  /** Marks of the selected bins by subplot. */
  function findBins(descriptors: readonly HistogramBinDescriptor[]) {
    const result: { marks: Uint8Array; subplot: HistogramBinLayout }[] = [];
    for (const subplot of getAggregation().subplots) {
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
    return {
      keepEmpty: descriptors.length > 0,
      kind,
      range: only && {
        ...getRange(only.subplot), exact: { matches: () => true, partialSteps: [] }, steps: collectRuns(only.marks),
      },
      rows() {
        const mask = new Uint32Array(Math.ceil(rowCount / 32));
        for (const { marks, subplot } of found) {
          const bins = getBins(subplot);
          for (let row = 0; row < rowCount; row += 1) {
            const bin = bins[row]!;
            if (bin >= 0 && marks[bin] === 1) mask[row >>> 5]! |= 1 << (row & 31);
          }
        }
        return mask;
      },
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
    return rows === undefined ? createGesture(bins, kind) : { kind, known: true, rows: () => createRowMask(rows, rowCount) };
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
      const { selectedSourceIndices, selectionFilters } = plot.commands.getStateSnapshot();
      const own = getSelection();
      // Other plots can hide all of its rows.
      if (selectedSourceIndices.length > 0 || selectionFilters.length > 0 || own?.keepEmpty ||
        own?.rows().some((word) => word !== 0)) plot.commands.clearSelection();
    },
    getRanges: (name) => getAggregation().subplots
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
    rowCount,
    setHighlight(rows) {
      highlight = rows;
      options.setHighlight(rows);
    },
    showSelection(rows) {
      engine.dropSelection();
      const visible = combineRowMasks(rows, options.view.evaluate().activeMask, 'intersect');
      plot.update({ selectedSourceIndices: rowMaskToIndices(visible) });
    },
    tiles: {
      clearPreview: () => engine.previewAggregation(null),
      createTile(request) {
        const selected = plot.commands.getStateSnapshot().selectedSourceIndices;
        return createHistogramTile({
          aggregation: getAggregation(),
          columns: options.getColumns(),
          parameters: getParameters(),
          // A preview can also show selected rows that are hidden at the moment.
          selected: highlight ?? (selected.length === 0 ? null : createRowMask(selected, rowCount)),
          show: (aggregation) => engine.previewAggregation(aggregation),
        }, request);
      },
      getLayoutKey: () => JSON.stringify([
        getAggregation().subplots.map((subplot) => createHistogramBinsKey(options.getColumns(), subplot)),
        objectKey(options.getColumns().color),
        objectKey(highlight ?? plot.commands.getStateSnapshot().selectedSourceIndices),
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
