import { createFramePace } from './rowWork.js';

/** Rows that arrive within the time of a picture go to the chart together. */
const BUNDLE_MS = 16;
/** Work until the page gets a turn. */
const SLICE_MS = 6;
/** Fewer rows hardly take less time. */
const MIN_BUNDLE_ROWS = 1 << 18;

export interface StreamPump<Batch> {
  readonly iterator: AsyncIterator<Batch>;
  readonly signal: AbortSignal;
  /** Keeps the rows of a batch and returns how many it has. */
  store(batch: Batch): number;
  /** Gives the chart all rows that it does not have yet. */
  flush(): Promise<void> | void;
  /** How long the chart wants to rest before its next rows. */
  getPauseMs?(): number;
  /** Follows every batch with rows. */
  onStored(): void;
}

/**
 * Reads batches until the source ends. Rows go to the chart at once, except
 * when the last ones were there less than a picture ago. So many small batches
 * cost little, and the rows of a slow source never wait. No bundle has more
 * rows than the chart can take before the page needs its next turn.
 */
export async function pumpStream<Batch>({ flush, getPauseMs, iterator, onStored, signal, store }: StreamPump<Batch>): Promise<void> {
  const yieldToFrame = createFramePace();
  let bundleRows = MIN_BUNDLE_ROWS;
  let nextFlushAt = -Infinity;
  let yieldedAt = performance.now();
  let waiting = 0;
  const send = async () => {
    const startedAt = performance.now();
    const rows = waiting;
    waiting = 0;
    const work = flush();
    bundleRows = Math.max(MIN_BUNDLE_ROWS, rows * SLICE_MS / (performance.now() - startedAt));
    await work;
    const pauseMs = getPauseMs?.() ?? 0;
    if (pauseMs > 0) bundleRows = Infinity;
    nextFlushAt = performance.now() + Math.max(BUNDLE_MS, pauseMs);
  };
  try {
    for (;;) {
      signal.throwIfAborted();
      const next = Promise.resolve(iterator.next());
      if (!await isReadyBefore(next, waiting > 0 ? nextFlushAt : Infinity, signal)) {
        // The source can fail while the chart is busy. That error counts below.
        next.catch(() => undefined);
        await send();
        // An abort can have come during the flush. This looks at it first.
        await isReadyBefore(next, Infinity, signal);
      }
      const result = await next;
      if (result.done) break;
      const rows = store(result.value);
      if (rows === 0) continue;
      waiting += rows;
      if (waiting >= bundleRows || performance.now() >= nextFlushAt) await send();
      onStored();
      // A source can have all of its batches ready. The page has to paint and answer in between.
      if (performance.now() - yieldedAt < SLICE_MS) continue;
      await yieldToFrame();
      yieldedAt = performance.now();
    }
  } finally {
    // Also after an error, as the rows until then stay useful.
    if (waiting > 0) await send();
  }
  signal.throwIfAborted();
}

/** Whether the work ends by a time. An abort ends the wait for a source that does not answer. */
function isReadyBefore(work: Promise<unknown>, time: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const settle = (answer: () => void) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      answer();
    };
    const abort = () => { settle(() => { reject(signal.reason); }); };
    const timer = time === Infinity ? undefined : setTimeout(() => { settle(() => { resolve(false); }); }, time - performance.now());
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort);
    work.then(() => { settle(() => { resolve(true); }); }, (error: unknown) => { settle(() => { reject(error); }); });
  });
}
