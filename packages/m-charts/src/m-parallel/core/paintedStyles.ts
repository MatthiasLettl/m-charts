import { createColumn, paintAll, replaceColumns, type KernelColumn } from '../../plot-engine/core/paintedColumns.js';
import { createRowPainter, type RowPainter, type RowPainting } from '../../plot-engine/core/rowKernels.js';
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
  const picked = new Map<ArrayBufferView, KernelColumn>();
  /** The values of these rows only, so that the same painting works for them. */
  const pick = (values: KernelColumn): KernelColumn => {
    let result = picked.get(values);
    if (result === undefined) {
      picked.set(values, result = createColumn(values, rows.length));
      for (let index = 0; index < rows.length; index++) result[index] = (values as Float64Array)[rows[index]!]!;
    }
    return result;
  };
  const pickMask = (mask: Uint32Array) => {
    const result = new Uint32Array(Math.ceil(rows.length / 32));
    for (let index = 0; index < rows.length; index++) result[index >>> 5]! |= (mask[rows[index]! >>> 5]! >>> (rows[index]! & 31) & 1) << (index & 31);
    return result;
  };
  return paintAll(replaceColumns(painting, pick, pickMask), rows.length);
}

/** A stored value can be this part of a ramp off, which changes a color by one step at most. */
const RAMP_PART = 2 ** -8;

/**
 * The colors of all values that a graphics card can store with these bits, from the first one on. Values that are not
 * stored exactly have one more for no value. Null if the steps could mix up values with different colors.
 */
export function createPalette(
  painting: RowPainting, column: KernelColumn, { bits, exact, first, step }: { bits: number; exact: boolean; first: number; step: number },
): Uint32Array | null {
  if (column instanceof BigInt64Array) return null;
  const isWhole = !(column instanceof Float32Array || column instanceof Float64Array);
  const { fade } = painting;
  const paints = [...painting.paints, ...fade?.paints ?? [], ...fade?.known?.paints ?? []];
  if (!(isWhole && step <= 1) && !paints.every((paint) => paint.rows.op === 'all' &&
    (paint.op === 'constant' || paint.op === 'ramp' && step <= Math.abs(paint.ramp.span) * RAMP_PART))) return null;
  const values = createColumn(column, 2 ** bits);
  for (let index = 0; index < values.length; index++) values[index] = isWhole ? Math.round(first + index * step) : first + index * step;
  if (!exact) values[values.length - 1] = NaN;
  return paintAll(replaceColumns(painting, () => values, (mask) => mask), values.length);
}
