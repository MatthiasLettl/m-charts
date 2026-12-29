import { getKnownXOrder } from '../../xy-plot/core/xOrder.js';
import { getPointIndexAtXOrder, getXScanRange } from './xOrder.js';
import { createSelectionBits } from './selectionBits.js';
import { hasRowNumbers } from '../../plot-engine/core/rowNumbers.js';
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
/** A sum of smaller ones that is below this fits without them. */
const FITS = 2 ** 1000 * SHRINK;

/**
 * Adds numbers without any rounding error, so that the order of the rows does not matter. What one step rounds away is added on its own,
 * and what that rounds away is kept as a few numbers whose digits do not overlap, after Shewchuk, "Adaptive Precision Floating-Point
 * Arithmetic and Fast Robust Geometric Predicates", Discrete & Computational Geometry 18, 1997, https://doi.org/10.1007/PL00009321.
 */
class ExactSum {
  private error = 0;
  /** Mostly empty. The smallest one comes first. */
  private readonly parts: number[] = [];
  private sum = 0;

  add(value: number): void {
    const sum = this.sum + value;
    const added = sum - this.sum;
    const lost = this.sum - (sum - added) + (value - added);
    this.sum = sum;
    const error = this.error + lost;
    const addedError = error - this.error;
    const rest = this.error - (error - addedError) + (lost - addedError);
    this.error = error;
    if (rest !== 0) addPart(this.parts, rest);
  }

  /** Adds another sum, `scale` times as large. Such a power of two does not round. */
  addSum(other: ExactSum, scale: number): void {
    for (const part of other.getParts()) this.add(part * scale);
  }

  /** Numbers whose digits do not overlap. The largest one comes last and is about as large as the sum. */
  private getParts(): number[] {
    const parts = [...this.parts];
    addPart(parts, this.error);
    addPart(parts, this.sum);
    return parts;
  }

  /** The nearest number. */
  get value(): number {
    const parts = this.getParts();
    let sum = parts.pop()!;
    let error = 0;
    while (parts.length > 0 && error === 0) {
      const part = parts.pop()!;
      const next = sum + part;
      error = part - (next - sum);
      sum = next;
    }
    // Halfway between two numbers, the others decide.
    const isAbove = parts.length > 0 && Math.sign(parts.at(-1)!) === Math.sign(error);
    const other = sum + error * 2;
    return isAbove && other - sum === error * 2 ? other : sum;
  }
}

function addPart(parts: number[], value: number): void {
  let sum = value;
  let count = 0;
  for (const part of parts) {
    const next = sum + part;
    const added = next - sum;
    const error = sum - (next - added) + (part - added);
    if (error !== 0) parts[count++] = error;
    sum = next;
  }
  parts.length = count;
  parts.push(sum);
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
    // Large numbers can cancel out, so that the small ones decide.
    const scale = Math.abs(huge.value) < FITS ? 1 : SHRINK;
    const total = new ExactSum();
    total.addSum(huge, scale / SHRINK);
    total.addSum(sum, scale);
    const mean = total.value / count / scale;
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

  const addRow = (row: number): void => {
    if (!clientRowIsActive(columns.activeMask, row)) return;
    for (const { accumulator, y } of metrics) if (y !== undefined && row < y.length) accumulator.add(y[row]!);
  };

  const source = columns.sourceIndex;
  if (source === undefined) selectedSourceIndices.forEach(addRow);
  else if (selectedSourceIndices.length > 0) {
    // Each row counts once. An application can fill the source index again at any time, so its numbers are looked at every time.
    const { bitset } = createSelectionBits(selectedSourceIndices, source.length, hasRowNumbers(source) ? undefined : source);
    for (let word = 0; word < bitset.length; word += 1) {
      for (let rest = bitset[word]!; rest !== 0; rest &= rest - 1) addRow(word * 32 + 31 - Math.clz32(rest & -rest));
    }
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
