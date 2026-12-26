import { getRowStyle, type RowStyle } from '../../client-data-view/core/rowStyles.js';
import {
  createRowPainter, MIN_KERNEL_ROWS, type FormPainting, type KernelRamp, type PaintSteps, type RowPainter, type RowPainting,
} from '../../plot-engine/core/rowKernels.js';
import { getStyleColumnKey, getStylePainting, type XyStyleColumn } from '../../xy-plot/core/styleColumns.js';
import type { FastScatterPointColumns } from './types.js';

export type StyleColumns = Pick<
  FastScatterPointColumns, 'color' | 'colorFormat' | 'opacity' | 'rotation' | 'rotationRadians' | 'shape' | 'size'
>;
type RowColumns = StyleColumns & Pick<FastScatterPointColumns, 'x'>;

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

export function hasOwnColors(columns: StyleColumns): boolean {
  return hasColumn(columns, 'color') || hasColumn(columns, 'opacity');
}

export function hasOwnForms(columns: StyleColumns): boolean {
  return (['rotation', 'rotationRadians', 'shape', 'size'] as const).some((key) => hasColumn(columns, key));
}

/** Does not write a column that nothing has read so far. */
export function hasColumn(columns: StyleColumns, key: XyStyleColumn): boolean {
  return getStyleColumnKey(columns, key) !== undefined;
}

/** What the words of the colors and of the forms follow from. While it stays the same, so do they. */
export function getColorKeys(columns: StyleColumns): readonly unknown[] {
  return [getStyleColumnKey(columns, 'color'), columns.colorFormat, getStyleColumnKey(columns, 'opacity')];
}

export function getFormKeys(columns: StyleColumns): readonly unknown[] {
  return [
    getStyleColumnKey(columns, 'rotation') ?? getStyleColumnKey(columns, 'rotationRadians'),
    getStyleColumnKey(columns, 'shape'), getStyleColumnKey(columns, 'size'),
  ];
}

/** Undefined without the column, and null for values that do not follow from a rule. */
function getColumnStyle(columns: StyleColumns, key: XyStyleColumn): RowStyle | null | undefined {
  if (!hasColumn(columns, key)) return undefined;
  const painting = getStylePainting(columns, key);
  return painting === undefined ? null : getRowStyle(painting);
}

/**
 * The words of `createColorPacker` as a rule, whose colors have red in the
 * lowest byte. Null when each row needs a word.
 */
export function getColorStyle(columns: StyleColumns): RowStyle | null {
  const color = getColumnStyle(columns, 'color');
  const opacity = getColumnStyle(columns, 'opacity');
  if (color === null || opacity === null) return null;
  const { alpha, base } = { alpha: opacity ?? ONE, base: color ?? WHITE };
  if (alpha.op === 'constant') return mapColors(base, (rgba) => fade(swapBytes(rgba), toFloat(alpha.value)));
  if (alpha.op !== 'codes') return null;
  const { palette, values } = alpha;
  if (base.op === 'constant') return { op: 'codes', palette: palette.map((value) => fade(swapBytes(base.value), toFloat(value))), values };
  if (base.op !== 'codes' || base.values !== values) return null;
  return { op: 'codes', palette: palette.map((value, code) => fade(swapBytes(base.palette[code]!), toFloat(value))), values };
}

const ONE: RowStyle = { op: 'constant', value: toBits(1) };
const WHITE: RowStyle = { op: 'constant', value: 0xffff_ffff };

/** Null for a ramp whose steps would be rounded twice. */
function mapColors(style: RowStyle, map: (rgba: number) => number): RowStyle | null {
  if (style.op === 'constant') return { op: 'constant', value: map(style.value) };
  if (style.op === 'codes') return { ...style, palette: style.palette.map(map) };
  if (!('colors' in style.ramp.to)) return null;
  const { colors: [first, last] } = style.ramp.to;
  const colors = [map(first), map(last)] as const;
  if ((first & 255) !== (last & 255) && (colors[0] !== swapBytes(first) || colors[1] !== swapBytes(last))) return null;
  return { ...style, base: map(style.base), ramp: { ...style.ramp, to: { colors } } };
}

/**
 * The words of `createFormPacker` as a rule, or null when each row needs a
 * word. In a ramp, only the size changes. The rest is in `base`.
 */
export function getFormStyle(columns: StyleColumns): RowStyle | null {
  const rotationKey = hasColumn(columns, 'rotation') ? 'rotation' : 'rotationRadians';
  const [shape, rotation, size] = [
    getColumnStyle(columns, 'shape') ?? (hasColumn(columns, 'shape') ? null : ZERO),
    getColumnStyle(columns, rotationKey) ?? (hasColumn(columns, rotationKey) ? null : ZERO),
    getColumnStyle(columns, 'size') ?? (hasColumn(columns, 'size') ? null : USUAL_SIZE),
  ];
  if (shape?.op !== 'constant' || rotation === null || size === null) return null;
  if (rotation.op === 'constant' && size.op === 'constant') {
    return { op: 'constant', value: packForm(shape.value, toFloat(rotation.value), toFloat(size.value)) };
  }
  if (rotation.op === 'constant' && size.op === 'ramp') {
    // Without a clamp, only the rows tell the largest size.
    if (!size.ramp.isClamped || !('numbers' in size.ramp.to)) return null;
    return { ...size, base: packForm(shape.value, toFloat(rotation.value), toFloat(size.base)) };
  }
  const values = rotation.op === 'codes' ? rotation.values : size.op === 'codes' ? size.values : null;
  const readCode = (style: RowStyle) => style.op === 'constant' ? () => style.value
    : style.op === 'codes' && style.values === values ? (code: number) => style.palette[code]! : null;
  const [readRotation, readSize] = [readCode(rotation), readCode(size)];
  if (values === null || readRotation === null || readSize === null) return null;
  const { length } = (rotation.op === 'codes' ? rotation : size as Extract<RowStyle, { op: 'codes' }>).palette;
  return {
    op: 'codes', palette: Uint32Array.from({ length }, (_, code) => packForm(shape.value, toFloat(readRotation(code)), toFloat(readSize(code)))),
    values,
  };
}

const ZERO: RowStyle = { op: 'constant', value: 0 };
const USUAL_SIZE: RowStyle = { op: 'constant', value: toBits(DEFAULT_POINT_SIZE) };

/** The size in a form. */
export function getFormSize(form: number): number {
  const half = form >>> 16;
  const exponent = half >>> 10;
  return exponent === 0 ? (half & 1023) * 2 ** -24 : (1024 + (half & 1023)) * 2 ** (exponent - 25);
}

/** The largest size of a style from `getFormStyle`. */
export function getLargestSize(style: RowStyle): number {
  if (style.op === 'constant') return getFormSize(style.value);
  if (style.op === 'codes') return style.palette.reduce((largest, form) => Math.max(largest, getFormSize(form)), 0);
  const { to } = style.ramp;
  return Math.max(getFormSize(style.base), ...('numbers' in to ? to.numbers.map((size) => Math.min(to.max, Math.max(to.min, size))) : []));
}

function toBits(value: number): number {
  FLOAT[0] = value;
  return FLOAT_BITS[0]!;
}

function toFloat(bits: number): number {
  FLOAT_BITS[0] = bits;
  return FLOAT[0]!;
}

/** Between 0xRRGGBBAA and red in the lowest byte. */
function swapBytes(color: number): number {
  return ((color >>> 24) | ((color >>> 8) & 0xff00) | ((color << 8) & 0xff_0000) | (color << 24)) >>> 0;
}

function fade(color: number, opacity: number): number {
  return ((color & 0xff_ffff) | (Math.round((color >>> 24) * (opacity > 0 ? Math.min(1, opacity) : 0)) << 24)) >>> 0;
}

const AS_NUMBERS: KernelRamp = { isClamped: true, span: 255, start: 0, to: { max: 255, min: 0, numbers: [0, 255] } };

/** What gives the rows their style, or null for columns that only a loop can read. */
function getPaintSteps(columns: RowColumns, key: XyStyleColumn, fallback: number): PaintSteps | null {
  if (!hasColumn(columns, key)) return { base: fallback, paints: [] };
  const painting = getStylePainting(columns, key);
  if (painting !== undefined) return painting;
  const { length } = columns.x;
  const values = columns[key as keyof StyleColumns] as Float32Array | Uint8Array | Uint32Array;
  const isPacked = key === 'color' && values instanceof Uint8Array;
  if (values.length < length * (isPacked ? 4 : 1)) return null;
  if (key === 'shape') return { base: 0, paints: [{ op: 'ramp', ramp: AS_NUMBERS, rows: { op: 'all' }, values }] };
  if (values.byteOffset % 4 !== 0) return null;
  return { base: new Uint32Array(values.buffer, values.byteOffset, length), paints: [] };
}

/** How the rows get the colors of `createColorPacker`, or null. */
export function getColorPainting(columns: RowColumns): RowPainting | null {
  const color = getPaintSteps(columns, 'color', 0xffff_ffff);
  const fade = getPaintSteps(columns, 'opacity', toBits(1));
  // Only a column of the app can have bytes.
  const isBaseRedFirst = getStylePainting(columns, 'color') === undefined && columns.color instanceof Uint8Array;
  return color && fade && { ...color, isBaseRedFirst, isRedFirst: true, ...(hasColumn(columns, 'opacity') && { fade }) };
}

/** How the rows get the forms of `createFormPacker`, or null. */
export function getFormPainting(columns: RowColumns): FormPainting | null {
  const shape = getPaintSteps(columns, 'shape', 0);
  const rotation = getPaintSteps(columns, hasColumn(columns, 'rotation') ? 'rotation' : 'rotationRadians', 0);
  const size = getPaintSteps(columns, 'size', toBits(DEFAULT_POINT_SIZE));
  return shape && rotation && size && { rotation, shape, size };
}

/** Whether a client view computes one of the styles. */
export function hasPainting(columns: StyleColumns, keys: readonly XyStyleColumn[]): boolean {
  return keys.some((key) => getStylePainting(columns, key) !== undefined);
}

export const COLOR_COLUMNS = ['color', 'opacity'] as const;
export const FORM_COLUMNS = ['rotation', 'rotationRadians', 'shape', 'size'] as const;

type Pack = (words: Uint32Array, start: number, count: number) => void;

/** Fills words with a kernel, or with `pack` where there is none. Few rows of plain columns do not need one. */
function createPainted(isComputed: boolean, getPainting: () => FormPainting | RowPainting | null, pack: Pack): Pack {
  let painter: RowPainter | null | undefined;
  return (words, start, count) => {
    if (!isComputed && count < MIN_KERNEL_ROWS) return pack(words, start, count);
    if (painter === undefined) {
      const painting = getPainting();
      painter = painting && createRowPainter(painting);
    }
    if (painter === null) return pack(words, start, count);
    const skipped = start % 32;
    if (skipped === 0) return painter.paint(start, start + count, words, 0);
    const block = new Uint32Array(skipped + count);
    painter.paint(start - skipped, start + count, block, 0);
    words.set(block.subarray(skipped));
  };
}

/** Fills words with the forms of rows from `start` on. Returns the largest size. */
export function createFormPacker(columns: RowColumns): (words: Uint32Array, start: number, count: number) => number {
  const pack = createPainted(hasPainting(columns, FORM_COLUMNS), () => getFormPainting(columns), (words, start, count) => {
    const { shape, size } = columns;
    const rotation = columns.rotation ?? columns.rotationRadians;
    for (let index = 0; index < count; index += 1) {
      const row = start + index;
      words[index] = packForm(shape === undefined ? 0 : shape[row]!, rotation === undefined ? 0 : rotation[row]!, size === undefined ? DEFAULT_POINT_SIZE : size[row]!);
    }
  });
  return (words, start, count) => {
    pack(words, start, count);
    // The size is in the upper bits.
    let largest = 0;
    for (let index = 0; index < count; index += 1) if (words[index]! > largest) largest = words[index]!;
    return getFormSize(largest);
  };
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
export function getCommonColor(columns: RowColumns, start = 0): readonly [number, number, number, number] | null {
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
export function isPackedColor(columns: StyleColumns): boolean {
  return !hasColumn(columns, 'opacity') && getStylePainting(columns, 'color') === undefined &&
    columns.color instanceof Uint8Array && (columns.colorFormat === undefined || columns.colorFormat === 'rgba8');
}

function checkColorFormat({ color, colorFormat }: StyleColumns): void {
  if (color instanceof Uint8Array && colorFormat !== undefined && colorFormat !== 'rgba8') {
    throw new Error('Fast scatter Uint8 color columns must use rgba8 format.');
  }
  if (color instanceof Uint32Array && colorFormat !== 'rgba32') {
    throw new Error('Fast scatter Uint32 color columns must use rgba32 format.');
  }
}

/**
 * Fills words whose bytes are red, green, blue and alpha. The opacity is part of
 * alpha. Without own colors the words are white, and shaders add the color.
 */
export function createColorPacker(columns: RowColumns): (words: Uint32Array, start: number, count: number) => void {
  const isComputed = hasPainting(columns, COLOR_COLUMNS);
  if (!isComputed) checkColorFormat(columns);
  return createPainted(isComputed, () => getColorPainting(columns), (words, start, count) => {
    const { color, opacity } = columns;
    const bytes = new Uint8Array(words.buffer, words.byteOffset, count * 4);
    if (color === undefined) bytes.fill(255);
    else if (color instanceof Uint8Array) bytes.set(color.subarray(start * 4, (start + count) * 4));
    else for (let index = 0; index < count; index += 1) words[index] = swapBytes(color[start + index] ?? 0x000000ff);
    if (opacity === undefined) return;
    for (let index = 0; index < count; index += 1) {
      const value = opacity[start + index]!;
      bytes[index * 4 + 3] = Math.round(bytes[index * 4 + 3]! * (value > 0 ? Math.min(1, value) : 0));
    }
  });
}
