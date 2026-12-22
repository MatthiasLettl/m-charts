const FIRST_CHECK_MS = 4;
const MAX_CHECK_INTERVAL_MS = 16;
const MAX_CHECK_TIME_MS = 2_000;

/**
 * Resolves with `signal`, a promise for submitted GPU work, soon after the
 * work is done. Firefox looks for finished work every 100 ms, but also with
 * each submission (Mozilla bug 1870699). Empty submissions therefore bring the
 * signal forward. They do no work and never let frames pile up, because the
 * signal still means that the GPU is done. Browsers that report within a few
 * milliseconds get none of them.
 */
export async function promptGpuSignal<T>(queue: GPUQueue, signal: Promise<T>): Promise<T> {
  let interval = FIRST_CHECK_MS;
  let elapsed = 0;
  let timer = globalThis.setTimeout(function check() {
    queue.submit([]);
    elapsed += interval;
    interval = Math.min(MAX_CHECK_INTERVAL_MS, interval * 2);
    if (elapsed < MAX_CHECK_TIME_MS) timer = globalThis.setTimeout(check, interval);
  }, interval);
  try {
    return await signal;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

/** Resolves when the GPU has finished all work submitted so far. */
export function waitForGpuWork(queue: GPUQueue): Promise<void> {
  return promptGpuSignal(queue, queue.onSubmittedWorkDone());
}
