import type { LinePicture } from './lineField.js';

/** Time for counting before a picture at rest, so that small data is exact at once. */
const FIRST_MS = 12;
/** Longest wait for a picture that fits the view, before an older or partial one is shown. */
const PATIENT_MS = 40;
/** Counting per task at rest and per frame while an axis moves. */
const REST_MS = 8;
const MOTION_MS = 4;

interface LoopField<I> {
  hurries(): boolean;
  update(): { changed: boolean; complete: boolean; exact: boolean; pictures: LinePicture<I>[] };
  work(deadline: number): boolean;
}

/** Shows a line field at once and keeps counting between frames until its pictures are exact. */
export class LineFieldLoop<I> {
  /** Resolves with the first complete picture. */
  readonly interactive: Promise<void>;
  /** Whether every pair of axes has had a picture. */
  complete = false;
  private disposed = false;
  private frame = 0;
  private lastWork = -Infinity;
  private port: MessagePort | null = null;
  private posted = false;
  private resolveInteractive!: () => void;

  constructor(private readonly field: LoopField<I>, private readonly show: (pictures: LinePicture<I>[]) => number) {
    this.interactive = new Promise((resolve) => { this.resolveInteractive = resolve; });
  }

  /** Draws the current view. Returns the number of draw calls, or null before the first complete picture. */
  draw(): number | null {
    const { field } = this;
    const started = performance.now();
    let result = field.hurries() ? field.update() : null;
    if (result === null || !result.complete) {
      field.work(started + FIRST_MS);
      result = field.update();
      if (!result.complete && this.complete) {
        field.work(started + PATIENT_MS);
        result = field.update();
      }
    }
    const draws = this.present(result);
    if (!result.exact && field.hurries() && performance.now() - this.lastWork > MOTION_MS) this.count(MOTION_MS);
    return this.complete ? draws : null;
  }

  dispose(): void {
    this.disposed = true;
    if (this.frame !== 0) cancelAnimationFrame(this.frame);
    this.port?.close();
  }

  private present({ complete, exact, pictures }: ReturnType<LoopField<I>['update']>): number {
    const draws = this.show(pictures);
    if (complete && !this.complete) {
      this.complete = true;
      this.resolveInteractive();
    }
    if (!exact) this.schedule();
    return draws;
  }

  private count(duration: number): boolean {
    const finished = this.field.work(performance.now() + duration);
    this.lastWork = performance.now();
    return finished;
  }

  private readonly step = (): void => {
    this.frame = 0;
    this.posted = false;
    if (this.disposed) return;
    const hurry = this.field.hurries();
    const finished = this.count(hurry ? MOTION_MS : REST_MS);
    if (hurry && !finished) return this.schedule();
    const result = this.field.update();
    if (result.changed) this.present(result);
    else if (!result.exact) this.schedule();
  };

  private schedule(): void {
    if (this.disposed || this.posted || this.frame !== 0) return;
    if (this.field.hurries()) {
      this.frame = requestAnimationFrame(this.step);
      return;
    }
    // Unlike timers, messages are not delayed in nested calls.
    if (this.port === null) {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = this.step;
      this.port = port2;
    }
    this.posted = true;
    this.port.postMessage(null);
  }
}
