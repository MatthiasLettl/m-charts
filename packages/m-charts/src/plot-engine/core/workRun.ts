import { createFramePace, type RowWork } from './rowWork.js';

/** A frame that has to wait longer than this shows the last result instead. */
const MAX_FRAME_WORK_MS = 8;
/** Leaves room for a frame between two parts of the work. */
const MAX_BACKGROUND_WORK_MS = 5;

/** Works on one thing at a time, in parts that are too short to be noticed. */
export class WorkRun<T extends object> {
  private work: RowWork<T> | null = null;
  private ending: Promise<void> | null = null;
  /** Set while the work has nothing to do. */
  private signal: Promise<void> | null = null;
  private hasWaited = false;

  /** `onError` tells that the work in the background or its `onFinish` has failed, and that no result comes. */
  constructor(private readonly onError?: () => void) {}

  get busy(): boolean {
    return this.work !== null;
  }

  /** What the work took so far, or the last one in the end, without the time that it waited. */
  workMs = 0;
  /** Whether the last finished work took too long for `start`. The next one can leave that time to the frame then. */
  isSlow = false;

  /** Resolves when the work in the background ends or has to make way for other work. Null without any. */
  get idle(): Promise<void> | null {
    return this.busy ? this.ending : null;
  }

  /**
   * Returns the result when it takes a moment only. Otherwise the work goes on
   * in the background, and `onFinish` gets the result. It starts there with `maxMs` zero.
   */
  start(work: RowWork<T>, onFinish: (result: T) => void, maxMs = MAX_FRAME_WORK_MS): T | null {
    this.replace(work);
    const result = maxMs > 0 ? this.continue(work, maxMs) : null;
    if (result === null) this.ending = this.finish(work, onFinish);
    return result;
  }

  /** The result right away, however long it takes. Without other work, that of the work in the background. */
  complete(work = this.work): T | null {
    this.replace(work);
    return work && this.continue(work, Number.POSITIVE_INFINITY);
  }

  cancel(): void {
    this.replace(null);
  }

  /** Lets the previous work clean up. */
  private replace(work: RowWork<T> | null): void {
    const previous = this.work;
    this.work = work;
    if (previous === work) return;
    this.workMs = 0;
    this.hasWaited = false;
    previous?.return(undefined as never);
  }

  private async finish(work: RowWork<T>, onFinish: (result: T) => void): Promise<void> {
    const letFramesPass = createFramePace();
    let result: T | null = null;
    try {
      while (result === null) {
        await this.signal;
        await letFramesPass();
        if (this.work !== work) return;
        result = this.continue(work, MAX_BACKGROUND_WORK_MS);
      }
      onFinish(result);
    } catch (error) {
      this.onError?.();
      throw error;
    }
  }

  private continue(work: RowWork<T>, maxMs: number): T | null {
    const startedAt = performance.now();
    let isWaiting = false;
    this.signal = null;
    try {
      do {
        const step = work.next();
        if (step.done === true) {
          this.workMs += performance.now() - startedAt;
          this.isSlow = this.hasWaited || this.workMs > MAX_FRAME_WORK_MS;
          return step.value;
        }
        if (maxMs < Number.POSITIVE_INFINITY) this.signal = step.value ?? null;
        this.hasWaited ||= this.signal !== null;
      } while (this.signal === null && performance.now() - startedAt < maxMs);
      isWaiting = true;
      this.workMs += performance.now() - startedAt;
      return null;
    } finally {
      if (!isWaiting) this.work = null;
    }
  }
}
