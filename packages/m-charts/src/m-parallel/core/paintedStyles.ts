import { markAppended } from '../../plot-engine/core/appendedRows.js';
import { extendColumn } from '../../plot-engine/core/growingColumn.js';
import { createColumn, paintAll, replaceColumns, type KernelColumn } from '../../plot-engine/core/paintedColumns.js';
import { createRowPainter, type RowPainter, type RowPainting } from '../../plot-engine/core/rowKernels.js';
import { createSharedArray } from '../../plot-engine/core/rowKernelThreads.js';
import type { ParallelStyleBuffers } from './buffers.js';

interface PaintedRows {
  /** The array of all colors, if something has read it. */
  color?: Uint32Array;
  readonly painter: RowPainter;
  readonly painting: RowPainting;
  /** The browser frees the colors of all rows once nothing counts any more. */
  store?: WeakRef<ColorStore>;
}

const paintedRows = new WeakMap<ParallelStyleBuffers, PaintedRows>();

/** How the colors come from the values, for styles without an array for all rows. */
export function getPaintedRows(styles: ParallelStyleBuffers | undefined): PaintedRows | undefined {
  return styles && paintedRows.get(styles);
}

/**
 * Styles whose array of colors is only written when something reads it, which
 * takes four bytes per row. Undefined when this browser cannot paint a part of the rows.
 * `known` has the colors of the first rows.
 */
export function createPaintedStyles(painting: RowPainting, rowCount: number, known?: ParallelStyleBuffers): ParallelStyleBuffers | undefined {
  const painter = createRowPainter(painting);
  if (painter === null) return undefined;
  const earlier = getPaintedRows(known);
  const rows: PaintedRows = { color: earlier?.color, painter, painting };
  let bytes: Uint8Array | undefined;
  const styles: ParallelStyleBuffers = {
    get color() {
      if (bytes === undefined) {
        const from = rows.color === undefined ? 0 : rows.color.length & ~31;
        const color = rows.color = rows.color === undefined ? new Uint32Array(rowCount) : extendColumn(rows.color, rowCount, from);
        painter.paint(from, rowCount, color);
        bytes = new Uint8Array(color.buffer, color.byteOffset, color.byteLength);
      }
      return bytes;
    },
    colorFormat: 'rgba8', opacity: new Float32Array(0), styledRecordCount: rowCount,
  };
  paintedRows.set(styles, rows);
  if (earlier !== undefined) markAppended(styles, known!);
  return styles;
}

/** More rows would take too much memory for their colors. */
const MAX_STORED_ROWS = 2 ** 25;
const PAINT_STEP = 2 ** 20;

/**
 * The colors of all rows, four bytes for each of them. That pays off when several pairs of axes count the same rows, as every
 * pair would calculate them again.
 */
export class ColorStore {
  readonly colors: Uint32Array;
  /** The rows with a color so far. */
  private painted = 0;

  constructor(private readonly painter: RowPainter, readonly painting: RowPainting, rowCount: number) {
    this.colors = createSharedArray(Uint32Array, rowCount);
  }

  get isComplete(): boolean {
    return this.painted === this.colors.length;
  }

  /** Somebody else has written all colors. */
  complete(): void {
    this.painted = this.colors.length;
  }

  /** Paints until `deadline`, at least one step. Returns whether all rows have their color. */
  run(deadline: number): boolean {
    const { colors, painter } = this;
    while (this.painted < colors.length) {
      const from = this.painted;
      this.painted = Math.min(colors.length, from + PAINT_STEP);
      painter.paint(from, this.painted, colors);
      if (performance.now() >= deadline) break;
    }
    return this.isComplete;
  }
}

/** Colors for `rowCount` rows that somebody may have painted already. Undefined for other styles and for too many rows. */
export function openColorStore(styles: ParallelStyleBuffers | undefined, rowCount: number): ColorStore | undefined {
  const painted = getPaintedRows(styles);
  if (painted === undefined || rowCount > MAX_STORED_ROWS) return undefined;
  let store = painted.store?.deref();
  if (store === undefined) painted.store = new WeakRef(store = new ColorStore(painted.painter, painted.painting, rowCount));
  return store;
}

export function getStoredColors(styles: ParallelStyleBuffers | undefined): Uint32Array | undefined {
  const store = getPaintedRows(styles)?.store?.deref();
  return store?.isComplete ? store.colors : undefined;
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
