import {
  createKernelZones, createRowRunner, type KernelZones, type RowKernel, type RowRunner,
} from '../../plot-engine/core/rowKernels.js';
import { POLYGON_CELL_INSIDE, type PolygonGrid, type PolygonOutline } from './polygonGrid.js';
import { countBits } from './rowMask.js';
import type { ClientDataValue } from './types.js';

/**
 * Tests over whole columns, one block of rows at a time. Every step is a short
 * loop over numbers that stay in the first cache level, as in vectorized
 * database engines (Boncz et al., "MonetDB/X100: Hyper-Pipelining Query Execution",
 * CIDR 2005, https://ir.cwi.nl/pub/16497). Where a test has a kernel, it runs in
 * WebAssembly instead. Browsers without it, and rare tests, take the loops here.
 */
export const BLOCK_ROWS = 2048;
export const BLOCK_WORDS = BLOCK_ROWS / 32;

/** Writes one bit for each of `count` rows from `start` on. Bits past `count` are zero. */
export interface BlockTest {
  (start: number, count: number, out: Uint32Array, at: number): void;
  /** Marks the same rows. */
  readonly kernel?: RowKernel;
}
/** Copies `count` values from row `start` on. Rows without a finite number are NaN or infinite. */
export interface BlockReader {
  (start: number, count: number, out: Float64Array): void;
  /** The array with exactly these values. */
  readonly values?: NumberArray;
}

export type NumberArray =
  | Float32Array | Float64Array | Int8Array | Int16Array | Int32Array
  | Uint8Array | Uint8ClampedArray | Uint16Array | Uint32Array;

export function isNumberArray(values: unknown): values is NumberArray {
  return ArrayBuffer.isView(values) && !(values instanceof DataView) &&
    !(values instanceof BigInt64Array) && !(values instanceof BigUint64Array);
}

/** Reads any column. The copy gives every loop the same kind of array, whatever the column has. */
export function createBlockReader(values: ArrayLike<ClientDataValue>): BlockReader {
  if (!isNumberArray(values)) return createRowReader((row) => values[row]);
  const read: BlockReader = (start, count, out) => { out.set(values.subarray(start, start + count)); };
  return Object.assign(read, { values });
}

export function withKernel(test: BlockTest, kernel: RowKernel | undefined): BlockTest {
  return kernel === undefined ? test : Object.assign(test, { kernel });
}

/** The kernels of several tests, or undefined when one of them has none. */
export function getKernels(tests: readonly BlockTest[]): readonly RowKernel[] | undefined {
  const kernels = tests.map(({ kernel }) => kernel);
  return kernels.includes(undefined) ? undefined : kernels as readonly RowKernel[];
}

export function createRowReader(read: (row: number) => ClientDataValue): BlockReader {
  return (start, count, out) => {
    for (let index = 0; index < count; index += 1) {
      const value = read(start + index);
      out[index] = typeof value === 'number' ? value : typeof value === 'bigint' ? Number(value) : NaN;
    }
  };
}

/** Clears the bits past `count` in the last word of a block. */
function trimBlock(count: number, out: Uint32Array, at: number): void {
  if (count % 32 !== 0) out[at + (count >>> 5)]! &= 0xffff_ffff >>> (32 - count % 32);
}

export function fillBlock(count: number, out: Uint32Array, at: number, active: boolean): void {
  out.fill(active ? 0xffff_ffff : 0, at, at + Math.ceil(count / 32));
  if (active) trimBlock(count, out, at);
}

function invertBlock(count: number, out: Uint32Array, at: number): void {
  for (let word = at, end = at + Math.ceil(count / 32); word < end; word += 1) out[word] = ~out[word]!;
  trimBlock(count, out, at);
}

function intersectBlock(count: number, out: Uint32Array, at: number, words: Uint32Array): void {
  for (let word = 0; word < Math.ceil(count / 32); word += 1) out[at + word]! &= words[word]!;
}

function countBlock(count: number, out: Uint32Array, at: number): number {
  let sum = 0;
  for (let word = at, end = at + Math.ceil(count / 32); word < end; word += 1) sum += countBits(out[word]!);
  return sum;
}

export function isBlockEmpty(count: number, out: Uint32Array, at: number): boolean {
  let bits = 0;
  for (let word = at, end = at + Math.ceil(count / 32); word < end; word += 1) bits |= out[word]!;
  return bits === 0;
}

// Comparisons as numbers instead of branches, which a processor would guess wrong for half of the rows.
const bit = (value: boolean) => value as unknown as number;

/** Rows from `min` to `max`, both included. */
export function writeRange(
  values: Float64Array, count: number, min: number, max: number, out: Uint32Array, at: number,
): void {
  for (let row = 0, word = at; row < count; word += 1) {
    let bits = 0;
    for (let shift = 0; shift < 32; shift += 4, row += 4) {
      const a = values[row]!;
      const b = values[row + 1]!;
      const c = values[row + 2]!;
      const d = values[row + 3]!;
      bits |= ((bit(a >= min) & bit(a <= max)) | (bit(b >= min) & bit(b <= max)) << 1 |
        (bit(c >= min) & bit(c <= max)) << 2 | (bit(d >= min) & bit(d <= max)) << 3) << shift;
    }
    out[word] = bits;
  }
  trimBlock(count, out, at);
}

/** Rows with a value inside at least one of the ranges, both ends included. */
export function findRowsInRanges(
  values: ArrayLike<ClientDataValue>, rowCount: number, ranges: readonly { readonly max: number; readonly min: number }[],
): Uint32Array {
  const rows = new Uint32Array(Math.ceil(rowCount / 32));
  const block = new Float64Array(BLOCK_ROWS);
  const words = new Uint32Array(BLOCK_WORDS);
  const read = createBlockReader(values);
  for (let start = 0; start < rowCount; start += BLOCK_ROWS) {
    const count = Math.min(BLOCK_ROWS, rowCount - start);
    read(start, count, block);
    for (const { max, min } of ranges) {
      writeRange(block, count, min, max, words, 0);
      for (let word = 0; word < Math.ceil(count / 32); word += 1) rows[(start >>> 5) + word]! |= words[word]!;
    }
  }
  return rows;
}

/** Rows whose left value is less than the right one, or with `equal` not greater. */
export function writeLess(
  left: Float64Array, right: Float64Array, count: number, equal: boolean, out: Uint32Array, at: number,
): void {
  for (let row = 0, word = at; row < count; word += 1) {
    let bits = 0;
    if (equal) for (let shift = 0; shift < 32; shift += 1, row += 1) bits |= bit(left[row]! <= right[row]!) << shift;
    else for (let shift = 0; shift < 32; shift += 1, row += 1) bits |= bit(left[row]! < right[row]!) << shift;
    out[word] = bits;
  }
  trimBlock(count, out, at);
}

/** Rows whose code is marked in `marks`, which has an entry for every code. */
export function writeCodes(
  codes: Uint16Array, count: number, marks: Uint8Array, out: Uint32Array, at: number,
): void {
  for (let row = 0, word = at; row < count; word += 1) {
    let bits = 0;
    for (let shift = 0; shift < 32; shift += 4, row += 4) {
      bits |= (marks[codes[row]!]! | marks[codes[row + 1]!]! << 1 | marks[codes[row + 2]!]! << 2 |
        marks[codes[row + 3]!]! << 3) << shift;
    }
    out[word] = bits;
  }
  trimBlock(count, out, at);
}

/**
 * Rows whose step is marked with one, and those in steps marked with two that
 * pass the test. Rows with the step -1 never match.
 */
export function markSteps(steps: Int16Array | Int32Array, marks: Uint8Array, matches: (row: number) => boolean): Uint32Array {
  const rows = new Uint32Array(Math.ceil(steps.length / 32));
  const block = new Int32Array(BLOCK_ROWS);
  const words = new Uint32Array(BLOCK_WORDS);
  // The step -1 comes first.
  const inside = new Uint8Array(marks.length + 1);
  const tested = new Uint8Array(marks.length + 1);
  marks.forEach((mark, step) => {
    inside[step + 1] = Number(mark === 1);
    tested[step + 1] = Number(mark === 2);
  });
  const isTested = tested.includes(1);
  for (let start = 0; start < steps.length; start += BLOCK_ROWS) {
    const count = Math.min(BLOCK_ROWS, steps.length - start);
    block.set(steps.subarray(start, start + count));
    writeSteps(block, count, inside, rows, start >>> 5);
    if (!isTested) continue;
    writeSteps(block, count, tested, words, 0);
    for (let word = 0; word < Math.ceil(count / 32); word += 1) {
      for (let bits = words[word]!; bits !== 0; bits &= bits - 1) {
        const lowest = bits & -bits;
        if (matches(start + word * 32 + 31 - Math.clz32(lowest))) rows[(start >>> 5) + word]! |= lowest;
      }
    }
  }
  return rows;
}

function writeSteps(steps: Int32Array, count: number, marks: Uint8Array, out: Uint32Array, at: number): void {
  for (let row = 0, word = at; row < count; word += 1) {
    let bits = 0;
    for (let shift = 0; shift < 32; shift += 4, row += 4) {
      bits |= (marks[steps[row]! + 1]! | marks[steps[row + 1]! + 1]! << 1 | marks[steps[row + 2]! + 1]! << 2 |
        marks[steps[row + 3]! + 1]! << 3) << shift;
    }
    out[word] = bits;
  }
  trimBlock(count, out, at);
}

/** Rows whose value is one of the integers in `members`, a bit for each from zero on. */
export function writeMembers(
  values: Float64Array, count: number, members: Uint32Array, out: Uint32Array, at: number,
): void {
  const size = members.length * 32;
  for (let row = 0, word = at; row < count; word += 1) {
    let bits = 0;
    for (let shift = 0; shift < 32; shift += 1, row += 1) {
      const value = values[row]!;
      const id = value >>> 0;
      if (id === value && id < size) bits |= (members[id >>> 5]! >>> (id & 31) & 1) << shift;
    }
    out[word] = bits;
  }
  trimBlock(count, out, at);
}

/**
 * Rows in `out` that are inside a polygon. Cells of the grid decide all of them
 * but the ones next to a side, which `isInside` tests.
 */
export function writePolygon(
  x: Float64Array, y: Float64Array, count: number, { cells, cellHeight, cellWidth, minX, minY, size }: PolygonGrid,
  isInside: (x: number, y: number) => boolean, out: Uint32Array, at: number,
): void {
  // The cells along the border of the grid are outside, so they can stand for everything beyond.
  const last = size - 1;
  for (let row = 0, word = at; row < count; word += 1) {
    let inside = 0;
    let edge = 0;
    for (let shift = 0; shift < 32; shift += 1, row += 1) {
      const column = Math.max(0, Math.min(last, (x[row]! - minX) / cellWidth)) | 0;
      const line = Math.max(0, Math.min(last, (y[row]! - minY) / cellHeight)) | 0;
      const cell = cells[line * size + column]!;
      inside |= (cell & POLYGON_CELL_INSIDE) << shift;
      edge |= (cell >>> 1) << shift;
    }
    out[word]! &= inside | testRows(x, y, row - 32, edge & out[word]!, isInside);
  }
}

/** Tests the marked rows one by one, and returns the ones that pass. `first` is the row of the lowest bit. */
function testRows(
  x: Float64Array, y: Float64Array, first: number, bits: number, isInside: (x: number, y: number) => boolean,
): number {
  let passed = 0;
  while (bits !== 0) {
    const lowest = bits & -bits;
    const row = first + 31 - Math.clz32(lowest);
    bits ^= lowest;
    if (isInside(x[row]!, y[row]!)) passed |= lowest;
  }
  return passed;
}

/**
 * The smallest and largest finite value of every block. A test can skip or
 * accept whole blocks with them, above all in columns with some order, such as
 * times (Moerkotte, Small Materialized Aggregates, VLDB 1998).
 */
export type ColumnZones = KernelZones;

export function createColumnZones(length: number, read: BlockReader): ColumnZones {
  const known = read.values && createKernelZones(read.values);
  if (known) return known;
  const blockCount = Math.ceil(length / BLOCK_ROWS);
  const zones = { max: new Float64Array(blockCount), min: new Float64Array(blockCount), rows: BLOCK_ROWS, whole: new Uint8Array(blockCount) };
  const block = new Float64Array(BLOCK_ROWS);
  const found = new Float64Array(2);
  for (let index = 0; index < blockCount; index += 1) {
    const count = Math.min(BLOCK_ROWS, length - index * BLOCK_ROWS);
    read(index * BLOCK_ROWS, count, block);
    zones.whole[index] = bit(measureBlock(block, count, found) === count);
    zones.min[index] = found[0]!;
    zones.max[index] = found[1]!;
  }
  return zones;
}

/** Writes the smallest and largest finite value to `found` and returns how many are finite. */
function measureBlock(values: Float64Array, count: number, found: Float64Array): number {
  let min = Infinity;
  let max = -Infinity;
  let finiteCount = 0;
  for (let row = 0; row < count; row += 1) {
    // Infinite values become no numbers, which no comparison accepts.
    const value = values[row]! * 0 + values[row]!;
    if (value < min) min = value;
    if (value > max) max = value;
    finiteCount += bit(value === value);
  }
  found[0] = min;
  found[1] = max;
  return finiteCount;
}

/** Turns the values of unmarked rows into no numbers. */
const FACTORS = Float64Array.of(NaN, 1);

/** The smallest and largest finite value of the marked rows, or undefined. Rows without a finite value in `other` do not count. */
export function measureColumn(
  length: number, read: BlockReader, mask?: Uint32Array, other?: BlockReader,
): { readonly max: number; readonly min: number } | undefined {
  if (read.values !== undefined && (other === undefined || other.values !== undefined)) {
    const rows: RowKernel[] = mask === undefined ? [] : [{ mask, op: 'mask' }];
    if (other !== undefined) rows.push({ max: Number.MAX_VALUE, min: -Number.MAX_VALUE, op: 'range', values: other.values! });
    const range = createRowRunner({ arg: { args: rows, op: 'and' }, op: 'measure', values: read.values })?.run(0, length).ranges[0];
    if (range !== undefined) return range.count > 0 ? { max: range.max, min: range.min } : undefined;
  }
  const values = new Float64Array(BLOCK_ROWS);
  const others = new Float64Array(BLOCK_ROWS);
  const found = new Float64Array(2);
  let min = Infinity;
  let max = -Infinity;
  for (let start = 0; start < length; start += BLOCK_ROWS) {
    const count = Math.min(BLOCK_ROWS, length - start);
    if (mask !== undefined && isBlockEmpty(count, mask, start >>> 5)) continue;
    read(start, count, values);
    if (mask !== undefined) {
      for (let row = 0, word = start >>> 5; row < count; word += 1) {
        const bits = mask[word]!;
        if (bits === 0xffff_ffff) row += 32;
        else for (let shift = 0; shift < 32; shift += 1, row += 1) values[row]! *= FACTORS[bits >>> shift & 1]!;
      }
    }
    if (other !== undefined) {
      other(start, count, others);
      for (let row = 0; row < count; row += 1) values[row]! += others[row]! * 0;
    }
    measureBlock(values, count, found);
    min = Math.min(min, found[0]!);
    max = Math.max(max, found[1]!);
  }
  return min <= max ? { max, min } : undefined;
}

/** Rows from `min` to `max`, both finite and included. */
export function createRangeTest(
  read: BlockReader, min: number, max: number, zones?: ColumnZones,
): BlockTest {
  const values = new Float64Array(BLOCK_ROWS);
  const range = { max, min, zones };
  return withKernel((start, count, out, at) => {
    const inside = compareZone(range, start);
    if (inside !== ZONE_SOME) return fillBlock(count, out, at, inside === ZONE_ALL);
    read(start, count, values);
    writeRange(values, count, min, max, out, at);
  }, createRangeKernel(read, range));
}

function createRangeKernel(read: BlockReader, { max, min, zones }: Omit<ShapeColumn, 'read'>): RowKernel | undefined {
  return read.values && { max, min, op: 'range', values: read.values, zones };
}

export interface ShapeColumn {
  readonly max: number;
  readonly min: number;
  readonly read: BlockReader;
  readonly zones?: ColumnZones;
}

/** Counts the rows inside the X range, whether they are inside the shape or not. */
export interface ShapeSearch {
  candidateCount: number;
  /** Marks rows from `from`, which starts at a block, to `to`. */
  run(from: number, to: number, out: Uint32Array): void;
}

export interface ShapePolygon {
  readonly grid: PolygonGrid | null;
  /** The sides that `isInside` looks at, or null when it looks at all of them. */
  readonly outline: PolygonOutline | null;
  /** The exact test for a row inside the rectangle. */
  isInside(x: number, y: number): boolean;
}

/** Rows inside a rectangle, or inside a polygon that lies in it. */
export function createShapeSearch(x: ShapeColumn, y: ShapeColumn, polygon?: ShapePolygon): ShapeSearch {
  const kernel = createShapeKernel(x, y, polygon);
  const runner = kernel && createRowRunner(kernel);
  if (runner) {
    const search: ShapeSearch = {
      candidateCount: 0,
      run(from, to, out) { search.candidateCount += runner.run(from, to, out).count; },
    };
    return search;
  }
  const search: ShapeSearch = {
    candidateCount: 0,
    run(from, to, out) { runLoops(test, from, to, out); },
  };
  const test = createShapeLoop(x, y, polygon, (count) => { search.candidateCount += count; });
  return search;
}

export function createShapeTest(x: ShapeColumn, y: ShapeColumn, polygon?: ShapePolygon): BlockTest {
  return withKernel(createShapeLoop(x, y, polygon), createShapeKernel(x, y, polygon));
}

function createShapeKernel(x: ShapeColumn, y: ShapeColumn, polygon: ShapePolygon | undefined): RowKernel | undefined {
  const inX = createRangeKernel(x.read, x);
  const inY = createRangeKernel(y.read, y);
  if (inX === undefined || inY === undefined) return undefined;
  const arg: RowKernel = { args: [{ arg: inX, op: 'count' }, inY], op: 'and' };
  if (polygon === undefined) return arg;
  const { grid, outline } = polygon;
  return grid && outline
    ? { arg, op: 'polygon', polygon: { ...grid, outline }, x: x.read.values!, y: y.read.values! } : undefined;
}

function createShapeLoop(
  x: ShapeColumn, y: ShapeColumn, polygon?: ShapePolygon, onCandidates?: (count: number) => void,
): BlockTest {
  const xValues = new Float64Array(BLOCK_ROWS);
  const yValues = new Float64Array(BLOCK_ROWS);
  const words = new Uint32Array(BLOCK_WORDS);
  return (start, count, out, at) => {
    const inX = compareZone(x, start);
    if (inX === ZONE_SOME) {
      x.read(start, count, xValues);
      writeRange(xValues, count, x.min, x.max, out, at);
    } else fillBlock(count, out, at, inX === ZONE_ALL);
    onCandidates?.(countBlock(count, out, at));
    if (isBlockEmpty(count, out, at)) return;
    const inY = compareZone(y, start);
    if (inY === ZONE_NONE) return fillBlock(count, out, at, false);
    if (polygon === undefined && inY === ZONE_ALL) return;
    y.read(start, count, yValues);
    if (polygon === undefined || inY === ZONE_SOME) {
      writeRange(yValues, count, y.min, y.max, words, 0);
      intersectBlock(count, out, at, words);
      if (polygon === undefined) return;
    }
    if (inX === ZONE_ALL) x.read(start, count, xValues);
    if (polygon.grid !== null) return writePolygon(xValues, yValues, count, polygon.grid, polygon.isInside, out, at);
    for (let word = 0; word < Math.ceil(count / 32); word += 1) {
      out[at + word] = testRows(xValues, yValues, word * 32, out[at + word]!, polygon.isInside);
    }
  };
}

const ZONE_NONE = 0;
const ZONE_SOME = 1;
const ZONE_ALL = 2;

/** How many rows of a block the zones place inside a range. */
function compareZone({ max, min, zones }: Omit<ShapeColumn, 'read'>, start: number): number {
  if (zones === undefined) return ZONE_SOME;
  const block = Math.floor(start / zones.rows);
  const low = zones.min[block]!;
  const high = zones.max[block]!;
  return high < min || low > max ? ZONE_NONE : low >= min && high <= max && zones.whole[block] === 1 ? ZONE_ALL : ZONE_SOME;
}

/** Rows that pass all tests. The later ones only look at blocks that still have rows. */
export function createAllTest(tests: readonly BlockTest[]): BlockTest {
  if (tests.length === 1) return tests[0]!;
  const words = new Uint32Array(BLOCK_WORDS);
  const args = getKernels(tests);
  return withKernel((start, count, out, at) => {
    if (tests.length === 0) fillBlock(count, out, at, true);
    for (let index = 0; index < tests.length; index += 1) {
      if (index === 0) tests[index]!(start, count, out, at);
      else {
        if (isBlockEmpty(count, out, at)) return;
        tests[index]!(start, count, words, 0);
        intersectBlock(count, out, at, words);
      }
    }
  }, args && { args, op: 'and' });
}

export function createAnyTest(tests: readonly BlockTest[]): BlockTest {
  if (tests.length === 1) return tests[0]!;
  const words = new Uint32Array(BLOCK_WORDS);
  const args = getKernels(tests);
  return withKernel((start, count, out, at) => {
    fillBlock(count, out, at, false);
    for (const test of tests) {
      test(start, count, words, 0);
      for (let word = 0; word < Math.ceil(count / 32); word += 1) out[at + word]! |= words[word]!;
    }
  }, args && { args, op: 'or' });
}

export function createNotTest(test: BlockTest): BlockTest {
  return withKernel((start, count, out, at) => {
    test(start, count, out, at);
    invertBlock(count, out, at);
  }, test.kernel && { arg: test.kernel, op: 'not' });
}

/** For tests that only exist row by row. */
export function createRowwiseTest(matches: (row: number) => boolean): BlockTest {
  return (start, count, out, at) => {
    for (let row = 0, word = at; row < count; word += 1) {
      let bits = 0;
      for (const end = Math.min(count, row + 32); row < end; row += 1) bits |= bit(matches(start + row)) << (row & 31);
      out[word] = bits;
    }
  };
}

/** Runs a test over rows from `from` to `to`, which starts at a block. */
export function runBlocks(test: BlockTest, from: number, to: number, out: Uint32Array): void {
  const runner: RowRunner | null | undefined = test.kernel && createRowRunner(test.kernel);
  if (runner) runner.run(from, to, out);
  else runLoops(test, from, to, out);
}

function runLoops(test: BlockTest, from: number, to: number, out: Uint32Array): void {
  for (let start = from; start < to; start += BLOCK_ROWS) test(start, Math.min(BLOCK_ROWS, to - start), out, start >>> 5);
}
