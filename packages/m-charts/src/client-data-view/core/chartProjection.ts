import { createRowPainter, type RowPaint, type RowPainter, type RowPainting } from '../../plot-engine/core/rowKernels.js';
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
): ClientRowPainting | null {
  const { color, opacity } = evaluation.styles;
  const source = preserve ? sourceColor : undefined;
  if (color === undefined || preserve && sourceOpacity !== undefined && sourceOpacity.length > 0) return null;
  if (source !== undefined && !(packed && source instanceof Uint32Array && source.length >= evaluation.metrics.rowCount)) return null;
  if (opacity !== undefined && (opacity.constant === undefined || source !== undefined)) return null;
  const paints = getStylePaints(color)?.map((paint) => opacity === undefined ? paint : fadePaint(paint, opacity.constant!));
  if (paints === undefined || paints.includes(null)) return null;
  const base = packColor(fallback, 0, fallback) >>> 0;
  return { base: source ?? (opacity === undefined ? base : fadeColor(base, opacity.constant!)), isRedFirst, paints: paints as readonly RowPaint[] };
}

export interface ClientRowPainting extends RowPainting {
  readonly paints: readonly RowPaint[];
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
