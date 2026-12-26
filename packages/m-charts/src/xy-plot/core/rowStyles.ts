import { createRowPainter, createRowRunner, MIN_KERNEL_ROWS, type RowPainter, type RowPainting } from '../../plot-engine/core/rowKernels.js';
import { getStyleColumnKey, getStylePainting, type StyledColumns, type XyStyleColumn } from './styleColumns.js';

/** Smaller tables get an array, which is quicker to read. */
const MAX_WRITTEN_ROWS = 100_000;
const WINDOW_ROWS = 1024;

const bits = new Uint32Array(1);
const float = new Float32Array(bits.buffer);

/** One 32-bit value per row. A client view only describes it, and then only the rows that a chart draws are worked out. */
export class RowStyles {
  private first = Infinity;
  private readonly window: Uint32Array;

  constructor(
    private readonly painter: RowPainter | null, private readonly values: ArrayLike<number> | null, private readonly length: number,
    private readonly painting?: RowPainting,
  ) {
    this.window = new Uint32Array(painter === null ? 0 : WINDOW_ROWS);
  }

  /** A color as in 0xRRGGBBAA. Quick for rows that are close to the last one. */
  getColor(row: number): number {
    return this.values === null ? this.window[this.move(row)]! : this.values[row]!;
  }

  getNumber(row: number): number {
    if (this.values !== null) return this.values[row]!;
    bits[0] = this.window[this.move(row)]!;
    return float[0]!;
  }

  readColors(rows: Uint32Array, out: Uint32Array): void {
    if (this.painter !== null) this.painter.paintRows(rows, out);
    else for (let index = 0; index < rows.length; index += 1) out[index] = this.values![rows[index]!]!;
  }

  readNumbers(rows: Uint32Array, out: Float32Array): void {
    if (this.painter !== null) this.painter.paintRows(rows, new Uint32Array(out.buffer, out.byteOffset, out.length));
    else for (let index = 0; index < rows.length; index += 1) out[index] = this.values![rows[index]!]!;
  }

  /** No number from the row `start` on is larger, though all of them can be smaller. */
  getLargestNumber(start = 0): number {
    const { painting } = this;
    if (painting !== undefined) {
      const { base, paints } = painting;
      let max = typeof base === 'number' ? toNumber(base) : findLargest(new Float32Array(base.buffer, base.byteOffset, base.length), start);
      for (const paint of paints) {
        if (paint.op === 'constant') max = Math.max(max, toNumber(paint.value) || 0);
        else if (paint.op === 'codes') for (const value of paint.palette) max = Math.max(max, toNumber(value) || 0);
        else if (paint.op === 'ramp' && paint.ramp.isClamped && 'numbers' in paint.ramp.to) max = Math.max(max, ...paint.ramp.to.numbers);
        else return this.measure(start);
      }
      return max;
    }
    return findLargest(this.values!, start);
  }

  private measure(start: number): number {
    let max = 0;
    const numbers = new Float32Array(WINDOW_ROWS);
    for (let row = start - start % WINDOW_ROWS; row < this.length; row += WINDOW_ROWS) {
      const end = Math.min(this.length, row + WINDOW_ROWS);
      this.painter!.paint(row, end, new Uint32Array(numbers.buffer), 0);
      for (let index = 0; index < end - row; index += 1) if (numbers[index]! > max) max = numbers[index]!;
    }
    return max;
  }

  private move(row: number): number {
    if (row < this.first || row >= this.first + WINDOW_ROWS) {
      this.first = row - row % WINDOW_ROWS;
      this.painter!.paint(this.first, Math.min(this.length, this.first + WINDOW_ROWS), this.window, 0);
    }
    return row - this.first;
  }
}

function toNumber(value: number): number {
  bits[0] = value;
  return float[0]!;
}

function findLargest(values: ArrayLike<number>, start: number): number {
  if (values instanceof Float32Array && values.length - start >= MIN_KERNEL_ROWS) {
    const rows = values.subarray(start);
    const range = createRowRunner({ arg: { op: 'all' }, op: 'measure', values: rows })?.run(0, rows.length).ranges[0];
    if (range !== undefined) return Math.max(0, range.max);
  }
  let max = 0;
  for (let row = start; row < values.length; row += 1) if (values[row]! > max) max = values[row]!;
  return max;
}

/** Undefined without this column. Colors have to be packed. */
export function createRowStyles(columns: StyledColumns & { readonly x: ArrayLike<number> }, key: XyStyleColumn): RowStyles | undefined {
  if (getStyleColumnKey(columns, key) === undefined) return undefined;
  const { length } = columns.x;
  const painting = length > MAX_WRITTEN_ROWS ? getStylePainting(columns, key) : undefined;
  const painter = painting && createRowPainter(painting);
  return painter ? new RowStyles(painter, null, length, painting) : new RowStyles(null, columns[key] as ArrayLike<number>, length);
}
