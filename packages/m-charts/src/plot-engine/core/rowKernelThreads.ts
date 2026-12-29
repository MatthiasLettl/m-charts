import {
  checkZones, getOutputLength, getTableBytes, GROUP_BYTES, KERNEL_ROWS, PART_COUNT, PART_ROWS, TABLE_AT, TYPES, typeOf, type BlockOutput, type KernelProgram,
} from './rowKernelProgram.js';
import type { BlockJob, KernelModule, RowGroups } from './rowKernels.js';
import { HIDE_SOURCE } from './hideSource.js';
import { MAP_ORDER_SOURCE } from './mapOrderSource.js';
import { REPEAT_SOURCE } from './repeatSource.js';
import { SORT_SOURCE } from './sortSource.js';
import { TEXT_SOURCE } from './textSource.js';

/**
 * Runs kernels on all processor cores while the page waits. That needs columns
 * in shared memory, which browsers only have on cross-origin isolated pages.
 *
 * The page takes part itself. All threads take the next blocks from one
 * counter, so a slow or busy core only gets fewer of them, and the page never
 * waits longer than for the last blocks.
 */

/** With fewer rows, a single thread is done before the other ones wake up. */
export const MIN_THREAD_ROWS = 1 << 20;
/** The same for rows that are split by their colors, which take much longer. */
const MIN_SPLIT_ROWS = 1 << 18;
/** A row of a list, which is anywhere in the table, takes at least as long as so many that follow each other. */
const LISTED_ROW_COST = 64;
/** Adding the tables of all threads takes as long as counting some rows per cell. */
const MIN_ROWS_PER_CELL = 2;
/** A thread takes this many blocks at once, and only one when their rows are split by color or come from a list. */
const GROUP_BLOCKS = 8;
/** A thread that joins others in the background still has to count this many rows per number of its table. */
const MIN_JOINED_ROWS_PER_CELL = 0.5;
/** Parts of a table of lines that threads add to one after the other. */
const TABLE_PARTS = 64;
const MAX_WORKERS = 15;
/** Several threads group a part with more than this share of all rows. */
const LARGE_PART = 4 / PART_COUNT;
const PART_SLICES = 32;
/** Every thread has counts of its own. With larger ones, a single thread counts. */
const MAX_TALLY_BYTES = 1 << 24;
/** A worker that takes longer has died. */
const MAX_WAIT_MS = 1000;
/** A longer time between two looks at the workers is not one of waiting. */
const MAX_PAUSE_MS = 200;
/** Work in the background hands out so little at once that a kernel the page waits for soon gets its turn. */
const CHUNKS_PER_WORKER = 4;
/** The same for a job that the page does not wait for. */
const MAX_JOB_MS = 20_000;
/** A computer that was asleep or very busy gets new workers after that. */
const MAX_STARTS = 3;

/** The counters of a job in shared memory. */
const NEXT_GROUP = 0;
const DONE_GROUPS = 1;
/** Not zero once nobody needs the table any more. */
const CANCELLED = 2;
/** One for each part of a table that a thread adds to at the moment. */
const LOCKS = 3;

/**
 * The same loop as in `rowKernels.ts`. It is a text, as a library cannot know
 * under which address an app would serve a file for a worker.
 */
const WORKER_SOURCE = `
const TYPES = [Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array, BigInt64Array];
let kernels, quietKernels;
let quietWork = Promise.resolve();
/** How many jobs the page waits for that have been sent and that have arrived. */
let inbox, seenCount = 0;
const open = (module) => {
  const own = { ...module };
  own.exports = new WebAssembly.Instance(module.module, { host: { exp: Math.exp, load: (slot) => own.load(slot), log: Math.log, log10: Math.log10, pow: Math.pow } }).exports;
  return own;
};
const runNow = (work) => { while (!work.next().done); };
const { port1, port2 } = new MessageChannel();
const readMessages = () => new Promise((resolve) => {
  port1.onmessage = resolve;
  port2.postMessage(0);
});
/** Jobs that the page waits for come in between, so this one has memory of its own, which stays as it is. */
const runQuietly = (start) => {
  quietWork = quietWork.then(async () => {
    const work = start(quietKernels ??= open(kernels));
    while (!work.next().done) while (Atomics.load(inbox, 0) !== seenCount) await readMessages();
  }).catch((error) => { setTimeout(() => { throw error; }); });
};
onmessage = ({ data }) => {
  if (data.module) {
    ({ inbox } = data);
    kernels = open(data);
    postMessage(0);
    return;
  }
  if (data.stages) return runQuietly((own) => takeTurn(data, countTables(data, own)));
  if (data.lists) return runQuietly((own) => mergeGroups(data, own));
  if (data.splitting) return runQuietly((own) => takeTurn(data, groupParts(data, own)));
  if (data.job) return runQuietly((own) => runJob(data, own));
  seenCount += 1;
  if (data.phase) {
    const { chunkCount, chunkRows, control, count, isForAll, phase } = data;
    if (isForAll) {
      sortPhases[phase](data);
      Atomics.add(control, ${DONE_GROUPS}, 1);
      return;
    }
    for (let chunk = Atomics.add(control, ${NEXT_GROUP}, 1); chunk < chunkCount; chunk = Atomics.add(control, ${NEXT_GROUP}, 1)) {
      sortPhases[phase](data, chunk * chunkRows, Math.min(count, (chunk + 1) * chunkRows), chunk);
      Atomics.add(control, ${DONE_GROUPS}, 1);
    }
    return;
  }
  runNow(runJob(data, kernels));
};
const pause = new Int32Array(new SharedArrayBuffer(4));
function* waitUntil(isTrue) {
  while (!isTrue()) {
    Atomics.wait(pause, 0, 0, 0.1);
    yield;
  }
}
const isOver = ({ control, groupCount }) => Atomics.load(control, ${DONE_GROUPS}) === groupCount || Atomics.load(control, ${CANCELLED}) !== 0;
/** All threads have to leave the memory that a job shares with the one before it. */
function* takeTurn({ left, previous }, work) {
  try {
    if (previous) yield* waitUntil(() => Atomics.load(previous.left, 0) === previous.threadCount);
    yield* work;
  } finally {
    Atomics.add(left, 0, 1);
  }
}
function* groupParts({ grouping, splitting }, kernels) {
  yield* runJob(splitting, kernels);
  yield* waitUntil(() => isOver(splitting));
  yield* runJob(grouping, kernels);
}
function* countTables({ first, stages }, kernels) {
  for (const [stage, { paint, tables }] of stages.entries()) {
    if (paint) {
      // The colors of all stages are in the same memory.
      if (stage > 0) yield* waitUntil(() => stages[stage - 1].tables.every(isOver));
      yield* runJob(paint, kernels);
      yield* waitUntil(() => isOver(paint));
    }
    // Every thread starts with another table, so that few of them have to be added to each other.
    for (let index = 0; index < tables.length; index += 1) {
      const job = tables[(first + index) % tables.length];
      const { control, groupCount, id, table } = job;
      const next = Atomics.load(control, ${NEXT_GROUP});
      if (next > 0 && (groupCount - next) * ${GROUP_BLOCKS * KERNEL_ROWS} < table.length * ${MIN_JOINED_ROWS_PER_CELL}) continue;
      yield* runJob(job, kernels);
      if (stage === stages.length - 1 && Atomics.load(control, ${DONE_GROUPS}) === groupCount) postMessage({ doneCount: groupCount, groups: [], job: id });
    }
  }
}
function* runJob(data, kernels) {
  const { blockRows, blocksAtOnce, bytes, columns, control, end: memoryEnd, foundCount, from, groupCount, groups, isBackward, isColored, job, opCount, output, parts, results, rows, starts, stride, table, tableAt, tally, to, zoned } = data;
  const { base, exports: { finish_lines, run, split_groups } } = kernels;
  const own = reserve(kernels, memoryEnd);
  const { buffer } = own;
  const splits = [];
  const split = () => {
    split_groups(base + groups.at, base + groups.starts, groups.cellCount + 2, base + groups.out);
    const starts = new Uint32Array(buffer, base + groups.starts, groups.cellCount + 1);
    splits.push(pack(own.subarray(base + groups.out, base + groups.out + starts[groups.cellCount] * ${GROUP_BYTES}), starts, starts.subarray(1)));
  };
  own.set(bytes, base);
  const partStarts = parts && new Uint32Array(buffer, base + ${TABLE_AT}, ${PART_COUNT + 1});
  const streams = parts && parts.streams.map(({ at, type }) => new TYPES[type](buffer, base + at, ${KERNEL_ROWS}));
  /** Where the rows of a part are. */
  let count, pieces;
  const found = new Float64Array(buffer, kernels.found, foundCount);
  const first = new Uint32Array(buffer, kernels.first, 1);
  const kept = new Uint32Array(buffer, kernels.kept, ${KERNEL_ROWS + 1});
  const written = output && new TYPES[output.type](buffer, kernels[output.place], ${KERNEL_ROWS});
  const slots = columns.map(({ type }, slot) => new TYPES[type](buffer, kernels.columns + slot * ${KERNEL_ROWS * 8}, ${KERNEL_ROWS}));
  // As in \`getOutputLength\`.
  const lengthOf = (rows) => output.blockLength ? Math.ceil(rows / ${KERNEL_ROWS}) * output.blockLength : Math.ceil(rows / (output.place === 'mask' ? 32 : 1));
  let start, end;
  kernels.load = (slot) => {
    const { at, blockLength, shift, values } = columns[slot];
    if (pieces) {
      for (const { from, length, to } of pieces) {
        const part = values.subarray(from, from + length);
        slots[slot].set(part, to);
        fillMissing(slots[slot], to + part.length, to + length);
      }
    } else if (blockLength) {
      const first = (start - from) / ${KERNEL_ROWS} * blockLength;
      slots[slot].set(values.subarray(first, first + blockLength));
    } else if (kept[0] > 0) {
      const list = kept.subarray(1, kept[0] + 1);
      if (rows) gatherRows(values, shift, 0, list.length, list.map((place) => rows[place]), slots[slot]);
      else gatherRows(values, shift, 0, list.length, at === 0 ? list : list.map((row) => row - at * 2 ** shift), slots[slot]);
    } else if (rows) gatherRows(values, shift, start, end, rows, slots[slot]);
    else {
      const part = values.subarray((start >>> shift) - at, Math.ceil(end / 2 ** shift) - at);
      slots[slot].set(part);
      fillMissing(slots[slot], part.length, Math.ceil((end - start) / 2 ** shift));
    }
  };
  const blockCount = Math.ceil((to - from) / blockRows);
  const counts = table && new Int32Array(buffer, tableAt, table.length);
  let doneCount = 0;
  let part = 0;
  for (let group = Atomics.add(control, ${NEXT_GROUP}, 1); group < groupCount; group = Atomics.add(control, ${NEXT_GROUP}, 1)) {
    if (counts && doneCount === 0) own.fill(0, tableAt, memoryEnd);
    if (groups && doneCount === 0) own.fill(0, base + ${TABLE_AT}, base + groups.list);
    doneCount += 1;
    part = group;
    if (groups) {
      for ({ count, pieces } of gatherPart(starts, group, to)) {
        run(base, opCount, count);
        if (found[0] > groups.limit) split();
        yield;
      }
      Atomics.add(control, ${DONE_GROUPS}, 1);
      continue;
    }
    for (let index = group * blocksAtOnce; index < Math.min(blockCount, (group + 1) * blocksAtOnce); index += 1) {
      const block = isBackward ? blockCount - 1 - index : index;
      start = from + block * blockRows;
      end = Math.min(to, start + blockRows);
      for (const { at, verdicts } of zoned) own[at] = verdicts[block];
      first[0] = start;
      found.fill(0);
      // Without a row, the kernel does not write them.
      if (parts) partStarts.fill(0);
      results[block * stride] = run(base, opCount, end - start);
      results.set(found, block * stride + 1);
      if (parts) {
        starts.set(partStarts.map((place) => start - from + place), block * ${PART_COUNT + 1});
        streams.forEach((values, index) => { parts.outputs[index].set(values.subarray(0, partStarts[${PART_COUNT}]), start - from); });
      }
      if (output && output.isScattered) for (let row = start; row < end; row += 1) output.out[output.at + rows[row]] = written[row - start];
      else if (output) output.out.set(written.subarray(0, lengthOf(end - start)), output.at + lengthOf(block * blockRows));
    }
    if (!table && !tally) Atomics.add(control, ${DONE_GROUPS}, 1);
    yield;
  }
  // Nothing keeps the columns until the next job.
  kernels.load = undefined;
  if (Atomics.load(control, ${CANCELLED}) !== 0) return;
  if (tally && doneCount > 0) {
    tally.out.set(own.subarray(base + tally.start, base + tally.end));
    Atomics.add(control, ${DONE_GROUPS}, doneCount);
  }
  if (table && doneCount > 0) {
    if (isColored) finish_lines(tableAt, table.length / 4);
    addTable(table, counts, control, part, doneCount);
  }
  if (groups && doneCount > 0) split();
  if (job) postMessage({ doneCount, groups: splits, job });
}
/** The rows of a part, which has some in every block. Threads share a part that is much larger than the others, as they do when most rows have the same color. */
function* gatherPart(starts, group, rowCount) {
  const part = group % ${PART_COUNT};
  const slice = (group - part) / ${PART_COUNT};
  const blockCount = starts.length / ${PART_COUNT + 1};
  let size = 0;
  for (let at = part; at < starts.length; at += ${PART_COUNT + 1}) size += starts[at + 1] - starts[at];
  const sliceCount = size > rowCount * ${LARGE_PART} ? ${PART_SLICES} : 1;
  if (slice >= sliceCount) return;
  let count = 0;
  let pieces = [];
  for (let block = Math.floor(slice * blockCount / sliceCount); block < Math.floor((slice + 1) * blockCount / sliceCount); block += 1) {
    const at = block * ${PART_COUNT + 1} + part;
    for (let from = starts[at]; from < starts[at + 1];) {
      const length = Math.min(starts[at + 1] - from, ${PART_ROWS} - count);
      pieces.push({ from, length, to: count });
      count += length;
      from += length;
      if (count < ${PART_ROWS}) continue;
      yield { count, pieces };
      count = 0;
      pieces = [];
    }
  }
  if (count > 0) yield { count, pieces };
}
function reserve(kernels, end) {
  const { memory } = kernels.exports;
  const missing = end - memory.buffer.byteLength;
  if (missing > 0) memory.grow(Math.ceil(missing / 65536));
  return new Uint8Array(memory.buffer);
}
function* mergeGroups({ control, job, lists, parts }, kernels) {
  const { base, exports } = kernels;
  const { cellCount } = parts[0];
  const [starts, ends] = [new Uint32Array(cellCount), new Uint32Array(cellCount)];
  const merged = [];
  let doneCount = 0;
  let size = 0;
  for (let list = Atomics.add(control, 0, 1); list < lists.length; list = Atomics.add(control, 0, 1)) {
    doneCount += 1;
    let known = new Uint8Array(0);
    const found = lists[list].flatMap((cell) => parts.map(({ bounds, cellCount, groups, isMerged }) => {
      const part = groups.subarray(bounds[cell], bounds[cell + cellCount]);
      if (isMerged && part.length > known.length) known = part;
      return part;
    }));
    const length = found.reduce((sum, { length }) => sum + length, 0);
    if (length === 0) continue;
    const added = length - known.length;
    const bits = 33 - Math.clz32(added / ${GROUP_BYTES});
    const own = reserve(kernels, base + length + added + 4 * 2 ** bits);
    own.set(known, base);
    let at = base + known.length;
    for (const part of found) {
      if (part === known) continue;
      own.set(part, at);
      at += part.length;
    }
    const end = base + exports.merge_groups(base, known.length / ${GROUP_BYTES}, length / ${GROUP_BYTES}, at, at + added, bits) * ${GROUP_BYTES};
    merged.push(own.slice(base, end));
    starts[lists[list][0]] = size / ${GROUP_BYTES};
    size += end - base;
    ends[lists[list][0]] = size / ${GROUP_BYTES};
    yield;
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const groups of merged) {
    all.set(groups, at);
    at += groups.length;
  }
  postMessage({ doneCount, groups: [{ ...pack(all, starts, ends), isMerged: true }], job });
}
function pack(bytes, starts, ends) {
  const cellCount = ends.length;
  const bounds = new Uint32Array(new SharedArrayBuffer(cellCount * 8));
  for (let cell = 0; cell < cellCount; cell += 1) {
    bounds[cell] = starts[cell] * ${GROUP_BYTES};
    bounds[cell + cellCount] = ends[cell] * ${GROUP_BYTES};
  }
  const groups = new Uint8Array(new SharedArrayBuffer(bytes.length));
  groups.set(bytes);
  return { bounds, cellCount, groups };
}
function addTable(table, counts, control, part, doneCount) {
  // Every thread starts at another part.
  const size = Math.ceil(table.length / ${TABLE_PARTS});
  const left = new Set(Array.from({ length: ${TABLE_PARTS} }, (_, index) => (index + part * 7) % ${TABLE_PARTS}));
  while (left.size > 0) {
    for (const part of left) {
      if (Atomics.compareExchange(control, ${LOCKS} + part, 0, 1) !== 0) continue;
      addCounts(table, counts, part * size, Math.min(table.length, (part + 1) * size));
      Atomics.store(control, ${LOCKS} + part, 0);
      left.delete(part);
    }
  }
  Atomics.add(control, ${DONE_GROUPS}, doneCount);
}
// As in \`rowKernels.ts\`.
function fillMissing(values, from, to) {
  if (from < to && !(values instanceof BigInt64Array)) values.fill(NaN, from, to);
}
function gatherRows(values, shift, start, end, rows, out) {
  if (shift === 0) {
    for (let index = start; index < end; index += 1) out[index - start] = values[rows[index]];
    return;
  }
  for (let from = start; from < end; from += 32) {
    let bits = 0;
    for (let index = from; index < Math.min(end, from + 32); index += 1) bits |= (values[rows[index] >>> 5] >>> (rows[index] & 31) & 1) << (index - from);
    out[(from - start) >>> 5] = bits;
  }
}
function addCounts(table, counts, from, to) {
  for (let cell = from; cell < to; cell += 1) table[cell] = table[cell] + counts[cell] | 0;
}
${SORT_SOURCE}
${TEXT_SOURCE}
${HIDE_SOURCE}
${MAP_ORDER_SOURCE}
${REPEAT_SOURCE}`;

/** What a worker says when nothing is left of a job. */
interface Answer {
  /** The parts of the job that it has done. */
  readonly doneCount: number;
  readonly groups: readonly RowGroups[];
  readonly job: number;
}

/** Jobs that the page does not wait for. */
const awaited = new Map<number, (answer: Answer) => void>();
let lastJob = 0;

interface Threads {
  /** All of them answered or failed. */
  isSettled: boolean;
  /** The ones that answered. */
  readonly ready: Worker[];
  /** Resolves when all of them are settled. */
  readonly settled: Promise<void>;
  /** For marks and colors on their way to memory that is not shared. */
  output: SharedArrayBuffer | null;
  /** Memory for the counts of each thread that nobody reads any more. Browsers give shared memory back late, so the next job uses it again. */
  tallies: readonly Uint8Array[];
  /** What the workers do while the page goes on. It ends when one of them has died. */
  readonly jobs: Set<{ readonly colors?: ColorMemory | undefined; stop(): void }>;
  /** The browser frees it once no table needs it any more. */
  colors?: WeakRef<ColorMemory>;
}

/** Room for the colors of some rows, which one stage after the other paints. */
interface ColorMemory {
  readonly rows: Uint32Array;
  /** How many of the threads have left the last count that uses it. */
  users?: { readonly left: Int32Array; readonly threadCount: number };
}

let threads: Threads | null | undefined;
let startCount = 0;

/** How many jobs that the page waits for each worker has got. One that works in the background looks here between its blocks. */
const inboxes = new WeakMap<Worker, Int32Array>();

/** For a job that the page waits for. */
function sendJob(worker: Worker, job: object): void {
  Atomics.add(inboxes.get(worker)!, 0, 1);
  worker.postMessage(job);
}

/** Whether other threads can read a column without a copy. */
export const isShared = ({ buffer }: ArrayBufferView): boolean =>
  typeof SharedArrayBuffer !== 'undefined' && buffer instanceof SharedArrayBuffer;

/** An array for values that follow from a column, in shared memory if the column is. Then all cores can read it as well. */
export function createArrayLike<T extends ArrayBufferView>(
  Type: { readonly BYTES_PER_ELEMENT: number; new (buffer: ArrayBuffer): T }, length: number, source: unknown,
): T {
  const Memory = ArrayBuffer.isView(source) && isShared(source) ? SharedArrayBuffer as unknown as typeof ArrayBuffer : ArrayBuffer;
  return new Type(new Memory(length * Type.BYTES_PER_ELEMENT));
}

/** An array that all cores can read where the page allows it. */
export function createSharedArray<T extends ArrayBufferView>(
  Type: { readonly BYTES_PER_ELEMENT: number; new (buffer: ArrayBuffer): T }, length: number,
  /** The rows of the jobs that need it. */
  rowCount = length,
): T {
  const Memory = rowCount >= MIN_THREAD_ROWS && globalThis.crossOriginIsolated ? SharedArrayBuffer as unknown as typeof ArrayBuffer : ArrayBuffer;
  return new Type(new Memory(length * Type.BYTES_PER_ELEMENT));
}

/** Whether all cores can take part in a test of these columns. */
export function hasThreads(columns: readonly ArrayLike<unknown>[]): boolean {
  return threads != null && threads.ready.length > 0 && columns.every((values) => ArrayBuffer.isView(values) && isShared(values));
}

/** Whether all cores take part when a program goes through so many rows. */
export const usesThreads = (program: KernelProgram, rowCount: number): boolean =>
  threads != null && threads.ready.length > 0 && isForThreads(program, rowCount);

/** Threads get copies of the masks, but not of the columns. */
const canShare = ({ columns }: KernelProgram): boolean => columns.every(({ shift, values }) => shift === 5 || isShared(values));

const isForThreads = (program: KernelProgram, rowCount: number): boolean => {
  const { columns, groups, parts, tally } = program;
  return groups === undefined && rowCount >= (parts === undefined ? MIN_THREAD_ROWS : MIN_SPLIT_ROWS) && (tally === undefined || tally.end - tally.start <= MAX_TALLY_BYTES) &&
    canShare(program) && columns.some(({ values }) => isShared(values));
};

/** The same, or it is not known yet. */
export function mayHaveThreads(values: ArrayBufferView): boolean {
  return typeof Worker !== 'undefined' && isShared(values) && (threads === undefined || (threads !== null && (threads.ready.length > 0 || !threads.isSettled)));
}

/** Longer than workers take to start on a page that is not busy. */
const MAX_START_MS = 150;

/** Starts the workers before the first job for these columns. Resolves when they can help, or at once when they never will. */
export async function prepareThreads(
  columns: Iterable<unknown>, getModule: () => KernelModule | null, { maxMs = MAX_START_MS, minRows = MIN_THREAD_ROWS }: { readonly maxMs?: number; readonly minRows?: number } = {},
): Promise<void> {
  if (threads === undefined) {
    let isUseful = false;
    for (const values of columns) isUseful ||= ArrayBuffer.isView(values) && isShared(values) && (values as Uint8Array).length >= minRows;
    const module = isUseful ? getModule() : null;
    if (module === null) return;
    threads = startThreads(module);
  }
  if (threads === null || threads.isSettled) return;
  await (maxMs === Infinity ? threads.settled : Promise.race([threads.settled, new Promise((resolve) => { setTimeout(resolve, maxMs); })]));
}

/** Starts the workers. They help from the next job on that comes after their answer. */
function startThreads({ base, columns, first, found, kept, mask, module, numbers, painted }: KernelModule): Threads | null {
  const count = Math.min(MAX_WORKERS, (globalThis.navigator?.hardwareConcurrency ?? 1) - 1);
  if (typeof Worker === 'undefined' || count < 1) return null;
  startCount += 1;
  let settleAll!: () => void;
  const started: Threads = { isSettled: false, output: null, ready: [], settled: new Promise((resolve) => { settleAll = resolve; }), jobs: new Set(), tallies: [] };
  const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
  let openCount = count;
  const workers: Worker[] = [];
  try {
    for (let index = 0; index < count; index += 1) {
      const worker = new Worker(url, { name: 'm-charts kernels' });
      workers.push(worker);
      const settle = () => {
        openCount -= 1;
        if (openCount > 0) return;
        URL.revokeObjectURL(url);
        started.isSettled = true;
        settleAll();
      };
      worker.onmessage = () => {
        worker.onmessage = ({ data }: MessageEvent<Answer>) => { awaited.get(data.job)?.(data); };
        started.ready.push(worker);
        settle();
      };
      // The rules of a page can forbid such workers. Then the page works alone. One that has started goes on after an error, but its job is lost.
      worker.onerror = (event) => {
        event.preventDefault();
        if (!started.ready.includes(worker)) settle();
        for (const job of [...started.jobs]) job.stop();
      };
      const inbox = new Int32Array(new SharedArrayBuffer(4));
      inboxes.set(worker, inbox);
      worker.postMessage({ base, columns, first, found, inbox, kept, mask, module, numbers, painted });
    }
  } catch {
    for (const worker of workers) worker.terminate();
    URL.revokeObjectURL(url);
    return null;
  }
  return started;
}

interface StartedJob {
  readonly blockCount: number;
  /** For each group. */
  readonly blocksAtOnce: number;
  readonly control: Int32Array;
  readonly groupCount: number;
  /** Where the threads write. */
  readonly shared: BlockJob;
  /** Copies everything to where it belongs. */
  finish(): void;
}

const sharedPrograms = new WeakMap<Uint8Array, Uint8Array>();

/** One copy for all workers and jobs. Programs do not change. */
function shareProgram(bytes: Uint8Array): Uint8Array {
  let copy = sharedPrograms.get(bytes);
  if (copy === undefined) sharedPrograms.set(bytes, copy = toShared(bytes));
  return copy;
}

/** Gives back what a job without an answer counted, once somebody has read it. */
export function keepTallies(tallies: readonly Uint8Array[]): void {
  const own = tallies.filter(isShared);
  if (threads != null && own.length > 0) threads.tallies = own;
}

/**
 * What every worker needs to know. Several jobs for other rows of the same columns share the `copies` of whole columns.
 * `colors` start with the first row of the job.
 */
function describeJob(
  { base }: KernelModule, { blockRows = KERNEL_ROWS, from, output, program: { bytes, columns, foundCount, groups, isBackward, isColored, opCount, parts, zoned }, results, rows, stride, to }: BackgroundJob,
  tableLength?: number, { colors, copies }: { readonly colors?: ArrayBufferView; readonly copies?: Map<ArrayBufferView, Uint32Array> } = {},
) {
  const blockCount = Math.ceil((to - from) / blockRows);
  const blocksAtOnce = parts === undefined && rows === undefined ? GROUP_BLOCKS : 1;
  const share = (values: Uint32Array) => {
    let copy = copies!.get(values);
    if (copy === undefined) copies!.set(values, copy = toShared(values));
    return copy;
  };
  return {
    blockCount, blockRows, blocksAtOnce, bytes: shareProgram(bytes),
    columns: columns.map(({ blockLength, shift, values }) => {
      if (isShared(values)) return { at: values === colors ? from : 0, blockLength, shift, type: typeOf(values), values };
      if (copies !== undefined) return { at: 0, shift, type: typeOf(values), values: share(values as Uint32Array) };
      const at = rows === undefined ? from >>> shift : 0;
      const end = rows === undefined ? Math.ceil(to / 2 ** shift) : values.length;
      return { at, shift, type: typeOf(values), values: toShared((values as Uint32Array).subarray(at, end)) };
    }),
    control: new Int32Array(new SharedArrayBuffer((LOCKS + TABLE_PARTS) * 4)),
    end: base + (tableLength === undefined ? (groups ?? parts)?.end ?? bytes.byteLength : TABLE_AT + getTableBytes(tableLength, isColored)),
    foundCount, from, groupCount: Math.ceil(blockCount / blocksAtOnce), groups, isBackward, isColored, opCount, output: output && { ...output, type: typeOf(output.out) },
    results: new Float64Array(new SharedArrayBuffer(results.byteLength)), rows, stride, tableAt: base + TABLE_AT, to,
    zoned: zoned.map(({ at, step }) => ({
      at,
      verdicts: Uint8Array.from({ length: blockCount }, (_, block) => {
        const start = from + block * blockRows;
        return rows !== undefined ? 1 : checkZones(step, start, Math.min(to, start + blockRows));
      }),
    })),
  };
}

/** Memory that all threads see. Null when there is no room for it, so that the page has to do the job. */
function openShared(byteLength: number): SharedArrayBuffer | null {
  try {
    return new SharedArrayBuffer(byteLength);
  } catch {
    return null;
  }
}

/** Without an `id`, the workers do not answer. */
function startJob(kernels: KernelModule, job: BlockJob, id = 0): StartedJob | null {
  const { from, output, program: { tally }, results, rows, table, tallies, to } = job;
  if (to - from < (table?.length ?? 0) * MIN_ROWS_PER_CELL || !isForThreads(job.program, (to - from) * (rows === undefined ? 1 : LISTED_ROW_COST)) ||
    rows !== undefined && !isShared(rows)) return null;
  if (threads === undefined) threads = startThreads(kernels);
  if (threads === null || threads.ready.length === 0) return null;

  let sharedOutput = output;
  const outputLength = output === undefined ? 0 : output.isScattered ? output.out.length : getOutputLength(output, to - from);
  if (output !== undefined && !isShared(output.out)) {
    const byteLength = outputLength * output.out.BYTES_PER_ELEMENT;
    if (threads.output === null || threads.output.byteLength < byteLength) threads.output = openShared(byteLength);
    if (threads.output === null) return null;
    const out = new TYPES[typeOf(output.out)]!(threads.output as unknown as ArrayBuffer, 0, outputLength) as BlockOutput['out'];
    sharedOutput = { ...output, at: 0, out };
  }
  const tableMemory = table && openShared(table.byteLength);
  if (tableMemory === null) return null;
  const sharedTable = tableMemory && new Int32Array(tableMemory);
  const message = { ...describeJob(kernels, { ...job, output: sharedOutput }, table?.length), job: id, table: sharedTable };
  const { blockCount, blocksAtOnce, control, groupCount, results: sharedResults } = message;
  // The page only takes a part of the rows when it waits for the others.
  const helpers = threads.ready.slice(0, id === 0 ? groupCount - 1 : groupCount);
  const counted = tally ? helpers.map((_, index) => {
    const size = tally.end - tally.start;
    const known = threads!.tallies[index];
    // Threads that come too late write nothing.
    return known?.length === size ? known.fill(0) : new Uint8Array(new SharedArrayBuffer(size));
  }) : [];
  if (tally) threads.tallies = [];
  helpers.forEach((worker, index) => {
    const own = { ...message, tally: tally && { ...tally, out: counted[index] } };
    if (id === 0) sendJob(worker, own);
    else worker.postMessage(own);
  });

  return {
    blockCount, blocksAtOnce, control, groupCount, shared: { ...job, output: sharedOutput, results: sharedResults },
    finish() {
      if (table !== undefined) for (let cell = 0; cell < table.length; cell += 1) table[cell] = (table[cell]! + sharedTable![cell]!) | 0;
      results.set(sharedResults);
      tallies.push(...counted);
      if (output !== undefined && sharedOutput !== output) {
        output.out.set(sharedOutput!.out, output.at);
      }
    },
  };
}

/** Null when this thread has to do the job alone. */
export function runOnThreads(
  kernels: KernelModule, job: BlockJob, createLoop: (job: BlockJob) => (firstBlock: number, endBlock: number) => void,
): BlockJob | null {
  const started = startJob(kernels, job);
  if (started === null) return null;
  const { blockCount, blocksAtOnce, control, finish, groupCount, shared } = started;
  const run = createLoop(shared);
  const isOwn = new Uint8Array(groupCount);
  const runGroup = (group: number) => { run(group * blocksAtOnce, Math.min(blockCount, (group + 1) * blocksAtOnce)); };
  for (let group = Atomics.add(control, NEXT_GROUP, 1); group < groupCount; group = Atomics.add(control, NEXT_GROUP, 1)) {
    runGroup(group);
    isOwn[group] = 1;
    Atomics.add(control, DONE_GROUPS, 1);
  }
  const deadline = performance.now() + MAX_WAIT_MS;
  while (Atomics.load(control, DONE_GROUPS) < groupCount) {
    if (performance.now() < deadline) continue;
    stopThreads();
    if (job.table === undefined) return null;
    // The own rows are in the table already.
    for (let group = 0; group < groupCount; group += 1) if (isOwn[group] === 0) runGroup(group);
    return job;
  }
  finish();
  return job;
}

/** A table that workers count while the page goes on. */
export interface TableCount {
  cancel(): void;
  /** Settles when `state` changes. */
  readonly settled: Promise<void>;
  readonly state: 'done' | 'failed' | 'running';
  readonly table: Int32Array;
}

type BackgroundJob = Omit<BlockJob, 'groups' | 'table' | 'tallies'>;

export interface TableJob extends BackgroundJob {
  /** How many numbers a table has. */
  readonly tableLength: number;
}

/** Some rows: their colors first, if the tables need them, and then their lines in every table. */
export interface TableStage {
  readonly paint?: BackgroundJob;
  readonly tables: readonly TableJob[];
}

/** Memory for the colors of one stage. Null when the page has to do it. */
export function openColorMemory(rowCount: number): Uint32Array | null {
  if (threads == null || threads.ready.length === 0) return null;
  let colors = threads.colors?.deref();
  if (colors === undefined || colors.rows.length < rowCount) {
    const memory = openShared(rowCount * 4);
    if (memory === null) return null;
    threads.colors = new WeakRef(colors = { rows: new Uint32Array(memory) });
  }
  return colors.rows;
}

/** The job that takes this memory next, after all threads have left the one before. */
function takeMemory(memory: ColorMemory | undefined) {
  const left = new Int32Array(new SharedArrayBuffer(4));
  const previous = memory?.users;
  if (memory !== undefined) memory.users = { left, threadCount: threads!.ready.length };
  return { left, previous };
}

/** Counts all tables side by side, one stage after the other. Null when the page has to do it. */
export function countOnThreads(kernels: KernelModule, stages: readonly TableStage[]): TableCount[] | null {
  if (threads == null || threads.ready.length === 0) return null;
  if (!stages.every(({ paint, tables }) => (paint === undefined || canShare(paint.program)) && tables.every(({ program }) => canShare(program)))) return null;
  const { jobs, ready } = threads;
  const copies = new Map<ArrayBufferView, Uint32Array>();
  const tables = stages[0]!.tables.map(({ tableLength }) => openShared(tableLength * 4));
  if (!tables.every((table) => table !== null)) return null;
  const results = tables.map((table) => ({ id: lastJob += 1, table: new Int32Array(table) }));
  const messages = stages.map(({ paint, tables: tableJobs }) => ({
    paint: paint && describeJob(kernels, paint, undefined, { copies }),
    tables: tableJobs.map((job, index) => ({ ...describeJob(kernels, job, job.tableLength, { colors: paint?.output!.out, copies }), ...results[index]! })),
  }));
  const out = stages[0]!.paint?.output!.out;
  const memory = threads.colors?.deref();
  const colors = out !== undefined && memory?.rows === out ? memory : undefined;
  let openCount = results.length;
  let timer = setTimeout(stopThreads, MAX_JOB_MS);
  const counts = results.map(({ id, table }, index) => {
    let state: TableCount['state'] = 'running';
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => { settle = resolve; });
    const finish = (isDone: boolean) => {
      if (state !== 'running') return;
      state = isDone ? 'done' : 'failed';
      openCount -= 1;
      // Whoever still counts for it stops after these blocks. Nobody needs the colors after the last table.
      for (const stage of messages) {
        if (!isDone) stopJob(stage.tables[index]!);
        if (openCount === 0 && stage.paint) stopJob(stage.paint);
      }
      clearTimeout(timer);
      if (openCount > 0) timer = setTimeout(stopThreads, MAX_JOB_MS);
      jobs.delete(job);
      awaited.delete(id);
      settle();
    };
    const job = { colors, stop: () => { finish(false); } };
    jobs.add(job);
    awaited.set(id, () => { finish(true); });
    return { cancel: job.stop, settled, get state() { return state; }, table };
  });
  const turn = takeMemory(colors);
  ready.forEach((worker, first) => { worker.postMessage({ ...turn, first, stages: messages }); });
  return counts;
}

function stopJob({ control, groupCount }: { readonly control: Int32Array; readonly groupCount: number }): void {
  Atomics.store(control, CANCELLED, 1);
  Atomics.store(control, NEXT_GROUP, groupCount);
}

/** Lets every worker do a step once, with what it has kept from other ones. False like `runOnWorkers`. */
export const runOnAllWorkers = (step: { readonly phase: string } & Readonly<Record<string, unknown>>): Generator<undefined, boolean, void> =>
  runOnWorkers({ ...step, isForAll: true }, countWorkers());

/**
 * Lets the workers share the chunks of a step, while the page can go on. False without workers, or when one of them died.
 * What they wrote so far is worth nothing then.
 */
export function* runOnWorkers(step: { readonly phase: string } & Readonly<Record<string, unknown>>, chunkCount: number): Generator<undefined, boolean, void> {
  const own = threads;
  if (own == null || own.ready.length === 0) return false;
  const chunksAtOnce = own.ready.length * CHUNKS_PER_WORKER;
  for (let chunk = 0; chunk < chunkCount; chunk += chunksAtOnce) {
    const end = Math.min(chunkCount, chunk + chunksAtOnce);
    const control = new Int32Array(new SharedArrayBuffer(8));
    control[NEXT_GROUP] = chunk;
    for (const worker of own.ready) sendJob(worker, { ...step, chunkCount: end, control });
    let known = 0;
    let deadline = 0;
    let lastLook = -Infinity;
    for (;;) {
      const doneCount = Atomics.load(control, DONE_GROUPS);
      if (doneCount === end - chunk) break;
      const now = performance.now();
      // A page that slept did not wait, and its workers may have slept too.
      if (doneCount > known || now - lastLook > MAX_PAUSE_MS) deadline = now + MAX_WAIT_MS;
      else if (now > deadline) {
        stopThreads();
        return false;
      }
      known = doneCount;
      lastLook = now;
      yield;
      // Another job has found out that one of them died.
      if (threads !== own) return false;
    }
  }
  return true;
}

/** Other threads that can help. */
export const countWorkers = (): number => threads?.ready.length ?? 0;

/** The page stays free in the meantime. False when it has to do the job, or after `signal`. */
export async function runOnOtherThreads(kernels: KernelModule, job: BlockJob, signal?: AbortSignal): Promise<boolean> {
  await prepareThreads(job.program.columns.map(({ values }) => values), () => kernels);
  lastJob += 1;
  const id = lastJob;
  const started = startJob(kernels, job, id);
  if (started === null || await waitForAnswers(id, started, signal) === null) return false;
  started.finish();
  return true;
}

/**
 * Threads split some rows by their color, see `RowSplitting`. Then each part is grouped by a single one of them, which has all of its colors in
 * the caches. `plan` gets memory for the colors, the numbers and the moved values of all rows. Null when the page has to do it, or after `signal`.
 */
export async function groupPartsOnOtherThreads(
  kernels: KernelModule, splitting: BackgroundJob, plan: (outputs: readonly ArrayBufferView[]) => KernelProgram | null, signal?: AbortSignal,
): Promise<readonly RowGroups[] | null> {
  const { from, program: { columns, parts }, to } = splitting;
  await prepareThreads(columns.map(({ values }) => values), () => kernels, { minRows: MIN_SPLIT_ROWS });
  if (signal?.aborted || threads == null || threads.ready.length === 0 || !isForThreads(splitting.program, to - from)) return null;
  const rowCount = to - from;
  const places = [0];
  // Every column starts at a multiple of eight bytes.
  for (const { type } of parts!.streams) places.push(places.at(-1)! + Math.ceil(rowCount * TYPES[type]!.BYTES_PER_ELEMENT / 8) * 8);
  const { buffer } = openColorMemory(Math.ceil(places.at(-1)! / 4)) ?? {};
  if (buffer === undefined) return null;
  const outputs = parts!.streams.map(({ type }, index) => new TYPES[type]!(buffer as ArrayBuffer, places[index], rowCount));
  const program = plan(outputs);
  if (program === null) return null;
  const { ready } = threads;
  const partStarts = new Uint32Array(new SharedArrayBuffer(Math.ceil(rowCount / KERNEL_ROWS) * (PART_COUNT + 1) * 4));
  lastJob += 1;
  const message = {
    grouping: {
      ...describeJob(kernels, { from: 0, program, results: new Float64Array(0), stride: 0, to: rowCount }), groupCount: PART_COUNT * PART_SLICES, job: lastJob, starts: partStarts,
    },
    splitting: { ...describeJob(kernels, splitting), parts: { outputs, streams: parts!.streams }, starts: partStarts },
    ...takeMemory(threads.colors?.deref()),
  };
  for (const worker of ready) worker.postMessage(message);
  const stop = () => { stopJob(message.splitting); };
  signal?.addEventListener('abort', stop);
  // The signal of a chart lives longer than its jobs, and the job has the memory of all rows.
  try { return await waitForAnswers(lastJob, message.grouping, signal); } finally { signal?.removeEventListener('abort', stop); }
}

/** Merges the groups of some cells for each list, see `rowGroups.ts`. Null when the page has to do it. */
export async function mergeOnOtherThreads(
  lists: readonly (readonly number[])[], parts: readonly RowGroups[], signal?: AbortSignal,
): Promise<readonly RowGroups[] | null> {
  if (!threads || threads.ready.length === 0 || !parts.every(({ groups }) => isShared(groups))) return null;
  lastJob += 1;
  const job = { control: new Int32Array(new SharedArrayBuffer(LOCKS * 4)), groupCount: lists.length };
  for (const worker of threads.ready.slice(0, lists.length)) worker.postMessage({ control: job.control, job: lastJob, lists, parts });
  return waitForAnswers(lastJob, job, signal);
}

/** The groups that the workers have found when all parts of a job are done. Null when one of them has died, or after `signal`. */
function waitForAnswers(id: number, started: Pick<StartedJob, 'control' | 'groupCount'>, signal?: AbortSignal): Promise<RowGroups[] | null> {
  const found: RowGroups[] = [];
  const { jobs } = threads!;
  let openCount = started.groupCount;
  return new Promise((resolve) => {
    const settle = (result: RowGroups[] | null) => {
      clearTimeout(timer);
      jobs.delete(job);
      awaited.delete(id);
      signal?.removeEventListener('abort', stop);
      resolve(result);
    };
    const stop = () => {
      stopJob(started);
      settle(null);
    };
    const job = { stop };
    const timer = setTimeout(stopThreads, MAX_JOB_MS);
    jobs.add(job);
    awaited.set(id, ({ doneCount, groups }) => {
      openCount -= doneCount;
      found.push(...groups);
      if (openCount === 0) settle(found);
    });
    signal?.addEventListener('abort', stop);
    if (signal?.aborted) stop();
  });
}

function stopThreads(): void {
  const { jobs, ready } = threads!;
  threads = startCount < MAX_STARTS ? undefined : null;
  for (const worker of ready) worker.terminate();
  for (const job of [...jobs]) job.stop();
}

/** The array itself, or a copy that workers can read. */
export function toShared<T extends Uint8Array | Uint32Array>(values: T): T {
  if (isShared(values)) return values;
  const copy = new (values.constructor as new (buffer: SharedArrayBuffer) => T)(new SharedArrayBuffer(values.byteLength));
  copy.set(values);
  return copy;
}
