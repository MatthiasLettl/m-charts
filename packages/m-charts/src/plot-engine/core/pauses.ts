import { yieldToPage } from './rowWork.js';

/** Work this long at once still leaves time for input and drawing. */
const MAX_WORK_MS = 10;

/** Returns a function that waits for the page when the work since the last pause took too long. */
export function createPauses(): () => Promise<void> | undefined {
  let last = performance.now();
  return () => performance.now() - last < MAX_WORK_MS ? undefined : yieldToPage().then(() => { last = performance.now(); });
}
