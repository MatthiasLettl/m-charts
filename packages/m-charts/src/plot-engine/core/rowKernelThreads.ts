import { checkZones, getOutputLength, GROUP_BYTES, KERNEL_ROWS, TABLE_AT, TYPES, typeOf, type BlockOutput, type KernelProgram } from './rowKernelProgram.js';
import type { BlockJob, KernelModule, RowGroups } from './rowKernels.js';
import type { RowWork } from './rowWork.js';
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
/** Adding the tables of all threads takes as long as counting some rows per cell. */
const MIN_ROWS_PER_CELL = 2;
/** A thread takes this many blocks at once. */
const GROUP_BLOCKS = 8;
/** Parts of a table of lines that threads add to one after the other. */
const TABLE_PARTS = 64;
const MAX_WORKERS = 15;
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

/** The counters of a job in shared memory. */
const NEXT_GROUP = 0;
const DONE_GROUPS = 1;
/** One for each part of a table that a thread adds to at the moment. */
const LOCKS = 2;

/**
 * The same loop as in `rowKernels.ts`. It is a text, as a library cannot know
 * under which address an app would serve a file for a worker.
 */
const WORKER_SOURCE = `
const TYPES = [Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array, BigInt64Array];
let kernels, load;
onmessage = ({ data }) => {
  if (data.module) {
    const { exports } = new WebAssembly.Instance(data.module, { host: { exp: Math.exp, load: (slot) => load(slot), log: Math.log, log10: Math.log10, pow: Math.pow } });
    kernels = { ...data, exports };
    postMessage(0);
    return;
  }
  if (data.phase) {
    const { chunkCount, chunkRows, control, count, phase } = data;
    for (let chunk = Atomics.add(control, ${NEXT_GROUP}, 1); chunk < chunkCount; chunk = Atomics.add(control, ${NEXT_GROUP}, 1)) {
      sortPhases[phase](data, chunk * chunkRows, Math.min(count, (chunk + 1) * chunkRows), chunk);
      Atomics.add(control, ${DONE_GROUPS}, 1);
    }
    return;
  }
  if (data.lists) return mergeGroups(data);
  const { bytes, columns, control, end: memoryEnd, foundCount, from, groupCount, groups, job, opCount, output, results, rows, stride, table, tableAt, tally, to, zoned } = data;
  const { base, exports: { run, split_groups } } = kernels;
  const own = reserve(memoryEnd);
  const { buffer } = own;
  const splits = [];
  const split = () => {
    split_groups(base + groups.at, base + groups.starts, groups.cellCount + 2, base + groups.out);
    const starts = new Uint32Array(buffer, base + groups.starts, groups.cellCount + 1);
    splits.push(pack(own.subarray(base + groups.out, base + groups.out + starts[groups.cellCount] * ${GROUP_BYTES}), starts, starts.subarray(1)));
  };
  own.set(bytes, base);
  const found = new Float64Array(buffer, kernels.found, foundCount);
  const first = new Uint32Array(buffer, kernels.first, 1);
  const written = output && new TYPES[output.type](buffer, kernels[output.place], ${KERNEL_ROWS});
  const slots = columns.map(({ type }, slot) => new TYPES[type](buffer, kernels.columns + slot * ${KERNEL_ROWS * 8}, ${KERNEL_ROWS}));
  // As in \`getOutputLength\`.
  const lengthOf = (rows) => output.blockLength ? Math.ceil(rows / ${KERNEL_ROWS}) * output.blockLength : Math.ceil(rows / (output.place === 'mask' ? 32 : 1));
  let start, end;
  load = (slot) => {
    const { at, blockLength, shift, values } = columns[slot];
    if (blockLength) {
      const first = (start - from) / ${KERNEL_ROWS} * blockLength;
      slots[slot].set(values.subarray(first, first + blockLength));
    } else if (rows) gatherRows(values, shift, start, end, rows, slots[slot]);
    else slots[slot].set(values.subarray((start >>> shift) - at, Math.ceil(end / 2 ** shift) - at));
  };
  const blockCount = Math.ceil((to - from) / ${KERNEL_ROWS});
  const counts = table && new Int32Array(buffer, tableAt, table.length);
  let doneCount = 0;
  let part = 0;
  for (let group = Atomics.add(control, ${NEXT_GROUP}, 1); group < groupCount; group = Atomics.add(control, ${NEXT_GROUP}, 1)) {
    if (counts && doneCount === 0) counts.fill(0);
    if (groups && doneCount === 0) own.fill(0, base + ${TABLE_AT}, base + groups.out);
    doneCount += 1;
    part = group;
    for (let block = group * ${GROUP_BLOCKS}; block < Math.min(blockCount, (group + 1) * ${GROUP_BLOCKS}); block += 1) {
      start = from + block * ${KERNEL_ROWS};
      end = Math.min(to, start + ${KERNEL_ROWS});
      for (const { at, verdicts } of zoned) own[at] = verdicts[block];
      first[0] = start;
      found.fill(0);
      results[block * stride] = run(base, opCount, end - start);
      results.set(found, block * stride + 1);
      if (groups && found[0] > groups.limit) split();
      if (output && output.isScattered) for (let index = start; index < end; index += 1) output.out[output.at + rows[index]] = written[index - start];
      else if (output) output.out.set(written.subarray(0, lengthOf(end - start)), output.at + lengthOf(block * ${KERNEL_ROWS}));
    }
    if (!table && !tally) Atomics.add(control, ${DONE_GROUPS}, 1);
  }
  if (tally && doneCount > 0) {
    tally.out.set(own.subarray(base + tally.start, base + tally.end));
    Atomics.add(control, ${DONE_GROUPS}, doneCount);
  }
  if (table && doneCount > 0) addTable(table, counts, control, part, doneCount);
  if (groups && doneCount > 0) split();
  if (job) postMessage({ doneCount, groups: splits, job });
};
function reserve(end) {
  const { memory } = kernels.exports;
  const missing = end - memory.buffer.byteLength;
  if (missing > 0) memory.grow(Math.ceil(missing / 65536));
  return new Uint8Array(memory.buffer);
}
function mergeGroups({ control, job, lists, parts }) {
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
    const own = reserve(base + length + added + 4 * 2 ** bits);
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
${TEXT_SOURCE}`;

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
}

let threads: Threads | null | undefined;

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
const isForThreads = ({ columns, tally }: KernelProgram, rowCount: number): boolean =>
  rowCount >= MIN_THREAD_ROWS && (tally === undefined || tally.end - tally.start <= MAX_TALLY_BYTES) &&
  columns.every(({ shift, values }) => shift === 5 || isShared(values)) && columns.some(({ values }) => isShared(values));

/** The same, or it is not known yet. */
export function mayHaveThreads(values: ArrayBufferView): boolean {
  return typeof Worker !== 'undefined' && isShared(values) && (threads === undefined || (threads !== null && (threads.ready.length > 0 || !threads.isSettled)));
}

/** Longer than workers take to start on a page that is not busy. */
const MAX_START_MS = 150;

/** Starts the workers before the first job for these columns. Resolves when they can help, or at once when they never will. */
export async function prepareThreads(columns: Iterable<unknown>, getModule: () => KernelModule | null): Promise<void> {
  if (threads === undefined) {
    let isUseful = false;
    for (const values of columns) isUseful ||= ArrayBuffer.isView(values) && isShared(values) && (values as Uint8Array).length >= MIN_THREAD_ROWS;
    const module = isUseful ? getModule() : null;
    if (module === null) return;
    threads = startThreads(module);
  }
  if (threads !== null && !threads.isSettled) await Promise.race([threads.settled, new Promise((resolve) => { setTimeout(resolve, MAX_START_MS); })]);
}

/** Starts the workers. They help from the next job on that comes after their answer. */
function startThreads({ base, columns, first, found, mask, module, numbers, painted }: KernelModule): Threads | null {
  const count = Math.min(MAX_WORKERS, (globalThis.navigator?.hardwareConcurrency ?? 1) - 1);
  if (typeof Worker === 'undefined' || count < 1) return null;
  let settleAll!: () => void;
  const started: Threads = { isSettled: false, output: null, ready: [], settled: new Promise((resolve) => { settleAll = resolve; }) };
  const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
  let openCount = count;
  try {
    for (let index = 0; index < count; index += 1) {
      const worker = new Worker(url, { name: 'm-charts kernels' });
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
      // The rules of a page can forbid such workers. Then the page works alone.
      worker.onerror = (event) => {
        event.preventDefault();
        settle();
      };
      worker.postMessage({ base, columns, first, found, mask, module, numbers, painted });
    }
  } catch {
    return null;
  }
  return started;
}

interface StartedJob {
  readonly blockCount: number;
  readonly control: Int32Array;
  readonly groupCount: number;
  /** Where the threads write. */
  readonly shared: BlockJob;
  /** Copies everything to where it belongs. */
  finish(): void;
}

/** Without an `id`, the workers do not answer. */
function startJob(kernels: KernelModule, job: BlockJob, id = 0): StartedJob | null {
  const { from, output, program: { bytes, columns, foundCount, groups, opCount, tally, zoned }, results, rows, stride, table, tallies, to } = job;
  if (groups !== undefined && id === 0) return null;
  if (to - from < (table?.length ?? 0) * MIN_ROWS_PER_CELL || !isForThreads(job.program, to - from) || rows !== undefined && !isShared(rows)) return null;
  if (threads === undefined) threads = startThreads(kernels);
  if (threads === null || threads.ready.length === 0) return null;

  const blockCount = Math.ceil((to - from) / KERNEL_ROWS);
  const groupCount = Math.ceil(blockCount / GROUP_BLOCKS);
  const control = new Int32Array(new SharedArrayBuffer((LOCKS + TABLE_PARTS) * 4));
  const sharedResults = new Float64Array(new SharedArrayBuffer(results.byteLength));
  let sharedOutput = output;
  const outputLength = output === undefined ? 0 : output.isScattered ? output.out.length : getOutputLength(output, to - from);
  if (output !== undefined && !isShared(output.out)) {
    const byteLength = outputLength * output.out.BYTES_PER_ELEMENT;
    if (threads.output === null || threads.output.byteLength < byteLength) threads.output = new SharedArrayBuffer(byteLength);
    const out = new TYPES[typeOf(output.out)]!(threads.output as unknown as ArrayBuffer, 0, outputLength) as BlockOutput['out'];
    sharedOutput = { ...output, at: 0, out };
  }
  const sharedTable = table && new Int32Array(new SharedArrayBuffer(table.byteLength));
  const message = {
    // One copy for all of them.
    bytes: toShared(bytes),
    columns: columns.map(({ blockLength, shift, values }) => {
      if (isShared(values)) return { at: 0, blockLength, shift, type: typeOf(values), values };
      const at = rows === undefined ? from >>> shift : 0;
      const end = rows === undefined ? Math.ceil(to / 2 ** shift) : values.length;
      return { at, shift, type: typeOf(values), values: toShared((values as Uint32Array).subarray(at, end)) };
    }),
    control, end: kernels.base + (table ? TABLE_AT + table.byteLength : groups?.end ?? bytes.byteLength),
    foundCount, from, groupCount, groups, job: id, opCount, output: sharedOutput && { ...sharedOutput, type: typeOf(sharedOutput.out) },
    results: sharedResults, rows, stride, table: sharedTable, tableAt: kernels.base + TABLE_AT, to,
    zoned: zoned.map(({ at, step }) => ({
      at,
      verdicts: Uint8Array.from({ length: blockCount }, (_, block) => {
        const start = from + block * KERNEL_ROWS;
        return rows !== undefined ? 1 : checkZones(step, start, Math.min(to, start + KERNEL_ROWS));
      }),
    })),
  };
  const helpers = threads.ready.slice(0, groupCount - 1);
  const counted = tally ? helpers.map(() => new Uint8Array(new SharedArrayBuffer(tally.end - tally.start))) : [];
  helpers.forEach((worker, index) => { worker.postMessage({ ...message, tally: tally && { ...tally, out: counted[index] } }); });

  return {
    blockCount, control, groupCount, shared: { ...job, output: sharedOutput, results: sharedResults },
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
  const { blockCount, control, finish, groupCount, shared } = started;
  const run = createLoop(shared);
  const isOwn = new Uint8Array(groupCount);
  const runGroup = (group: number) => { run(group * GROUP_BLOCKS, Math.min(blockCount, (group + 1) * GROUP_BLOCKS)); };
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

/**
 * Lets the workers share the chunks of a step, while the page can go on. False without workers, or when one of them died.
 * What they wrote so far is worth nothing then.
 */
export function* runOnWorkers(step: { readonly phase: string } & Readonly<Record<string, unknown>>, chunkCount: number): RowWork<boolean> {
  if (threads == null) return false;
  const chunksAtOnce = threads.ready.length * CHUNKS_PER_WORKER;
  for (let chunk = 0; chunk < chunkCount; chunk += chunksAtOnce) {
    if (threads == null || threads.ready.length === 0) return false;
    const end = Math.min(chunkCount, chunk + chunksAtOnce);
    const control = new Int32Array(new SharedArrayBuffer(8));
    control[NEXT_GROUP] = chunk;
    for (const worker of threads.ready) worker.postMessage({ ...step, chunkCount: end, control });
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
    }
  }
  return true;
}

/** The page stays free in the meantime. False when it has to do the job. */
export async function runOnOtherThreads(kernels: KernelModule, job: BlockJob): Promise<boolean> {
  await prepareThreads(job.program.columns.map(({ values }) => values), () => kernels);
  lastJob += 1;
  const id = lastJob;
  const started = startJob(kernels, job, id);
  const groups = started && await waitForAnswers(id, started.groupCount);
  if (groups === null) return false;
  started!.finish();
  job.groups.push(...groups);
  return true;
}

/** Merges the groups of some cells for each list, see `rowGroups.ts`. Null when the page has to do it. */
export async function mergeOnOtherThreads(lists: readonly (readonly number[])[], parts: readonly RowGroups[]): Promise<readonly RowGroups[] | null> {
  if (!threads || threads.ready.length === 0 || !parts.every(({ groups }) => isShared(groups))) return null;
  lastJob += 1;
  const control = new Int32Array(new SharedArrayBuffer(4));
  for (const worker of threads.ready.slice(0, lists.length)) worker.postMessage({ control, job: lastJob, lists, parts });
  return waitForAnswers(lastJob, lists.length);
}

/** The groups that the workers have found when all parts of a job are done, or null when one of them has died. */
function waitForAnswers(job: number, partCount: number): Promise<RowGroups[] | null> {
  const found: RowGroups[] = [];
  let openCount = partCount;
  return new Promise((resolve) => {
    const settle = (result: RowGroups[] | null) => {
      clearTimeout(timer);
      awaited.delete(job);
      resolve(result);
    };
    const timer = setTimeout(() => {
      stopThreads();
      settle(null);
    }, MAX_JOB_MS);
    awaited.set(job, ({ doneCount, groups }) => {
      openCount -= doneCount;
      found.push(...groups);
      if (openCount === 0) settle(found);
    });
  });
}

function stopThreads(): void {
  for (const worker of threads?.ready ?? []) worker.terminate();
  threads = null;
}

/** The array itself, or a copy that workers can read. */
export function toShared<T extends Uint8Array | Uint32Array>(values: T): T {
  if (isShared(values)) return values;
  const copy = new (values.constructor as new (buffer: SharedArrayBuffer) => T)(new SharedArrayBuffer(values.byteLength));
  copy.set(values);
  return copy;
}
