import { getKnownXOrder } from '../../xy-plot/core/xOrder.js';
import { getPointIndexAtXOrder, getXScanRange } from './xOrder.js';
import { createSourceSelection } from './sourceSelection.js';
import { clientRowIsActive } from '../../client-data-view/core/chartProjection.js';
import type {
  FastScatterPointColumns,
  FastScatterPlotSpec,
  FastScatterViewport,
} from './types.js';

export interface FastScatterMetricSummary {
  count: number;
  max: number | null;
  mean: number | null;
  min: number | null;
}

export type FastScatterCompareSummary = Record<string, FastScatterMetricSummary>;

export interface FastScatterCompareSummaries {
  selected: FastScatterCompareSummary;
  visible: FastScatterCompareSummary;
}

/** Numbers from this size on could add up to infinity. They are added as smaller ones. */
const HUGE = 2 ** 900;
const SHRINK = 2 ** -128;

/**
 * A sum with the rounding errors of each step, so that the order of the rows does not matter, after Ogita, Rump and Oishi,
 * "Accurate Sum and Dot Product", SIAM Journal on Scientific Computing 26(6), 2005, https://doi.org/10.1137/030601818.
 */
class ExactSum {
  private error = 0;
  private sum = 0;

  add(value: number): void {
    const next = this.sum + value;
    const added = next - this.sum;
    this.error += this.sum - (next - added) + (value - added);
    this.sum = next;
  }

  get value(): number {
    return this.sum + this.error;
  }
}

class MetricAccumulator {
  private count = 0;
  private readonly huge = new ExactSum();
  private max = -Infinity;
  private min = Infinity;
  private readonly sum = new ExactSum();

  add(value: number): void {
    if (!Number.isFinite(value)) return;
    this.count += 1;
    this.max = Math.max(this.max, value);
    this.min = Math.min(this.min, value);
    if (Math.abs(value) < HUGE) this.sum.add(value);
    else this.huge.add(value * SHRINK);
  }

  finish(): FastScatterMetricSummary {
    const { count, huge, max, min, sum } = this;
    if (count === 0) return { count, max: null, mean: null, min: null };
    const mean = huge.value / count / SHRINK + sum.value / count;
    return { count, max, mean: mean > max ? max : mean < min ? min : mean, min };
  }
}

export function createFastScatterCompareSummaries(
  columns: Pick<FastScatterPointColumns, 'activeMask' | 'sourceIndex' | 'x' | 'xOrder' | 'y'>,
  spec: FastScatterPlotSpec,
  viewport: FastScatterViewport,
  selectedSourceIndices: Uint32Array,
): FastScatterCompareSummaries {
  return {
    selected: createFastScatterSelectedCompareSummary(
      columns,
      spec,
      selectedSourceIndices,
    ),
    visible: createFastScatterVisibleCompareSummary(columns, spec, viewport),
  };
}

export function createFastScatterSelectedCompareSummary(
  columns: Pick<FastScatterPointColumns, 'activeMask' | 'sourceIndex' | 'y'>,
  spec: FastScatterPlotSpec,
  selectedSourceIndices: Uint32Array,
): FastScatterCompareSummary {
  const metrics = spec.plots.map(({ id, yKey }) => ({ accumulator: new MetricAccumulator(), id, y: columns.y[yKey] }));

  const source = columns.sourceIndex;
  const selected = source && selectedSourceIndices.length
    ? createSourceSelection(selectedSourceIndices, source.length)
    : undefined;
  const count = selected ? source!.length : selectedSourceIndices.length;
  for (let i = 0; i < count; i++) {
    if (selected && !selected.has(source![i]!)) continue;
    const pointIndex = selected ? i : selectedSourceIndices[i]!;
    if (!clientRowIsActive(columns.activeMask, pointIndex)) continue;
    for (const { accumulator, y } of metrics) if (y !== undefined && pointIndex < y.length) accumulator.add(y[pointIndex]!);
  }

  return finishMetrics(metrics);
}

export function createFastScatterVisibleCompareSummary(
  columns: Pick<FastScatterPointColumns, 'activeMask' | 'x' | 'xOrder' | 'y'>,
  spec: FastScatterPlotSpec,
  viewport: FastScatterViewport,
): FastScatterCompareSummary {
  const metrics = spec.plots.map(({ id, yKey }) => {
    const range = viewport.yByPlot[id];
    return { accumulator: new MetricAccumulator(), id, range: range && normalizeRange(range), y: columns.y[yKey] };
  });
  const xRange = normalizeRange(viewport.x);
  // Rows without a known order are looked at one by one, as sorting them takes far longer.
  const ordered = getKnownXOrder(columns);
  const { startIndex, endIndex } = ordered === null ? { endIndex: columns.x.length, startIndex: 0 } : getXScanRange(ordered, xRange);

  for (let i = startIndex; i < endIndex; i++) {
    const pointIndex = ordered === null ? i : getPointIndexAtXOrder(ordered, i);
    if (ordered === null && !(columns.x[i]! >= xRange.min && columns.x[i]! <= xRange.max)) continue;
    if (!clientRowIsActive(columns.activeMask, pointIndex)) continue;
    for (const { accumulator, range, y } of metrics) {
      if (y === undefined || range === undefined) continue;
      const value = y[pointIndex]!;
      if (value >= range.min && value <= range.max) accumulator.add(value);
    }
  }

  return finishMetrics(metrics);
}

const finishMetrics = (metrics: readonly { readonly accumulator: MetricAccumulator; readonly id: string }[]): FastScatterCompareSummary =>
  Object.fromEntries(metrics.map(({ accumulator, id }) => [id, accumulator.finish()]));

function normalizeRange(range: { readonly min: number; readonly max: number }): {
  max: number;
  min: number;
} {
  return range.min <= range.max
    ? { max: range.max, min: range.min }
    : { max: range.min, min: range.max };
}
