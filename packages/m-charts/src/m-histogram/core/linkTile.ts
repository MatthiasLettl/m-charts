import { objectKey, type LinkTile, type LinkTileRequest } from '../../client-data-view/core/linkAdapter.js';
import {
  copyHistogramSubplot, createBinGrid, createCategoryBinRows, createContinuousBinPlan,
} from './aggregation.js';
import { isCategoryParameter, measureHistogramDomain, normalizeRange } from './aggregationPlanner.js';
import { getHistogramRows, type HistogramRows } from './histogramRows.js';
import { BLOCK_ROWS, type BinGrid, type NumberColumn } from './rowPasses.js';
import type {
  HistogramAggregationSet, HistogramBin, HistogramColorStackSegment, HistogramColumns, HistogramParameterSpec,
  HistogramSubplotBins,
} from './types.js';

/** More colors than this would make the tiles too large to be useful. */
const MAX_COLOR_COUNT = 64;

/** Up to this many rows are counted at once, which takes some milliseconds. More of them take turns with the page. */
const MAX_ROWS_AT_ONCE = 1 << 20;
const ROWS_PER_STEP = 1 << 18;

type RowBins = Int16Array | Int32Array;

/** What assigns rows to bins, without the rows and counts in them. */
export interface HistogramBinLayout
  extends Pick<HistogramSubplotBins, 'continuousBinResolution' | 'parameterKey' | 'subplotId'> {
  readonly bins: readonly Pick<HistogramBin, 'descriptor'>[];
}

/** A copy that does not keep the rows of the bins in memory. */
export function createHistogramBinLayout(
  { bins, continuousBinResolution, parameterKey, subplotId }: HistogramSubplotBins,
): HistogramBinLayout {
  return { bins: bins.map(({ descriptor }) => ({ descriptor })), continuousBinResolution, parameterKey, subplotId };
}

/** The bin of every row, or -1 for a row outside the visible bins. Row masks do not matter. */
export function createHistogramRowBins(
  columns: HistogramColumns,
  parameter: HistogramParameterSpec,
  subplot: HistogramBinLayout,
): RowBins {
  const rows = getHistogramRows(columns);
  const { grid, values } = getBinnedValues(rows, parameter, subplot);
  const bins = subplot.bins.length < 0x7fff ? new Int16Array(values.length) : new Int32Array(values.length);
  rows.getPasses().assign(values, grid, (block, firstRow) => bins.set(block, firstRow));
  return bins;
}

function getBinnedValues(
  rows: HistogramRows, parameter: HistogramParameterSpec, subplot: HistogramBinLayout,
): { readonly grid: BinGrid; readonly values: NumberColumn } {
  if (isCategoryParameter(parameter)) return createCategoryBinRows(rows, parameter);
  const resolution = subplot.continuousBinResolution;
  const domain = parameter.domain ? normalizeRange(parameter.domain) : measureHistogramDomain(rows, parameter).range;
  const plan = createContinuousBinPlan(domain, resolution);
  return { grid: createBinGrid(plan, resolution?.visibleRange ?? plan), values: rows.getNumbers(parameter.key)!.rows.values };
}

/** Changes with everything that assigns rows to bins, but not with the counts. */
export function createHistogramBinsKey(columns: HistogramColumns, subplot: HistogramBinLayout): string {
  const first = subplot.bins[0]?.descriptor;
  return JSON.stringify([
    subplot.subplotId, subplot.parameterKey, objectKey(columns.valuesByParameter), subplot.bins.length,
    // The last bin can be cut off, so only the first one tells the width.
    first?.index, first?.min, first?.max, subplot.bins.at(-1)?.descriptor.max, subplot.continuousBinResolution,
    first?.category && subplot.bins.map(({ descriptor }) => descriptor.category),
  ]);
}

/**
 * Count rows by dragged step, bin and color once. Every range afterwards is
 * the difference of two running sums, whatever the row count is.
 */
export function createHistogramTile(
  input: {
    readonly aggregation: HistogramAggregationSet;
    readonly columns: HistogramColumns;
    readonly parameters: readonly HistogramParameterSpec[];
    readonly selected: Uint32Array | null;
    show(aggregation: HistogramAggregationSet): void;
  },
  { always, base, dimension, maxCellCount }: LinkTileRequest,
): LinkTile | null {
  const { aggregation, columns, selected } = input;
  const rows = getHistogramRows(columns);
  const colors = rows.getColors(columns) ?? { codes: null, palette: new Uint32Array(1) };
  if (typeof colors === 'function' || colors.palette.length > MAX_COLOR_COUNT) return null;
  // The last channel counts selected rows.
  const channelCount = colors.palette.length + (selected === null ? 0 : 1);
  const offsets: number[] = [];
  let width = 0;
  for (const subplot of aggregation.subplots) {
    offsets.push(width);
    width += subplot.bins.length * channelCount;
  }
  const cellCount = width * (dimension.stepCount + 1);
  if (cellCount > maxCellCount) return null;

  const rowCount = columns.ids.length;
  const createInput = () => ({
    always, base, channelCount, codes: colors.codes, selected,
    grids: aggregation.subplots.flatMap((subplot, index) => {
      const parameter = input.parameters.find((candidate) => candidate.key === subplot.parameterKey);
      if (parameter === undefined || columns.valuesByParameter[parameter.key] === undefined) return [];
      return { ...getBinnedValues(rows, parameter, subplot), offset: offsets[index]! };
    }),
    stepCount: dimension.stepCount, steps: dimension.createSteps(), width,
  });
  let countInput: ReturnType<typeof createInput> | null = null;
  let countedRows = 0;
  let sums: Uint32Array = new Uint32Array(0);
  const work = () => {
    countInput ??= createInput();
    // Each step also adds all cells, so more of them need larger steps.
    const end = countedRows + (rowCount <= MAX_ROWS_AT_ONCE ? rowCount : Math.max(ROWS_PER_STEP, Math.ceil(cellCount / BLOCK_ROWS) * BLOCK_ROWS));
    const part = rows.getPasses().countTile(countInput, countedRows, end);
    if (countedRows === 0) sums = part;
    else for (let cell = 0; cell < sums.length; cell += 1) sums[cell]! += part[cell]!;
    countedRows = end;
    if (end >= rowCount) countInput = null;
    return end >= rowCount;
  };
  const isReady = rowCount <= MAX_ROWS_AT_ONCE && work();

  const { palette } = colors;
  return {
    cellCount,
    ...(isReady ? {} : { work }),
    show(ranges) {
      const counts = sums.slice(0, width);
      for (const [start, end] of ranges) {
        if (end === 0) continue;
        for (let cell = 0; cell < width; cell += 1) {
          counts[cell]! += sums[end * width + cell]! - (start === 0 ? 0 : sums[start * width + cell]!);
        }
      }
      let totalCount = 0;
      const subplots = aggregation.subplots.map((subplot, index) => copyHistogramSubplot(subplot, {
        bins: subplot.bins.map((bin, binIndex): HistogramBin => {
          const cell = offsets[index]! + binIndex * channelCount;
          let count = 0;
          for (let color = 0; color < palette.length; color += 1) count += counts[cell + color]!;
          totalCount += count;
          return {
            ...bin,
            membership: { count, offset: 0, sourceIndicesAvailable: false },
            selectedCount: selected === null ? 0 : counts[cell + channelCount - 1]!,
            stack: columns.color === undefined ? [] : createStack(bin, palette, counts, cell),
            totalCount: count,
          };
        }),
        sourceIndices: undefined,
        sourceIndicesAvailable: false,
        sourceIndicesState: 'pending',
      }));
      input.show({
        ...aggregation,
        metrics: { ...aggregation.metrics, sourceIndexCount: totalCount, totalCount },
        subplots,
      });
    },
  };
}

function createStack(
  bin: HistogramBin, palette: Uint32Array, counts: Uint32Array, cell: number,
): HistogramColorStackSegment[] {
  const stack: HistogramColorStackSegment[] = [];
  let startCount = 0;
  const add = (index: number) => {
    const count = counts[cell + index]!;
    if (count === 0) return;
    stack.push({ color: palette[index]!, count, endCount: startCount + count, startCount });
    startCount += count;
  };
  // Keep the order of the visible bar, so colors do not jump while dragging.
  const known = new Set(bin.stack.map((segment) => palette.indexOf(segment.color)));
  for (const index of known) add(index);
  for (let index = 0; index < palette.length; index += 1) if (!known.has(index)) add(index);
  return stack;
}
