import { createRowPainter, type RowKernel, type RowPaint, type RowPainter, type RowPainting } from '../../plot-engine/core/rowKernels.js';
import { getStylePaints } from './styles.js';
import type { ClientDataViewEvaluation } from './types.js';

/** Shared color/opacity composition for row-based chart adapters. */
export function composeClientRowColors(
  evaluation: ClientDataViewEvaluation,
  preserve: boolean,
  sourceColor: ArrayLike<number> | undefined,
  packed: boolean,
  fallback: readonly number[],
  sourceOpacity?: Float32Array,
): Uint8Array | undefined {
  const { color, opacity } = evaluation.styles;
  if (color === undefined && opacity === undefined && !preserve) return undefined;
  if (color === undefined && opacity === undefined && sourceColor === undefined) return undefined;
  const { rowCount } = evaluation.metrics;
  const output = new Uint8Array(rowCount * 4);
  // RGBA bytes in native little-endian typed-array storage.
  const pixels = new Uint32Array(output.buffer);
  const uniform = uniformClientColor(evaluation, preserve, sourceColor, fallback, sourceOpacity);
  if (uniform !== undefined) {
    pixels.fill(swapBytes(uniform));
    return output;
  }
  const painting = createClientRowPainting(evaluation, preserve, sourceColor, packed, fallback, sourceOpacity, true);
  const painter = painting && createRowPainter(painting);
  if (painter !== null) {
    painter.paint(0, rowCount, pixels);
    return output;
  }
  const base = packColor(fallback, 0, fallback);
  const source = preserve ? sourceColor : undefined;
  for (let row = 0; row < rowCount; row += 1) {
    const isColored = color !== undefined && color.assigned[row] !== 0;
    let rgba = isColored ? color.values[row]!
      : source === undefined ? base : packed ? source[row] ?? base : packColor(source, row * 4, fallback);
    // Parallel buffers already embed source opacity in alpha. A computed
    // opacity replaces that factor; a computed color retains source opacity.
    const oldOpacity = preserve ? sourceOpacity?.[row] ?? 1 : 1;
    if (opacity !== undefined && opacity.assigned[row] !== 0) {
      const alpha = isColored || source === undefined
        ? rgba & 255
        : oldOpacity > 0 ? Math.min(255, (rgba & 255) / oldOpacity) : 255;
      rgba = (rgba & 0xffff_ff00) | (Math.round(alpha * opacity.values[row]!) & 255);
    } else if (isColored) {
      rgba = (rgba & 0xffff_ff00) | (Math.round((rgba & 255) * oldOpacity) & 255);
    }
    pixels[row] = swapBytes(rgba);
  }
  return output;
}

/**
 * Writes the same colors a block at a time, so that a chart does not need an
 * array for all rows. Null when only `composeClientRowColors` can tell them.
 */
export function createClientRowPainter(
  evaluation: ClientDataViewEvaluation,
  preserve: boolean,
  sourceColor: ArrayLike<number> | undefined,
  packed: boolean,
  fallback: readonly number[],
  sourceOpacity?: Float32Array,
): RowPainter | null {
  const painting = createClientRowPainting(evaluation, preserve, sourceColor, packed, fallback, sourceOpacity);
  return painting && createRowPainter(painting);
}

/** Describes the same colors, for charts with kernels of their own. */
export function createClientRowPainting(
  evaluation: ClientDataViewEvaluation,
  preserve: boolean,
  sourceColor: ArrayLike<number> | undefined,
  packed: boolean,
  fallback: readonly number[],
  sourceOpacity?: Float32Array,
  /** Whether red comes first in memory, instead of 0xRRGGBBAA. */
  isRedFirst = false,
): RowPainting | null {
  const { metrics: { rowCount }, styles: { color, opacity } } = evaluation;
  if (color === undefined && opacity === undefined) return null;
  const source = preserve && sourceColor !== undefined ? toWords(sourceColor, packed, rowCount) : undefined;
  const paints = color === undefined ? [] : getStylePaints(color);
  const opacities = opacity === undefined ? [] : getStylePaints(opacity);
  if (source === null || paints === undefined || opacities === undefined) return null;
  const hasOpacity = preserve && sourceOpacity !== undefined && sourceOpacity.length > 0;
  if (hasOpacity && sourceOpacity.length < rowCount) return null;
  const base = source ?? packColor(fallback, 0, fallback) >>> 0;
  const painting = { base, isBaseRedFirst: source !== undefined && !packed, isRedFirst, paints };
  if (!hasOpacity) {
    if (opacity === undefined) return painting;
    // Few colors only need another palette.
    const faded = opacity.constant === undefined || typeof base !== 'number' ? undefined : paints.map((paint) => fadePaint(paint, opacity.constant!));
    return faded === undefined || faded.includes(null)
      ? { ...painting, fade: { base: ONE, paints: opacities } }
      : { ...painting, base: fadeColor(base as number, opacity.constant!), paints: faded as readonly RowPaint[] };
  }
  // The colors of the source have its opacity already, which an opacity of the view replaces. A color of the view gets it.
  const keepNumber = { isClamped: false, span: 1, start: 0, to: { max: Infinity, min: -Infinity, numbers: [0, 1] } } as const;
  const paintSource = (rows: RowKernel): readonly RowPaint[] =>
    [{ op: 'constant', rows, value: 0 }, { op: 'ramp', ramp: keepNumber, rows, values: sourceOpacity! }];
  const colored = { args: paints.map(getPaintedRows), op: 'or' } as const;
  const replaced = { args: [{ args: opacities.map(getPaintedRows), op: 'or' }, { arg: colored, op: 'not' }], op: 'and' } as const;
  return { ...painting, fade: {
    base: ONE, paints: [...paintSource(colored), ...opacities],
    ...(source !== undefined && opacities.length > 0 && { known: { base: ONE, paints: paintSource(replaced) } }),
  } };
}

/** The bits of a 32-bit float. */
const ONE = 0x3f80_0000;

/** The rows that a paint changes. */
function getPaintedRows(paint: RowPaint): RowKernel {
  const limits = { max: Number.MAX_VALUE, min: -Number.MAX_VALUE };
  return paint.op === 'ramp' ? { args: [paint.rows, { ...limits, op: 'range', values: paint.values }], op: 'and' }
    : paint.op === 'formula' ? { args: [paint.rows, { ...limits, number: paint.number, op: 'between' }], op: 'and' } : paint.rows;
}

/** One word for each color, or null when only a loop can read them. */
function toWords(colors: ArrayLike<number>, packed: boolean, rowCount: number): Uint32Array | null {
  if (packed) return colors instanceof Uint32Array && colors.length >= rowCount ? colors : null;
  return colors instanceof Uint8Array && colors.length >= rowCount * 4 ? toBits(colors, rowCount) : null;
}

function toBits({ buffer, byteLength, byteOffset }: ArrayBufferView, rowCount: number): Uint32Array | null {
  return byteOffset % 4 === 0 && byteLength >= rowCount * 4 ? new Uint32Array(buffer, byteOffset, rowCount) : null;
}

function fadeColor(rgba: number, opacity: number): number {
  return ((rgba & 0xffff_ff00) | (Math.round((rgba & 255) * opacity) & 255)) >>> 0;
}

/** Null for a ramp between two opacities, whose steps would be rounded twice. */
function fadePaint(paint: RowPaint, opacity: number): RowPaint | null {
  if (paint.op === 'constant') return { ...paint, value: fadeColor(paint.value, opacity) };
  if (paint.op === 'codes') return { ...paint, palette: paint.palette.map((rgba) => fadeColor(rgba, opacity)) };
  if (!('colors' in paint.ramp.to)) return null;
  const { colors: [first, last] } = paint.ramp.to;
  return (first & 255) !== (last & 255) ? null
    : { ...paint, ramp: { ...paint.ramp, to: { colors: [fadeColor(first, opacity), fadeColor(last, opacity)] } } };
}

function swapBytes(rgba: number): number {
  return (rgba >>> 24) | ((rgba >>> 8) & 0xff00) | ((rgba << 8) & 0xff_0000) | (rgba << 24);
}

function packColor(bytes: ArrayLike<number>, at: number, fallback: readonly number[]): number {
  return ((bytes[at] ?? fallback[0]!) & 255) << 24 | ((bytes[at + 1] ?? fallback[1]!) & 255) << 16 |
    ((bytes[at + 2] ?? fallback[2]!) & 255) << 8 | ((bytes[at + 3] ?? fallback[3]!) & 255);
}

export function clientRowIsActive(mask: Uint32Array | undefined, row: number): boolean {
  return mask === undefined || ((mask[row >>> 5] ?? 0) & (1 << (row & 31))) !== 0;
}


/** Fast uniform composition without per-row RGBA expansion. */
export function uniformClientColor(
  evaluation: ClientDataViewEvaluation, preserve: boolean,
  sourceColor: ArrayLike<number> | undefined, fallback: readonly number[],
  sourceOpacity?: Float32Array,
): number | undefined {
  const { color, opacity } = evaluation.styles;
  if ((color !== undefined && color.constant === undefined) || (opacity !== undefined && opacity.constant === undefined)) return undefined;
  if (preserve && (sourceColor !== undefined || sourceOpacity !== undefined && sourceOpacity.length > 0)) return undefined;
  const rgba = color?.constant ?? ((fallback[0]! << 24) | (fallback[1]! << 16) | (fallback[2]! << 8) | fallback[3]!) >>> 0;
  return ((rgba & 0xffffff00) | Math.round((rgba & 255) * (opacity?.constant ?? 1))) >>> 0;
}
