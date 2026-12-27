/** Rows of a frame that are in work at once. */
const PHASE_ROWS = { max: 2 ** 24, min: 2 ** 18 } as const;
/** Even the largest marks come in parts of so many. */
const MIN_MARKS = 2_048;

/** Marks count in the units of `markPlan.ts`, and rows are those that shaders go through. */
type WorkKind = 'bubble' | 'mark' | 'row';
export type Work = Readonly<Partial<Record<WorkKind, number>>>;

const WORK_KINDS = ['bubble', 'mark', 'row'] as const;
export const NO_WORK: Work = {};
/** How long the GPU takes for one of them before any frame taught it. */
const FIRST_MS: Readonly<Record<WorkKind, number>> = { bubble: 2e-5, mark: 4e-6, row: 4e-6 };
const MS_LIMITS = {
  bubble: { max: 1.5e-4, min: 1e-6 }, mark: { max: 1e-4, min: 2e-7 }, row: { max: 1e-4, min: 1e-7 },
} as const satisfies Record<WorkKind, { readonly max: number; readonly min: number }>;
/** Other costs hide the one of less work. */
const MIN_LEARNED_WORK: Record<WorkKind, number> = { bubble: 32_768, mark: 1_000_000, row: 1_000_000 };
/** A part that ends this soon after the one before ended while the page was busy, and the other one got its time. */
const JOINED_MS = 1;

export const addWork = (first: Work, second: Work): Work =>
  ({ bubble: (first.bubble ?? 0) + (second.bubble ?? 0), mark: (first.mark ?? 0) + (second.mark ?? 0), row: (first.row ?? 0) + (second.row ?? 0) });
const sumWork = (work: Work, getValue: (kind: WorkKind) => number): number =>
  WORK_KINDS.reduce((sum, kind) => sum + (work[kind] ?? 0) * getValue(kind), 0);
const isEnough = (work: Work): boolean => sumWork(work, (kind) => 1 / MIN_LEARNED_WORK[kind]) >= 1;

/**
 * How fast the GPU gets through the work for a plot, learned from the parts of its frames.
 * Rows of one plot can take many times as long as those of another one, as fewer of them are hidden.
 */
export class WorkSpeed {
  private readonly ms: Record<WorkKind, number>;
  /** What the values come from: the last parts, and the values before them. */
  private lesson: { readonly before: Readonly<Record<WorkKind, number>>; readonly durationMs: number; readonly isJoined: boolean; readonly work: Work };

  constructor(start?: WorkSpeed) {
    this.ms = { ...(start?.ms ?? FIRST_MS) };
    this.lesson = { before: { ...this.ms }, durationMs: 0, isJoined: false, work: NO_WORK };
  }

  getMs(work: Work): number {
    return sumWork(work, (kind) => this.ms[kind]);
  }

  /** Rows for the GPU at once, so that they take about this long. */
  getMaxRows(ms: number): number {
    return Math.round(Math.min(PHASE_ROWS.max, Math.max(PHASE_ROWS.min, ms / this.ms.row)));
  }

  /** The same for marks that nothing hides. */
  getMaxMarks(ms: number, units: number): number {
    return Math.round(Math.min(PHASE_ROWS.max, Math.max(MIN_MARKS, ms / (this.ms.row + units * this.ms.mark))));
  }

  getMaxBubbles(ms: number): number {
    return Math.max(MIN_LEARNED_WORK.bubble, Math.floor(ms / this.ms.bubble));
  }

  /** `durationMs` counts from the end of the part before. */
  learn(durationMs: number, work: Work): void {
    const { lesson } = this;
    const isJoined = durationMs < JOINED_MS && !lesson.isJoined;
    const { before } = this.lesson = isJoined || !isEnough(lesson.work)
      ? { before: lesson.before, durationMs: lesson.durationMs + durationMs, isJoined, work: addWork(lesson.work, work) }
      : { before: { ...this.ms }, durationMs, isJoined, work };
    if (!isEnough(this.lesson.work)) return;
    const expectedMs = sumWork(this.lesson.work, (kind) => before[kind]);
    for (const kind of WORK_KINDS) {
      const share = (this.lesson.work[kind] ?? 0) * before[kind] / expectedMs;
      const { max, min } = MS_LIMITS[kind];
      this.ms[kind] = Math.min(max, Math.max(min, before[kind] * (1 + share * (this.lesson.durationMs / expectedMs - 1) / 2)));
    }
  }
}

/** Learns from all plots, for those that have no frame yet. */
export const usualSpeed = new WorkSpeed();
