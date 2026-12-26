import { createRowRunner, MIN_KERNEL_ROWS, type RowKernel } from '../../plot-engine/core/rowKernels.js';

const CHUNK = 65_536;

export type NumericColumn = Float32Array | Float64Array | Int8Array | Int16Array | Int32Array | Uint8Array | Uint8ClampedArray | Uint16Array | Uint32Array;

export function isNumericColumn(values: unknown): values is NumericColumn {
  return ArrayBuffer.isView(values) && !(values instanceof DataView) &&
    !(values instanceof BigInt64Array) && !(values instanceof BigUint64Array);
}

/** Smallest and largest value and the number of NaN values, or null if there are infinite ones. */
export function readColumnRange(values: NumericColumn): { max: number; min: number; missing: number } | null {
  const found = findRows({ arg: { op: 'all' }, op: 'measure', values }, values.length)?.ranges[0];
  if (found !== undefined) {
    const { finiteCount, max, min } = found;
    const isInfinite = finiteCount < values.length &&
      findRows({ max: Infinity, min: -Infinity, op: 'range', values }, values.length)!.markedCount > finiteCount;
    return isInfinite ? null : { max, min, missing: values.length - finiteCount };
  }
  const range = { max: -Infinity, min: Infinity, missing: 0 };
  // Engines optimize many short calls much better than one long loop.
  for (let from = 0; from < values.length; from += CHUNK) extendRange(values, from, Math.min(values.length, from + CHUNK), range);
  return range.min === -Infinity || range.max === Infinity ? null : range;
}

/** Whether all codes stand for their category in `labels`. */
export function hasKnownCodes(values: NumericColumn, isKnown: (code: number) => boolean, codeCount: number): boolean {
  const members = new Uint32Array(Math.ceil(codeCount / 32));
  for (let code = 0; code < codeCount; code++) if (isKnown(code)) members[code >>> 5]! |= 1 << (code & 31);
  if (findRows({ members, op: 'members', values }, values.length)?.markedCount === values.length) return true;
  const known = new Uint8Array(codeCount);
  for (let row = 0; row < values.length; row++) {
    const code = values[row]!;
    if (known[code] === 1) continue;
    if (!isKnown(code)) return false;
    known[code] = 1;
  }
  return true;
}

function findRows(kernel: RowKernel, count: number) {
  return count < MIN_KERNEL_ROWS ? null : createRowRunner(kernel)?.run(0, count);
}

function extendRange(values: NumericColumn, from: number, to: number, range: { max: number; min: number; missing: number }): void {
  let { max, min } = range;
  let nextMax = max;
  let nextMin = min;
  let missing = 0;
  // Two values at a time do not wait for each other.
  const even = from + ((to - from) & ~1);
  for (let row = from; row < even; row += 2) {
    const value = values[row]!;
    const next = values[row + 1]!;
    if (value < min) min = value;
    if (value > max) max = value;
    if (next < nextMin) nextMin = next;
    if (next > nextMax) nextMax = next;
    if (value !== value) missing++;
    if (next !== next) missing++;
  }
  if (even < to) {
    const value = values[even]!;
    if (value < min) min = value;
    if (value > max) max = value;
    if (value !== value) missing++;
  }
  range.max = Math.max(max, nextMax);
  range.min = Math.min(min, nextMin);
  range.missing += missing;
}
