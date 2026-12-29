import { decodeBinary } from './binaryText.js';
import {
  checkZones, compile, getKnownParts, getOutputLength, getTableBytes, GROUP_BYTES, KERNEL_ROWS, PEAK_WORDS, PLACE_ROWS, planPlaces, planTally, SUMMARY_ROWS, TABLE_AT, TALLY_TABLES, TYPES, typeOf,
  type BlockKernel, type BlockOutput, type FormPainting, type GroupTable, type KernelNumbers, type KernelProgram, type KernelSteps, type KernelZones, type KindCounting, type LineCounting,
  type LineSearch, type NumberCounting, type NumberKernel, type PlaceCounting, type RowCounting, type RowKernel, type RowGrouping, type RowPainting, type RowSubtraction, type RowWriting,
} from './rowKernelProgram.js';
import { ROW_KERNELS_WASM } from './rowKernelsBinary.js';
import {
  countOnThreads, createArrayLike, createSharedArray, groupPartsOnOtherThreads, isShared, keepTallies, openColorMemory, prepareThreads, runOnOtherThreads, runOnThreads, usesThreads, type TableCount,
  type TableStage,
} from './rowKernelThreads.js';

export {
  BINARY_STEPS, KERNEL_ROWS, PEAK_ROWS, PEAK_WORDS, PLACE_ROWS, SUMMARY_ROWS, UNARY_STEPS, type CellPaint, type FormPainting, type KernelCells, type KernelEntries,
  type KernelNumbers, type KernelRamp, type KernelTimes, type KernelZones, type LineCounting, type LineSearch, type NumberKernel, type PaintSteps, type PlaceCounting, type RowCounting,
  type RowKernel, type RowPaint, type RowPainting, type RowWriting,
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
  /** How many rows a block still needs, or zero for all of them, and then these rows. */
  readonly kept: number;
  readonly mask: number;
  readonly numbers: number;
  readonly painted: number;
}

export interface Kernels extends KernelModule {
  readonly exports: WebAssembly.Exports;
  readonly memory: WebAssembly.Memory;
  run(ops: number, count: number, rows: number): number;
  /** Is called for each column that a block needs. */
  load: (slot: number) => void;
  /** The one that is in the memory, without its columns, which would stay as long. */
  program?: Pick<KernelProgram, 'bytes' | 'groups'>;
}

const loadNothing = (): void => {};

/** What kernels take from the browser. Its workers get the same ones. */
const KERNEL_FUNCTIONS = { exp: Math.exp, log: Math.log, log10: Math.log10, pow: Math.pow };

let kernels: Kernels | null | undefined;

function getKernels(): Kernels | null {
  if (kernels !== undefined) return kernels;
  try {
    kernels = createKernels(new WebAssembly.Module(decodeBinary(ROW_KERNELS_WASM)));
  } catch {
    // An old browser, or a page whose rules do not allow WebAssembly.
    kernels = null;
  }
  return kernels;
}

function createKernels(module: WebAssembly.Module): Kernels {
  const instance = new WebAssembly.Instance(module, { host: { ...KERNEL_FUNCTIONS, load: (slot: number) => { engine.load(slot); } } });
  const { columns, first, found, kept, mask, memory, numbers, painted, program, run } = instance.exports as Pick<Kernels, 'memory' | 'run'> &
    Record<'columns' | 'first' | 'found' | 'kept' | 'mask' | 'numbers' | 'painted' | 'program', () => number>;
  const engine: Kernels = {
    base: Math.ceil(program() / 16) * 16, columns: columns(), exports: instance.exports, first: first(), found: found(), kept: kept(), load: loadNothing, mask: mask(), memory, module,
    numbers: numbers(), painted: painted(), run,
  };
  return engine;
}

/** Kernels with a memory of their own, so that a table stays there from step to step. */
export function openOwnKernels(): Kernels | null {
  const module = getKernels()?.module;
  return module === undefined ? null : createKernels(module);
}

/** Whether this browser can run kernels at all. */
export function hasRowKernels(): boolean {
  return getKernels() !== null;
}

/** Functions that need more than the blocks of a program, and memory for them. */
export interface KernelMemory {
  /** The first byte that is free. */
  readonly base: number;
  readonly buffer: ArrayBuffer;
  readonly exports: WebAssembly.Exports;
  /** The memory of a block, as in the crate. */
  readonly columns: number;
  readonly mask: number;
  readonly numbers: number;
  readonly painted: number;
}

/** Gives a caller `bytes` of memory until something else runs a kernel. Null when this browser needs the slower way. */
export function openKernelMemory(bytes: number): KernelMemory | null {
  const engine = getKernels();
  if (engine !== null) engine.program = undefined;
  return engine && getMemory(engine, bytes);
}

/** The same in a module of its own, so that nothing else writes to the memory. */
export function createKernelMemory(bytes: number): KernelMemory | null {
  const known = getKernels();
  return known && getMemory(createKernels(known.module), bytes);
}

function getMemory(engine: Kernels, bytes: number): KernelMemory | null {
  if (!reserve(engine, engine.base + bytes)) return null;
  const { base, columns, exports, mask, memory: { buffer }, numbers, painted } = engine;
  return { base, buffer, columns, exports, mask, numbers, painted };
}

/**
 * Starts threads for these columns before the first job, which would otherwise run on one core.
 * Resolves when they can help or after `maxMs`, or at once when they never will.
 */
export function prepareRowKernels(columns: Iterable<unknown>, maxMs?: number): Promise<void> {
  return prepareThreads(columns, getKernels, { maxMs });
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
   * from zero on. `from` has to be a multiple of 32. The marks start at the word `at` of `out`, if given.
   */
  run(from: number, to: number, out?: Uint32Array, at?: number): KernelResult;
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
    run: (from, to, out, at = from >>> 5) => sumBlocks(run(from, to, { output: out && { at, out, place: 'mask' } })),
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

export interface PeakFinder {
  /** Searches the blocks from the row `from`, a multiple of `KERNEL_ROWS`, to the row `to`. Each of them has `PEAK_WORDS` numbers in `out`. */
  find(from: number, to: number, out: Uint16Array): void;
}

/** Null when this browser needs the slower way. */
export function createPeakFinder(values: KernelNumbers, rows: RowKernel): PeakFinder | null {
  const run = prepare({ peaks: values, rows });
  return run && {
    find: (from, to, out) => { run(from, to, { output: { at: from / KERNEL_ROWS * PEAK_WORDS, blockLength: PEAK_WORDS, out, place: 'painted' } }); },
  };
}

/** Whether no value is smaller than the one before, and none of them is missing. Null when this browser needs the slower way. */
export function isAscending(values: KernelNumbers): boolean | null {
  const run = prepare({ ascending: values });
  if (run === null) return null;
  // Most columns that do not ascend show it early.
  for (let from = 0, to = KERNEL_ROWS; from < values.length; from = to, to = values.length) {
    to = Math.min(to, values.length);
    if (from > 0 && !(values[from]! >= values[from - 1]!)) return false;
    const { results, stride } = run(from, to);
    for (let block = 0; block * stride < results.length; block += 1) {
      const row = from + block * KERNEL_ROWS;
      if (results[block * stride + 1] !== 1 || block > 0 && !(values[row]! >= values[row - 1]!)) return false;
    }
  }
  return true;
}

/**
 * Four numbers for each group of `SUMMARY_ROWS` rows, see `RowSummary`, from the row `from`, a multiple of 32, to the row `to`. With `rows`, for the
 * rows of this list. Null when this browser needs the slower way.
 */
export function summarizeRows(summary: NumberKernel, from: number, to: number, rows?: Uint32Array): Float64Array | null {
  const run = prepare({ summary });
  if (run === null) return null;
  const blockLength = KERNEL_ROWS / SUMMARY_ROWS * 4;
  const out = createSharedArray(Float64Array, Math.ceil((to - from) / KERNEL_ROWS) * blockLength, to - from);
  run(from, to, { output: { at: 0, blockLength, out, place: 'numbers' }, rows });
  return out;
}

/** How many rows of each group have a code of each kind, see `KindCounting`, all kinds of a group one after the other. */
export function countKinds(counting: KindCounting, from: number, to: number, rows?: Uint32Array): Uint8Array | null {
  const run = prepare(counting);
  if (run === null) return null;
  const blockLength = KERNEL_ROWS / SUMMARY_ROWS * counting.kindCount;
  const out = createSharedArray(Uint8Array, Math.ceil((to - from) / KERNEL_ROWS) * blockLength, to - from);
  run(from, to, { output: { at: 0, blockLength, out, place: 'painted' }, rows });
  return out;
}

/** The marks of the rows of a list, one after the other. */
export function gatherMarks(mask: Uint32Array, rows: Uint32Array): Uint32Array | null {
  const run = prepare({ mask, op: 'mask' });
  if (run === null) return null;
  const out = new Uint32Array(Math.ceil(rows.length / 32));
  run(0, rows.length, { output: { at: 0, out, place: 'mask' }, rows });
  return out;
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
  /** The same for the rows of a list, one after the other from the start of `out`. */
  paintRows(rows: Uint32Array, out: Uint32Array): void;
}

const PAINTED_ROWS = KERNEL_ROWS * 128;
/** Rows of a list can be anywhere in the table, so a block with fewer of them is worth a thread. */
const LISTED_ROWS = KERNEL_ROWS / 4;

/** Null when this browser or this painting needs the slower way. */
export function createRowPainter(painting: FormPainting | RowPainting): RowPainter | null {
  const run = prepare(painting);
  return run && {
    paint(from, to, out, at = from) {
      // Workers write to shared memory first, which should not get as large as all rows.
      for (let start = from; start < to; start += PAINTED_ROWS) {
        const end = Math.min(to, start + PAINTED_ROWS);
        run(start, end, { output: { at: at + start - from, out, place: 'painted' } });
      }
    },
    paintRows: (rows, out) => { run(0, rows.length, { blockRows: LISTED_ROWS, output: { at: 0, out, place: 'painted' }, rows }); },
  };
}

/**
 * Writes the place of the color of each row in `palette`, see `RowEncoding`, from the row `from`, a multiple of 32, to the row `to`. Returns the first
 * row of the first block with another color, or `to`. Null when this browser or this painting needs the slower way.
 */
export function encodeRows(encoded: RowPainting, palette: Uint32Array, from: number, to: number, out: Uint8Array): number | null {
  const run = prepare({ encoded, palette });
  if (run === null) return null;
  const { results, stride } = run(from, to, { output: { at: from, out, place: 'painted' } });
  for (let block = 0; block * stride < results.length; block += 1) if (results[block * stride + 1]! > 0) return from + block * KERNEL_ROWS;
  return to;
}

/** More parts than this need more memory than they save time, unless their rows are grouped. */
export const MAX_KERNEL_PARTS = 2048;

/**
 * Writes a difference for each row, see `RowSubtraction`. With `order`, the rows follow each other as in this list. False when this browser or this
 * calculation needs the slower way.
 */
export function writeDifferences(subtraction: Omit<RowSubtraction, 'known'>, rowCount: number, out: Float64Array, order?: Uint32Array): boolean {
  const { isForward, parts } = subtraction;
  const count = getKnownParts(parts);
  const findEnds = count > MAX_KERNEL_PARTS ? null : prepare(subtraction);
  if (findEnds === null) return false;
  const size = count * 2;
  const blockCount = Math.ceil(rowCount / KERNEL_ROWS);
  const ends = createSharedArray(Float64Array, blockCount * size, rowCount);
  findEnds(0, rowCount, { output: { at: 0, blockLength: size, out: ends, place: 'numbers' }, rows: order });
  // What each block finds is what the next ones start with. The values can have the bits of integers, which only words keep.
  const known = createSharedArray(Float64Array, blockCount * size, rowCount);
  const [from, to] = [new Uint32Array(ends.buffer), new Uint32Array(known.buffer)];
  const last = new Uint32Array(size * 2);
  for (let step = 0; step < blockCount; step += 1) {
    const at = (isForward ? blockCount - 1 - step : step) * size * 2;
    to.set(last, at);
    for (let part = 0; part < count; part += 1) {
      const flag = (count + part) * 2 + 1;
      if (from[at + flag] === 0) continue;
      last[flag] = from[at + flag]!;
      last[flag - 1] = from[at + flag - 1]!;
      last[part * 2] = from[at + part * 2]!;
      last[part * 2 + 1] = from[at + part * 2 + 1]!;
    }
  }
  const subtract = prepare({ ...subtraction, known });
  if (subtract === null) return false;
  subtract(0, rowCount, { output: { at: 0, isScattered: order !== undefined, out, place: 'numbers' }, rows: order });
  return true;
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
      const { results, stride } = run(from, to, {
        output: { at: 0, out: new Uint16Array(out.buffer, out.byteOffset, out.length * 2), place: 'painted' },
      });
      return results.some((moved, at) => at % stride === 1 && moved > 0);
    },
  };
}

export const MAX_HEAVY_CELLS = 2 ** 16;

/** Counts lines in the memory of its own module, so that a table stays there from step to step. */
export interface LineCounter {
  /** A table without lines. The one before is gone. */
  clear(cellCount: number, channels: 1 | 4): Int32Array;
  /** Completes the table after its last rows. */
  finish(): void;
  /** Whether at most `limit` cells have lines. */
  hasFewCells(limit: number): boolean;
  /**
   * Turns counts into sums over all entries to the lower left, for the lines `from` to `to`, one part of the table after the other.
   * At most `MAX_HEAVY_CELLS` cells with `threshold` lines or more stay out of them.
   */
  sum(width: number, from: number, to: number, threshold: number): void;
  /** The number of each of these cells, followed by its counts. */
  takeHeavyCells(): Uint32Array;
  /** Adds the rows from `from`, a multiple of 32, to `to`. Null for colors with too many rules. */
  prepare(lines: LineCounting): ((from: number, to: number) => void) | null;
}

/** Null when this browser needs the slower way. */
export function createLineCounter(): LineCounter | null {
  const engine = openOwnKernels();
  if (engine === null) return null;
  const at = engine.base + TABLE_AT;
  const { finish_lines: finishLines, has_few_cells: hasFewCells, sum_lines: sumLines } = engine.exports as Record<string, (...args: number[]) => number>;
  let table = new Int32Array(0);
  let channels = 1;
  let heavyAt = 0;
  return {
    clear(cellCount, channelCount) {
      channels = channelCount;
      heavyAt = at + getTableBytes(cellCount * channels, channels === 4);
      reserve(engine, heavyAt + 4 + MAX_HEAVY_CELLS * 5 * 4);
      // Also the number of heavy cells.
      new Uint8Array(engine.memory.buffer, at, heavyAt + 4 - at).fill(0);
      return table = new Int32Array(engine.memory.buffer, at, cellCount * channels);
    },
    finish() {
      if (channels === 4) finishLines!(at, table.length / 4);
    },
    hasFewCells: (limit) => hasFewCells!(at, table.length / channels, channels, limit) === 1,
    sum: (width, from, to, threshold) => { sumLines!(at, width, channels, from, to, Math.ceil(threshold), heavyAt); },
    takeHeavyCells() {
      const [count] = new Uint32Array(engine.memory.buffer, heavyAt, 1);
      return new Uint32Array(engine.memory.buffer, heavyAt + 4, count! * (channels + 1)).slice();
    },
    prepare(lines) {
      const run = prepare(lines, engine);
      return run && ((from, to) => { run(from, to, { table }); });
    },
  };
}

export const countsLinesOnThreads = (lines: LineCounting, rowCount: number): boolean => prepare(lines)?.usesThreads(rowCount) ?? false;

/** Rows whose colors are in memory at a time, which takes 128 MB. */
const STAGE_ROWS = 2 ** 25;

/**
 * Counts these lines of all rows while the page goes on, one table for each. Tables with the colors of `paint` share them, so that
 * every row is painted once. `out` gets them for all rows, and without it, only these `rows` need them. Null when the page has to do it.
 */
export function countLinesAside(
  tables: readonly { readonly length: number; readonly lines: LineCounting }[], rowCount: number,
  paint?: { readonly out?: Uint32Array; readonly painting: RowPainting; readonly rows?: RowKernel }, maxStageRows = STAGE_ROWS,
): TableCount[] | null {
  const engine = getKernels();
  if (engine === null) return null;
  const stageRows = paint === undefined || paint.out !== undefined ? rowCount : Math.min(rowCount, maxStageRows);
  const out = paint && (paint.out ?? openColorMemory(stageRows));
  if (out === null) return null;
  const painter = paint && compile({ ...paint.painting, ...(paint.rows && { rows: paint.rows }) }, engine.base);
  const programs = tables.map(({ lines }) => compile(
    out !== undefined && lines.colors?.values === paint!.painting ? { ...lines, colors: { ...lines.colors, values: out } } : lines, engine.base));
  if (painter === null || !programs.every((program) => program !== null)) return null;
  const stages = Array.from({ length: Math.ceil(rowCount / stageRows) }, (_, stage): TableStage => {
    const from = stage * stageRows;
    const to = Math.min(rowCount, from + stageRows);
    const plan = (program: KernelProgram) => {
      const stride = 1 + program.foundCount;
      return { from, program, results: new Float64Array(Math.ceil((to - from) / KERNEL_ROWS) * stride), stride, to };
    };
    return {
      ...(painter && { paint: { ...plan(painter), output: { at: 0, out: out!, place: 'painted' as const } } }),
      tables: programs.map((program, index) => ({ ...plan(program), tableLength: tables[index]!.length })),
    };
  });
  return countOnThreads(engine, stages);
}

/** Counts these lines on other threads while the page goes on, from a multiple of 32 on. Null when the page has to do it. */
export function countLinesLater(lines: LineCounting, tableLength: number, from: number, to: number): TableCount | null {
  const engine = getKernels();
  const program = engine && compile(lines, engine.base);
  if (engine === null || program === null) return null;
  const stride = 1 + program.foundCount;
  const results = new Float64Array(Math.ceil((to - from) / KERNEL_ROWS) * stride);
  return countOnThreads(engine, [{ tables: [{ from, program, results, stride, tableLength, to }] }])?.[0] ?? null;
}

export interface NumberCounter {
  /** Counts from `from`, a multiple of 32, to `to`. The next work of a kernel overwrites the result. */
  count(from: number, to: number): Int32Array;
  /** See `RowCounter`. Nothing overwrites this result. */
  countLater(from: number, to: number): Promise<Int32Array | null>;
  usesThreads(rowCount: number): boolean;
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
      run(from, to, { table });
      return table;
    },
    async countLater(from, to) {
      const table = new Int32Array(length);
      return await run.later(from, to, { table }) && table;
    },
    usesThreads: run.usesThreads,
  };
}

export interface LineFinder {
  /**
   * Marks the rows from `from`, a multiple of 32, to `to` that have a line near the point, see `RowRunner`.
   * `nearest` is the first one of the nearest rows, and `square` the square of its distance. `pair` counts from the first axis.
   */
  find(from: number, to: number, out: Uint32Array): {
    readonly count: number;
    readonly nearest: { readonly pair: number; readonly row: number; readonly square: number } | null;
  };
}

/** Null when this browser needs the slower way. */
export function createLineFinder(search: LineSearch): LineFinder | null {
  const run = prepare(search);
  return run && {
    find(from, to, out) {
      const { results, stride } = run(from, to, { output: { at: from >>> 5, out, place: 'mask' } });
      let count = 0;
      let nearest = null;
      for (let at = 0; at < results.length; at += stride) {
        if (results[at] === 0) continue;
        count += results[at]!;
        const [square, row, pair] = results.subarray(at + 2, at + 5) as unknown as [number, number, number];
        if (nearest === null || square < nearest.square) nearest = { pair, row, square };
      }
      return { count, nearest };
    },
  };
}

/**
 * Writes a number for each row, see `RowWriting`. Returns how many of them are
 * in `rows`, and for codes how many numbers stay the same. Null when this
 * browser or this calculation needs the slower way. `from` is a multiple of 32.
 */
export function writeRows(
  writing: RowWriting, rowCount: number, out: Float64Array | Uint8Array | Uint16Array, from = 0,
): { readonly count: number; readonly markedCount: number } | null {
  const run = prepare(writing);
  if (run === null) return null;
  const { results, stride } = run(from, rowCount, { output: { at: from, out, place: writing.codes ? 'painted' : 'numbers' } });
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
  /** Whether all cores count so many rows at once. */
  usesThreads(rowCount: number): boolean;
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
    usesThreads: run.usesThreads,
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

export interface PlaceCounts {
  readonly counts: Uint32Array;
  /** The lowest rows of each place in ascending order, `PLACE_ROWS` places for each of them. Only as many as it has rows are filled. */
  readonly firstRows: Uint32Array;
  readonly lastRows: Uint32Array;
}

export const createPlaceCounts = (count: number): PlaceCounts =>
  ({ counts: new Uint32Array(count), firstRows: new Uint32Array(count * PLACE_ROWS), lastRows: new Uint32Array(count) });

export interface PlaceCounter {
  /** Counts the rows from `from`, a multiple of 32, to `to`, and adds them to `sums`. */
  add(sums: PlaceCounts, from: number, to: number): void;
}

/** Null when this browser or this counting needs the slower way. */
export function createPlaceCounter(counting: PlaceCounting): PlaceCounter | null {
  const run = prepare(counting);
  const { count } = counting.places;
  const { firstRows, lastRows } = planPlaces(count);
  return run && {
    add(sums, from, to) {
      const { tallies } = run(from, to);
      for (const { buffer, byteOffset } of tallies) {
        addPlaceCounts(sums, {
          counts: new Uint32Array(buffer, byteOffset, count), firstRows: new Uint32Array(buffer, byteOffset + firstRows, count * PLACE_ROWS),
          lastRows: new Uint32Array(buffer, byteOffset + lastRows, count),
        });
      }
      keepTallies(tallies);
    },
  };
}

/** Adds the rows of the same places, which are other ones. */
export function addPlaceCounts({ counts, firstRows, lastRows }: PlaceCounts, part: PlaceCounts): void {
  for (let place = 0; place < counts.length; place += 1) {
    const count = part.counts[place]!;
    if (count === 0) continue;
    const start = place * PLACE_ROWS;
    let known = Math.min(PLACE_ROWS, counts[place]!);
    // Threads take turns, so that rows of one can lie between those of another one.
    for (let from = start; from < start + Math.min(PLACE_ROWS, count); from += 1) {
      const row = part.firstRows[from]!;
      let at = start + known;
      if (known < PLACE_ROWS) known += 1;
      else if (row > firstRows[at - 1]!) break;
      else at -= 1;
      for (; at > start && firstRows[at - 1]! > row; at -= 1) firstRows[at] = firstRows[at - 1]!;
      firstRows[at] = row;
    }
    counts[place]! += count;
    lastRows[place] = Math.max(lastRows[place]!, part.lastRows[place]!);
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

/** Rows by cell and color, as in `groups.rs`. */
export interface RowGroups {
  /** Where the groups of each cell start in `groups`, and then where those of each cell end. */
  readonly bounds: Uint32Array;
  readonly cellCount: number;
  readonly groups: Uint8Array;
  /** Whether each list of cells has every color once and in order, as `groups::merge` leaves them. */
  readonly isMerged?: true;
}

/** What each block returned and found: marked rows, counted rows, and three numbers for each measured column. */
interface BlockResults {
  readonly results: Float64Array;
  readonly stride: number;
  /** What each thread found, in several parts when its table was full. */
  readonly groups: RowGroups[];
  /** What each thread counted. */
  readonly tallies: Uint8Array[];
}

/** A program with the rows it runs over. */
export interface BlockJob extends BlockResults {
  /** Rows of each block, or `KERNEL_ROWS`. Fewer of them need rows from a list and one value for each of them. */
  readonly blockRows?: number;
  readonly from: number;
  readonly output?: BlockOutput;
  readonly program: KernelProgram;
  /** `from` and `to` are places in this list then. */
  readonly rows?: Uint32Array;
  /** Where a program counts lines. */
  readonly table?: Int32Array;
  readonly to: number;
}

type JobPlaces = Pick<BlockJob, 'blockRows' | 'output' | 'rows' | 'table'>;

export interface BlockRunner {
  (from: number, to: number, places?: JobPlaces): BlockResults;
  /** Leaves everything to other threads. Null when they cannot do it, or after `signal`. */
  later(from: number, to: number, places?: JobPlaces, signal?: AbortSignal): Promise<BlockResults | null>;
  readonly columns: readonly ArrayBufferView[];
  /** Whether all cores take part in so many rows at once. */
  usesThreads(rowCount: number): boolean;
}

/** Null when this browser or this kernel needs the slower way. */
export function prepare(kernel: BlockKernel, engine = getKernels()): BlockRunner | null {
  const program = engine && compile(kernel, engine.base);
  if (engine === null || program === null || !reserve(engine, engine.base + (program.groups?.end ?? program.bytes.byteLength))) return null;
  const stride = 1 + program.foundCount;
  const createJob = (from: number, to: number, places?: JobPlaces): BlockJob => (
    { ...places, from, groups: [], program, results: new Float64Array(Math.ceil((to - from) / (places?.blockRows ?? KERNEL_ROWS)) * stride), stride, tallies: [], to }
  );
  const run = (from: number, to: number, places?: JobPlaces) => {
    const job = createJob(from, to, places);
    if (runOnThreads(engine, job, (shared) => createBlockLoop(engine, shared)) === null) {
      createBlockLoop(engine, job)(0, job.results.length / stride);
    }
    const { tally } = program;
    if (tally !== undefined) job.tallies.push(new Uint8Array(engine.memory.buffer, engine.base + tally.start, tally.end - tally.start));
    return job;
  };
  return Object.assign(run, {
    columns: program.columns.map(({ values }) => values),
    usesThreads: (rowCount: number) => usesThreads(program, rowCount),
    async later(from: number, to: number, places?: JobPlaces, signal?: AbortSignal) {
      const job = createJob(from, to, places);
      return await runOnOtherThreads(engine, job, signal) ? job : null;
    },
  });
}

/** Whether the memory has `end` bytes now. */
export function reserve({ memory }: Kernels, end: number): boolean {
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
  engine: Kernels, { blockRows = KERNEL_ROWS, from, groups, output, program, results, rows, stride, to }: BlockJob,
): (firstBlock: number, endBlock: number) => void {
  const { base, memory: { buffer } } = engine;
  const bytes = new Uint8Array(buffer);
  const isNew = engine.program?.bytes !== program.bytes;
  // Counts have to start from zero again.
  if (isNew || program.isBackward || program.tally !== undefined) bytes.set(program.bytes, base);
  // Those of the last blocks are still in the table.
  if (isNew && program.groups !== undefined) bytes.fill(0, base + TABLE_AT, base + program.groups.list);
  engine.program = { bytes: program.bytes, groups: program.groups };
  const found = new Float64Array(buffer, engine.found, program.foundCount);
  const first = new Uint32Array(buffer, engine.first, 1);
  const kept = new Uint32Array(buffer, engine.kept, 1 + KERNEL_ROWS);
  const written = output && new TYPES[typeOf(output.out)]!(buffer, engine[output.place], KERNEL_ROWS) as Uint32Array;
  const slots = program.columns.map(({ values }, slot) =>
    new TYPES[typeOf(values)]!(buffer, engine.columns + slot * SLOT_BYTES, KERNEL_ROWS) as Float64Array);
  let start = from;
  let end = from;
  const load = (slot: number) => {
    const { blockLength, shift, values } = program.columns[slot]!;
    if (blockLength !== undefined) {
      const first = (start - from) / KERNEL_ROWS * blockLength;
      slots[slot]!.set((values as Float64Array).subarray(first, first + blockLength));
    } else if (kept[0]! > 0) {
      const list = kept.subarray(1, kept[0]! + 1);
      gatherRows(values as Float64Array, shift, rows === undefined ? list : list.map((place) => rows[place]!), slots[slot]!);
    } else if (rows !== undefined) gatherRows(values as Float64Array, shift, rows.subarray(start, end), slots[slot]!);
    else {
      const part = (values as Float64Array).subarray(start >>> shift, Math.ceil(end / 2 ** shift));
      slots[slot]!.set(part);
      fillMissing(slots[slot]!, part.length, Math.ceil((end - start) / 2 ** shift));
    }
  };
  const blockCount = results.length / stride;
  return (firstBlock, endBlock) => {
    engine.load = load;
    for (let index = firstBlock; index < endBlock; index += 1) {
      const block = program.isBackward ? blockCount - 1 - index : index;
      start = from + block * blockRows;
      end = Math.min(to, start + blockRows);
      for (const { at, step } of program.zoned) bytes[at] = rows === undefined ? checkZones(step, start, end) : 1;
      first[0] = start;
      found.fill(0);
      results[block * stride] = engine.run(base, program.opCount, end - start);
      results.set(found, block * stride + 1);
      if (program.groups !== undefined && found[0]! > program.groups.limit) groups.push(splitGroups(engine, program.groups));
      if (output === undefined) continue;
      if (output.isScattered && rows !== undefined) {
        for (let row = start; row < end; row += 1) output.out[output.at + rows[row]!] = written![row - start]!;
        continue;
      }
      output.out.set(written!.subarray(0, getOutputLength(output, end - start)), output.at + getOutputLength(output, block * blockRows));
    }
    // Nothing keeps the columns until the next job.
    engine.load = loadNothing;
  };
}

/** Empties the table of a kernel. */
export function splitGroups({ base, exports, memory: { buffer } }: Kernels, { at, cellCount, out, starts }: GroupTable): RowGroups {
  (exports.split_groups as (...args: number[]) => void)(base + at, base + starts, cellCount + 2, base + out);
  const ends = new Uint32Array(buffer, base + starts, cellCount + 1).map((start) => start * GROUP_BYTES);
  const bounds = new Uint32Array(cellCount * 2);
  bounds.set(ends.subarray(0, cellCount));
  bounds.set(ends.subarray(1), cellCount);
  return { bounds, cellCount, groups: new Uint8Array(buffer).slice(base + out, base + out + ends[cellCount]!) };
}

/** Groups many rows on other threads, see `groupPartsOnOtherThreads`. */
export interface PartGrouper {
  /** So that the memory for the rows between the two steps does not get too large. */
  readonly rowsAtOnce: number;
  group(from: number, to: number, signal?: AbortSignal): Promise<readonly RowGroups[] | null>;
}

const MAX_PART_BYTES = 5 * 2 ** 25;

/** Null when this browser or this grouping needs the slower way. */
export function createPartGrouper({ cells, colors, rows }: RowGrouping): PartGrouper | null {
  const engine = getKernels();
  const splitting = engine && compile({ colors, moved: cells.map(({ values }) => values), rows }, engine.base);
  if (engine === null || splitting === null) return null;
  const stride = 1 + splitting.foundCount;
  const plan = ([colors, numbers, ...values]: readonly ArrayBufferView[]) => compile({
    cells: cells.map((column, index) => ({ ...column, values: values[index] as KernelNumbers })), colors: { base: colors as Uint32Array, paints: [] },
    numbers: numbers as Uint32Array, rows: { op: 'all' },
  }, engine.base);
  return {
    rowsAtOnce: Math.floor(MAX_PART_BYTES / splitting.parts!.streams.reduce((sum, { type }) => sum + TYPES[type]!.BYTES_PER_ELEMENT, 0) / KERNEL_ROWS) * KERNEL_ROWS,
    group: (from, to, signal) => groupPartsOnOtherThreads(
      engine, { from, program: splitting, results: new Float64Array(Math.ceil((to - from) / KERNEL_ROWS) * stride), stride, to }, plan, signal),
  };
}

/** Behind the end of a short mask are no rows, and behind the end of a short column no values. */
function fillMissing(values: BigInt64Array | Float64Array, from: number, to: number): void {
  if (from < to && !(values instanceof BigInt64Array)) values.fill(Number.NaN, from, to);
}

/** Values of a column or bits of a mask, one after the other. */
function gatherRows(values: Float64Array, shift: number, rows: Uint32Array, out: Float64Array): void {
  if (shift === 0) {
    for (let index = 0; index < rows.length; index += 1) out[index] = values[rows[index]!]!;
    return;
  }
  for (let start = 0; start < rows.length; start += 32) {
    let bits = 0;
    const end = Math.min(rows.length, start + 32);
    for (let index = start; index < end; index += 1) bits |= (values[rows[index]! >>> 5]! >>> (rows[index]! & 31) & 1) << (index & 31);
    out[start >>> 5] = bits;
  }
}
