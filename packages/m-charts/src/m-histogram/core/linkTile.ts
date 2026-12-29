import { objectKey, type LinkSteps, type LinkTile, type LinkTileRequest } from '../../client-data-view/core/linkAdapter.js';
import { createLinkSteps, NO_STEP } from '../../client-data-view/core/linkSteps.js';
import { combineRowMasks, type RowMask } from '../../client-data-view/core/rowMask.js';
import { createReadonlyArrayView } from '../../plot-engine/core/growingColumn.js';
import type { NumberKernel, RowKernel } from '../../plot-engine/core/rowKernels.js';
import { runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import {
  copyHistogramSubplot, createBinGrid, createCategoryBinPlan, createCategoryBinRows, createContinuousBinPlan, getReadyBins,
} from './aggregation.js';
import { isCategoryParameter, measureHistogramDomain, normalizeRange } from './aggregationPlanner.js';
import { getHistogramRows, type HistogramRows } from './histogramRows.js';
import { assignBins, countBins, hasRow, type NumberColumn } from './binCounts.js';
import type { BinGrid } from './binGrid.js';
import { BinRows } from './binRows.js';
import { isMany, type RowColors } from './colorClasses.js';
import type {
  HistogramAggregationSet, HistogramBin, HistogramColorStackSegment, HistogramColumns, HistogramParameterSpec,
  HistogramSubplotBins,
} from './types.js';

/** More colors than this would make the tiles too large to be useful. */
const MAX_COLOR_COUNT = 64;

/** Up to this many rows are counted at once, which takes some milliseconds. More of them take turns with the page. */
const MAX_ROWS_AT_ONCE = 1 << 20;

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
  shown: RowMask | null = null,
): RowWork<LinkSteps> {
  const rows = getHistogramRows(columns);
  const { grid, values } = getBinnedValues(rows, parameter, subplot);
  const { usesKernels } = rows.means;
  return createLinkSteps<LinkSteps>(
    subplot.bins.length < 0x7fff ? Int16Array : Int32Array, values, usesKernels ? getBinNumber(values, grid) : null,
    (bins, from, to) => assignBins(values, grid, usesKernels, (block, firstRow) => bins.set(block, firstRow), from, to), shown,
  );
}

/** The calculation of `findBin`, with `NO_STEP` for all rows without a bin. */
function getBinNumber(values: NumberColumn, { binCount, firstBin, last, max, min, origin, size }: BinGrid): NumberKernel {
  const number = (value: number): NumberKernel => ({ op: 'number', value });
  const calculate = (op: 'coalesce' | 'divide' | 'subtract', left: NumberKernel, right: number): NumberKernel => ({ numbers: [left, number(right)], op });
  const inRange = (from: number, to: number, inside: NumberKernel, otherwise: NumberKernel): NumberKernel =>
    ({ number: inside, op: 'pick', otherwise, rows: { max: to, min: from, op: 'range', values } });
  const position = calculate('divide', calculate('subtract', { op: 'column', values }, origin), size);
  const bin = calculate('subtract', { number: position, op: 'floor' }, firstBin);
  const known = calculate('coalesce', { number: bin, op: 'lookup', table: Float64Array.from({ length: binCount }, (_, index) => index) }, NO_STEP);
  const all = last === last ? inRange(last, last, number(binCount - 1), known) : known;
  return inRange(min, max, all, number(NO_STEP));
}

function getBinnedValues(
  rows: HistogramRows, parameter: HistogramParameterSpec, subplot: HistogramBinLayout,
): { readonly grid: BinGrid; readonly values: NumberColumn } {
  if (isCategoryParameter(parameter)) {
    const { grid, values } = createCategoryBinRows(rows, parameter);
    return { grid, values };
  }
  const resolution = subplot.continuousBinResolution;
  const domain = parameter.domain ? normalizeRange(parameter.domain) : measureHistogramDomain(rows, parameter).range;
  const plan = createContinuousBinPlan(domain, resolution);
  return { grid: createBinGrid(plan, resolution?.visibleRange ?? plan), values: rows.getNumbers(parameter.key)!.rows.values };
}

/** All rows of some bins, also hidden ones. */
export function findHistogramBinRows(
  columns: HistogramColumns, parameter: HistogramParameterSpec, subplot: HistogramBinLayout, bins: ReadonlySet<number>,
): RowMask {
  const rows = getHistogramRows(columns);
  const { grid, values } = getBinnedValues(rows, parameter, subplot);
  return runNow(new BinRows(values, grid, rows.means).select(bins, null, 0).findMask())!;
}

/**
 * Finds the rows of some bins as they are now, also when the range of the
 * parameter or the numbers of its categories change later. A stream can ask
 * for its rows from `first` on.
 */
export function createBinSearch(
  now: HistogramColumns, parameter: HistogramParameterSpec, subplot: HistogramBinLayout, bins: ReadonlySet<number>,
): (columns: HistogramColumns, first?: number) => RowMask {
  const { key } = parameter;
  const selected = !isCategoryParameter(parameter) ? null
    : new Set(createCategoryBinPlan(parameter).categories.flatMap(({ value }, bin) => bins.has(bin) ? [value] : []));
  const domain = selected !== null ? undefined
    : parameter.domain ?? measureHistogramDomain(getHistogramRows(now), parameter).range;
  return (columns, first = 0) => {
    const values = columns.valuesByParameter[key]!;
    const rows = first === 0 ? columns : {
      ids: [],
      valuesByParameter: {
        [key]: ArrayBuffer.isView(values) ? values.subarray(first) : createReadonlyArrayView(values.length - first, (row) => values[first + row]),
      },
    };
    if (selected === null) return findHistogramBinRows(rows, { ...parameter, domain }, subplot, bins);
    const { categories = parameter.categories } = columns.parameters?.find((own) => own.key === key) ?? {};
    const current = { ...parameter, categories };
    const places = createCategoryBinPlan(current).categories.flatMap(({ value }, bin) => selected.has(value) ? [bin] : []);
    return findHistogramBinRows(rows, current, subplot, new Set(places));
  };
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
  const { columns, selected } = input;
  const { subplots } = getReadyBins(input.aggregation);
  const rows = getHistogramRows(columns);
  const colors = rows.getColors(columns) ?? { classes: null, palette: new Uint32Array(1) };
  if (isMany(colors) || colors.palette.length > MAX_COLOR_COUNT) return null;
  const colorCount = colors.palette.length;
  // The last channel counts selected rows.
  const channelCount = colorCount + (selected === null ? 0 : 1);
  const offsets: number[] = [];
  let width = 0;
  for (const subplot of subplots) {
    offsets.push(width);
    width += subplot.bins.length * channelCount;
  }
  const { stepCount } = dimension;
  const cellCount = width * (stepCount + 1);
  if (cellCount > maxCellCount) return null;

  const rowCount = columns.ids.length;
  const createInput = (steps: LinkSteps) => {
    const mask = always === null || base === null ? base : combineRowMasks(always, base, 'union');
    return {
      classes: createStepClasses(steps, stepCount, always, colors), mask,
      grids: subplots.flatMap((subplot, index) => {
        const parameter = input.parameters.find((candidate) => candidate.key === subplot.parameterKey);
        if (parameter === undefined || columns.valuesByParameter[parameter.key] === undefined) return [];
        return { ...getBinnedValues(rows, parameter, subplot), offset: offsets[index]! };
      }),
      selected: selected && {
        classes: createStepClasses(steps, stepCount, always, { classes: null, palette: new Uint32Array(1) }),
        mask: mask === null ? selected : combineRowMasks(mask, selected, 'intersect'),
      },
    };
  };
  /** The first `width` cells are for the rows that always count, and those after them for the steps, each with the steps before it. */
  const sums = new Uint32Array(cellCount);
  function* add(
    { grid, offset, values }: { readonly grid: BinGrid; readonly offset: number; readonly values: NumberColumn },
    classes: RowColors, mask: RowMask | null, channel: number,
  ): RowWork<void> {
    const channels = classes.palette.length / (stepCount + 2);
    const { counts } = yield* countBins(values, grid, { colors: classes, marks: null, mask }, rows.means.usesKernels);
    for (let place = 0; place < counts.length; place += 1) {
      const count = counts[place]!;
      if (count === 0) continue;
      const step = Math.floor(place / channels) % (stepCount + 2);
      // Rows without a step only count when they always do.
      if (step === 0) continue;
      const bin = Math.floor(place / classes.palette.length);
      sums[(step > stepCount ? 0 : step) * width + offset + bin * channelCount + channel + place % channels]! += count;
    }
  }
  function* countAll(): RowWork<void> {
    const { classes, grids, mask, selected: marked } = createInput(yield* dimension.createSteps());
    yield;
    for (const grid of grids) {
      yield* add(grid, classes, mask, 0);
      if (marked !== null) yield* add(grid, marked.classes, marked.mask, colorCount);
    }
    for (let cell = width * 2; cell < sums.length; cell += 1) sums[cell]! += sums[cell - width]!;
  }
  const work = countAll();
  const isReady = rowCount <= MAX_ROWS_AT_ONCE;
  if (isReady) runNow(work);

  const { palette } = colors;
  return {
    cellCount,
    ...(isReady ? {} : { work }),
    show(ranges) {
      const aggregation = getReadyBins(input.aggregation);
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
            stack: rows.getColors(columns) === null ? [] : createStack(bin, palette, counts, cell),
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

/**
 * A class for every color of each step. Class zero of the steps is for rows
 * without one, and the last one for rows that always count.
 */
function createStepClasses(
  steps: LinkSteps, stepCount: number, always: RowMask | null, { classes, palette }: RowColors,
): RowColors {
  const factor = palette.length;
  const [first, isAdded, op] = [0, true, 'cells'] as const;
  const cells = { starts: Float64Array.from({ length: stepCount + 1 }, (_, step) => step), values: steps };
  const alwaysRows: RowKernel = always === null ? { op: 'none' } : { mask: always, op: 'mask' };
  return {
    classes: {
      painting: {
        base: 0,
        paints: [
          ...classes?.painting.paints ?? [],
          { cells, factor, first, isAdded, op, rows: { arg: alwaysRows, op: 'not' } },
          { cells, factor: 0, first: (stepCount + 1) * factor, isAdded, op, rows: alwaysRows },
        ],
      },
      read(start, target) {
        if (classes === null) target.fill(0);
        else classes.read(start, target);
        for (let index = 0; index < target.length; index += 1) {
          const row = start + index;
          const step = steps[row]!;
          target[index]! += (always !== null && hasRow(always, row) ? stepCount + 1 : step >= 0 && step < stepCount ? step + 1 : 0) * factor;
        }
      },
    },
    palette: new Uint32Array(factor * (stepCount + 2)),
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
