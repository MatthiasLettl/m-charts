import { createRowPainter, type KernelNumbers, type KernelRamp, type NumberKernel, type RowPainter } from '../../plot-engine/core/rowKernels.js';

/** A color part changes by less than an eighth of a step when positions are this precise. */
const PRECISION = 2 ** -11;

const MAX_FLOAT = 3.4028234663852886e38;
/** The bits of a 32-bit float. */
const NOT_A_NUMBER = 0x7fc0_0000;

/** A column or a calculated number as 32-bit floats, for shaders that turn its values into styles. Another ramp needs no other floats. */
export class RampValues {
  /** Values are relative to it. */
  private readonly offset: number;
  private painter?: RowPainter | null;

  constructor(readonly values: KernelNumbers | NumberKernel, { start }: KernelRamp) {
    this.offset = this.isDirect ? 0 : start;
  }

  /** Whether a shader can read the column as it is. */
  get isDirect(): boolean {
    return !('op' in this.values || this.values instanceof Float64Array || this.values instanceof Int32Array || this.values instanceof Uint32Array);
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
    this.painter ??= this.createPainter();
    if (this.painter !== null) this.painter.paint(start, start + count, new Uint32Array(target.buffer, target.byteOffset, count), 0);
    // Without kernels, there are no calculated numbers either.
    else for (let index = 0; index < count; index += 1) target[index] = (values as KernelNumbers)[start + index]! - offset;
  }

  private createPainter(): RowPainter | null {
    const { offset, values } = this;
    // Large numbers stay finite, as only those have a place on a ramp.
    const ramp = { isClamped: false, span: 1, start: offset, to: { max: MAX_FLOAT, min: -MAX_FLOAT, numbers: [0, 1] } } as const;
    const rows = { op: 'all' } as const;
    return createRowPainter({ base: NOT_A_NUMBER, paints: ['op' in values ? { number: values, op: 'formula', ramp, rows } : { op: 'ramp', ramp, rows, values }] });
  }

  /** The start of a ramp in two parts, as one float would move it, the factor from values to positions, and whether they end at 0 and 1. */
  getPlace({ isClamped, span, start }: KernelRamp): [start: number, startRest: number, scale: number, isClamped: number] {
    const first = Math.fround(start - this.offset);
    return [first, start - this.offset - first, 1 / span, Number(isClamped)];
  }
}
