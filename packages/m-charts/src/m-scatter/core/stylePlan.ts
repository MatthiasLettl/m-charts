import {
  createRowPainter, createRowRunner, type KernelNumbers, type KernelRamp, type NumberKernel, type RowKernel, type RowPaint,
} from '../../plot-engine/core/rowKernels.js';
import type { RowWork } from '../../plot-engine/core/rowWork.js';
import { getStylePainting, type XyStyleColumn } from '../../xy-plot/core/styleColumns.js';
import { DEFAULT_POINT_SIZE, hasColumn, type StyleColumns } from './pointStyles.js';

/** Rows whose rules are tested at once, in a few milliseconds. */
const TEST_ROWS = 2 ** 22;
const BLOCK_ROWS = 2 ** 16;

/** One step of a style. Later ones win. */
export type StyleLayer = {
  /** The place in `StylePlan.bases` that it changes. */
  readonly channel: number;
  /** Undefined for all rows. */
  readonly rows?: RowKernel;
} & (
  | { readonly op: 'constant'; readonly value: number }
  | { readonly op: 'codes'; readonly palette: Uint32Array; readonly values: Uint8Array | Uint16Array }
  /** Rows without a finite value stay as they are. */
  | { readonly op: 'ramp'; readonly ramp: KernelRamp; readonly values: KernelNumbers | NumberKernel }
  /** The column has the bits. In colors, red can be the first byte. */
  | { readonly isRedFirst?: boolean; readonly op: 'bits'; readonly values: Float32Array | Uint32Array }
);

/** How the words of `createColorPacker` or `createFormPacker` follow from columns and rules, for shaders that work them out. */
export interface StylePlan {
  /** What the rows start with: a color as in 0xRRGGBBAA and an opacity, or a shape, a rotation and a size. Numbers are the bits of 32-bit floats. */
  readonly bases: readonly number[];
  readonly isColor: boolean;
  readonly layers: readonly StyleLayer[];
}

const toBits = (value: number): number => new Uint32Array(Float32Array.of(value).buffer)[0]!;

/** Null for columns that only the page can read. */
export function planColors(columns: StyleColumns, rowCount: number): StylePlan | null {
  const { colorFormat } = columns;
  const read = (): StyleLayer | null => {
    const { color } = columns;
    if (color instanceof Uint32Array) return colorFormat === 'rgba32' && color.length >= rowCount ? { channel: 0, op: 'bits', values: color } : null;
    if (!(color instanceof Uint8Array) || (colorFormat ?? 'rgba8') !== 'rgba8' || color.length < rowCount * 4 || color.byteOffset % 4 !== 0) return null;
    return { channel: 0, isRedFirst: true, op: 'bits', values: new Uint32Array(color.buffer, color.byteOffset, rowCount) };
  };
  return createPlan([
    planColumn(columns, 'color', 0, 0xffff_ffff, read), planColumn(columns, 'opacity', 1, toBits(1), () => readNumbers(columns, 'opacity', 1, rowCount)),
  ], true);
}

/** Null for columns that only the page can read. */
export function planForms(columns: StyleColumns, rowCount: number): StylePlan | null {
  const rotation = hasColumn(columns, 'rotation') ? 'rotation' : 'rotationRadians';
  return createPlan([
    planColumn(columns, 'shape', 0, 0, () => columns.shape instanceof Uint8Array && columns.shape.length >= rowCount
      ? { channel: 0, op: 'ramp', ramp: AS_NUMBERS, values: columns.shape.subarray(0, rowCount) } : null),
    planColumn(columns, rotation, 1, 0, () => readNumbers(columns, rotation, 1, rowCount)),
    planColumn(columns, 'size', 2, toBits(DEFAULT_POINT_SIZE), () => readNumbers(columns, 'size', 2, rowCount)),
  ], false);
}

type ChannelPlan = Pick<StylePlan, 'layers'> & { readonly base: number };

function createPlan(channels: readonly (ChannelPlan | null)[], isColor: boolean): StylePlan | null {
  if (channels.includes(null)) return null;
  const known = channels as readonly ChannelPlan[];
  return { bases: known.map(({ base }) => base), isColor, layers: known.flatMap(({ layers }) => layers) };
}

function readNumbers(columns: StyleColumns, key: 'opacity' | 'rotation' | 'rotationRadians' | 'size', channel: number, rowCount: number): StyleLayer | null {
  const values = columns[key];
  return values instanceof Float32Array && values.length >= rowCount ? { channel, op: 'bits', values: values.subarray(0, rowCount) } : null;
}

const AS_NUMBERS: KernelRamp = { isClamped: true, span: 255, start: 0, to: { max: 255, min: 0, numbers: [0, 255] } };

function planColumn(columns: StyleColumns, key: XyStyleColumn, channel: number, fallback: number, read: () => StyleLayer | null): ChannelPlan | null {
  if (!hasColumn(columns, key)) return { base: fallback, layers: [] };
  const painting = getStylePainting(columns, key);
  if (painting === undefined) {
    const layer = read();
    return layer && { base: fallback, layers: [layer] };
  }
  const layers: StyleLayer[] = typeof painting.base === 'number' ? [] : [{ channel, op: 'bits', values: painting.base }];
  for (const paint of painting.paints) {
    if (paint.op === 'cells') return null;
    const all = simplify(paint.rows);
    const rows = all.op === 'all' ? undefined : all;
    layers.push(paint.op === 'formula' ? { channel, op: 'ramp', ramp: paint.ramp, rows, values: paint.number } : { ...paint, channel, rows });
  }
  return { base: typeof painting.base === 'number' ? painting.base : fallback, layers };
}

/** Leaves out tests that every row passes. */
function simplify(rows: RowKernel): RowKernel {
  if (rows.op === 'codes' && rows.marks.every((mark) => mark === 1)) return { op: 'all' };
  if (rows.op !== 'and') return rows;
  const args = rows.args.map(simplify).filter(({ op }) => op !== 'all');
  return args.length === 0 ? { op: 'all' } : args.length === 1 ? args[0]! : { args, op: 'and' };
}

/** No row has a larger size, though all of them can have a smaller one. */
export function* findLargestSize({ bases, layers }: StylePlan, rowCount: number): RowWork<number> {
  const toNumbers = (bits: ArrayLike<number>) => new Float32Array(Uint32Array.from(bits).buffer);
  const sizes = [...toNumbers([bases[2]!])];
  for (const layer of layers) {
    if (layer.channel !== 2) continue;
    if (layer.op === 'constant') sizes.push(...toNumbers([layer.value]));
    else if (layer.op === 'codes') sizes.push(findLargest(toNumbers(layer.palette)));
    else if (layer.op === 'ramp' && layer.ramp.isClamped && 'numbers' in layer.ramp.to) {
      const { max, min, numbers } = layer.ramp.to;
      sizes.push(...numbers.map((size) => Math.min(max, Math.max(min, size))));
    } else sizes.push(yield* measureSizes(layer, rowCount));
  }
  return Math.max(0, findLargest(Float32Array.from(sizes)));
}

/** Without a clamp, only the rows tell how large they get. */
function* measureSizes(layer: Extract<StyleLayer, { op: 'bits' | 'ramp' }>, rowCount: number): RowWork<number> {
  const block = new Float32Array(BLOCK_ROWS);
  const painter = layer.op === 'bits' ? null : createRowPainter({ base: 0, paints: [toPaint(layer)] });
  let largest = 0;
  for (let start = 0; start < rowCount; start += BLOCK_ROWS) {
    const end = Math.min(rowCount, start + BLOCK_ROWS);
    if (layer.op === 'bits') largest = Math.max(largest, findLargest((layer.values as Float32Array).subarray(start, end)));
    else {
      painter!.paint(start, end, new Uint32Array(block.buffer), 0);
      largest = Math.max(largest, findLargest(block.subarray(0, end - start)));
    }
    yield;
  }
  return largest;
}

function toPaint({ ramp, values }: Extract<StyleLayer, { op: 'ramp' }>): RowPaint {
  const rows = { op: 'all' } as const;
  return 'op' in values ? { number: values, op: 'formula', ramp, rows } : { op: 'ramp', ramp, rows, values };
}

function findLargest(sizes: Float32Array): number {
  let largest = 0;
  for (let index = 0; index < sizes.length; index += 1) if (sizes[index]! > largest) largest = sizes[index]!;
  return largest;
}

/** One bit per row for each layer with a rule, one layer after the other. Null when no kernel can test one. */
export function* findPlannedRows({ layers }: StylePlan, rowCount: number): RowWork<Uint32Array<ArrayBuffer> | null> {
  const kernels = layers.flatMap(({ rows }) => rows ?? []);
  const words = Math.ceil(rowCount / 32);
  const marks = new Uint32Array(kernels.length * words);
  for (const [index, kernel] of kernels.entries()) {
    const runner = createRowRunner(kernel);
    if (runner === null) return null;
    for (let start = 0; start < rowCount; start += TEST_ROWS) {
      runner.run(start, Math.min(rowCount, start + TEST_ROWS), marks, index * words + start / 32);
      yield;
    }
  }
  return marks;
}
