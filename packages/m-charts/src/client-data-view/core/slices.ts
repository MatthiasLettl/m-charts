import { BLOCK_ROWS } from './columnScan.js';

/**
 * Runs over all positions, `BLOCK_ROWS` at a time, and lets the page work in
 * between. Stops with false once `isCurrent` is false.
 */
export async function runInSlices(
  start: number, end: number, sliceMs: number, isCurrent: () => boolean, run: (from: number, to: number) => void,
): Promise<boolean> {
  let deadline = performance.now() + sliceMs;
  for (let from = start; from < end; from += BLOCK_ROWS) {
    const to = Math.min(end, from + BLOCK_ROWS);
    run(from, to);
    if (to < end && performance.now() >= deadline) {
      await yieldToPage();
      if (!isCurrent()) return false;
      deadline = performance.now() + sliceMs;
    }
  }
  return true;
}

/** @internal Unlike timers, messages are not delayed in nested calls or background tabs. */
export function yieldToPage(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}
