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
    const colors = new Map<number, number>();
    let selectedCount = 0;
    let totalCount = 0;
    addShares(known, Math.max(descriptor.min, visible.min), Math.min(descriptor.max, visible.max), (bin, share) => {
      for (const { color, count } of bin.stack) colors.set(color, (colors.get(color) ?? 0) + count * share);
      selectedCount += (bin.selectedCount ?? 0) * share;
      totalCount += bin.totalCount * share;
    });
    let startCount = 0;
    const stack = Array.from(colors, ([color, count]) => {
      const segment = { color, count, endCount: startCount + count, startCount };
      startCount += count;
      return segment;
    });
    return { descriptor, selectedCount, stack, totalCount };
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
