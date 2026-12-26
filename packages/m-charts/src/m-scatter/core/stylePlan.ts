import { createRowRunner, type KernelNumbers, type KernelRamp, type RowKernel } from '../../plot-engine/core/rowKernels.js';
import type { RowWork } from '../../plot-engine/core/rowWork.js';
import { getStylePainting, type XyStyleColumn } from '../../xy-plot/core/styleColumns.js';
import { DEFAULT_POINT_SIZE, hasColumn, type StyleColumns } from './pointStyles.js';

/** Rows whose rules are tested at once, in a few milliseconds. */
const TEST_ROWS = 2 ** 22;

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
  | { readonly op: 'ramp'; readonly ramp: KernelRamp; readonly values: KernelNumbers }
  /** The column has the bits. In colors, red can be the first byte. */
  | { readonly isRedFirst?: boolean; readonly op: 'bits'; readonly values: Float32Array | Uint8Array | Uint32Array }
);

/** How the words of `createColorPacker` or `createFormPacker` follow from columns and rules, for shaders that work them out. */
export interface StylePlan {
  /** What the rows start with: a color as in 0xRRGGBBAA and the bits of an opacity, or a shape and the bits of a rotation and a size. */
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
    planColumn(columns, 'shape', 0, 0, () => readNumbers(columns, 'shape', 0, rowCount)),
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

function readNumbers(columns: StyleColumns, key: 'opacity' | 'rotation' | 'rotationRadians' | 'shape' | 'size', channel: number, rowCount: number): StyleLayer | null {
  const values = columns[key]!;
  return (key === 'shape' ? values instanceof Uint8Array : values instanceof Float32Array) && values.length >= rowCount
    ? { channel, op: 'bits', values: values.subarray(0, rowCount) } : null;
}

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
    const rows = simplify(paint.rows);
    layers.push({ ...paint, channel, rows: rows.op === 'all' ? undefined : rows });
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
export function getLargestPlannedSize({ bases, layers }: StylePlan): number {
  const toNumber = (bits: number) => new Float32Array(Uint32Array.of(bits).buffer)[0]!;
  return layers.filter(({ channel }) => channel === 2).reduce((largest, layer) => {
    const sizes = layer.op === 'constant' ? [toNumber(layer.value)] : layer.op === 'codes' ? Array.from(layer.palette, toNumber)
      : layer.op === 'ramp' ? getRampEnds(layer.ramp, layer.values) : [measure(layer.values)?.max ?? 0];
    return sizes.reduce((max, size) => size > max ? size : max, largest);
  }, Math.max(0, toNumber(bases[2]!)));
}

function getRampEnds({ isClamped, span, start, to }: KernelRamp, values: KernelNumbers): number[] {
  if (!('numbers' in to)) return [];
  const { max, min, numbers: [first, last] } = to;
  // Without a clamp, only the rows tell how far it goes.
  const range = isClamped ? undefined : measure(values);
  const positions = isClamped ? [0, 1] : range === undefined ? [] : [range.min, range.max].map((value) => (value - start) / span);
  return positions.map((position) => Math.fround(Math.min(max, Math.max(min, first + (last - first) * position))));
}

function measure(values: KernelNumbers): { readonly max: number; readonly min: number } | undefined {
  const range = createRowRunner({ arg: { op: 'all' }, op: 'measure', values })?.run(0, values.length).ranges[0];
  if (range === undefined) {
    let [max, min] = [-Infinity, Infinity];
    for (const value of values) if (value - value === 0) [max, min] = [Math.max(max, value), Math.min(min, value)];
    return min <= max ? { max, min } : undefined;
  }
  return range.min <= range.max ? range : undefined;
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
