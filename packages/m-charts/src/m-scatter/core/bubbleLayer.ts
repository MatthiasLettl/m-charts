import { ROWS_PER_STEP, runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import type { FastScatterBubbleSubplotAggregation, FastScatterRange } from './types.js';

/** What a renderer needs to draw bubbles. */
export type BubbleSource = Pick<
  FastScatterBubbleSubplotAggregation, 'aggregateCount' | 'centerX' | 'centerY' | 'counts' | 'hovered' | 'selectedCounts'
>;

/** All bubbles of a subplot, whatever part of them is in view. */
export interface AllBubbles extends BubbleSource {
  readonly origin: { readonly x: number; readonly y: number };
  readonly xSpan: number;
  readonly ySpan: number;
}

export const BUBBLE_INSTANCE_BYTES = 16;
const FLOATS = BUBBLE_INSTANCE_BYTES / Float32Array.BYTES_PER_ELEMENT;
/** Positions as 32-bit floats are exact to a tenth of a pixel up to this zoom. */
const MAX_ZOOM = 1024;

const MIN_RADIUS_PX = 4;
const COUNT_TWO_RADIUS_DELTA_PX = 0.75;
const MAX_RADIUS_COUNT_STEP_PX = 3;
const MAX_RADIUS_RATIO = 0.18;
const MAX_RADIUS_CAP_PX = 56;

const allBubbles = new WeakMap<FastScatterBubbleSubplotAggregation, AllBubbles>();

export function setAllBubbles(subplot: FastScatterBubbleSubplotAggregation, all: AllBubbles): void {
  allBubbles.set(subplot, all);
}

/** Whether the source also has bubbles that lie outside of the view. */
export function isAllBubbles(source: BubbleSource): source is AllBubbles {
  return 'xSpan' in source;
}

/**
 * Whether the GPU finds exactly the bubbles in view among all of them. It compares
 * 32-bit floats, where a bubble just past the edge can lie on the edge.
 */
export function* canCullOnGpu(
  { centerX, centerY, origin }: AllBubbles, xRange: FastScatterRange, yRange: FastScatterRange,
): RowWork<boolean> {
  const nearest = (values: Float64Array, min: number, max: number) => {
    let above = Number.POSITIVE_INFINITY;
    let below = Number.NEGATIVE_INFINITY;
    return {
      add(from: number, to: number) {
        for (let index = from; index < to; index += 1) {
          const value = values[index]!;
          if (value > max && value < above) above = value;
          else if (value < min && value > below) below = value;
        }
      },
      isOutside: (from: number) => Math.fround(above - from) > Math.fround(max - from) && Math.fround(below - from) < Math.fround(min - from),
    };
  };
  const x = nearest(centerX, xRange.min, xRange.max);
  const y = nearest(centerY, Math.min(yRange.min, yRange.max), Math.max(yRange.min, yRange.max));
  for (let start = 0; start < centerX.length; start += ROWS_PER_STEP) {
    x.add(start, Math.min(centerX.length, start + ROWS_PER_STEP));
    y.add(start, Math.min(centerX.length, start + ROWS_PER_STEP));
    yield;
  }
  return x.isOutside(origin.x) && y.isOutside(origin.y);
}

/**
 * Bubbles that the app has counted, drawn as they are. A new object every time,
 * as the app can write other bubbles into the same arrays and pass them again.
 */
export function getAppBubbles(
  { aggregateCount, centerX, centerY, counts, hovered, selectedCounts }: FastScatterBubbleSubplotAggregation,
): BubbleSource {
  return { aggregateCount, centerX, centerY, counts, hovered, selectedCounts };
}

/**
 * The bubbles to draw for a view. As long as possible the same ones for every
 * view, so that they stay on the GPU and zooming only changes where they are.
 */
export function getBubbleSource(
  subplot: FastScatterBubbleSubplotAggregation, xRange: FastScatterRange, yRange: FastScatterRange,
): BubbleSource {
  const all = allBubbles.get(subplot);
  return all !== undefined && Math.abs(xRange.max - xRange.min) * MAX_ZOOM >= all.xSpan &&
    Math.abs(yRange.max - yRange.min) * MAX_ZOOM >= all.ySpan
    ? all
    : subplot;
}

/** Four floats per bubble: X and Y from an origin, the rows past the first, and the selected share, plus 2 when hovered. */
interface BubbleInstances { readonly data: Float32Array<ArrayBuffer>; readonly origin: { readonly x: number; readonly y: number } }

/** Null once a renderer has taken them, as they only have to get to the GPU once. */
const prepared = new WeakMap<BubbleSource, BubbleInstances | null>();

/** Writes the instances of these bubbles before a renderer needs them, with pauses in between. */
export function* prepareBubbleInstances(source: BubbleSource): RowWork<void> {
  if (!prepared.has(source)) prepared.set(source, yield* writeBubbleInstances(source));
}

export function takeBubbleInstances(source: BubbleSource): BubbleInstances {
  const instances = prepared.get(source) ?? runNow(writeBubbleInstances(source));
  prepared.set(source, null);
  return instances;
}

function* writeBubbleInstances(source: BubbleSource): RowWork<BubbleInstances> {
  const { aggregateCount, centerX, centerY, counts, hovered, selectedCounts } = source;
  const data = new Float32Array(aggregateCount * FLOATS);
  const { origin } = isAllBubbles(source) ? source : measureBubbles(source);
  for (let index = 0; index < aggregateCount; index += 1) {
    const offset = index * FLOATS;
    const count = counts[index]!;
    data[offset] = centerX[index]! - origin.x;
    data[offset + 1] = centerY[index]! - origin.y;
    data[offset + 2] = Math.max(0, count - 1);
    data[offset + 3] = selectedCounts[index]! / Math.max(1, count) + (hovered[index] === 0 ? 0 : 2);
    if (index % ROWS_PER_STEP === 0) yield;
  }
  return { data, origin };
}

/** The middle of the bubbles, which their positions on the GPU start from, and how far they spread. */
export function measureBubbles({ centerX, centerY }: Pick<BubbleSource, 'centerX' | 'centerY'>): Pick<AllBubbles, 'origin' | 'xSpan' | 'ySpan'> {
  const x = measure(centerX);
  const y = measure(centerY);
  return { origin: { x: x.middle, y: y.middle }, xSpan: x.span, ySpan: y.span };
}

function measure(values: Float64Array): { middle: number; span: number } {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]!;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return min <= max ? { middle: min / 2 + max / 2, span: max - min } : { middle: 0, span: 0 };
}

export function getMaxBubbleCount(subplots: readonly { readonly counts: ArrayLike<number> }[]): number {
  let maxCount = 1;
  for (const { counts } of subplots) {
    for (let index = 0; index < counts.length; index += 1) if (counts[index]! > maxCount) maxCount = counts[index]!;
  }
  return maxCount;
}

/** The radius of a bubble with one row, what every further row adds, and the radius with the most rows. */
export function getBubbleRadii(
  maxCount: number, plotWidthPx: number, plotHeightPx: number, scale: number,
): { max: number; perRow: number; single: number } {
  const plotLimit = Math.min(MAX_RADIUS_CAP_PX, Math.max(0, Math.min(plotWidthPx, plotHeightPx)) * MAX_RADIUS_RATIO);
  const countLimit = maxCount <= 1
    ? MIN_RADIUS_PX
    : MIN_RADIUS_PX + COUNT_TWO_RADIUS_DELTA_PX + Math.sqrt(Math.max(0, maxCount - 2)) * MAX_RADIUS_COUNT_STEP_PX;
  const max = Math.min(plotLimit, countLimit) * scale;
  const single = Math.min(MIN_RADIUS_PX * scale, max);
  return { max, perRow: maxCount <= 1 ? 0 : (max - single) / (maxCount - 1), single };
}
