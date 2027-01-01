import { yieldToPage } from '../../plot-engine/core/rowWork.js';
import type { LinePicture } from './lineField.js';

/** Time for counting before a picture at rest, so that small data is exact at once. */
const FIRST_MS = 12;
/** Longest wait for a picture that fits the view, before an older or partial one is shown. */
const PATIENT_MS = 20;
/** Counting per task at rest and per frame while an axis moves. */
const REST_MS = 8;
const MOTION_MS = 4;
/** Time without changes after which memory for drawing is freed. */
const IDLE_MS = 1_000;

interface LoopField<I> {
  hurries(): boolean;
  rest(): void;
  waiting(): Promise<void> | null;
  update(): { changed: boolean; complete: boolean; current: boolean; exact: boolean; pictures: LinePicture<I>[] };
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
  private posted = false;
  private resolveInteractive!: () => void;
  private settling: { readonly isFirst: boolean; readonly resolve: () => void }[] = [];
  /** Grows with every step that is planned, so that only the last one runs. */
  private turn = 0;
  /** Whether the next step waits for work that is under way. */
  private waits = false;

  /** `canShow` decides about the first pictures, in case there is another one that they would replace. `isComplete` is for all pairs of axes with their latest rows. */
  constructor(
    private readonly field: LoopField<I>, private readonly show: (pictures: LinePicture<I>[]) => number,
    private readonly canShow: (isComplete: boolean) => boolean = () => true,
  ) {
    this.interactive = new Promise((resolve) => { this.resolveInteractive = resolve; });
  }

  /** Draws the current view. Returns the number of draw calls, or null before the first complete picture. */
  draw(): number | null {
    return this.guard(() => this.drawNow());
  }

  /** Nobody waits for a picture that an error prevents. */
  private guard<T>(draw: () => T): T {
    try {
      return draw();
    } catch (error) {
      this.skip();
      throw error;
    }
  }

  private drawNow(): number | null {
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
    this.schedule(true);
  }

  /** Resolves when nothing is left to count, or with the next picture while an axis moves. With `isFirst`, any picture of the latest rows is enough. */
  settle(isFirst = false): Promise<void> {
    this.schedule();
    return new Promise((resolve) => {
      if (this.disposed) resolve();
      else this.settling.push({ isFirst, resolve });
    });
  }

  /** Lets others go on without a picture, because nothing is visible. */
  skip(): void {
    this.resolveInteractive();
    this.resolveSettling(() => true);
  }

  dispose(): void {
    this.disposed = true;
    this.skip();
    if (this.frame !== 0) cancelAnimationFrame(this.frame);
    clearTimeout(this.idle);
  }

  private present(result: ReturnType<LoopField<I>['update']>): number {
    const { complete, current, pictures } = result;
    const isShown = this.complete || this.canShow(complete && current);
    const draws = isShown ? this.show(pictures) : 0;
    this.dirty = !isShown;
    if (complete && isShown && !this.complete) {
      this.complete = true;
      this.resolveInteractive();
    }
    this.goOn(result);
    return draws;
  }

  private goOn({ complete, current, exact }: ReturnType<LoopField<I>['update']>): void {
    const isSettled = exact || (complete && this.field.hurries());
    this.resolveSettling(({ isFirst }) => isSettled || isFirst && current);
    clearTimeout(this.idle);
    if (!exact) this.schedule();
    else if (!this.disposed) this.idle = setTimeout(() => this.field.rest(), IDLE_MS);
  }

  private resolveSettling(isDone: (entry: { readonly isFirst: boolean }) => boolean): void {
    const done = this.settling.filter(isDone);
    this.settling = this.settling.filter((entry) => !done.includes(entry));
    for (const { resolve } of done) resolve();
  }

  private count(duration: number): boolean {
    const finished = this.field.work(performance.now() + duration);
    this.lastWork = performance.now();
    return finished;
  }

  private readonly step = (): void => { this.guard(() => { this.goStep(); }); };

  private goStep(): void {
    this.frame = 0;
    this.posted = false;
    if (this.disposed) return;
    const hurry = this.field.hurries();
    const finished = this.count(hurry ? MOTION_MS : REST_MS);
    if (hurry && !finished) return this.schedule();
    const result = this.field.update();
    if (result.changed || this.dirty) this.present(result);
    else this.goOn(result);
  }

  private schedule(isNew = false): void {
    // Something new does not wait for work on what was there before.
    if (this.disposed || this.frame !== 0 || this.posted && !(isNew && this.waits)) return;
    const turn = ++this.turn;
    this.posted = false;
    if (this.field.hurries()) {
      this.frame = requestAnimationFrame(this.step);
      return;
    }
    this.posted = true;
    const waiting = isNew ? null : this.field.waiting();
    this.waits = waiting !== null;
    const step = () => { if (turn === this.turn) this.step(); };
    void (waiting ?? yieldToPage()).then(step, step);
  }
}
