import type { LinePicture } from './lineField.js';

/** Time for counting before a picture at rest, so that small data is exact at once. */
const FIRST_MS = 12;
/** Longest wait for a picture that fits the view, before an older or partial one is shown. */
const PATIENT_MS = 40;
/** Counting per task at rest and per frame while an axis moves. */
const REST_MS = 8;
const MOTION_MS = 4;
/** Time without changes after which memory for drawing is freed. */
const IDLE_MS = 1_000;

interface LoopField<I> {
  hurries(): boolean;
  rest(): void;
  waiting(): Promise<void> | null;
  update(): { changed: boolean; complete: boolean; exact: boolean; pictures: LinePicture<I>[] };
  work(deadline: number): boolean;
}

/** Shows a line field at once and keeps counting between frames until its pictures are exact. */
export class LineFieldLoop<I> {
  /** Resolves with the first complete picture. */
  readonly interactive: Promise<void>;
  /** Whether every pair of axes has had a picture. */
  complete = false;
  private dirty = false;
  private disposed = false;
  private frame = 0;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private lastWork = -Infinity;
  private port: MessagePort | null = null;
  private posted = false;
  private resolveInteractive!: () => void;
  private readonly settling: (() => void)[] = [];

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

  /** Draws again soon, for rows or colors that have changed. */
  refresh(): void {
    this.dirty = true;
    this.schedule();
  }

  /** Resolves when nothing is left to count, or with the next picture while an axis moves. */
  settle(): Promise<void> {
    this.schedule();
    return new Promise((resolve) => {
      if (this.disposed) resolve();
      else this.settling.push(resolve);
    });
  }

  /** Lets others go on without a picture, because nothing is visible. */
  skip(): void {
    this.resolveInteractive();
    for (const resolve of this.settling.splice(0)) resolve();
  }

  dispose(): void {
    this.disposed = true;
    this.skip();
    if (this.frame !== 0) cancelAnimationFrame(this.frame);
    clearTimeout(this.idle);
    this.port?.close();
  }

  private present({ complete, exact, pictures }: ReturnType<LoopField<I>['update']>): number {
    const draws = this.show(pictures);
    this.dirty = false;
    if (complete && !this.complete) {
      this.complete = true;
      this.resolveInteractive();
    }
    this.goOn(complete, exact);
    return draws;
  }

  private goOn(complete: boolean, exact: boolean): void {
    if (exact || (complete && this.field.hurries())) for (const resolve of this.settling.splice(0)) resolve();
    clearTimeout(this.idle);
    if (!exact) this.schedule();
    else if (!this.disposed) this.idle = setTimeout(() => this.field.rest(), IDLE_MS);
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
    if (result.changed || this.dirty) this.present(result);
    else this.goOn(result.complete, result.exact);
  };

  private schedule(): void {
    if (this.disposed || this.posted || this.frame !== 0) return;
    if (this.field.hurries()) {
      this.frame = requestAnimationFrame(this.step);
      return;
    }
    this.posted = true;
    const waiting = this.field.waiting();
    if (waiting !== null) {
      void waiting.then(this.step, this.step);
      return;
    }
    // Unlike timers, messages are not delayed in nested calls.
    if (this.port === null) {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = this.step;
      this.port = port2;
    }
    this.port.postMessage(null);
  }
}
