/** Work over many rows. It yields now and then, so that the page can react in between. */
export type RowWork<T> = Generator<void, T, void>;

/** Rows between two looks at the clock. */
export const ROWS_PER_STEP = 1 << 16;
const SLICE_MS = 8;
const QUIET_SLICE_MS = 5;
/** Hidden pages have no frames. */
const MAX_FRAME_MS = 100;

export function runNow<T>(work: RowWork<T>): T {
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}

/**
 * Null as soon as `isCurrent` is false. Quiet work runs once per frame, as some
 * browsers would otherwise skip frames for it. Nobody waits for its end.
 */
export async function runInSlices<T>(work: RowWork<T>, isCurrent: () => boolean, isQuiet = false): Promise<T | null> {
  for (;;) {
    const deadline = performance.now() + (isQuiet ? QUIET_SLICE_MS : SLICE_MS);
    do {
      const step = work.next();
      if (step.done) return step.value;
    } while (performance.now() < deadline);
    if (isQuiet) await nextFrame();
    await yieldToPage();
    if (!isCurrent()) return null;
  }
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, MAX_FRAME_MS);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      resolve();
    });
  });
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
