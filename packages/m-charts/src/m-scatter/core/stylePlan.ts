import {
  createRowPainter, createRowRunner, type KernelNumbers, type KernelRamp, type NumberKernel, type PaintSteps, type RowKernel,
} from '../../plot-engine/core/rowKernels.js';
import { createSharedArray } from '../../plot-engine/core/rowKernelThreads.js';
import { findJoinedRamps } from '../../plot-engine/core/joinedRamps.js';
import type { RowWork } from '../../plot-engine/core/rowWork.js';
import { getColorPainting, getFormPainting } from './pointStyles.js';
import type { FastScatterPointColumns } from './types.js';

/** Rows whose rules are tested at once, in a few milliseconds. All cores only help with this many. */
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
  | {
    /** Only rows after its start have it, see `findJoinedRamps`. */
    readonly isJoined?: boolean;
    readonly op: 'ramp'; readonly ramp: KernelRamp; readonly values: KernelNumbers | NumberKernel;
  }
  /** The column has the bits. In colors, red can be the first byte. */
  | { readonly isRedFirst?: boolean; readonly op: 'bits'; readonly values: Uint32Array }
);

/** How the words of `createColorPacker` or `createFormPacker` follow from columns and rules, for shaders that work them out. */
export interface StylePlan {
  /** What the rows start with: a color as in 0xRRGGBBAA and an opacity, or a shape, a rotation and a size. Numbers are the bits of 32-bit floats. */
  readonly bases: readonly number[];
  readonly isColor: boolean;
  readonly layers: readonly StyleLayer[];
}

const FULL_OPACITY: PaintSteps = { base: 0x3f80_0000, paints: [] };

/** Null for columns that only the page can read. */
export function planColors(columns: FastScatterPointColumns): StylePlan | null {
  const painting = getColorPainting(columns);
  return painting && createPlan([painting, painting.fade ?? FULL_OPACITY], true, painting.isBaseRedFirst);
}

/** Null for columns that only the page can read. */
export function planForms(columns: FastScatterPointColumns): StylePlan | null {
  const painting = getFormPainting(columns);
  return painting && createPlan([painting.shape, painting.rotation, painting.size], false);
}

function createPlan(channels: readonly PaintSteps[], isColor: boolean, isRedFirst = false): StylePlan | null {
  const layers: StyleLayer[] = [];
  for (const [channel, { base, paints }] of channels.entries()) {
    if (typeof base !== 'number') layers.push({ channel, isRedFirst: channel === 0 && isRedFirst, op: 'bits', values: base });
    const simple = paints.map((paint) => paint.op === 'cells' ? paint : { ...paint, rows: simplify(paint.rows) });
    const joined = findJoinedRamps(simple);
    for (const [index, paint] of simple.entries()) {
      if (paint.op === 'cells') return null;
      const isJoined = joined[index]!;
      const rows = isJoined || paint.rows.op === 'all' ? undefined : paint.rows;
      layers.push(paint.op === 'formula' ? { channel, isJoined, op: 'ramp', ramp: paint.ramp, rows, values: paint.number }
        : paint.op === 'ramp' ? { ...paint, channel, isJoined, rows } : { ...paint, channel, rows });
    }
  }
  return { bases: channels.map(({ base }) => typeof base === 'number' ? base : 0), isColor, layers };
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
  const all = { op: 'all' } as const;
  const { values } = layer;
  if (layer.op === 'ramp' && !('op' in values)) {
    // The smallest or the largest value has the largest size.
    const runner = createRowRunner({ arg: all, op: 'measure', values })!;
    const range = { max: -Infinity, min: Infinity };
    for (let start = 0; start < rowCount; start += TEST_ROWS) {
      const { max, min } = runner.run(start, Math.min(rowCount, start + TEST_ROWS)).ranges[0]!;
      range.max = Math.max(range.max, max);
      range.min = Math.min(range.min, min);
      yield;
    }
    const ends = Float32Array.of(0, 0);
    createRowPainter({ base: 0, paints: [{ op: 'ramp', ramp: layer.ramp, rows: all, values: Float64Array.of(range.min, range.max) }] })!.paint(0, 2, new Uint32Array(ends.buffer));
    return findLargest(ends);
  }
  const isGiven = layer.op === 'bits';
  const words = isGiven ? layer.values : createSharedArray(Uint32Array, Math.min(rowCount, TEST_ROWS), rowCount);
  const painter = isGiven ? null : createRowPainter({ base: 0, paints: [{ number: values as NumberKernel, op: 'formula', ramp: layer.ramp, rows: all }] });
  const sizes = new Float32Array(words.buffer, words.byteOffset, words.length);
  // Sizes of the rows themselves need no kernel for anything else.
  const runner = createRowRunner({ arg: all, op: 'measure', values: sizes });
  let largest = 0;
  for (let start = 0; start < rowCount; start += TEST_ROWS) {
    const end = Math.min(rowCount, start + TEST_ROWS);
    painter?.paint(start, end, words, 0);
    const [first, last] = isGiven ? [start, end] : [0, end - start];
    const range = runner?.run(first, last).ranges[0];
    // Some sizes can be infinite.
    largest = Math.max(largest, range?.finiteCount === last - first ? range.max : findLargest(sizes.subarray(first, last)));
    yield;
  }
  return largest;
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
