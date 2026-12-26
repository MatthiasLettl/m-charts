import { checkZones, getOutputLength, KERNEL_ROWS, TABLE_AT, TYPES, typeOf, type BlockOutput } from './rowKernelProgram.js';
import type { BlockJob, KernelModule } from './rowKernels.js';

/**
 * Runs kernels on all processor cores while the page waits. That needs columns
 * in shared memory, which browsers only have on cross-origin isolated pages.
 *
 * The page takes part itself. All threads take the next blocks from one
 * counter, so a slow or busy core only gets fewer of them, and the page never
 * waits longer than for the last blocks.
 */

/** With fewer rows, a single thread is done before the other ones wake up. */
const MIN_ROWS = 1 << 20;
/** Adding the tables of all threads takes as long as counting some rows per cell. */
const MIN_ROWS_PER_CELL = 2;
/** A thread takes this many blocks at once. */
const GROUP_BLOCKS = 8;
/** Parts of a table of lines that threads add to one after the other. */
const TABLE_PARTS = 64;
const MAX_WORKERS = 15;
/** A worker that takes longer has died. */
const MAX_WAIT_MS = 1000;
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
    const { exports } = new WebAssembly.Instance(data.module, { host: { load: (slot) => load(slot) } });
    kernels = { ...data, exports };
    postMessage(0);
    return;
  }
  const { answers, bytes, columns, control, foundCount, from, groupCount, opCount, output, results, stride, table, tableAt, tally, to, zoned } = data;
  const { base, exports: { memory, run } } = kernels;
  const missing = (table ? tableAt + table.byteLength : base + bytes.byteLength) - memory.buffer.byteLength;
  if (missing > 0) memory.grow(Math.ceil(missing / 65536));
  const { buffer } = memory;
  const own = new Uint8Array(buffer);
  own.set(bytes, base);
  const found = new Float64Array(buffer, kernels.found, foundCount);
  const first = new Uint32Array(buffer, kernels.first, 1);
  const written = output && new TYPES[output.type](buffer, kernels[output.place], ${KERNEL_ROWS});
  const slots = columns.map(({ type }, slot) => new TYPES[type](buffer, kernels.columns + slot * ${KERNEL_ROWS * 8}, ${KERNEL_ROWS}));
  // As in \`getOutputLength\`.
  const lengthOf = (rows) => output.blockLength ? Math.ceil(rows / ${KERNEL_ROWS}) * output.blockLength : Math.ceil(rows / (output.place === 'mask' ? 32 : 1));
  let start, end;
  load = (slot) => {
    const { at, shift, values } = columns[slot];
    slots[slot].set(values.subarray((start >>> shift) - at, Math.ceil(end / 2 ** shift) - at));
  };
  const blockCount = Math.ceil((to - from) / ${KERNEL_ROWS});
  const counts = table && new Int32Array(buffer, tableAt, table.length);
  let doneCount = 0;
  let part = 0;
  for (let group = Atomics.add(control, ${NEXT_GROUP}, 1); group < groupCount; group = Atomics.add(control, ${NEXT_GROUP}, 1)) {
    if (counts && doneCount === 0) counts.fill(0);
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
      if (output) output.out.set(written.subarray(0, lengthOf(end - start)), output.at + lengthOf(block * ${KERNEL_ROWS}));
    }
    if (!table && !tally) Atomics.add(control, ${DONE_GROUPS}, 1);
  }
  if (tally && doneCount > 0) {
    tally.out.set(own.subarray(base + tally.start, base + tally.end));
    Atomics.add(control, ${DONE_GROUPS}, doneCount);
  }
  if (table && doneCount > 0) addTable(table, counts, control, part, doneCount);
  if (answers) postMessage(0);
};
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
function addCounts(table, counts, from, to) {
  for (let cell = from; cell < to; cell += 1) table[cell] = table[cell] + counts[cell] | 0;
}`;

/** Jobs that the page does not wait for. Each of them looks whether it is done when a worker answers. */
const awaited = new Set<() => void>();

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

/** Whether all cores can take part in a test of these columns. */
export function hasThreads(columns: readonly ArrayLike<unknown>[]): boolean {
  return threads != null && threads.ready.length > 0 && columns.every((values) => ArrayBuffer.isView(values) && isShared(values));
}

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
    for (const values of columns) isUseful ||= ArrayBuffer.isView(values) && isShared(values) && (values as Uint8Array).length >= MIN_ROWS;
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
        worker.onmessage = () => { for (const look of awaited) look(); };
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

function startJob(kernels: KernelModule, job: BlockJob, answers = false): StartedJob | null {
  const { from, output, program: { bytes, columns, foundCount, opCount, tally, zoned }, results, stride, table, tallies, to } = job;
  if (to - from < Math.max(MIN_ROWS, (table?.length ?? 0) * MIN_ROWS_PER_CELL) || !columns.every(({ shift, values }) => shift === 5 || isShared(values)) ||
    !columns.some(({ values }) => isShared(values))) return null;
  if (threads === undefined) threads = startThreads(kernels);
  if (threads === null || threads.ready.length === 0) return null;

  const blockCount = Math.ceil((to - from) / KERNEL_ROWS);
  const groupCount = Math.ceil(blockCount / GROUP_BLOCKS);
  const control = new Int32Array(new SharedArrayBuffer((LOCKS + TABLE_PARTS) * 4));
  const sharedResults = new Float64Array(new SharedArrayBuffer(results.byteLength));
  let sharedOutput = output;
  const outputLength = output === undefined ? 0 : getOutputLength(output, to - from);
  if (output !== undefined && !isShared(output.out)) {
    const byteLength = outputLength * output.out.BYTES_PER_ELEMENT;
    if (threads.output === null || threads.output.byteLength < byteLength) threads.output = new SharedArrayBuffer(byteLength);
    const out = new TYPES[typeOf(output.out)]!(threads.output as unknown as ArrayBuffer, 0, outputLength) as BlockOutput['out'];
    sharedOutput = { ...output, at: 0, out };
  }
  const sharedTable = table && new Int32Array(new SharedArrayBuffer(table.byteLength));
  const message = {
    // One copy for all of them.
    answers, bytes: copyToSharedMemory(bytes),
    columns: columns.map(({ shift, values }) => {
      if (isShared(values)) return { at: 0, shift, type: typeOf(values), values };
      const at = from >>> shift;
      return { at, shift, type: typeOf(values), values: copyToSharedMemory((values as Uint32Array).subarray(at, Math.ceil(to / 2 ** shift))) };
    }),
    control, foundCount, from, groupCount, opCount, output: sharedOutput && { ...sharedOutput, type: typeOf(sharedOutput.out) },
    results: sharedResults, stride, table: sharedTable, tableAt: kernels.base + TABLE_AT, to,
    zoned: zoned.map(({ at, step }) => ({
      at,
      verdicts: Uint8Array.from({ length: blockCount }, (_, block) => {
        const start = from + block * KERNEL_ROWS;
        return checkZones(step, start, Math.min(to, start + KERNEL_ROWS));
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

/** The page stays free in the meantime. False when it has to do the job. */
export async function runOnOtherThreads(kernels: KernelModule, job: BlockJob): Promise<boolean> {
  await prepareThreads(job.program.columns.map(({ values }) => values), () => kernels);
  const started = startJob(kernels, job, true);
  return started !== null && new Promise((resolve) => {
    const settle = (isDone: boolean) => {
      clearTimeout(timer);
      awaited.delete(look);
      if (isDone) started.finish();
      resolve(isDone);
    };
    const look = () => { if (Atomics.load(started.control, DONE_GROUPS) >= started.groupCount) settle(true); };
    const timer = setTimeout(() => {
      stopThreads();
      settle(false);
    }, MAX_JOB_MS);
    awaited.add(look);
  });
}

function stopThreads(): void {
  for (const worker of threads?.ready ?? []) worker.terminate();
  threads = null;
}

function copyToSharedMemory<T extends Uint8Array | Uint32Array>(values: T): T {
  const copy = new (values.constructor as new (buffer: SharedArrayBuffer) => T)(new SharedArrayBuffer(values.byteLength));
  copy.set(values);
  return copy;
}
