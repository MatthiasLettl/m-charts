import type { ClientDataView } from '../../client-data-view/core/types.js';
import { combineRowMasks, createRowMask, rowMaskToIndices, type RowMask } from '../../client-data-view/core/rowMask.js';
import { disposeAll, toDisposable } from '../../plot-engine/core/disposable.js';
import {
  equalRows, hasPositionalRows, objectKey, registerLinkAdapter, type LinkGesture, type LinkRange, type LinkSelectionKind,
} from '../../client-data-view/core/linkAdapter.js';
import { createHistogramBinsKey, createHistogramRowBins, createHistogramTile } from '../core/linkTile.js';
import type {
  HistogramAggregationSet, HistogramBinDescriptor, HistogramColumns, HistogramParameterSpec, HistogramSelectionEvent,
  HistogramSubplotBins,
} from '../core/index.js';
import type { HistogramBrushEvent } from './histogramEvents.js';
import type { HistogramPlotInstance } from './types.js';

/** @internal What the link needs from the engine beyond its public commands. */
export interface HistogramLinkAccess {
  getParameters(): readonly HistogramParameterSpec[];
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

  function getBins(subplot: HistogramSubplotBins) {
    const parameter = getParameters().find((candidate) => candidate.key === subplot.parameterKey);
    return parameter === undefined || options.getColumns().valuesByParameter[parameter.key] === undefined
      ? new Int16Array(rowCount).fill(-1)
      : createHistogramRowBins(options.getColumns(), parameter, subplot);
  }

  function getRange(subplot: HistogramSubplotBins): LinkRange {
    return {
      dimension: {
        createSteps: () => getBins(subplot),
        key: createHistogramBinsKey(options.getColumns(), subplot),
        stepCount: subplot.bins.length,
      },
    };
  }

  /** Marks of the selected bins by subplot. */
  function findBins(descriptors: readonly HistogramBinDescriptor[]) {
    const result: { marks: Uint8Array; subplot: HistogramSubplotBins }[] = [];
    for (const subplot of getAggregation().subplots) {
      const marks = new Uint8Array(subplot.bins.length);
      const start = subplot.bins[0]?.descriptor.index ?? 0;
      let found = false;
      for (const { index, subplotId } of descriptors) {
        if (subplotId !== subplot.subplotId || marks[index - start] === undefined) continue;
        marks[index - start] = 1;
        found = true;
      }
      if (found) result.push({ marks, subplot });
    }
    return result;
  }

  function createGesture(descriptors: readonly HistogramBinDescriptor[], kind: LinkSelectionKind): LinkGesture {
    const found = findBins(descriptors);
    const only = found.length === 1 ? found[0] : undefined;
    return {
      keepEmpty: descriptors.length > 0,
      kind,
      range: only && { ...getRange(only.subplot), steps: collectRuns(only.marks) },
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
    return rows === undefined ? createGesture(bins, kind) : { kind, rows: () => createRowMask(rows, rowCount) };
  }

  let latest: HistogramSelectionEvent | undefined;
  plot.on('selectionchange', (event) => { latest = event; });

  registerLinkAdapter(plot, {
    clear() {
      const { selectedSourceIndices, selectionFilters } = plot.commands.getStateSnapshot();
      if (selectedSourceIndices.length > 0 || selectionFilters.length > 0) plot.commands.clearSelection();
    },
    getRanges: (name) => getAggregation().subplots
      .filter((subplot) => name === undefined || subplot.subplotId === name).map(getRange),
    getSelection() {
      // The plot looks up the rows of its bins on demand.
      if (latest?.sourceIndicesAvailable === false) plot.commands.materializeSelectionSourceIndices();
      if (latest?.sourceIndicesAvailable === false) return null;
      const { selectedSourceIndices: rows, selectionFilters } = plot.commands.getStateSnapshot();
      const hasBins = selectionFilters.length > 0;
      return hasBins || (rows.length > 0 && equalRows(rows, latest?.sourceIndices))
        ? { keepEmpty: hasBins, kind: 'replace', rows: () => createRowMask(rows, rowCount) }
        : null;
    },
    observe(listener) {
      let seen: HistogramSelectionEvent | undefined;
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
        plot.on('selectionchange', (event) => {
          // The plot repeats an event, or a copy with its rows, when it looks them up.
          const input = event === seen ? undefined : selectionInputs.get(event);
          seen = event;
          if (input !== undefined) listener.commit(readSelection(event, input));
        }),
        plot.use(() => toDisposable(() => listener.dispose())),
      ];
      return toDisposable(() => disposeAll(subscriptions));
    },
    rowCount,
    setHighlight: options.setHighlight,
    showSelection(rows) {
      // Bins can still wait for their rows, which an update alone does not drop.
      if (plot.commands.getStateSnapshot().selectionFilters.length > 0) plot.commands.clearSelection();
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
          selected: selected.length === 0 ? null : createRowMask(selected, rowCount),
          show: (aggregation) => engine.previewAggregation(aggregation),
        }, request);
      },
      getLayoutKey: () => JSON.stringify([
        getAggregation().subplots.map((subplot) => createHistogramBinsKey(options.getColumns(), subplot)),
        objectKey(options.getColumns().color),
        objectKey(plot.commands.getStateSnapshot().selectedSourceIndices),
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
