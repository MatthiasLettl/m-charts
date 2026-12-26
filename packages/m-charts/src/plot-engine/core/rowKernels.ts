import { decodeBase64 } from './aggregationWasm.js';
import {
  checkZones, compile, KERNEL_ROWS, TABLE_AT, planTally, TALLY_TABLES, TYPES, typeOf, type CellPainting, type KernelNumbers, type KernelProgram,
  type KernelSteps, type KernelZones, type LineCounting, type NumberCounting, type RowCounting, type RowKernel, type RowPacking, type RowWriting,
} from './rowKernelProgram.js';
import { ROW_KERNELS_WASM_BASE64 } from './rowKernelsBinary.js';
import { createArrayLike, isShared, runOnOtherThreads, runOnThreads } from './rowKernelThreads.js';

export {
  BINARY_STEPS, KERNEL_ROWS, UNARY_STEPS, type CellPaint, type CellPainting, type CodePaint, type KernelCells, type KernelEntries, type KernelNumbers, type KernelZones, type LineCounting,
  type NumberKernel, type RowCounting, type RowKernel, type RowPaint, type RowPainting, type RowWriting,
} from './rowKernelProgram.js';

/**
 * Tests over whole columns in WebAssembly, for as many rows per instruction as
 * the processor allows. `packages/m-charts-kernels` has the code.
 */

const SLOT_BYTES = KERNEL_ROWS * 8;
/** A loop is done with fewer rows before WebAssembly has started. */
export const MIN_KERNEL_ROWS = 2 ** 12;

export interface KernelModule {
  readonly module: WebAssembly.Module;
  /** Where programs start in the memory of every instance. */
  readonly base: number;
  readonly columns: number;
  /** Where the number of the first row of a block goes. */
  readonly first: number;
  readonly found: number;
  readonly mask: number;
  readonly numbers: number;
  readonly painted: number;
}

interface Kernels extends KernelModule {
  readonly memory: WebAssembly.Memory;
  run(ops: number, count: number, rows: number): number;
  /** Is called for each column that a block needs. */
  load: (slot: number) => void;
  /** The one that is in the memory. */
  program?: KernelProgram;
}

let kernels: Kernels | null | undefined;

function getKernels(): Kernels | null {
  if (kernels !== undefined) return kernels;
  try {
    kernels = createKernels(new WebAssembly.Module(decodeBase64(ROW_KERNELS_WASM_BASE64)));
  } catch {
    // An old browser, or a page whose rules do not allow WebAssembly.
    kernels = null;
  }
  return kernels;
}

function createKernels(module: WebAssembly.Module): Kernels {
  const instance = new WebAssembly.Instance(module, { host: { load: (slot: number) => { engine.load(slot); } } });
  const { columns, first, found, mask, memory, numbers, painted, program, run } = instance.exports as Pick<Kernels, 'memory' | 'run'> &
    Record<'columns' | 'first' | 'found' | 'mask' | 'numbers' | 'painted' | 'program', () => number>;
  const engine: Kernels = {
    base: Math.ceil(program() / 16) * 16, columns: columns(), first: first(), found: found(), load: () => {}, mask: mask(), memory, module,
    numbers: numbers(), painted: painted(), run,
  };
  return engine;
}

/** Whether this browser can run kernels at all. */
export function hasRowKernels(): boolean {
  return getKernels() !== null;
}

export interface KernelResult {
  /** Rows of `count`. */
  readonly count: number;
  readonly markedCount: number;
  /** For each `measure`, from the first to the last. Without a finite value, `min` is larger than `max`. */
  readonly ranges: readonly { readonly finiteCount: number; readonly max: number; readonly min: number }[];
}

/** Runs a kernel over parts of the rows. */
export interface RowRunner {
  /**
   * Marks the rows from `from` to `to` in `out`, which has a bit for every row
   * from zero on. `from` has to be a multiple of 32.
   */
  run(from: number, to: number, out?: Uint32Array): KernelResult;
  /** Other threads look at the rows while the page does something else. Null when they cannot do it. */
  runLater(from: number, to: number): Promise<KernelResult | null>;
  /** An empty mask, in shared memory if a tested column is. Then all cores can also use the mask. */
  createMask(rowCount: number): Uint32Array;
}

/** Null when this browser or this kernel needs the slower way. */
export function createRowRunner(kernel: RowKernel): RowRunner | null {
  const run = prepare(kernel);
  return run && {
    createMask: (rowCount) => createArrayLike(Uint32Array, Math.ceil(rowCount / 32), run.columns.find(isShared)),
    run: (from, to, out) => sumBlocks(run(from, to, out && { at: from >>> 5, out, place: 'mask' })),
    async runLater(from, to) {
      const blocks = await run.later(from, to);
      return blocks && sumBlocks(blocks);
    },
  };
}

function sumBlocks({ results, stride }: BlockResults): KernelResult {
  let count = 0;
  let markedCount = 0;
  const ranges = Array.from({ length: (stride - 2) / 3 }, () => ({ finiteCount: 0, max: -Infinity, min: Infinity }));
  for (let at = 0; at < results.length; at += stride) {
    markedCount += results[at]!;
    count += results[at + 1]!;
    ranges.forEach((range, index) => {
      range.min = Math.min(range.min, results[at + 2 + index * 3]!);
      range.max = Math.max(range.max, results[at + 3 + index * 3]!);
      range.finiteCount += results[at + 4 + index * 3]!;
    });
  }
  return { count, markedCount, ranges };
}

/** How many rows of each block a mask marks. */
export function countMaskBlocks(mask: Uint32Array): Uint32Array | null {
  const run = prepare({ mask, op: 'mask' });
  if (run === null) return null;
  const { results, stride } = run(0, mask.length * 32);
  return Uint32Array.from({ length: results.length / stride }, (_, block) => results[block * stride]!);
}

export interface RowPainter {
  /** Writes the rows from `from`, a multiple of 32, to `to`. The first one goes to `at`, which is `from` unless given. */
  paint(from: number, to: number, out: Uint32Array, at?: number): void;
}

const PAINTED_ROWS = KERNEL_ROWS * 128;

/** Null when this browser or this painting needs the slower way. */
export function createRowPainter(painting: CellPainting): RowPainter | null {
  const run = prepare(painting);
  return run && {
    paint(from, to, out, at = from) {
      // Workers write to shared memory first, which should not get as large as all rows.
      for (let start = from; start < to; start += PAINTED_ROWS) {
        const end = Math.min(to, start + PAINTED_ROWS);
        run(start, end, { at: at + start - from, out, place: 'painted' });
      }
    },
  };
}

export interface RowPacker {
  /**
   * Writes the rows from `from`, a multiple of 32, to `to` into `out`, two rows per word and the first one at its start.
   * Returns whether a position had to move to an end.
   */
  pack(from: number, to: number, out: Uint32Array): boolean;
}

/** Null when this browser needs the slower way. */
export function createRowPacker(steps: KernelSteps): RowPacker | null {
  const run = prepare({ steps });
  return run && {
    pack(from, to, out) {
      const { results, stride } = run(from, to, { at: 0, out: new Uint16Array(out.buffer, out.byteOffset, out.length * 2), place: 'painted' });
      return results.some((moved, at) => at % stride === 1 && moved > 0);
    },
  };
}

/** Counts lines in the memory of its own module, so that a table stays there from step to step. */
export interface LineCounter {
  /** A table without lines. The one before is gone. */
  clear(length: number): Int32Array;
  /** Adds the rows from `from`, a multiple of 32, to `to`. Null for colors with too many rules. */
  prepare(lines: LineCounting): ((from: number, to: number) => void) | null;
}

/** Null when this browser needs the slower way. */
export function createLineCounter(): LineCounter | null {
  const module = getKernels()?.module;
  if (module === undefined) return null;
  const engine = createKernels(module);
  const at = engine.base + TABLE_AT;
  let table = new Int32Array(0);
  return {
    clear(length) {
      reserve(engine, at + length * 4);
      table = new Int32Array(engine.memory.buffer, at, length);
      return table.fill(0);
    },
    prepare(lines) {
      const run = prepare(lines, engine);
      return run && ((from, to) => { run(from, to, undefined, table); });
    },
  };
}

export interface NumberCounter {
  /** Counts from `from`, a multiple of 32, to `to`. The next work of a kernel overwrites the result. */
  count(from: number, to: number): Int32Array;
  /** See `RowCounter`. Nothing overwrites this result. */
  countLater(from: number, to: number): Promise<Int32Array | null>;
}

/** Null when this browser needs the slower way. */
export function createNumberCounter(counting: NumberCounting): NumberCounter | null {
  const engine = getKernels();
  const run = prepare(counting);
  const length = 256 ** counting.counted.BYTES_PER_ELEMENT;
  if (engine === null || run === null || !reserve(engine, engine.base + TABLE_AT + length * 4)) return null;
  return {
    count(from, to) {
      const table = new Int32Array(engine.memory.buffer, engine.base + TABLE_AT, length).fill(0);
      run(from, to, undefined, table);
      return table;
    },
    async countLater(from, to) {
      const table = new Int32Array(length);
      return await run.later(from, to, table) && table;
    },
  };
}

/**
 * Writes a number for each row, see `RowWriting`. Returns how many of them are
 * in `rows`, and for codes how many numbers stay the same. Null when this
 * browser or this calculation needs the slower way.
 */
export function writeRows(
  writing: RowWriting, rowCount: number, out: Float64Array | Uint8Array | Uint16Array,
): { readonly count: number; readonly markedCount: number } | null {
  const run = prepare(writing);
  if (run === null) return null;
  const { results, stride } = run(0, rowCount, { at: 0, out, place: writing.codes ? 'painted' : 'numbers' });
  let count = 0;
  let markedCount = 0;
  for (let at = 0; at < results.length; at += stride) {
    markedCount += results[at]!;
    count += results[at + 1]!;
  }
  return { count, markedCount };
}

/** Cell zero stays empty. */
export interface RowCounts {
  /** All classes of a cell, one cell after the other. */
  readonly counts: Uint32Array;
  /** The first row with the smallest value of each class in each cell. Both are empty without classes. */
  readonly firstRows: Uint32Array;
  readonly firstValues: Float64Array;
  /** By cell, empty without marked rows. */
  readonly marked: Uint32Array;
}

export interface RowCounter {
  /** Counts the rows from `from`, a multiple of 32, to `to`. */
  count(from: number, to: number): RowCounts;
  /** Other threads count while the page does something else. Null when they cannot do it. */
  countLater(from: number, to: number): Promise<RowCounts | null>;
}

/** Null when this browser or this counting needs the slower way. */
export function createRowCounter(counting: RowCounting): RowCounter | null {
  const { cells: { starts }, classes, marked } = counting;
  const run = prepare(counting);
  const places = planTally(counting);
  const cellCount = starts.length;
  const classCount = classes?.count ?? 0;
  const add = (tallies: readonly Uint8Array[]) => {
    const result: RowCounts = {
      counts: new Uint32Array(cellCount * (classCount || 1)), firstRows: new Uint32Array(cellCount * classCount),
      firstValues: new Float64Array(cellCount * classCount).fill(Infinity), marked: new Uint32Array(marked === undefined ? 0 : cellCount),
    };
    for (const { buffer, byteOffset } of tallies) {
      const words = new Uint32Array(buffer, byteOffset, places.marked / 4);
      if (classCount > 0) addPlaces(result, words, new Float64Array(buffer, byteOffset, places.marked / 8), classCount);
      else for (let at = TALLY_TABLES; at < words.length; at += 1) result.counts[Math.floor(at / TALLY_TABLES)]! += words[at]!;
      const marks = new Uint32Array(buffer, byteOffset + places.marked, result.marked.length);
      for (let cell = 1; cell < marks.length; cell += 1) result.marked[cell]! += marks[cell]!;
    }
    return result;
  };
  return run && {
    count: (from, to) => add(run(from, to).tallies),
    async countLater(from, to) {
      const job = await run.later(from, to);
      return job && add(job.tallies);
    },
  };
}

/** Adds what a thread has counted, see `PLACE_BYTES`. */
function addPlaces({ counts, firstRows, firstValues }: RowCounts, words: Uint32Array, values: Float64Array, firstPlace: number): void {
  for (let place = firstPlace; place < counts.length; place += 1) {
    const count = words[place * 4 + 2]!;
    if (count === 0) continue;
    counts[place]! += count;
    const value = values[place * 2]!;
    const row = words[place * 4 + 3]!;
    if (value > firstValues[place]! || (value === firstValues[place] && row > firstRows[place]!)) continue;
    firstValues[place] = value;
    firstRows[place] = row;
  }
}

/** The smallest and largest finite value of each block, so that ranges can skip or accept whole blocks. */
export function createKernelZones(values: KernelNumbers): KernelZones | null {
  const run = prepare({ arg: { op: 'all' }, op: 'measure', values });
  if (run === null) return null;
  const { results, stride } = run(0, values.length);
  const count = results.length / stride;
  const zones = { max: new Float64Array(count), min: new Float64Array(count), rows: KERNEL_ROWS, whole: new Uint8Array(count) };
  for (let block = 0; block < count; block += 1) {
    const at = block * stride;
    zones.min[block] = results[at + 2]!;
    zones.max[block] = results[at + 3]!;
    zones.whole[block] = Number(results[at + 4] === Math.min(KERNEL_ROWS, values.length - block * KERNEL_ROWS));
  }
  return zones;
}

/** What each block returned and found: marked rows, counted rows, and three numbers for each measured column. */
interface BlockResults {
  readonly results: Float64Array;
  readonly stride: number;
  /** What each thread counted. */
  readonly tallies: Uint8Array[];
}

/** Where the results go. The first block starts at `at`. */
export interface BlockOutput {
  readonly at: number;
  readonly out: Float64Array | Uint8Array | Uint16Array | Uint32Array;
  /** What to copy. Marks have one word for 32 rows. */
  readonly place: 'mask' | 'numbers' | 'painted';
}

export const getOutputShift = ({ place }: BlockOutput): number => place === 'mask' ? 5 : 0;

/** A program with the rows it runs over. */
export interface BlockJob extends BlockResults {
  readonly from: number;
  readonly output?: BlockOutput;
  readonly program: KernelProgram;
  /** Where a program counts lines. */
  readonly table?: Int32Array;
  readonly to: number;
}

interface BlockRunner {
  (from: number, to: number, output?: BlockOutput, table?: Int32Array): BlockResults;
  /** Leaves everything to other threads. Null when they cannot do it. */
  later(from: number, to: number, table?: Int32Array): Promise<BlockResults | null>;
  readonly columns: readonly ArrayBufferView[];
}

function prepare(
  kernel: CellPainting | LineCounting | NumberCounting | RowCounting | RowKernel | RowPacking | RowWriting, engine = getKernels(),
): BlockRunner | null {
  const program = engine && compile(kernel, engine.base);
  if (engine === null || program === null || !reserve(engine, engine.base + program.bytes.byteLength)) return null;
  const stride = 1 + program.foundCount;
  const createJob = (from: number, to: number, output?: BlockOutput, table?: Int32Array): BlockJob =>
    ({ from, output, program, results: new Float64Array(Math.ceil((to - from) / KERNEL_ROWS) * stride), stride, table, tallies: [], to });
  const run = (from: number, to: number, output?: BlockOutput, table?: Int32Array) => {
    const job = createJob(from, to, output, table);
    if (runOnThreads(engine, job, (shared) => createBlockLoop(engine, shared)) === null) createBlockLoop(engine, job)(0, job.results.length / stride);
    const { tally } = program;
    if (tally !== undefined) job.tallies.push(new Uint8Array(engine.memory.buffer, engine.base + tally.start, tally.end - tally.start));
    return job;
  };
  return Object.assign(run, {
    columns: program.columns.map(({ values }) => values),
    async later(from: number, to: number, table?: Int32Array) {
      const job = createJob(from, to, undefined, table);
      return await runOnOtherThreads(engine, job) ? job : null;
    },
  });
}

function reserve({ memory }: Kernels, end: number): boolean {
  const missing = end - memory.buffer.byteLength;
  if (missing <= 0) return true;
  try {
    memory.grow(Math.ceil(missing / 0x1_0000));
    return true;
  } catch {
    return false;
  }
}

/** Runs blocks of a job on this thread. Workers have the same loop, see `rowKernelThreads.ts`. */
function createBlockLoop(
  engine: Kernels, { from, output, program, results, stride, to }: BlockJob,
): (firstBlock: number, endBlock: number) => void {
  const { base, memory: { buffer } } = engine;
  const bytes = new Uint8Array(buffer);
  // Counts have to start from zero again.
  if (engine.program !== program || program.tally !== undefined) bytes.set(program.bytes, base);
  engine.program = program;
  const found = new Float64Array(buffer, engine.found, program.foundCount);
  const first = new Uint32Array(buffer, engine.first, 1);
  const written = output && new TYPES[typeOf(output.out)]!(buffer, engine[output.place], KERNEL_ROWS) as Uint32Array;
  const slots = program.columns.map(({ values }, slot) =>
    new TYPES[typeOf(values)]!(buffer, engine.columns + slot * SLOT_BYTES, KERNEL_ROWS) as Float64Array);
  let start = from;
  let end = from;
  engine.load = (slot) => {
    const { shift, values } = program.columns[slot]!;
    slots[slot]!.set((values as Float64Array).subarray(start >>> shift, Math.ceil(end / 2 ** shift)));
  };
  return (firstBlock, endBlock) => {
    for (let block = firstBlock; block < endBlock; block += 1) {
      start = from + block * KERNEL_ROWS;
      end = Math.min(to, start + KERNEL_ROWS);
      for (const { at, step } of program.zoned) bytes[at] = checkZones(step, start, end);
      first[0] = start;
      found.fill(0);
      results[block * stride] = engine.run(base, program.opCount, end - start);
      results.set(found, block * stride + 1);
      if (output === undefined) continue;
      const { at, out } = output;
      const shift = getOutputShift(output);
      out.set(written!.subarray(0, Math.ceil((end - start) / 2 ** shift)), at + (block * KERNEL_ROWS >>> shift));
    }
  };
}
