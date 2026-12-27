const FIRST_CHECK_MS = 4;
const MAX_CHECK_INTERVAL_MS = 16;
const MAX_CHECK_TIME_MS = 2_000;

interface Checks {
  elapsed: number;
  interval: number;
  timer: ReturnType<typeof setTimeout>;
  /** Signals that are still awaited. */
  waiting: number;
}

const checks = new WeakMap<GPUQueue, Checks>();

function planCheck(queue: GPUQueue, open: Checks): void {
  open.timer = globalThis.setTimeout(() => {
    queue.submit([]);
    open.elapsed += open.interval;
    open.interval = Math.min(MAX_CHECK_INTERVAL_MS, open.interval * 2);
    if (open.elapsed < MAX_CHECK_TIME_MS) planCheck(queue, open);
  }, open.interval);
}

/**
 * Resolves with `signal`, a promise for submitted GPU work, soon after the
 * work is done. Firefox looks for finished work every 100 ms, but also with
 * each submission (Mozilla bug 1870699). Empty submissions therefore bring the
 * signal forward. They do no work and never let frames pile up, because the
 * signal still means that the GPU is done. Other browsers report on their own,
 * and there a submission blocks the page while the GPU takes in large uploads.
 */
export async function promptGpuSignal<T>(queue: GPUQueue, signal: Promise<T>): Promise<T> {
  if (!navigator.userAgent.includes('Firefox/')) return signal;
  const open = checks.get(queue) ?? { elapsed: 0, interval: FIRST_CHECK_MS, timer: 0 as never, waiting: 0 };
  checks.set(queue, open);
  // A check that is planned already stays, as signals can follow each other faster than it comes.
  const isPlanned = open.waiting > 0 && open.elapsed < MAX_CHECK_TIME_MS;
  Object.assign(open, { elapsed: 0, interval: FIRST_CHECK_MS });
  open.waiting += 1;
  if (!isPlanned) planCheck(queue, open);
  try {
    return await signal;
  } finally {
    open.waiting -= 1;
    if (open.waiting === 0) globalThis.clearTimeout(open.timer);
  }
}

/** Resolves when the GPU has finished all work submitted so far. */
export function waitForGpuWork(queue: GPUQueue): Promise<void> {
  return promptGpuSignal(queue, queue.onSubmittedWorkDone());
}
