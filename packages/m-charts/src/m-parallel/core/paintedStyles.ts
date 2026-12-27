import {
  createRowPainter, type CellPaint, type KernelNumbers, type NumberKernel, type PaintSteps, type RowKernel, type RowPaint, type RowPainter, type RowPainting,
} from '../../plot-engine/core/rowKernels.js';
import { createSharedArray } from '../../plot-engine/core/rowKernelThreads.js';
import type { ParallelStyleBuffers } from './buffers.js';

interface PaintedRows {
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

/** The column that colors depend on, undefined if all rows have the same one, or null for more columns. */
export function getOnlyColumn(painting: RowPainting): KernelColumn | null | undefined {
  const columns = new Set<KernelColumn>();
  let hasMask = false;
  replaceColumns(painting, (values) => {
    columns.add(values);
    return values;
  }, (mask) => {
    hasMask = true;
    return mask;
  });
  return hasMask || columns.size > 1 ? null : columns.values().next().value;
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

type KernelColumn = BigInt64Array | KernelNumbers;

function createColumn(values: KernelColumn, length: number): Float64Array {
  return new (values.constructor as new (length: number) => Float64Array)(length);
}

function paintAll(painting: RowPainting, rowCount: number): Uint32Array {
  const colors = new Uint32Array(rowCount);
  createRowPainter(painting)!.paint(0, rowCount, colors);
  return colors;
}

/** The same painting for other rows. */
function replaceColumns(
  { fade, ...painting }: RowPainting, replace: (values: KernelColumn) => KernelColumn, replaceMask: (mask: Uint32Array) => Uint32Array,
): RowPainting {
  const swap = <T extends KernelColumn>(values: T) => replace(values) as T;
  const swapRows = (kernel: RowKernel): RowKernel => {
    switch (kernel.op) {
      case 'all':
      case 'none': return kernel;
      case 'range': return { max: kernel.max, min: kernel.min, op: 'range', values: swap(kernel.values) };
      case 'epochs': return { ...kernel, values: swap(kernel.values) };
      case 'codes': return { ...kernel, values: swap(kernel.values) };
      case 'members': return { ...kernel, values: swap(kernel.values) };
      case 'measure': return { ...kernel, arg: swapRows(kernel.arg), values: swap(kernel.values) };
      case 'polygon': return { ...kernel, arg: swapRows(kernel.arg), x: swap(kernel.x), y: swap(kernel.y) };
      case 'and':
      case 'or': return { ...kernel, args: kernel.args.map(swapRows) };
      case 'between': return { ...kernel, number: swapNumber(kernel.number) };
      case 'eq':
      case 'lt':
      case 'lte':
      case 'ne': return { ...kernel, numbers: [swapNumber(kernel.numbers[0]), swapNumber(kernel.numbers[1])] };
      case 'mask': return { mask: replaceMask(kernel.mask), op: 'mask' };
      case 'places': return { ...kernel, arg: swapRows(kernel.arg), places: replaceColumns(kernel.places, replace, replaceMask) };
      case 'not':
      case 'count': return { ...kernel, arg: swapRows(kernel.arg) };
    }
  };
  const swapNumber = (kernel: NumberKernel): NumberKernel => {
    if (kernel.op === 'number') return kernel;
    if (kernel.op === 'column') return { op: 'column', values: swap(kernel.values) };
    if (kernel.op === 'pick') return { ...kernel, number: swapNumber(kernel.number), otherwise: swapNumber(kernel.otherwise), rows: swapRows(kernel.rows) };
    if (kernel.op === 'elapsed') {
      const [from, to] = kernel.times.map((time) => 'epochs' in time ? { epochs: swap(time.epochs) } : { ...time, number: swapNumber(time.number) });
      return { op: 'elapsed', times: [from!, to!] };
    }
    return 'number' in kernel ? { ...kernel, number: swapNumber(kernel.number) } : { ...kernel, numbers: [swapNumber(kernel.numbers[0]), swapNumber(kernel.numbers[1])] };
  };
  const swapPaint = (paint: CellPaint | RowPaint): CellPaint | RowPaint => {
    const rows = swapRows(paint.rows);
    if (paint.op === 'constant') return { ...paint, rows };
    if (paint.op === 'cells') return { ...paint, cells: { ...paint.cells, values: swap(paint.cells.values) }, rows };
    if (paint.op === 'formula') return { ...paint, number: swapNumber(paint.number), rows };
    return paint.op === 'codes' ? { ...paint, rows, values: swap(paint.values) } : { ...paint, rows, values: swap(paint.values) };
  };
  const swapSteps = <T extends PaintSteps>(steps: T): T => ({
    ...steps, base: typeof steps.base === 'number' ? steps.base : swap(steps.base), paints: steps.paints.map(swapPaint),
  });
  return { ...swapSteps(painting), ...(fade && { fade: { ...swapSteps(fade), ...(fade.known && { known: swapSteps(fade.known) }) } }) };
}
