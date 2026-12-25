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
  /** Fewer than `count` when the chart draws a sample. */
  readonly drawnPoints: number | null;
  readonly fps: number;
  readonly renderer: 'webgl2' | 'webgpu';
  readonly selectMs: number;
  /** Only one picture in twenty took longer. */
  readonly slowestMs: number;
  /** From the finished rows to the first picture. */
  readonly startMs: number;
}

/** Why the test stopped where it did. */
export type EndReason = 'aborted' | 'failed' | 'hidden' | 'incomplete' | 'memory' | 'slow' | 'top';
export type Cause = 'points' | 'pixels' | 'renderer' | 'unknown';

export interface TestReport {
  /** Null when there is no limit to explain. */
  readonly cause: Cause | null;
  readonly end: EndReason;
  /** The level that did not work, or null. */
  readonly failedAt: number | null;
  /** Milliseconds between two pictures of the screen. */
  readonly screenMs: number;
  readonly steps: readonly StepResult[];
  /** How much longer the first level took once more at the end, 1.2 for 20 percent. Null when it did not run again. */
  readonly slowdown: number | null;
  readonly variants: readonly StepResult[];
}

/** 30 pictures per second. Below that movement looks torn. */
export const SLOW_MS = 1000 / 30;
export const INCOMPLETE_MS = 1000;
/** A variant has to be clearly faster to count as the cause. */
const HELPS = 0.75;
export const SLOWER = 1.15;

export type StopReason = 'aborted' | 'hidden';

export interface DeviceTestSetup {
  readonly counts: readonly number[];
  readonly hasOtherRenderer: boolean;
  readonly isMemoryError: (error: unknown) => boolean;
  readonly measure: (step: Step, signal: AbortSignal) => Promise<StepResult>;
  readonly onStep: (step: Step, phase: 'cause' | 'levels' | 'repeat', results: readonly StepResult[]) => void;
  readonly screenMs: number;
  /** Aborted with a `StopReason`. */
  readonly signal: AbortSignal;
}

const judge = ({ completeMs, slowestMs }: StepResult): 'incomplete' | 'slow' | null => (
  completeMs > INCOMPLETE_MS ? 'incomplete' : slowestMs > SLOW_MS ? 'slow' : null
);

/** What helped most, if it helped enough. */
export function findCause(base: StepResult, variants: readonly StepResult[]): Cause {
  const measureOf = judge(base) === 'incomplete' ? (step: StepResult) => step.completeMs : (step: StepResult) => step.slowestMs;
  let [cause, best]: [Cause, number] = ['unknown', HELPS];
  for (const variant of variants) {
    const share = measureOf(variant) / measureOf(base);
    if (share < best) [cause, best] = [variant.isOtherRenderer ? 'renderer' : variant.isSmall ? 'pixels' : 'points', share];
  }
  return cause;
}

/**
 * Raises the number of points until two runs in a row are too slow, looks for the reason, and runs the first level
 * again. It knows nothing about browsers: `measure` does the work.
 */
export async function runDeviceTest({ counts, hasOtherRenderer, isMemoryError, measure, onStep, screenMs, signal }: DeviceTestSetup): Promise<TestReport> {
  const steps: StepResult[] = [];
  const variants: StepResult[] = [];
  let failedAt: number | null = null;
  let slowdown: number | null = null;
  let cause: Cause | null = null;
  const finish = (end: EndReason): TestReport => ({ cause, end, failedAt, screenMs, slowdown, steps, variants });
  const stopped = () => finish(signal.reason === 'hidden' ? 'hidden' : 'aborted');
  /** Null when the step did not work. */
  const attempt = async (step: Step, phase: 'cause' | 'levels' | 'repeat') => {
    onStep(step, phase, steps);
    try {
      return { error: null, result: await measure(step, signal) };
    } catch (error) {
      return { error, result: null };
    }
  };

  let end: EndReason = 'top';
  let limit: StepResult | null = null;
  for (const count of counts) {
    let run = await attempt({ count }, 'levels');
    // One bad run can be another program. Two are not.
    if (!signal.aborted && run.result !== null && judge(run.result) !== null) run = await attempt({ count }, 'levels');
    if (signal.aborted) return stopped();
    if (run.result === null) {
      failedAt = count;
      end = isMemoryError(run.error) ? 'memory' : 'failed';
      break;
    }
    steps.push(run.result);
    const problem = judge(run.result);
    if (problem !== null) {
      [failedAt, end, limit] = [count, problem, run.result];
      break;
    }
  }

  if (limit !== null) {
    const { count } = limit;
    const plans: readonly Step[] = [{ count, isSmall: true }, { count: Math.round(count / 4) }, ...(hasOtherRenderer ? [{ count, isOtherRenderer: true }] : [])];
    for (const plan of plans) {
      const { result } = await attempt(plan, 'cause');
      if (signal.aborted) return stopped();
      if (result !== null) variants.push(result);
    }
    cause = findCause(limit, variants);
  }

  const first = steps[0];
  if (first !== undefined && steps.length > 1) {
    const { result } = await attempt({ count: first.count }, 'repeat');
    if (signal.aborted) return stopped();
    // A screen shows nothing faster than its own rate, so smaller changes would be chance.
    if (result !== null) slowdown = Math.max(result.slowestMs, screenMs) / Math.max(first.slowestMs, screenMs);
  }
  return finish(end);
}
