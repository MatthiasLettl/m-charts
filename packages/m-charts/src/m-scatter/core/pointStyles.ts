import type { FastScatterPointColumns } from './types.js';

type StyleColumns = Pick<
  FastScatterPointColumns, 'color' | 'colorFormat' | 'opacity' | 'rotation' | 'rotationRadians' | 'shape' | 'size'
>;

export const DEFAULT_POINT_SIZE = 4;
export const ROTATION_STEPS = 8_192;
const MAX_HALF_FLOAT = 65_504;

const FLOAT = new Float32Array(1);
const FLOAT_BITS = new Uint32Array(FLOAT.buffer);

/**
 * The form of a mark in 32 bits: three bits of shape, 13 bits of rotation, and
 * the size as half float. Sizes keep 11 significant bits and rotations about
 * 0.04 degrees.
 */
export function packForm(shape: number, rotation: number, size: number): number {
  // Moves the exponent to the one of a half float, whose bits then follow from the rounded upper bits.
  FLOAT[0] = (size > 0 ? Math.min(MAX_HALF_FLOAT, size) : 0) * 2 ** -112;
  const half = (FLOAT_BITS[0]! + 0x1000) >>> 13;
  const turn = Math.round(rotation * (ROTATION_STEPS / (Math.PI * 2))) & (ROTATION_STEPS - 1);
  return ((half << 16) | (turn << 3) | (shape & 7)) >>> 0;
}

/** The form of marks without own sizes, shapes and rotations. */
export const DEFAULT_FORM = packForm(0, 0, DEFAULT_POINT_SIZE);

export function hasOwnColors({ color, opacity }: StyleColumns): boolean {
  return color !== undefined || opacity !== undefined;
}

export function hasOwnForms({ rotation, rotationRadians, shape, size }: StyleColumns): boolean {
  return rotation !== undefined || rotationRadians !== undefined || shape !== undefined || size !== undefined;
}

/** Fills words with the forms of rows from `start` on. Returns the largest size. */
export function packForms(words: Uint32Array, columns: StyleColumns, start: number, count: number): number {
  const { shape, size } = columns;
  const rotation = columns.rotation ?? columns.rotationRadians;
  let max = size === undefined ? DEFAULT_POINT_SIZE : 0;
  for (let index = 0; index < count; index += 1) {
    const row = start + index;
    const value = size === undefined ? DEFAULT_POINT_SIZE : size[row]!;
    if (value > max) max = value;
    words[index] = packForm(shape === undefined ? 0 : shape[row]!, rotation === undefined ? 0 : rotation[row]!, value);
  }
  return max;
}

/** The form and size that all rows from `start` on share, or null. */
export function getCommonForm(columns: StyleColumns, start = 0): { form: number; size: number } | null {
  const { shape, size } = columns;
  const rotation = columns.rotation ?? columns.rotationRadians;
  for (const values of [size, shape, rotation]) {
    if (values === undefined) continue;
    const first = values[start];
    for (let row = start + 1; row < values.length; row += 1) if (values[row] !== first) return null;
  }
  const common = size?.[start] ?? DEFAULT_POINT_SIZE;
  return { form: packForm(shape?.[start] ?? 0, rotation?.[start] ?? 0, common), size: common };
}

/**
 * The color that all rows from `start` on share, from 0 to 1, or null. The
 * opacity is part of it. Without a color column it is white.
 */
export function getCommonColor(columns: StyleColumns, start = 0): readonly [number, number, number, number] | null {
  const { color, opacity } = columns;
  if (color === undefined && opacity === undefined) return [1, 1, 1, 1];
  for (const values of [color, opacity]) {
    if (values === undefined) continue;
    const step = values instanceof Uint8Array ? 4 : 1;
    if (values.length <= start * step) return null;
    for (let index = (start + 1) * step; index < values.length; index += 1) {
      if (values[index] !== values[index - step]) return null;
    }
  }
  const word = new Uint32Array(1);
  createColorPacker(columns)(word, start, 1);
  const [red, green, blue, alpha] = new Uint8Array(word.buffer) as unknown as [number, number, number, number];
  return [red / 255, green / 255, blue / 255, alpha / 255];
}

export function isSameColor(first: readonly number[], second: readonly number[]): boolean {
  return first.every((value, index) => value === second[index]);
}

/** Whether the colors can go to the GPU as they are. */
export function isPackedColor({ color, colorFormat, opacity }: StyleColumns): boolean {
  return color instanceof Uint8Array && opacity === undefined && (colorFormat === undefined || colorFormat === 'rgba8');
}

/**
 * Fills words whose bytes are red, green, blue and alpha. The opacity is part of
 * alpha. Without own colors the words are white, and shaders add the color.
 */
export function createColorPacker(
  { color, colorFormat, opacity }: StyleColumns,
): (words: Uint32Array, start: number, count: number) => void {
  if (color instanceof Uint8Array && colorFormat !== undefined && colorFormat !== 'rgba8') {
    throw new Error('Fast scatter Uint8 color columns must use rgba8 format.');
  }
  if (color instanceof Uint32Array && colorFormat !== 'rgba32') {
    throw new Error('Fast scatter Uint32 color columns must use rgba32 format.');
  }
  return (words, start, count) => {
    const bytes = new Uint8Array(words.buffer, words.byteOffset, count * 4);
    if (color === undefined) {
      bytes.fill(255);
    } else if (color instanceof Uint8Array) {
      bytes.set(color.subarray(start * 4, (start + count) * 4));
    } else {
      for (let index = 0; index < count; index += 1) {
        const packed = color[start + index] ?? 0x000000ff;
        // Reverses the bytes.
        words[index] = (packed >>> 24) | ((packed >>> 8) & 0xff00) | ((packed << 8) & 0xff0000) | (packed << 24);
      }
    }
    if (opacity === undefined) return;
    for (let index = 0; index < count; index += 1) {
      const value = opacity[start + index]!;
      bytes[index * 4 + 3] = Math.round(bytes[index * 4 + 3]! * (value > 0 ? Math.min(1, value) : 0));
    }
  };
}
