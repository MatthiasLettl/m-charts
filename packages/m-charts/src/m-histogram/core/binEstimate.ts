import { BinStack, createStackedBin, getBinStack, type ColorCount } from './binStack.js';
import type { BinSample } from './binRows.js';
import type { HistogramBin, HistogramBinDescriptor, HistogramRange } from './types.js';

/** Bars that are already counted, or an estimate of them. */
export interface KnownBins {
  readonly bins: readonly HistogramBin[];
  /** Rows that each counted one stands for. */
  readonly rowsPerSample?: number;
  /** Bars at the edge of the view only count their visible rows. */
  readonly visible: HistogramRange;
}

interface NewBins {
  readonly binCount: number;
  readonly visible: HistogramRange;
  describe(bin: number): HistogramBinDescriptor;
}

/**
 * What the bars of another view probably look like, as if the values of each
 * known bar were spread evenly. Only for the frames until the real counts are
 * there. Where the first bars know nothing, the next ones are used.
 */
export function estimateBins({ binCount, describe, visible }: NewBins, known: readonly KnownBins[]): readonly HistogramBin[] {
  return Array.from({ length: binCount }, (_, index): HistogramBin => {
    const descriptor = describe(index);
    const colors = new Map<number, ColorCount>();
    let selectedCount = 0;
    let totalCount = 0;
    addShares(known, Math.max(descriptor.min, visible.min), Math.min(descriptor.max, visible.max), (bin, share) => {
      const addColor = (color: number, count: number) => {
        const known = colors.get(color);
        if (known === undefined) colors.set(color, { count: count * share, row: colors.size, value: 0 });
        else known.count += count * share;
      };
      const stack = getBinStack(bin);
      if (stack) stack.visitSample(addColor);
      else for (const { color, count } of bin.stack) addColor(color, count);
      selectedCount += (bin.selectedCount ?? 0) * share;
      totalCount += bin.totalCount * share;
    });
    const stack = colors.size === 0 ? undefined : BinStack.fromCounts(colors);
    return createStackedBin({ descriptor, selectedCount, totalCount: stack?.rowCount ?? totalCount }, stack);
  });
}

function addShares([first, ...rest]: readonly KnownBins[], from: number, to: number, add: (bin: HistogramBin, share: number) => void): void {
  if (first === undefined || !(from < to)) return;
  const [start, end] = [Math.max(from, first.visible.min), Math.min(to, first.visible.max)];
  if (!(start < end)) return addShares(rest, from, to, add);
  addShares(rest, from, start, add);
  addShares(rest, end, to, add);
  for (const bin of first.bins) {
    const [low, high] = [Math.max(bin.descriptor.min, first.visible.min), Math.min(bin.descriptor.max, first.visible.max)];
    const share = (Math.min(high, end) - Math.max(low, start)) / (high - low);
    if (share > 0) add(bin, share * (first.rowsPerSample ?? 1));
  }
}

/** More colors than this take the stack of the sample. */
const MAX_COMPARED_COLORS = 256;

/**
 * The same bars with other rows or colors: what is known about them, and the difference between two samples of the same rows. So bars that do not
 * change stay exactly where they are.
 */
export function estimateChange(known: readonly HistogramBin[], before: BinSample, after: BinSample, hasSameColors: boolean): readonly HistogramBin[] {
  const add = (count: number, from: number, to: number) => Math.max(0, Math.round(count + to * after.rowsPerSample - from * before.rowsPerSample));
  return known.map((bin, index): HistogramBin => {
    const { descriptor, hovered, selectedCount = 0 } = bin;
    const count = add(bin.totalCount, before.counts[index]!, after.counts[index]!);
    const stack = after.stacks === null ? undefined : estimateStack(index, count);
    const totalCount = stack && stack.length > 0 ? stack.rowCount : count;
    return createStackedBin({
      descriptor, hovered,
      selectedCount: before.marked && after.marked ? Math.min(totalCount, add(selectedCount, before.marked[index]!, after.marked[index]!))
        : bin.totalCount === 0 ? 0 : Math.round(selectedCount / bin.totalCount * totalCount),
      totalCount,
    }, stack);
  });

  function estimateStack(index: number, count: number): BinStack {
    const [old, next] = [before.stacks?.[index], after.stacks![index]!];
    const stack = getBinStack(known[index]!);
    if (!hasSameColors || !stack || !old) return next.resize(count);
    if (count === known[index]!.totalCount) return stack;
    if (stack.length > MAX_COMPARED_COLORS) return next.length === 0 ? stack.resize(count) : next.resize(count);
    const colors = new Map<number, ColorCount>();
    const read = (from: BinStack, toCount: (known: number, count: number) => number) => {
      for (const { color, count: rows } of from.segments) {
        const known = colors.get(color);
        colors.set(color, { count: toCount(known?.count ?? 0, rows), row: known?.row ?? colors.size, value: 0 });
      }
    };
    read(stack, (_, rows) => rows);
    read(old, (sum, rows) => sum - rows * before.rowsPerSample);
    read(next, (sum, rows) => sum + rows * after.rowsPerSample);
    const rounded = [...colors].map(([color, rows]) => [color, { ...rows, count: Math.round(rows.count) }] as const);
    return BinStack.fromCounts(new Map(rounded.filter(([, rows]) => rows.count > 0)));
  }
}
