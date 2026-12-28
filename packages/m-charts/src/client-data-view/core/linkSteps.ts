import type { RowMask } from './rowMask.js';
import { writeRows, type NumberKernel } from '../../plot-engine/core/rowKernels.js';
import { createArrayLike, hasThreads, MIN_THREAD_ROWS } from '../../plot-engine/core/rowKernelThreads.js';
import type { RowWork } from '../../plot-engine/core/rowWork.js';
import type { LinkSteps } from './linkAdapter.js';

/** What a kernel writes for a row without a step. Has the bits of -1. */
export const NO_STEP = 0xffff;
/** Some milliseconds for all cores, and one or two for a loop. */
const THREAD_ROWS = 1 << 23;
const LOOP_ROWS = 1 << 19;

/**
 * The step of each row of a column, some rows at a time. All cores work out `number` where the page allows it.
 * One core is faster with the loop of `write`, which gets the rows from `from` to `to`. Only the rows of `shown` have a step.
 */
export function* createLinkSteps<T extends LinkSteps>(
  Type: { readonly BYTES_PER_ELEMENT: number; new (buffer: ArrayBuffer): T }, values: ArrayLike<unknown>, number: NumberKernel | null,
  write: (steps: T, from: number, to: number) => void, shown: RowMask | null = null,
): RowWork<T> {
  const rowCount = values.length;
  const steps = createArrayLike(Type, rowCount, values);
  const codes = number !== null && steps instanceof Int16Array && rowCount >= MIN_THREAD_ROWS && hasThreads([values])
    ? new Uint16Array(steps.buffer) : null;
  const count = codes === null ? LOOP_ROWS : THREAD_ROWS;
  const shownNumber = number && shown && { number, op: 'pick' as const, otherwise: { op: 'number' as const, value: NO_STEP }, rows: { mask: shown, op: 'mask' as const } };
  for (let from = 0; from < rowCount; from += count) {
    const to = Math.min(rowCount, from + count);
    if (codes === null || writeRows({ codes: Uint16Array, number: (shownNumber ?? number)!, rows: { op: 'all' } }, to, codes, from) === null) {
      write(steps, from, to);
      if (shown !== null) clearHidden(steps, shown, from, to);
    }
    yield;
  }
  return steps;
}

function clearHidden(steps: LinkSteps, shown: RowMask, from: number, to: number): void {
  for (let word = from / 32; word * 32 < to; word += 1) {
    for (let hidden = ~shown[word]!; hidden !== 0; hidden &= hidden - 1) steps[word * 32 + 31 - Math.clz32(hidden & -hidden)] = -1;
  }
}
