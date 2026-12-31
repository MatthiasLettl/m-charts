/** One level of the test, or a variant of it in the search for the cause. */
export interface Step {
  readonly count: number;
  /** Draws the same scene on a quarter of the pixels. */
  readonly isSmall?: boolean;
  /** The other one than the test uses. */
  readonly isOtherRenderer?: boolean;
}

export interface StepResult extends Step {
  /** From the last change until the picture shows all it can. */
  readonly completeMs: number;
  readonly fps: number;
  /** Only one time in twenty the next picture with new points came later. In between the chart moves the last one. */
  readonly newPointsMs: number;
  readonly newPointsPerSecond: number;
  readonly selectMs: number;
  /** Only one picture in twenty took longer. */
  readonly slowestMs: number;
  /** From the finished rows to the first picture. */
  readonly startMs: number;
}

/**
 * Why the test stopped where it did. `mixed` when both runs had problems, but not the same one, and `closed` when the browser
 * closed the page.
 */
export type EndReason = LevelProblem | Problem | StopReason | 'closed' | 'mixed' | 'top';
/** Pictures came too slowly, new points followed too late, or the complete picture took too long. */
type LevelProblem = 'incomplete' | 'late' | 'slow';
/** What an error of a level means. */
export type Problem = 'failed' | 'lost' | 'memory';
export type Cause = 'points' | 'pixels' | 'renderer' | 'unknown';

/** What comes after the last level, when that one worked. */
export interface Outlook {
  /** The next level, when the graphics card has no room for it. It did not run. */
  readonly blockedAt: number | null;
  /** The levels that the test can go on with. */
  readonly next: readonly number[];
}

export interface TestReport extends Outlook {
  /** Null when there is no limit to explain. */
  readonly cause: Cause | null;
  readonly end: EndReason;
  /** The level that did not work, or null. */
  readonly failedAt: number | null;
  /** One picture in twenty may take longer than this many milliseconds. */
  readonly limitMs: number;
  /** What ended the test after its last level, while it looked for the cause or ran the first level again. */
  readonly later: Problem | 'closed' | null;
  /** Milliseconds between two pictures of the screen. */
  readonly screenMs: number;
  readonly steps: readonly StepResult[];
  /** How much longer the first level took once more at the end, 1.2 for 20 percent. Null when it did not run again. */
  readonly slowdown: number | null;
  readonly variants: readonly StepResult[];
}

/** 30 pictures per second, with a little room for clocks that are not exact. Below that movement looks torn. */
export const SLOW_MS = 35;
export const INCOMPLETE_MS = 1000;
/** Until then a moved picture passes for a new one. Later its points are blurred and its edges empty. */
export const LATE_MS = 250;
/** A variant has to be clearly faster to count as the cause. */
const HELPS = 0.75;
export const SLOWER = 1.15;

/** `resized` when the number of pixels changed on the way, as after turning a phone. */
export type StopReason = 'aborted' | 'hidden' | 'resized';

export interface DeviceTestSetup {
  /** Levels that ran before, when this test goes on where that one ended. */
  readonly before?: readonly StepResult[];
  readonly counts: readonly number[];
  /** Whether the other renderer can draw so many points. */
  readonly hasOtherRenderer: (count: number) => boolean;
  readonly explain: (error: unknown) => Problem;
  /** Asked once, after a last level that worked. `getIfClosed` is the report in case that the browser closes the page while asked for `count` points. */
  readonly lookAhead?: (getIfClosed: (count: number) => TestReport) => Promise<Outlook>;
  readonly measure: (step: Step, signal: AbortSignal) => Promise<StepResult>;
  /** `ifClosed` is the report in case that the browser closes the page during this step. */
  readonly onStep: (step: Step, phase: 'cause' | 'levels' | 'repeat', results: readonly StepResult[], ifClosed: TestReport) => void;
  readonly screenMs: number;
  /** Aborted with a `StopReason`. */
  readonly signal: AbortSignal;
}

/** Some browsers only show 30 pictures per second to save power. That is no limit of the chart. */
const getLimit = (screenMs: number) => Math.max(SLOW_MS, screenMs * 1.5);
const PROBLEMS: readonly LevelProblem[] = ['incomplete', 'slow', 'late'];
const read = ({ completeMs, newPointsMs, slowestMs }: StepResult): Readonly<Record<LevelProblem, number>> => ({ incomplete: completeMs, late: newPointsMs, slow: slowestMs });
/** Whether every one of the runs had a problem, and which one they share. */
function judge(runs: readonly StepResult[], limitMs: number): LevelProblem | 'mixed' | null {
  const limits = { incomplete: INCOMPLETE_MS, late: LATE_MS, slow: limitMs };
  const has = (run: StepResult, problem: LevelProblem) => read(run)[problem] > limits[problem];
  if (!runs.every((run) => PROBLEMS.some((problem) => has(run, problem)))) return null;
  return PROBLEMS.find((problem) => runs.every((run) => has(run, problem))) ?? 'mixed';
}

/** What helped most against the problem, if it helped enough. */
export function findCause(problem: LevelProblem, base: StepResult, variants: readonly StepResult[]): Cause {
  let [cause, best]: [Cause, number] = ['unknown', HELPS];
  for (const variant of variants) {
    const share = read(variant)[problem] / read(base)[problem];
    if (share < best) [cause, best] = [variant.isOtherRenderer ? 'renderer' : variant.isSmall ? 'pixels' : 'points', share];
  }
  return cause;
}

/**
 * Raises the number of points until two runs in a row are too slow, looks for the reason, and runs the first level
 * again. It knows nothing about browsers: `measure` does the work.
 */
export async function runDeviceTest({ before = [], counts, explain, hasOtherRenderer, lookAhead, measure, onStep, screenMs, signal }: DeviceTestSetup): Promise<TestReport> {
  const limitMs = getLimit(screenMs);
  const steps: StepResult[] = [...before];
  const variants: StepResult[] = [];
  let failedAt: number | null = null;
  let slowdown: number | null = null;
  let cause: Cause | null = null;
  let later: Problem | null = null;
  let end: EndReason = 'top';
  let outlook: Outlook = { blockedAt: null, next: [] };
  const finish = (reason: EndReason): TestReport => ({ ...outlook, cause, end: reason, failedAt, later, limitMs, screenMs, slowdown, steps, variants });
  const stopped = () => finish(signal.reason === 'hidden' || signal.reason === 'resized' ? signal.reason : 'aborted');
  const attempt = async (step: Step, phase: 'cause' | 'levels' | 'repeat'): Promise<StepResult | Problem> => {
    onStep(step, phase, steps, phase === 'levels' ? { ...finish('closed'), failedAt: step.count } : { ...finish(end), later: 'closed' });
    try {
      return await measure(step, signal);
    } catch (error) {
      return explain(error);
    }
  };

  let limit: StepResult | null = null;
  for (const count of counts) {
    if (signal.aborted) return stopped();
    const first = await attempt({ count }, 'levels');
    let run = first;
    // One bad run can be another program. Two are not.
    if (!signal.aborted && typeof first !== 'string' && judge([first], limitMs) !== null) run = await attempt({ count }, 'levels');
    if (signal.aborted) return stopped();
    if (typeof run === 'string') {
      // Nothing more after that. The next chart could take the whole page with it.
      failedAt = count;
      return finish(run);
    }
    steps.push(run);
    const problem = judge([first as StepResult, run], limitMs);
    if (problem !== null) {
      [failedAt, end, limit] = [count, problem, run];
      break;
    }
  }

  // Two runs with different problems leave nothing to compare with.
  if (limit !== null && (end === 'slow' || end === 'incomplete' || end === 'late')) {
    const { count } = limit;
    const plans: readonly Step[] = [{ count, isSmall: true }, { count: Math.round(count / 4) }, ...(hasOtherRenderer(count) ? [{ count, isOtherRenderer: true }] : [])];
    for (const plan of plans) {
      const run = await attempt(plan, 'cause');
      if (signal.aborted) return stopped();
      if (run === 'memory' || run === 'lost') {
        later = run;
        return finish(end);
      }
      if (typeof run !== 'string') variants.push(run);
    }
    cause = findCause(end, limit, variants);
  }

  const first = steps[0];
  if (first !== undefined && steps.length > 1) {
    const run = await attempt({ count: first.count }, 'repeat');
    if (signal.aborted) return stopped();
    // A screen shows nothing faster than its own rate, so smaller changes would be chance.
    if (typeof run === 'string') later = run;
    else slowdown = Math.max(run.slowestMs, screenMs) / Math.max(first.slowestMs, screenMs);
  }
  if (end === 'top' && later === null && lookAhead !== undefined) {
    const found = await lookAhead((count) => ({ ...finish('closed'), failedAt: count }));
    if (signal.aborted) return stopped();
    outlook = found;
  }
  return finish(end);
}
