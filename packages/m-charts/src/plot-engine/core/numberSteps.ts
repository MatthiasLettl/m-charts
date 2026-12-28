import { typeOf } from './rowKernelProgram.js';

/** Steps from one floating-point number to the next one, to find where a calculation changes its result. */

/** The first number that `isBefore` is false for, close to a guess. Its error comes from numbers up to `scale`. */
export function findStart(guess: number, scale: number, isBefore: (value: number) => boolean): number {
  const from = Number.isFinite(guess) ? guess : 0;
  const precision = Math.max(Math.abs(from), scale, Number.MIN_VALUE / 2 ** -50) * 2 ** -50;
  let low = from;
  let high = from;
  for (let step = precision; !isBefore(low); step *= 2) {
    if (low === -Number.MAX_VALUE) return low;
    low = Math.max(-Number.MAX_VALUE, low - step);
  }
  for (let step = precision; isBefore(high); step *= 2) {
    if (high === Number.MAX_VALUE) return Infinity;
    high = Math.min(Number.MAX_VALUE, high + step);
  }
  for (;;) {
    const middle = low / 2 + high / 2;
    if (middle <= low || middle >= high) return high;
    if (isBefore(middle)) low = middle;
    else high = middle;
  }
}

const float = new Float64Array(1);
const bits = new BigInt64Array(float.buffer);

/** The number after this one. */
export function getNext(value: number): number {
  if (value === Infinity) return value;
  // Adding zero turns -0 into 0.
  float[0] = value + 0;
  bits[0]! += value >= 0 ? 1n : -1n;
  return float[0];
}

const float32 = new Float32Array(1);
const bits32 = new Int32Array(float32.buffer);

/** The smallest number from `value` on that the column can hold, as far as it matters for a comparison. */
export function roundUp(values: ArrayLike<number>, value: number): number {
  if (values instanceof Float32Array) return roundUpToFloat(value);
  // Adding zero turns -0 into 0.
  return typeOf(values) >= 0 && !(values instanceof Float64Array) ? Math.ceil(value) + 0 : value;
}

/** The smallest 32-bit float from `value` on. */
export function roundUpToFloat(value: number): number {
  float32[0] = value + 0;
  if (float32[0] < value) bits32[0]! += value >= 0 ? 1 : -1;
  return float32[0];
}
