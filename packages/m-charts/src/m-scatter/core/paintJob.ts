import type { KernelNumbers, KernelRamp, NumberKernel } from '../../plot-engine/core/rowKernels.js';
import { RampValues, writeInBlocks } from './rampValues.js';
import type { StyleLayer, StylePlan } from './stylePlan.js';

/** A shader of WebGPU can read eight buffers on every device. The others are the results, the palettes and the rows of rules. */
export const MAX_PAINT_COLUMNS = 5;
export const MAX_PAINT_LAYERS = 24;
export const LAYER_WORDS = 16;
/** Columns stay on the GPU for the next change of a style, as long as they do not need more than this. */
export const MAX_KEPT_BYTES = 2 ** 30;

/** What a shader does for a layer. */
export const CONSTANT = 0;
export const BITS = 1;
export const BYTES = 2;
export const CODES = 3;
export const NUMBER_RAMP = 4;
export const COLOR_RAMP = 5;

/** Which rows have a layer, unless all of them do. A rule has marked the ones, and the others come after the start of a ramp. */
export const MARKED = 1;
export const JOINED = 2;

/** A column on the GPU, as it is or as floats for its ramps. */
export interface PaintColumn<Buffer> {
  readonly buffer: Buffer;
  readonly numbers?: RampValues;
  readonly values: KernelNumbers | NumberKernel;
}

export type ColumnLayer = Exclude<StyleLayer, { op: 'constant' }>;

/** What a shader needs besides the rows. */
export interface PaintJob<Buffer> {
  readonly columns: readonly PaintColumn<Buffer>[];
  /**
   * Four times four numbers for each layer:
   * 1. What to do, the channel, the column, and how often its values fit into 32 bits, as a shift.
   * 2. `MARKED` or `JOINED`, where the bits of the marks start, a value or the start of a palette, and whether numbers are whole.
   * 3. Floats: where a ramp starts in two parts, a factor, and whether positions end at 0 and 1.
   * 4. The first and the last color, or as floats the first, last, smallest and largest number.
   */
  readonly layers: Uint32Array<ArrayBuffer>;
  readonly palettes: Uint32Array<ArrayBuffer>;
}

/** Whether a shader reads the values as they are. Ramps read 8 and 16 bits as numbers. */
const isRawColumn = ({ op, values }: ColumnLayer): boolean =>
  values instanceof Float32Array || values instanceof Uint8Array || values instanceof Uint16Array || (op === 'bits' && values instanceof Uint32Array);

export const getValueBytes = ({ numbers, values }: Omit<PaintColumn<unknown>, 'buffer'>): number => numbers || 'op' in values ? 4 : values.BYTES_PER_ELEMENT;

const isInFloat = (value: number): boolean => value !== 0 && Number.isFinite(Math.fround(value));

/** Whether 32-bit floats can tell where a ramp ends. */
const isPlainRamp = ({ span }: KernelRamp): boolean => !Number.isFinite(span) || isInFloat(1 / span);

/** Whether a shader can work a plan out. */
export function canPaint({ layers }: StylePlan): boolean {
  return layers.length <= MAX_PAINT_LAYERS && layers.every((layer) => layer.op !== 'ramp' || isPlainRamp(layer.ramp)) &&
    new Set(layers.flatMap((layer) => layer.op === 'constant' ? [] : [layer.values])).size <= MAX_PAINT_COLUMNS;
}

/** The column that a layer reads, if it is on the GPU. */
export function findPaintColumn<Buffer>(columns: readonly PaintColumn<Buffer>[], layer: ColumnLayer): PaintColumn<Buffer> | undefined {
  const isRaw = isRawColumn(layer);
  return columns.find(({ numbers, values }) => isSameColumn(values, layer.values) &&
    (isRaw ? numbers === undefined : layer.op === 'ramp' && numbers?.isPreciseFor(layer.ramp)));
}

function isSameColumn(left: KernelNumbers | NumberKernel, right: KernelNumbers | NumberKernel): boolean {
  return left === right || (!('op' in left) && !('op' in right) && left.constructor === right.constructor &&
    left.buffer === right.buffer && left.byteOffset === right.byteOffset && left.length === right.length);
}

/** What the buffer of a new column gets. */
export function describeColumn(layer: ColumnLayer, rowCount: number) {
  const { values } = layer;
  const numbers = layer.op === 'ramp' && !isRawColumn(layer) ? new RampValues(values, layer.ramp) : undefined;
  const raw = values as KernelNumbers;
  const perWord = 4 / getValueBytes({ numbers, values });
  return {
    numbers, values, wordCount: Math.ceil(rowCount / perWord),
    write: numbers === undefined
      ? (words: Uint32Array, start: number, count: number): void => {
        copyBytes(raw.subarray(start * perWord, Math.min(rowCount, (start + count) * perWord)), words);
      }
      : writeInBlocks(rowCount, (words, start, count) => { numbers.write(words, start, count); }),
  };
}

export function copyBytes(values: ArrayBufferView, words: Uint32Array): void {
  new Uint8Array(words.buffer, words.byteOffset, words.byteLength).set(new Uint8Array(values.buffer, values.byteOffset, values.byteLength));
}

/** `markWords` is what the marks of one rule take, see `findPlannedRows`. Null when there are too many columns. */
export function createPaintJob<Buffer>(
  { layers }: StylePlan, columnsByLayer: ReadonlyMap<StyleLayer, PaintColumn<Buffer>>, markWords: number,
): PaintJob<Buffer> | null {
  const columns = [...new Set(columnsByLayer.values())];
  if (columns.length > MAX_PAINT_COLUMNS) return null;
  const words = new Uint32Array(MAX_PAINT_LAYERS * LAYER_WORDS);
  const floats = new Float32Array(words.buffer);
  const palettes: number[] = [];
  let markedLayers = 0;
  for (const [index, layer] of layers.entries()) {
    const at = index * LAYER_WORDS;
    const column = columnsByLayer.get(layer);
    const width = column === undefined ? 4 : getValueBytes(column);
    const op = layer.op === 'constant' ? CONSTANT : layer.op === 'codes' ? CODES : layer.op === 'bits' ? layer.isRedFirst ? BYTES : BITS
      : 'colors' in layer.ramp.to ? COLOR_RAMP : NUMBER_RAMP;
    words.set([op, layer.channel, column === undefined ? 0 : columns.indexOf(column), width === 1 ? 2 : width === 2 ? 1 : 0], at);
    if (layer.rows !== undefined) words.set([MARKED, markedLayers++ * markWords], at + 4);
    if (layer.op === 'constant') words[at + 6] = layer.value;
    else if (layer.op === 'codes') {
      words[at + 6] = palettes.length;
      for (const value of layer.palette) palettes.push(value);
    } else if (layer.op === 'ramp') {
      const { ramp, ramp: { to } } = layer;
      if (layer.isJoined === true) words[at + 4] = JOINED;
      floats.set((column!.numbers ?? new RampValues(layer.values, ramp)).getPlace(ramp), at + 8);
      if ('colors' in to) words.set(to.colors, at + 12);
      else {
        floats.set([...to.numbers, Math.max(to.min, -3e38), Math.min(to.max, 3e38)], at + 12);
        words[at + 7] = Number(to.isWhole ?? false);
      }
    }
  }
  return { columns, layers: words, palettes: Uint32Array.from(palettes) };
}
