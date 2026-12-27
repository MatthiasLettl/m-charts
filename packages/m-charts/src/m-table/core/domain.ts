import { summarizeRows, type NumberKernel } from '../../plot-engine/core/rowKernels.js';
import { getNumberKernel, type TableColumnSource } from './columns.js';
import type { TableColumnLook } from './renderer.js';
import { KernelSteps, ROWS_PER_STEP, type RowWork } from './work.js';

/** The smallest and the largest finite value of a column. */
export type Domain = NonNullable<TableColumnLook['domain']>;
export const NO_DOMAIN: Domain = { max: -Infinity, min: Infinity };

export function findDomain(values: readonly number[], { max, min }: Domain): Domain {
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    max = Math.max(max, value);
    min = Math.min(min, value);
  }
  return { max, min };
}

/** Adds the rows from `from` on to the domain of those before them. */
export function* readDomain(source: TableColumnSource, from: number, to: number, known: Domain): RowWork<Domain> {
  const kernel = to - from > ROWS_PER_STEP ? getNumberKernel(source) : null;
  const steps = new KernelSteps();
  let domain = known;
  for (let start = from, end = from; start < to; start = end) {
    // The kernel starts at a multiple of 32, and knows the rows before it already.
    end = Math.min(to, start + (kernel === null ? ROWS_PER_STEP : steps.rows));
    domain = (kernel && steps.run(() => measureDomain(kernel, start - start % 32, end, domain))) ?? scanDomain(source.readNumber!, start, end, domain);
    yield;
  }
  return domain;
}

/** The same as `scanDomain` on all cores. Null when this browser or the numbers need the slower way. */
function measureDomain(kernel: NumberKernel, from: number, to: number, { max, min }: Domain): Domain | null {
  const numbers = summarizeRows(kernel, from, to);
  if (numbers === null) return null;
  for (let at = 0; at < numbers.length; at += 4) {
    // An empty group has none of both.
    if (!(numbers[at]! > 0)) continue;
    max = Math.max(max, numbers[at + 1]!);
    min = Math.min(min, numbers[at + 3]!);
  }
  // Infinite values do not count, but the largest and smallest numbers hide behind them here.
  return Number.isFinite(max - min) || max < min ? { max, min } : null;
}

function scanDomain(read: (row: number) => number, from: number, to: number, { max, min }: Domain): Domain {
  for (let row = from; row < to; row += 1) {
    const value = read(row);
    if (value > max && value < Infinity) max = value;
    if (value < min && value > -Infinity) min = value;
  }
  return { max, min };
}
