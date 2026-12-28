import type { ParallelBuffers } from './buffers.js';

/** What has the rows in the order of the axes. Everything else goes by their names. */
const ORDERED_KEYS: ReadonlySet<string> = new Set<keyof ParallelBuffers>(['axisOrder', 'lineSeriesBuffers', 'webglSegmentBuffers', 'webgpuPackedData']);

/** Whether `next` only has the axes of `previous` in another order. */
export function hasMovedAxes(next: ParallelBuffers, previous: ParallelBuffers): boolean {
  const [order, before] = [next, previous].map(({ axisOrder }) => [...axisOrder].sort());
  return order!.length === before!.length && order!.every((axis, index) => axis === before![index]) &&
    [...Object.keys(next), ...Object.keys(previous)].every((key) => ORDERED_KEYS.has(key) || next[key as keyof ParallelBuffers] === previous[key as keyof ParallelBuffers]);
}
