import { createRowPainter, type KernelNumbers, type KernelRamp, type RowKernel, type RowPainting } from '../../plot-engine/core/rowKernels.js';

type Codes = Uint8Array | Uint16Array;

/** A style that follows from one value of a row, so that a shader can look it up. Results are 32 bits, see `RowPaint`. */
export type RowStyle =
  | { readonly op: 'constant'; readonly value: number }
  | { readonly op: 'codes'; readonly palette: Uint32Array; readonly values: Codes }
  /** Rows without a finite value have the bits of `base`. */
  | { readonly op: 'ramp'; readonly base: number; readonly ramp: KernelRamp; readonly values: KernelNumbers };

/** The smallest 32-bit float that every graphics card tells from zero. */
const MIN_FLOAT = 2 ** -126;

/** Whether 32-bit floats can tell where a ramp starts and ends, as a shader needs it. */
export function fitsInFloats({ span, start }: KernelRamp): boolean {
  const scale = Math.fround(Math.abs(1 / span));
  return Number.isFinite(Math.fround(start)) && (!Number.isFinite(span) || (Number.isFinite(scale) && scale >= MIN_FLOAT));
}

/** Null when a row needs more than one value, or a style of its own, and for a ramp that a shader cannot tell. */
export function getRowStyle({ base, paints }: Pick<RowPainting, 'base' | 'paints'>): RowStyle | null {
  const codes = findCodes(paints);
  if (codes !== undefined) {
    const { count, values } = codes;
    const palette = new Uint32Array(count);
    const tables = paints.map((paint) => paint.op === 'ramp' && paint.values === values ? tabulate(paint, count) : null);
    for (let code = 0; code < palette.length; code += 1) {
      let style = typeof base === 'number' ? base : undefined;
      for (const [index, paint] of paints.entries()) {
        const isMarked = marksCode(paint.rows, values, code);
        if (isMarked === false) continue;
        const table = paint.op === 'codes' && paint.values === values ? paint.palette : tables[index];
        if (isMarked === undefined || (paint.op !== 'constant' && !table)) return null;
        style = paint.op === 'constant' ? paint.value : table![code] ?? 0;
      }
      if (style === undefined) return null;
      palette[code] = style;
    }
    return palette.every((style) => style === palette[0]) && palette.length > 0
      ? { op: 'constant', value: palette[0]! } : { op: 'codes', palette, values };
  }
  let style: RowStyle | null = typeof base === 'number' ? { op: 'constant', value: base >>> 0 } : null;
  for (const paint of paints) {
    const isMarked = marksCode(paint.rows, null, 0);
    if (isMarked === false) continue;
    if (isMarked === undefined) return null;
    if (paint.op === 'constant') style = { op: 'constant', value: paint.value >>> 0 };
    else if (paint.op === 'ramp' && style?.op === 'constant') style = { base: style.value, op: 'ramp', ramp: paint.ramp, values: paint.values };
    else return null;
  }
  return style?.op === 'ramp' && !fitsInFloats(style.ramp) ? null : style;
}

/** Numbers with so few different values are codes as well. */
const asCodes = (values: ArrayLike<number>): ReturnType<typeof findCodes> =>
  values instanceof Uint8Array || values instanceof Uint16Array ? { count: 2 ** (8 * values.BYTES_PER_ELEMENT), values } : undefined;

/** The results of a ramp for all codes. */
function tabulate(paint: Extract<RowPainting['paints'][number], { op: 'ramp' }>, count: number): Uint32Array {
  const results = new Uint32Array(count);
  const values = Uint16Array.from(results, (_, code) => code);
  // Only rules that this can paint have a painting.
  createRowPainter({ base: 0, paints: [{ ...paint, rows: { op: 'all' }, values }] })!.paint(0, count, results);
  return results;
}

/** The first codes that something depends on, and how many there are. */
function findCodes(paints: RowPainting['paints']): { count: number; values: Codes } | undefined {
  const inKernel = (kernel: RowKernel): ReturnType<typeof findCodes> => {
    if (kernel.op === 'codes') return { count: kernel.marks.length, values: kernel.values };
    if (kernel.op === 'range') return asCodes(kernel.values);
    if (kernel.op === 'not') return inKernel(kernel.arg);
    if (kernel.op !== 'and' && kernel.op !== 'or') return undefined;
    for (const arg of kernel.args) {
      const found = inKernel(arg);
      if (found) return found;
    }
    return undefined;
  };
  for (const paint of paints) {
    // Without limits, only the rows tell the largest number.
    const found = paint.op === 'codes' ? { count: paint.palette.length, values: paint.values }
      : (paint.op === 'ramp' && (paint.ramp.isClamped || 'colors' in paint.ramp.to) ? asCodes(paint.values) : undefined) ?? inKernel(paint.rows);
    if (found) return found;
  }
  return undefined;
}

/** Whether a test marks the rows with this code, or undefined when that depends on something else. */
function marksCode(kernel: RowKernel, values: Codes | null, code: number): boolean | undefined {
  switch (kernel.op) {
    case 'all': return true;
    case 'none': return false;
    case 'codes': return kernel.values === values ? kernel.marks[code] === 1 : undefined;
    case 'range': return kernel.values === values ? code >= kernel.min && code <= kernel.max : undefined;
    case 'not': {
      const isMarked = marksCode(kernel.arg, values, code);
      return isMarked === undefined ? undefined : !isMarked;
    }
    case 'and':
    case 'or': {
      const results = kernel.args.map((arg) => marksCode(arg, values, code));
      const decides = kernel.op === 'or';
      return results.includes(decides) ? decides : results.includes(undefined) ? undefined : !decides;
    }
    default: return undefined;
  }
}
