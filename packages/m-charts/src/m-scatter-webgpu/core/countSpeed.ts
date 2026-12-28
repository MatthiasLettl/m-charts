/** The graphics card draws no frame while it counts, and shorter counts leave enough time for one. */
const MAX_COUNT_MS = 12;
/** The processor counts between two frames, so it may need a bit longer. */
const PROCESSOR_SHARE = 1.5;
/** Browsers compile a loop again once it is in use, so the first counts of the processor say little. */
const TRIES = 4;
/** A processor is not tried with more rows than this. */
const MAX_TRIED_ROWS = 2 ** 25;

/** Learns whether the graphics card or the processor should count many rows. */
export class CountSpeed {
  /** Milliseconds per row. The quicker one of the last two counts, since other work can delay one. */
  private gpu = 0;
  private lastGpu = 0;
  private processor = Number.POSITIVE_INFINITY;
  private tries = 0;

  prefersProcessor(rowCount: number): boolean {
    if (rowCount * this.gpu <= MAX_COUNT_MS) return false;
    return this.processor <= this.gpu * PROCESSOR_SHARE || (this.tries < TRIES && rowCount <= MAX_TRIED_ROWS);
  }

  addGpuCount(rowCount: number, durationMs: number): void {
    const speed = durationMs / rowCount;
    this.gpu = Math.min(speed, this.lastGpu);
    this.lastGpu = speed;
  }

  addProcessorCount(rowCount: number, durationMs: number): void {
    this.processor = Math.min(this.processor, durationMs / rowCount);
    this.tries += 1;
  }
}
