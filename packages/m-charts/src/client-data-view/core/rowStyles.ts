import type { KernelNumbers, KernelRamp, RowKernel, RowPainting } from '../../plot-engine/core/rowKernels.js';

type Codes = Uint8Array | Uint16Array;

/** A style that follows from one value of a row, so that a shader can look it up. Results are 32 bits, see `RowPaint`. */
export type RowStyle =
  | { readonly op: 'constant'; readonly value: number }
  | { readonly op: 'codes'; readonly palette: Uint32Array; readonly values: Codes }
  /** Rows without a finite value have the bits of `base`. */
  | { readonly op: 'ramp'; readonly base: number; readonly ramp: KernelRamp; readonly values: KernelNumbers };

/** Null when a row needs more than one value, or a style of its own. */
export function getRowStyle({ base, paints }: Pick<RowPainting, 'base' | 'paints'>): RowStyle | null {
  const codes = findCodes(paints);
  if (codes !== undefined) {
    const { count, values } = codes;
    const palette = new Uint32Array(count);
    for (let code = 0; code < palette.length; code += 1) {
      let style = typeof base === 'number' ? base : undefined;
      for (const paint of paints) {
        const isMarked = marksCode(paint.rows, values, code);
        if (isMarked === false) continue;
        if (isMarked === undefined || paint.op === 'cells' || paint.op === 'ramp' || (paint.op === 'codes' && paint.values !== values)) return null;
        style = paint.op === 'constant' ? paint.value : paint.palette[code]!;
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
  return style;
}

/** The first codes that something depends on, and how many there are. */
function findCodes(paints: RowPainting['paints']): { count: number; values: Codes } | undefined {
  const inKernel = (kernel: RowKernel): ReturnType<typeof findCodes> => {
    if (kernel.op === 'codes') return { count: kernel.marks.length, values: kernel.values };
    if (kernel.op === 'not') return inKernel(kernel.arg);
    if (kernel.op !== 'and' && kernel.op !== 'or') return undefined;
    for (const arg of kernel.args) {
      const found = inKernel(arg);
      if (found) return found;
    }
    return undefined;
  };
  for (const paint of paints) {
    const found = paint.op === 'codes' ? { count: paint.palette.length, values: paint.values } : inKernel(paint.rows);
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
