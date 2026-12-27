import { hasThreads } from '../../plot-engine/core/rowKernelThreads.js';
import { yieldToPage } from '../../plot-engine/core/rowWork.js';
import { BLOCK_ROWS } from './columnScan.js';

/** Kernels only use all cores for so many rows at once. */
const MIN_THREAD_ROWS = 2 ** 20;
const MAX_KERNEL_ROWS = 2 ** 24;

/**
 * Runs over all positions, `BLOCK_ROWS` at a time, and lets the page work in
 * between. Stops with false once `isCurrent` is false. When `run` uses a kernel
 * for `kernelColumns`, it gets more rows as long as they only take a small part of a slice.
 */
export async function runInSlices(
  start: number, end: number, sliceMs: number, isCurrent: () => boolean, run: (from: number, to: number) => void,
  kernelColumns?: readonly ArrayLike<number>[],
): Promise<boolean> {
  let startedAt = performance.now();
  let deadline = startedAt + sliceMs;
  const maxStep = kernelColumns === undefined ? BLOCK_ROWS : MAX_KERNEL_ROWS;
  let step = kernelColumns !== undefined && hasThreads(kernelColumns) ? MIN_THREAD_ROWS : BLOCK_ROWS;
  for (let from = start, to; from < end; from = to) {
    to = Math.min(end, from + step);
    run(from, to);
    let now = performance.now();
    if (now - startedAt < sliceMs / 4) step = Math.min(maxStep, step * 2);
    else if (now - startedAt > sliceMs / 2) step = Math.max(BLOCK_ROWS, step / 2);
    if (to < end && now >= deadline) {
      await yieldToPage();
      if (!isCurrent()) return false;
      now = performance.now();
      deadline = now + sliceMs;
    }
    startedAt = now;
  }
  return true;
}
