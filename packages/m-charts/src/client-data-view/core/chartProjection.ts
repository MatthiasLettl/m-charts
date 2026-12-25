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
