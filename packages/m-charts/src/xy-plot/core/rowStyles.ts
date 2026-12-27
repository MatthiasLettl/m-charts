import { createRowPainter, createRowRunner, MIN_KERNEL_ROWS, type RowPaint, type RowPainter, type RowPainting } from '../../plot-engine/core/rowKernels.js';
import { getStyleColumnKey, getStylePainting, type StyledColumns, type XyStyleColumn } from './styleColumns.js';

/** Smaller tables get an array, which is quicker to read. */
const MAX_WRITTEN_ROWS = 100_000;
const WINDOW_ROWS = 1024;
/** Enough at once for all cores. */
const MEASURED_ROWS = 2 ** 20;

/** Ranges of all rows. A painting stays the same when only a filter changes. */
const ranges = new WeakMap<RowPainting, { readonly length: number; readonly range: readonly [min: number, max: number] }>();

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
    return this.getPositiveRange(start)[1];
  }

  /** Every number above zero from the row `start` on is within this range, which can be larger than needed. Its end is zero without any. */
  getPositiveRange(start = 0): readonly [min: number, max: number] {
    const { painting } = this;
    if (painting === undefined) return findRange(this.values!, start);
    const known = ranges.get(painting);
    if (known?.length === this.length) return known.range;
    const range = this.findPaintedRange(painting, start);
    if (start === 0) ranges.set(painting, { length: this.length, range });
    return range;
  }

  private findPaintedRange({ base, paints }: RowPainting, start: number): readonly [min: number, max: number] {
    let [min, max] = typeof base === 'number'
      ? findRange([toNumber(base)], 0) : findRange(new Float32Array(base.buffer, base.byteOffset, base.length), start);
    const add = (value: number) => {
      if (!(value > 0)) return;
      min = Math.min(min, value);
      max = Math.max(max, value);
    };
    for (const paint of paints) {
      if (paint.op === 'constant') add(toNumber(paint.value));
      else if (paint.op === 'codes') for (const bits of paint.palette) add(toNumber(bits));
      else if (paint.op === 'ramp' || (paint.op === 'formula' && paint.ramp.isClamped)) for (const value of findRampEnds(paint, start)) add(value);
      else return this.measure(start);
    }
    return [min, max];
  }

  private measure(start: number): readonly [min: number, max: number] {
    let min = Infinity;
    let max = 0;
    const numbers = new Float32Array(Math.min(this.length, MEASURED_ROWS));
    for (let row = start - start % WINDOW_ROWS; row < this.length; row += MEASURED_ROWS) {
      const end = Math.min(this.length, row + MEASURED_ROWS);
      this.painter!.paint(row, end, new Uint32Array(numbers.buffer), 0);
      const own = findRange(numbers.subarray(0, end - row), 0);
      min = Math.min(min, own[0]);
      max = Math.max(max, own[1]);
    }
    return [min, max];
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

/** The range of the values above zero. */
function findRange(values: ArrayLike<number>, start: number): readonly [min: number, max: number] {
  if (values instanceof Float32Array && values.length - start >= MIN_KERNEL_ROWS) {
    const rows = values.subarray(start);
    const range = createRowRunner({
      arg: { max: Number.MAX_VALUE, min: Number.MIN_VALUE, op: 'range', values: rows }, op: 'measure', values: rows,
    })?.run(0, rows.length).ranges[0];
    if (range !== undefined) return [range.min, Math.max(0, range.max)];
  }
  let min = Infinity;
  let max = 0;
  for (let row = start; row < values.length; row += 1) {
    const value = values[row]!;
    if (!(value > 0)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return [min, max];
}

/** Numbers that all others of a ramp are between, from a row on. */
function findRampEnds({ ramp: { isClamped, span, start, to }, ...paint }: Extract<RowPaint, { op: 'formula' | 'ramp' }>, firstRow: number): readonly number[] {
  if (!('numbers' in to)) return [];
  const { max, min, numbers: [first, last] } = to;
  // The smallest number above zero can be anywhere on a ramp that starts there.
  const lowest = (ends: readonly number[]) => ends.some((end) => !(end > 0)) ? [Number.MIN_VALUE, ...ends] : ends;
  if (isClamped || paint.op === 'formula') return lowest([first, last]);
  const rows = paint.values.subarray(firstRow);
  const range = createRowRunner({ arg: { op: 'all' }, op: 'measure', values: rows })?.run(0, rows.length).ranges[0];
  if (range === undefined || range.min > range.max) return [];
  // A bit more on both sides, as the kernel rounds each step.
  const ends = [range.min, range.max].map((value) => first + (value - start) / span * (last - first));
  const room = Math.abs(ends[1]! - ends[0]!) * 1e-6;
  return lowest([Math.min(...ends) - room, Math.max(...ends) + room].map((value) => Math.min(max, Math.max(min, value))));
}

/** Undefined without this column. Colors have to be packed. */
export function createRowStyles(columns: StyledColumns & { readonly x: ArrayLike<number> }, key: XyStyleColumn): RowStyles | undefined {
  if (getStyleColumnKey(columns, key) === undefined) return undefined;
  const { length } = columns.x;
  const painting = length > MAX_WRITTEN_ROWS ? getStylePainting(columns, key) : undefined;
  const painter = painting && createRowPainter(painting);
  return painter ? new RowStyles(painter, null, length, painting) : new RowStyles(null, columns[key] as ArrayLike<number>, length);
}
