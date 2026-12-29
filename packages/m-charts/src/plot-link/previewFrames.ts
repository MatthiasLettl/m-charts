/** Time per frame for plots that follow a gesture, so that the page keeps up with the pointer. */
const FRAME_MS = 8;
/** Shorter work fits in every frame. */
const SHORT_MS = 1;
/** A plot that needs longer than this several times in a row does not follow any more. */
const SLOW_MS = 50;
const MAX_SLOW_STEPS = 3;

interface Cost {
  /** Work while the plot takes new rows. */
  apply: number;
  /** Work of the plot in the frame after that. */
  draw: number;
  slowSteps: number;
}

/**
 * Shares the time of the frames of a gesture between the plots that follow it.
 * Most plots draw in the frame after they got new rows, so that frame has less
 * time for others. Both durations are measured.
 */
export class PreviewFrames {
  private readonly costs = new WeakMap<object, Cost>();
  /** Plots that draw in the next frame. */
  private drawing: object[] = [];
  /** When the drawing began, and in which frame. */
  private drawStart: { readonly at: number; readonly timestamp: number } | null = null;
  private draws = 0;
  private hasRun = false;
  private start = 0;

  /** The rows give a first guess of how long a plot draws. */
  constructor(private readonly getRowCount: () => number) {}

  /** The plots have drawn by now, as they asked for this frame before the link did. */
  begin(timestamp: number): void {
    const now = performance.now();
    const { drawing, drawStart } = this;
    this.start = drawStart?.timestamp === timestamp ? drawStart.at : now;
    if (drawStart?.timestamp === timestamp && drawing.length > 0) {
      const costs = drawing.map((target) => this.getCost(target));
      const expected = costs.reduce((sum, { draw }) => sum + draw, 0);
      const measured = now - drawStart.at;
      for (const cost of costs) cost.draw = (cost.draw + (expected > 0 ? cost.draw * measured / expected : measured / costs.length)) / 2;
    }
    this.drawStart = null;
    this.drawing = [];
    this.draws = 0;
    this.hasRun = false;
  }

  /** Whether this frame has time for more. A frame without other work always has. */
  hasTime(target: object): boolean {
    const spent = performance.now() - this.start;
    if (!this.hasRun && spent < SHORT_MS) return true;
    const { apply, draw } = this.getCost(target);
    return (apply < SHORT_MS || spent + apply < FRAME_MS) && (this.draws === 0 || this.draws + draw < FRAME_MS);
  }

  /** Whether the page would stand still again and again if this plot followed. */
  isTooSlow(target: object): boolean {
    return this.getCost(target).slowSteps >= MAX_SLOW_STEPS;
  }

  /** Gives a slow plot another chance. */
  retry(target: object): void {
    const cost = this.getCost(target);
    cost.slowSteps = Math.min(cost.slowSteps, MAX_SLOW_STEPS - 1);
  }

  /** Runs work for a plot, which `draws` in the next frame. */
  run(target: object, work: () => void, draws = true): void {
    const cost = this.getCost(target);
    if (draws && this.drawing.length === 0) {
      requestNextFrame((timestamp) => { this.drawStart = { at: performance.now(), timestamp }; });
    }
    const startedAt = performance.now();
    this.hasRun = true;
    if (draws) {
      this.drawing.push(target);
      this.draws += cost.draw;
    }
    try { work(); } finally {
      const duration = performance.now() - startedAt;
      cost.apply = (cost.apply + duration) / 2;
      cost.slowSteps = duration > SLOW_MS ? cost.slowSteps + 1 : 0;
    }
  }

  private getCost(target: object): Cost {
    let cost = this.costs.get(target);
    if (cost === undefined) this.costs.set(target, cost = { apply: SHORT_MS, draw: this.getRowCount() / 1_000_000, slowSteps: 0 });
    return cost;
  }
}

function requestNextFrame(callback: (timestamp: number) => void): void {
  if (globalThis.requestAnimationFrame) globalThis.requestAnimationFrame(callback);
}
