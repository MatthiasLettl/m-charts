import { objectKey, type LinkTile, type LinkTileRequest } from '../../client-data-view/core/linkAdapter.js';
import {
  calculateHistogramDomain,
  createCategoryBinPlan,
  createContinuousBinPlan,
  getCategoryBinIndex,
  getContinuousBinIndex,
  readPackedColorAtRow,
  toFiniteNumber,
} from './aggregation.js';
import type {
  HistogramAggregationSet, HistogramBin, HistogramColorStackSegment, HistogramColumns, HistogramParameterSpec,
  HistogramSubplotBins,
} from './types.js';

/** More colors than this would make the tiles too large to be useful. */
const MAX_COLOR_COUNT = 64;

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
  const column = columns.valuesByParameter[parameter.key]!;
  const rowCount = columns.ids.length;
  const bins = subplot.bins.length < 0x7fff ? new Int16Array(rowCount) : new Int32Array(rowCount);
  if (parameter.kind === 'categorical' || parameter.kind === 'boolean') {
    const plan = createCategoryBinPlan(parameter);
    for (let row = 0; row < rowCount; row += 1) bins[row] = getCategoryBinIndex(column[row], plan);
    return bins;
  }
  const resolution = subplot.continuousBinResolution;
  const plan = createContinuousBinPlan(calculateHistogramDomain(columns, parameter).range, resolution);
  // Bins at the edge of the view only count their visible rows.
  const min = resolution?.visibleRange.min ?? plan.min;
  const max = resolution?.visibleRange.max ?? plan.max;
  for (let row = 0; row < rowCount; row += 1) {
    const raw = column[row];
    const value = typeof raw === 'number' ? raw : raw == null ? Number.NaN : toFiniteNumber(raw) ?? Number.NaN;
    bins[row] = value >= min && value <= max ? getContinuousBinIndex(value, plan) : -1;
  }
  return bins;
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
  const rowCount = columns.ids.length;
  const colors = createColorIndex(columns, rowCount);
  if (colors === null) return null;
  // The last channel counts selected rows.
  const channelCount = colors.values.length + (selected === null ? 0 : 1);
  const offsets: number[] = [];
  let width = 0;
  for (const subplot of aggregation.subplots) {
    offsets.push(width);
    width += subplot.bins.length * channelCount;
  }
  const cellCount = width * (dimension.stepCount + 1);
  if (cellCount > maxCellCount) return null;

  const steps = dimension.createSteps();
  const sums = new Uint32Array(cellCount);
  const constant = new Uint32Array(width);
  aggregation.subplots.forEach((subplot, index) => {
    const parameter = input.parameters.find((candidate) => candidate.key === subplot.parameterKey);
    if (parameter === undefined || columns.valuesByParameter[parameter.key] === undefined) return;
    const bins = createHistogramRowBins(columns, parameter, subplot);
    const offset = offsets[index]!;
    for (let row = 0; row < rowCount; row += 1) {
      const bin = bins[row]!;
      if (bin < 0) continue;
      const word = row >>> 5;
      const bit = 1 << (row & 31);
      let cell = offset + bin * channelCount;
      const counted = always !== null && (always[word]! & bit) !== 0;
      let target = constant;
      if (!counted) {
        const step = steps[row]!;
        if (step < 0 || (base !== null && (base[word]! & bit) === 0)) continue;
        target = sums;
        cell += (step + 1) * width;
      }
      const color = colors.byRow === null ? 0 : colors.byRow[row]!;
      target[cell + color]! += 1;
      if (selected !== null && (selected[word]! & bit) !== 0) target[cell + channelCount - 1]! += 1;
    }
  });
  for (let cell = width; cell < cellCount; cell += 1) sums[cell]! += sums[cell - width]!;

  return {
    cellCount,
    show(ranges) {
      const counts = constant.slice();
      for (const [start, end] of ranges) {
        for (let cell = 0; cell < width; cell += 1) {
          counts[cell]! += sums[end * width + cell]! - sums[start * width + cell]!;
        }
      }
      let totalCount = 0;
      const subplots = aggregation.subplots.map((subplot, index): HistogramSubplotBins => ({
        ...subplot,
        bins: subplot.bins.map((bin, binIndex): HistogramBin => {
          const cell = offsets[index]! + binIndex * channelCount;
          let count = 0;
          for (let color = 0; color < colors.values.length; color += 1) count += counts[cell + color]!;
          totalCount += count;
          return {
            ...bin,
            membership: { count, offset: 0, sourceIndicesAvailable: false },
            selectedCount: selected === null ? 0 : counts[cell + channelCount - 1]!,
            stack: columns.color === undefined ? [] : createStack(bin, colors, counts, cell),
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

interface ColorIndex {
  readonly byRow: Uint8Array | null;
  readonly indexByValue: ReadonlyMap<number, number>;
  readonly values: readonly number[];
}

function createColorIndex(columns: HistogramColumns, rowCount: number): ColorIndex | null {
  const { color, colorFormat } = columns;
  if (color === undefined) return { byRow: null, indexByValue: new Map(), values: [0] };
  const byRow = new Uint8Array(rowCount);
  const indexByValue = new Map<number, number>();
  let lastValue = -1;
  let lastIndex = 0;
  for (let row = 0; row < rowCount; row += 1) {
    const value = readPackedColorAtRow(color, colorFormat, row);
    if (value !== lastValue) {
      lastValue = value;
      const known = indexByValue.get(value);
      if (known === undefined) {
        if (indexByValue.size === MAX_COLOR_COUNT) return null;
        indexByValue.set(value, indexByValue.size);
      }
      lastIndex = known ?? indexByValue.size - 1;
    }
    byRow[row] = lastIndex;
  }
  return { byRow, indexByValue, values: [...indexByValue.keys()] };
}

function createStack(
  bin: HistogramBin, colors: ColorIndex, counts: Uint32Array, cell: number,
): HistogramColorStackSegment[] {
  const stack: HistogramColorStackSegment[] = [];
  let startCount = 0;
  const add = (index: number) => {
    const count = counts[cell + index]!;
    if (count === 0) return;
    stack.push({ color: colors.values[index]!, count, endCount: startCount + count, startCount });
    startCount += count;
  };
  // Keep the order of the visible bar, so colors do not jump while dragging.
  const known = new Set(bin.stack.map((segment) => colors.indexByValue.get(segment.color)!));
  for (const index of known) add(index);
  for (let index = 0; index < colors.values.length; index += 1) if (!known.has(index)) add(index);
  return stack;
}
