import type { FastScatterRange, FastScatterViewport } from './types.js';

/** Pixels of the cached frame may get this much larger before a gesture asks for a new one. */
const MAX_MAGNIFICATION = 2;

/**
 * Whether the last frame no longer fits a view during a gesture: the view shows
 * places outside of it or enlarges it so much that it looks blurred.
 */
export function isCachedViewOutdated(
  view: FastScatterViewport, cached: FastScatterViewport, overscan: number,
): boolean {
  const isOutdated = (range: FastScatterRange, from: FastScatterRange) => {
    const span = Math.abs(from.max - from.min);
    const margin = span * 1e-3;
    return Math.min(range.min, range.max) < Math.min(from.min, from.max) - margin ||
      Math.max(range.min, range.max) > Math.max(from.min, from.max) + margin ||
      Math.abs(range.max - range.min) * overscan * MAX_MAGNIFICATION < span;
  };
  return isOutdated(view.x, cached.x) || Object.entries(cached.yByPlot).some(([plotId, range]) => {
    const current = view.yByPlot[plotId];
    return current !== undefined && isOutdated(current, range);
  });
}
