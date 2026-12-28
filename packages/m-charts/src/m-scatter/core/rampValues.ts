import { createRowPainter, type KernelNumbers, type KernelRamp, type NumberKernel, type RowPainter } from '../../plot-engine/core/rowKernels.js';

/** A color part changes by less than an eighth of a step when positions are this precise. */
const PRECISION = 2 ** -11;

const MAX_FLOAT = 3.4028234663852886e38;
/** The bits of a 32-bit float. */
const NOT_A_NUMBER = 0x7fc0_0000;

const BLOCK_ROWS = 2 ** 22;

/** Writes words for `count` rows from `start` on. */
export type WriteRows = (words: Uint32Array, start: number, count: number) => void;

/**
 * Works words out for more rows at once than an upload takes, as kernels use all
 * cores only then. The calls have to go through the rows in their order. `write`
 * gets starts that are multiples of 32.
 */
export function writeInBlocks(rowCount: number, write: WriteRows): WriteRows {
  let base = -1;
  let block = new Uint32Array(0);
  let written = -1;
  return (words, start, count) => {
    if (base < 0) {
      base = start - start % 32;
      block = new Uint32Array(Math.min(rowCount - base, BLOCK_ROWS));
    }
    for (let row = start; row < start + count;) {
      const first = row - (row - base) % BLOCK_ROWS;
      const end = Math.min(start + count, first + BLOCK_ROWS);
      if (first !== written) write(block, first, Math.min(BLOCK_ROWS, rowCount - first));
      written = first;
      words.set(block.subarray(row - first, end - first), row - start);
      row = end;
    }
  };
}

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
    return reach <= MAX_FLOAT && reach * 2 ** -24 <= Math.abs(span) * PRECISION;
  }

  /** Writes the bits of the floats. */
  write(words: Uint32Array, start: number, count: number): void {
    const { offset, values } = this;
    const target = new Float32Array(words.buffer, words.byteOffset, count);
    if (this.isDirect) {
      target.set((values as Float32Array).subarray(start, start + count));
      return;
    }
    this.painter ??= this.createPainter();
    if (this.painter !== null) this.painter.paint(start, start + count, words, 0);
    // Without kernels, there are no calculated numbers either.
    else for (let index = 0; index < count; index += 1) {
      const value = (values as KernelNumbers)[start + index]!;
      target[index] = Number.isFinite(value) ? Math.max(-MAX_FLOAT, Math.min(MAX_FLOAT, value - offset)) : NaN;
    }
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
