import { decodeBase64 } from './aggregationWasm.js';
import {
  checkZones, compile, KERNEL_ROWS, TYPES, typeOf, type KernelNumbers, type KernelProgram, type KernelZones, type RowKernel, type RowPainting,
  type RowWriting,
} from './rowKernelProgram.js';
import { ROW_KERNELS_WASM_BASE64 } from './rowKernelsBinary.js';
import { runOnThreads } from './rowKernelThreads.js';

export {
  BINARY_STEPS, KERNEL_ROWS, UNARY_STEPS, type KernelNumbers, type KernelZones, type NumberKernel, type RowKernel, type RowPaint,
  type RowPainting, type RowWriting,
} from './rowKernelProgram.js';

/**
 * Tests over whole columns in WebAssembly, for as many rows per instruction as
 * the processor allows. `packages/m-charts-kernels` has the code.
 */

const SLOT_BYTES = KERNEL_ROWS * 8;

export interface KernelModule {
  readonly module: WebAssembly.Module;
  /** Where programs start in the memory of every instance. */
  readonly base: number;
  readonly columns: number;
  readonly found: number;
  readonly mask: number;
  readonly numbers: number;
  readonly painted: number;
}

interface Kernels extends KernelModule {
  readonly exports: WebAssembly.Exports;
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
    const module = new WebAssembly.Module(decodeBase64(ROW_KERNELS_WASM_BASE64));
    const instance = new WebAssembly.Instance(module, { host: { load: (slot: number) => { engine.load(slot); } } });
    const { columns, found, mask, memory, numbers, painted, program, run } = instance.exports as Pick<Kernels, 'memory' | 'run'> &
      Record<'columns' | 'found' | 'mask' | 'numbers' | 'painted' | 'program', () => number>;
    const engine: Kernels = {
      base: Math.ceil(program() / 16) * 16, columns: columns(), exports: instance.exports, found: found(), load: () => {}, mask: mask(), memory, module,
      numbers: numbers(), painted: painted(), run,
    };
    kernels = engine;
  } catch {
    // An old browser, or a page whose rules do not allow WebAssembly.
    kernels = null;
  }
  return kernels;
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
  if (engine === null || !reserve(engine, bytes)) return null;
  engine.program = undefined;
  const { base, columns, exports, mask, memory: { buffer }, numbers, painted } = engine;
  return { base, buffer, columns, exports, mask, numbers, painted };
}

export interface KernelResult {
  /** Rows of `count`. */
  readonly count: number;
  readonly markedCount: number;
  /** For each `measure`, from the first to the last. Without a finite value, `min` is larger than `max`. */
  readonly ranges: readonly { readonly max: number; readonly min: number }[];
}

/** Runs a kernel over parts of the rows. */
export interface RowRunner {
  /**
   * Marks the rows from `from` to `to` in `out`, which has a bit for every row
   * from zero on. `from` has to be a multiple of 32.
   */
  run(from: number, to: number, out?: Uint32Array): KernelResult;
}

/** Null when this browser or this kernel needs the slower way. */
export function createRowRunner(kernel: RowKernel): RowRunner | null {
  const run = prepare(kernel);
  return run && {
    run(from, to, out) {
      const { results, stride } = run(from, to, out && { at: from >>> 5, out, place: 'mask' });
      let count = 0;
      let markedCount = 0;
      const ranges = Array.from({ length: (stride - 2) / 3 }, () => ({ max: -Infinity, min: Infinity }));
      for (let at = 0; at < results.length; at += stride) {
        markedCount += results[at]!;
        count += results[at + 1]!;
        ranges.forEach((range, index) => {
          range.min = Math.min(range.min, results[at + 2 + index * 3]!);
          range.max = Math.max(range.max, results[at + 3 + index * 3]!);
        });
      }
      return { count, markedCount, ranges };
    },
  };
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

/** Null when this browser or this painting needs the slower way. */
export function createRowPainter(painting: RowPainting): RowPainter | null {
  const run = prepare(painting);
  return run && {
    paint(from, to, out, at = from) {
      // Workers write to shared memory first, which should not get as large as all rows.
      for (let start = from; start < to; start += PAINTED_ROWS) {
        const end = Math.min(to, start + PAINTED_ROWS);
        run(start, end, { at: at + start - from, out, place: 'painted' });
      }
    },
    paintRows: (rows, out) => { run(0, rows.length, { at: 0, out, place: 'painted' }, rows); },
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
  /** `from` and `to` are places in this list then. */
  readonly rows?: Uint32Array;
  readonly to: number;
}

function prepare(kernel: RowKernel | RowPainting | RowWriting): ((from: number, to: number, output?: BlockOutput, rows?: Uint32Array) => BlockResults) | null {
  const engine = getKernels();
  const program = engine && compile(kernel, engine.base);
  if (engine === null || program === null || !reserve(engine, program.bytes.byteLength)) return null;
  const stride = 1 + program.foundCount;
  return (from, to, output, rows) => {
    const blockCount = Math.ceil((to - from) / KERNEL_ROWS);
    const job = { from, output, program, results: new Float64Array(blockCount * stride), rows, stride, to };
    return (rows === undefined ? runOnThreads(engine, job, (shared) => createBlockLoop(engine, shared)) : null) ??
      (createBlockLoop(engine, job)(0, blockCount), job);
  };
}

function reserve({ base, memory }: Kernels, bytes: number): boolean {
  const missing = base + bytes - memory.buffer.byteLength;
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
  engine: Kernels, { from, output, program, results, rows, stride, to }: BlockJob,
): (firstBlock: number, endBlock: number) => void {
  const { base, memory: { buffer } } = engine;
  const bytes = new Uint8Array(buffer);
  if (engine.program !== program) bytes.set(program.bytes, base);
  engine.program = program;
  const found = new Float64Array(buffer, engine.found, program.foundCount);
  const written = output && new TYPES[typeOf(output.out)]!(buffer, engine[output.place], KERNEL_ROWS) as Uint32Array;
  const slots = program.columns.map(({ values }, slot) =>
    new TYPES[typeOf(values)]!(buffer, engine.columns + slot * SLOT_BYTES, KERNEL_ROWS) as Float64Array);
  let start = from;
  let end = from;
  engine.load = (slot) => {
    const { shift, values } = program.columns[slot]!;
    if (rows !== undefined) gatherRows(values as Float64Array, shift, rows.subarray(start, end), slots[slot]!);
    else slots[slot]!.set((values as Float64Array).subarray(start >>> shift, Math.ceil(end / 2 ** shift)));
  };
  return (firstBlock, endBlock) => {
    for (let block = firstBlock; block < endBlock; block += 1) {
      start = from + block * KERNEL_ROWS;
      end = Math.min(to, start + KERNEL_ROWS);
      for (const { at, step } of program.zoned) bytes[at] = rows === undefined ? checkZones(step, start, end) : 1;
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
