import type { KernelNumbers, KernelRamp } from '../../plot-engine/core/rowKernels.js';

/** A color part changes by less than an eighth of a step when positions are this precise. */
const PRECISION = 2 ** -11;

/** A column as 32-bit floats, for shaders that turn its values into styles. Another ramp needs no other floats. */
export class RampValues {
  /** Values are relative to it. */
  private readonly offset: number;

  constructor(readonly values: KernelNumbers, { start }: KernelRamp) {
    this.offset = this.isDirect ? 0 : start;
  }

  /** Whether a shader can read the column as it is. */
  get isDirect(): boolean {
    return !(this.values instanceof Float64Array || this.values instanceof Int32Array || this.values instanceof Uint32Array);
  }

  /** Whether the floats are precise enough for a ramp. */
  isPreciseFor({ span, start }: KernelRamp): boolean {
    if (this.isDirect) return true;
    const first = start - this.offset;
    const reach = Math.max(Math.abs(first), Number.isFinite(span) ? Math.abs(first + span) : 0);
    return reach * 2 ** -24 <= Math.abs(span) * PRECISION;
  }

  write(target: Float32Array, start: number, count: number): void {
    const { offset, values } = this;
    if (this.isDirect) {
      target.set((values as Float32Array).subarray(start, start + count));
      return;
    }
    for (let index = 0; index < count; index += 1) target[index] = values[start + index]! - offset;
  }

  /** The start of a ramp in two parts, as one float would move it, the factor from values to positions, and whether they end at 0 and 1. */
  getPlace({ isClamped, span, start }: KernelRamp): [start: number, startRest: number, scale: number, isClamped: number] {
    const first = Math.fround(start - this.offset);
    return [first, start - this.offset - first, 1 / span, Number(isClamped)];
  }
}
