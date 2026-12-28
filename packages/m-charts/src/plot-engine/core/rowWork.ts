/**
 * Work over many rows. It yields now and then, so that the page can react in between.
 * With a promise it waits for another processor. Who cannot wait goes on right away.
 */
export type RowWork<T> = Generator<Promise<void> | void, T, void>;

/** Rows between two looks at the clock. */
export const ROWS_PER_STEP = 1 << 16;
/** Leaves time for a picture within a frame of a fast screen. */
const SLICE_MS = 5;
/** The part of a frame that quiet work can have. */
const QUIET_SHARE = 1 / 3;
/** Hidden pages have no frames. */
const MAX_FRAME_MS = 100;

const FIRST_QUICK_ROWS = ROWS_PER_STEP * 4;
const QUICK_STEP_MS = 1;

/** Rows of a kernel at once. They get more as long as it is quick, so that a slow browser or processor keeps its frames. */
export class QuickSteps {
  constructor(private readonly maxRows = 2 ** 21, public rows = FIRST_QUICK_ROWS) {}

  run<T>(step: () => T): T {
    const startedAt = performance.now();
    const result = step();
    if (performance.now() - startedAt < QUICK_STEP_MS) this.rows = Math.min(this.maxRows, this.rows * 2);
    return result;
  }
}

/** Null without an answer, also for those who do not wait. */
export function* waitFor<T extends object>(answer: Promise<T | null> | null): RowWork<T | null> {
  let result: T | null = null;
  if (answer !== null) yield answer.then((found) => { result = found; });
  return result;
}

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
export async function runInSlices<T>(work: RowWork<T>, isCurrent: () => boolean, checkQuiet: boolean | (() => boolean) = false): Promise<T | null> {
  const yieldToFrame = createFramePace();
  for (;;) {
    const isQuiet = typeof checkQuiet === 'function' ? checkQuiet() : checkQuiet;
    const deadline = performance.now() + (isQuiet ? Math.min(SLICE_MS, frameMs * QUIET_SHARE) : SLICE_MS);
    do {
      const step = work.next();
      if (step.done) return step.value;
    } while (performance.now() < deadline);
    if (isQuiet) await nextFrame();
    await yieldToFrame();
    if (!isCurrent()) return null;
  }
}

/** @internal */
export function nextFrame(): Promise<void> {
  if (typeof requestAnimationFrame !== 'function') return Promise.resolve();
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

/** Shortest time between two frames lately. */
let frameMs = 1000 / 60;

/**
 * Yields like `yieldToPage`, and lets a late frame come first. Some browsers skip frames
 * for messages that follow each other closely.
 */
export function createFramePace(): () => Promise<void> {
  let askedAt: number | null = null;
  let lastFrame = 0;
  let onFrame: (() => void) | null = null;
  let hasFrames = typeof requestAnimationFrame === 'function';
  const askForFrame = () => {
    askedAt = performance.now();
    requestAnimationFrame((time) => {
      const gap = time - lastFrame;
      if (lastFrame > 0 && gap > 3) frameMs = Math.min(gap, frameMs * 1.05, MAX_FRAME_MS);
      lastFrame = time;
      askedAt = null;
      hasFrames = true;
      onFrame?.();
    });
  };
  return async () => {
    await yieldToPage();
    if (!hasFrames) return;
    if (askedAt === null) return askForFrame();
    if (performance.now() - askedAt < frameMs) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        hasFrames = false;
        resolve();
      }, MAX_FRAME_MS);
      onFrame = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    onFrame = null;
    await yieldToPage();
  };
}
