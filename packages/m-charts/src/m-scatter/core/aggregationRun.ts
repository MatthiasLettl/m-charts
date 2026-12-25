import { yieldToPage } from '../../plot-engine/core/rowWork.js';
import type { FastScatterAggregationSet } from './types.js';

export type AggregationWork = Generator<void, FastScatterAggregationSet>;

/** A frame that has to wait longer than this shows the last result instead. */
const MAX_FRAME_WORK_MS = 8;
/** Leaves room for a frame between two parts of the work. */
const MAX_BACKGROUND_WORK_MS = 5;

/** Works on one aggregation at a time, in parts that are too short to be noticed. */
export class AggregationRun {
  private work: AggregationWork | null = null;

  get busy(): boolean {
    return this.work !== null;
  }

  /**
   * Returns the result when it takes a moment only. Otherwise the work goes on
   * in the background, and `onFinish` gets the result.
   */
  start(work: AggregationWork, onFinish: (aggregation: FastScatterAggregationSet) => void): FastScatterAggregationSet | null {
    this.work = work;
    const aggregation = this.continue(work, MAX_FRAME_WORK_MS);
    if (aggregation === null) void this.finish(work, onFinish);
    return aggregation;
  }

  /** The result right away, however long it takes. Without other work, that of the work in the background. */
  complete(work = this.work): FastScatterAggregationSet | null {
    this.work = work;
    return work && this.continue(work, Number.POSITIVE_INFINITY);
  }

  cancel(): void {
    this.work = null;
  }

  private async finish(work: AggregationWork, onFinish: (aggregation: FastScatterAggregationSet) => void): Promise<void> {
    let aggregation: FastScatterAggregationSet | null = null;
    while (aggregation === null) {
      await yieldToPage();
      if (this.work !== work) return;
      aggregation = this.continue(work, MAX_BACKGROUND_WORK_MS);
    }
    onFinish(aggregation);
  }

  private continue(work: AggregationWork, maxMs: number): FastScatterAggregationSet | null {
    const startedAt = performance.now();
    let isWaiting = false;
    try {
      do {
        const step = work.next();
        if (step.done === true) return step.value;
      } while (performance.now() - startedAt < maxMs);
      isWaiting = true;
      return null;
    } finally {
      if (!isWaiting) this.work = null;
    }
  }
}
