import { createRowPainter, type CellPaint, type KernelNumbers, type NumberKernel, type PaintSteps, type RowKernel, type RowPaint, type RowPainting } from './rowKernels.js';

export type KernelColumn = BigInt64Array | KernelNumbers;

/** The column that colors depend on, undefined if all rows have the same one, or null for more columns and for colors of the rows themselves. */
export function getOnlyColumn(painting: RowPainting): KernelColumn | null | undefined {
  if ([painting, painting.fade, painting.fade?.known].some((steps) => steps !== undefined && typeof steps.base !== 'number')) return null;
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

export function createColumn(values: KernelColumn, length: number): Float64Array {
  return new (values.constructor as new (length: number) => Float64Array)(length);
}

export function paintAll(painting: RowPainting, rowCount: number): Uint32Array {
  const colors = new Uint32Array(rowCount);
  createRowPainter(painting)!.paint(0, rowCount, colors);
  return colors;
}

/** The same painting for other rows. */
export function replaceColumns(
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
      case 'latest':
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
