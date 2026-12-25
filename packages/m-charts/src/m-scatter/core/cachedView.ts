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

/** Whether a frame of one view, moved to the other one, still shows at least half of it without a large blur. */
export function isCachedViewNear(view: FastScatterViewport, cached: FastScatterViewport): boolean {
  const isNear = (range: FastScatterRange, from: FastScatterRange) => {
    const [span, fromSpan] = [Math.abs(range.max - range.min), Math.abs(from.max - from.min)];
    const shared = Math.min(Math.max(range.min, range.max), Math.max(from.min, from.max)) -
      Math.max(Math.min(range.min, range.max), Math.min(from.min, from.max));
    return shared >= span / 2 && fromSpan <= span * MAX_MAGNIFICATION;
  };
  return isNear(view.x, cached.x) && Object.entries(cached.yByPlot).every(([plotId, range]) => {
    const current = view.yByPlot[plotId];
    return current === undefined || isNear(current, range);
  });
}

/** Where a range lies within the side of an image, in pixels of the image. */
export function locateInImage(
  range: FastScatterRange, image: FastScatterRange, imageSize: number, size: number,
): [from: number, to: number] {
  const pixels = imageSize / (image.max - image.min);
  const from = (range.min - image.min) * pixels;
  const to = (range.max - image.min) * pixels;
  // Whole pixels keep an image sharp that only moved.
  return Math.abs(to - from - size) < 0.02 ? [Math.round(from), Math.round(from) + size] : [from, to];
}
