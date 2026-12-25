import type { FastScatterRange, FastScatterViewport } from './types.js';

/** The largest error of a position on the screen. */
const MAX_ERROR_PX = 1 / 8;
/** Largest rounding error of a 32-bit float, relative to its value. */
const FLOAT_ERROR = 2 ** -24;

/**
 * The GPU gets the distance of every value from an origin, as 32-bit floats. Deep
 * in a view that is far away from the origin, such floats are further apart than
 * the pixels. A timestamp in a year of milliseconds, for example, is off by up to
 * a second. Returns the middle of the view then, from which they are close enough
 * until the view has moved by a million pixels.
 */
export function findNearerOrigin({ max, min }: FastScatterRange, origin: number, sizePx: number): number | undefined {
  const reach = Math.max(Math.abs(min - origin), Math.abs(max - origin));
  const pixel = Math.abs(max - min) / Math.max(1, sizePx);
  const middle = min + (max - min) / 2;
  return reach * FLOAT_ERROR > pixel * MAX_ERROR_PX && pixel > 0 && Number.isFinite(middle) ? middle : undefined;
}

/** The narrowest view of every Y column, as plots with the same column share its origin. */
export function getNarrowestYRanges(
  plots: Iterable<{ readonly plotId: string; readonly yKey: string }>, viewport: FastScatterViewport,
): Map<string, FastScatterRange> {
  const ranges = new Map<string, FastScatterRange>();
  for (const { plotId, yKey } of plots) {
    const range = viewport.yByPlot[plotId];
    const known = ranges.get(yKey);
    if (range !== undefined && !(known !== undefined && known.max - known.min <= range.max - range.min)) ranges.set(yKey, range);
  }
  return ranges;
}
