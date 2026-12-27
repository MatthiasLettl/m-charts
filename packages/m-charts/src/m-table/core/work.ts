import { ROWS_PER_STEP } from '../../plot-engine/core/rowWork.js';

export { ROWS_PER_STEP, runInSlices, runNow, type RowWork } from '../../plot-engine/core/rowWork.js';

/** Enough rows for all cores. */
const MAX_KERNEL_STEP = 2 ** 21;
const QUICK_STEP_MS = 1;

/** Steps of a kernel. They grow as long as they are quick, so that a slow browser or processor keeps its frames. */
export class KernelSteps {
  rows = ROWS_PER_STEP * 4;

  run<T>(step: () => T): T {
    const startedAt = performance.now();
    const result = step();
    if (performance.now() - startedAt < QUICK_STEP_MS) this.rows = Math.min(MAX_KERNEL_STEP, this.rows * 2);
    return result;
  }
}
