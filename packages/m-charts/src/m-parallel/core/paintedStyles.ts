import { createRowPainter, type RowKernel, type RowPaint, type RowPainter, type RowPainting } from '../../plot-engine/core/rowKernels.js';
import type { ParallelStyleBuffers } from './buffers.js';

interface PaintedRows {
  readonly painter: RowPainter;
  readonly painting: RowPainting;
}

const paintedRows = new WeakMap<ParallelStyleBuffers, PaintedRows>();

/** How the colors come from the values, for styles without an array for all rows. */
export function getPaintedRows(styles: ParallelStyleBuffers | undefined): PaintedRows | undefined {
  return styles && paintedRows.get(styles);
}

/**
 * Styles whose array of colors is only written when something reads it, which
 * takes four bytes per row. Undefined when this browser cannot paint a part of the rows.
 */
export function createPaintedStyles(painting: RowPainting, rowCount: number): ParallelStyleBuffers | undefined {
  const painter = createRowPainter(painting);
  if (painter === null) return undefined;
  let color: Uint8Array | undefined;
  const styles: ParallelStyleBuffers = {
    get color() {
      if (color === undefined) {
        color = new Uint8Array(rowCount * 4);
        painter.paint(0, rowCount, new Uint32Array(color.buffer));
      }
      return color;
    },
    colorFormat: 'rgba8', opacity: new Float32Array(0), styledRecordCount: rowCount,
  };
  paintedRows.set(styles, { painter, painting });
  return styles;
}

/** The colors of single rows from all over the data. */
export function paintListedRows(painting: RowPainting, rows: Uint32Array): Uint32Array {
  const columns = new Map<ArrayBufferView, unknown>();
  /** The values of these rows only, so that the same painting works for them. */
  const pick = <T extends BigInt64Array | Float64Array>(values: T): T => {
    let picked = columns.get(values) as T | undefined;
    if (picked === undefined) {
      picked = new (values.constructor as new (length: number) => T)(rows.length);
      for (let index = 0; index < rows.length; index++) picked[index] = values[rows[index]!]!;
      columns.set(values, picked);
    }
    return picked;
  };
  const pickNumbers = <T extends ArrayBufferView>(values: T) => pick(values as unknown as Float64Array) as unknown as T;
  const pickRows = (kernel: RowKernel): RowKernel => {
    switch (kernel.op) {
      case 'all':
      case 'none': return kernel;
      case 'range': return { max: kernel.max, min: kernel.min, op: 'range', values: pickNumbers(kernel.values) };
      case 'epochs': return { ...kernel, values: pick(kernel.values) };
      case 'codes': return { ...kernel, values: pickNumbers(kernel.values) };
      case 'members': return { ...kernel, values: pickNumbers(kernel.values) };
      case 'polygon': return { ...kernel, arg: pickRows(kernel.arg), x: pickNumbers(kernel.x), y: pickNumbers(kernel.y) };
      case 'and':
      case 'or': return { ...kernel, args: kernel.args.map(pickRows) };
      case 'mask': {
        const mask = new Uint32Array(Math.ceil(rows.length / 32));
        rows.forEach((row, index) => { mask[index >>> 5]! |= (kernel.mask[row >>> 5]! >>> (row & 31) & 1) << (index & 31); });
        return { mask, op: 'mask' };
      }
      default: return { ...kernel, arg: pickRows(kernel.arg) };
    }
  };
  const pickPaint = (paint: RowPaint): RowPaint => {
    const marked = pickRows(paint.rows);
    if (paint.op === 'constant') return { ...paint, rows: marked };
    return paint.op === 'codes' ? { ...paint, rows: marked, values: pickNumbers(paint.values) } : { ...paint, rows: marked, values: pickNumbers(paint.values) };
  };
  const { base, paints } = painting;
  const colors = new Uint32Array(rows.length);
  createRowPainter({ ...painting, base: typeof base === 'number' ? base : pickNumbers(base), paints: paints.map(pickPaint) })!.paint(0, rows.length, colors);
  return colors;
}
