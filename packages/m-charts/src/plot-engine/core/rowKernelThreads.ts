import { checkZones, getOutputLength, getTableBytes, KERNEL_ROWS, TYPES, typeOf, type BlockOutput } from './rowKernelProgram.js';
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
/** The same for a thread that joins others, whose rows are not that many times slower to count. */
const MIN_JOINED_ROWS_PER_CELL = 0.5;
/** Parts of a table of lines that threads add to one after the other. */
const TABLE_PARTS = 64;
const MAX_WORKERS = 15;
/** A worker that takes longer has died. */
const MAX_WAIT_MS = 1000;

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
let kernels, load;
onmessage = ({ data }) => {
  if (data.module) {
    const { exports } = new WebAssembly.Instance(data.module, { host: { exp: Math.exp, load: (slot) => load(slot), log: Math.log, log10: Math.log10, pow: Math.pow } });
    kernels = { ...data, exports };
    postMessage(0);
    return;
  }
  if (!data.stages) runJob(data);
  else try {
    countTables(data);
  } finally {
    Atomics.add(data.left, 0, 1);
  }
};
const pause = new Int32Array(new SharedArrayBuffer(4));
const waitUntil = (isTrue) => { while (!isTrue()) Atomics.wait(pause, 0, 0, 0.1); };
const isOver = ({ control, groupCount }) => Atomics.load(control, ${DONE_GROUPS}) === groupCount || Atomics.load(control, ${CANCELLED}) !== 0;
function countTables({ first, previous, stages }) {
  if (previous) waitUntil(() => Atomics.load(previous.left, 0) === previous.threadCount);
  for (const [stage, { paint, tables }] of stages.entries()) {
    if (paint) {
      // The colors of all stages are in the same memory.
      if (stage > 0) waitUntil(() => stages[stage - 1].tables.every(isOver));
      runJob(paint);
      waitUntil(() => isOver(paint));
    }
    // Every thread starts with another table, so that few of them have to be added to each other.
    for (let index = 0; index < tables.length; index += 1) {
      const job = tables[(first + index) % tables.length];
      const { control, groupCount, id, table } = job;
      const next = Atomics.load(control, ${NEXT_GROUP});
      if (next > 0 && (groupCount - next) * ${GROUP_BLOCKS * KERNEL_ROWS} < table.length * ${MIN_JOINED_ROWS_PER_CELL}) continue;
      runJob(job);
      if (stage === stages.length - 1 && Atomics.load(control, ${DONE_GROUPS}) === groupCount) postMessage(id);
    }
  }
}
function runJob({ bytes, columns, control, foundCount, from, groupCount, isColored, opCount, output, results, rows, stride, table, tableAt, tableBytes, tally, to, zoned }) {
  const { base, exports: { finish_lines, memory, run } } = kernels;
  const missing = (table ? tableAt + tableBytes : base + bytes.byteLength) - memory.buffer.byteLength;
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
    if (counts && doneCount === 0) new Uint8Array(buffer, tableAt, tableBytes).fill(0);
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
      if (output && output.isScattered) for (let index = start; index < end; index += 1) output.out[output.at + rows[index]] = written[index - start];
      else if (output) output.out.set(written.subarray(0, lengthOf(end - start)), output.at + lengthOf(block * ${KERNEL_ROWS}));
    }
    if (!table && !tally) Atomics.add(control, ${DONE_GROUPS}, 1);
  }
  if (tally && doneCount > 0) {
    tally.out.set(own.subarray(base + tally.start, base + tally.end));
    Atomics.add(control, ${DONE_GROUPS}, doneCount);
  }
  if (!table || doneCount === 0 || Atomics.load(control, ${CANCELLED})) return;
  if (isColored) finish_lines(tableAt, table.length / 4);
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
}`;

interface Threads {
  /** The ones that answered. */
  readonly ready: Worker[];
  /** Resolves when all of them answered or failed. */
  readonly settled: Promise<void>;
  /** For marks and colors on their way to memory that is not shared. */
  output: SharedArrayBuffer | null;
  /** Tables that the workers count while the page goes on, by their numbers. */
  readonly tables: Map<number, { readonly colors: ColorMemory | undefined; finish(isDone: boolean): void }>;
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
  const Memory = rowCount >= MIN_ROWS && globalThis.crossOriginIsolated ? SharedArrayBuffer as unknown as typeof ArrayBuffer : ArrayBuffer;
  return new Type(new Memory(length * Type.BYTES_PER_ELEMENT));
}

/** Whether all cores can take part in a test of these columns. */
export function hasThreads(columns: readonly ArrayLike<unknown>[]): boolean {
  return threads != null && threads.ready.length > 0 && columns.every((values) => ArrayBuffer.isView(values) && isShared(values));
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
  if (threads !== null) await Promise.race([threads.settled, new Promise((resolve) => { setTimeout(resolve, MAX_START_MS); })]);
}

/** Starts the workers. They help from the next job on that comes after their answer. */
function startThreads({ base, columns, first, found, mask, module, numbers, painted }: KernelModule): Threads | null {
  const count = Math.min(MAX_WORKERS, (globalThis.navigator?.hardwareConcurrency ?? 1) - 1);
  if (typeof Worker === 'undefined' || count < 1) return null;
  let settleAll!: () => void;
  const started: Threads = { output: null, ready: [], settled: new Promise((resolve) => { settleAll = resolve; }), tables: new Map() };
  const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
  let openCount = count;
  try {
    for (let index = 0; index < count; index += 1) {
      const worker = new Worker(url, { name: 'm-charts kernels' });
      const settle = () => {
        openCount -= 1;
        if (openCount > 0) return;
        URL.revokeObjectURL(url);
        settleAll();
      };
      worker.onmessage = ({ data }: MessageEvent<number>) => {
        if (data > 0) {
          started.tables.get(data)?.finish(true);
          return;
        }
        started.ready.push(worker);
        settle();
      };
      // The rules of a page can forbid such workers. Then the page works alone.
      worker.onerror = (event) => {
        event.preventDefault();
        if (!started.ready.includes(worker)) settle();
        for (const table of [...started.tables.values()]) table.finish(false);
      };
      worker.postMessage({ base, columns, first, found, mask, module, numbers, painted });
    }
  } catch {
    return null;
  }
  return started;
}

/** Null when this thread has to do the job alone. */
export function runOnThreads(
  kernels: KernelModule, job: BlockJob, createLoop: (job: BlockJob) => (firstBlock: number, endBlock: number) => void,
): BlockJob | null {
  const { from, output, program: { columns, tally }, results, rows, table, tallies, to } = job;
  if (to - from < Math.max(MIN_ROWS, (table?.length ?? 0) * MIN_ROWS_PER_CELL) || !columns.every(({ shift, values }) => shift === 5 || isShared(values)) ||
    !columns.some(({ values }) => isShared(values)) || rows !== undefined && !isShared(rows)) return null;
  if (threads === undefined) threads = startThreads(kernels);
  if (threads === null || threads.ready.length === 0) return null;

  const message = shareJob(job);
  const { blockCount, control, groupCount, results: sharedResults, table: sharedTable } = message;
  let sharedOutput = output;
  const outputLength = output === undefined ? 0 : output.isScattered ? output.out.length : getOutputLength(output, to - from);
  if (output !== undefined && !isShared(output.out)) {
    const byteLength = outputLength * output.out.BYTES_PER_ELEMENT;
    if (threads.output === null || threads.output.byteLength < byteLength) threads.output = new SharedArrayBuffer(byteLength);
    const out = new TYPES[typeOf(output.out)]!(threads.output as unknown as ArrayBuffer, 0, outputLength) as BlockOutput['out'];
    sharedOutput = { ...output, at: 0, out };
  }
  const helpers = threads.ready.slice(0, groupCount - 1);
  const counted = tally ? helpers.map(() => new Uint8Array(new SharedArrayBuffer(tally.end - tally.start))) : [];
  const sentOutput = sharedOutput && { ...sharedOutput, type: typeOf(sharedOutput.out) };
  helpers.forEach((worker, index) => { worker.postMessage({ ...message, output: sentOutput, tally: tally && { ...tally, out: counted[index] } }); });

  const run = createLoop({ ...job, output: sharedOutput, results: sharedResults });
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
    for (const worker of threads.ready) worker.terminate();
    for (const { finish } of [...threads.tables.values()]) finish(false);
    threads = null;
    if (table === undefined) return null;
    // The own rows are in the table already.
    for (let group = 0; group < groupCount; group += 1) if (isOwn[group] === 0) runGroup(group);
    return job;
  }
  if (table !== undefined) for (let cell = 0; cell < table.length; cell += 1) table[cell] = (table[cell]! + sharedTable![cell]!) | 0;
  results.set(sharedResults);
  tallies.push(...counted);
  if (output !== undefined && sharedOutput !== output) {
    output.out.set(sharedOutput!.out, output.at);
  }
  return job;
}

/**
 * What every worker needs to know. Several jobs for other rows of the same columns share the `copies` of whole columns.
 * `colors` start with the first row of the job.
 */
function shareJob(
  { from, program: { bytes, columns, foundCount, isColored, opCount, zoned }, results, rows, stride, table, to }: BlockJob,
  copies?: Map<ArrayBufferView, Uint32Array>, colors?: ArrayBufferView,
) {
  const blockCount = Math.ceil((to - from) / KERNEL_ROWS);
  const groupCount = Math.ceil(blockCount / GROUP_BLOCKS);
  const share = (values: Uint32Array) => {
    let copy = copies!.get(values);
    if (copy === undefined) copies!.set(values, copy = copyToSharedMemory(values));
    return copy;
  };
  return {
    blockCount, bytes,
    columns: columns.map(({ blockLength, shift, values }) => {
      if (isShared(values)) return { at: values === colors ? from : 0, blockLength, shift, type: typeOf(values), values };
      if (copies !== undefined) return { at: 0, shift, type: typeOf(values), values: share(values as Uint32Array) };
      const at = rows === undefined ? from >>> shift : 0;
      const end = rows === undefined ? Math.ceil(to / 2 ** shift) : values.length;
      return { at, shift, type: typeOf(values), values: copyToSharedMemory((values as Uint32Array).subarray(at, end)) };
    }),
    control: new Int32Array(new SharedArrayBuffer((LOCKS + TABLE_PARTS) * 4)), foundCount, from, groupCount, isColored, opCount,
    results: new Float64Array(new SharedArrayBuffer(results.byteLength)), rows, stride,
    table: table && new Int32Array(new SharedArrayBuffer(table.byteLength)), tableAt: table?.byteOffset,
    tableBytes: table && getTableBytes(table.length, isColored), to,
    zoned: zoned.map(({ at, step }) => ({
      at,
      verdicts: Uint8Array.from({ length: blockCount }, (_, block) => {
        const start = from + block * KERNEL_ROWS;
        return rows !== undefined ? 1 : checkZones(step, start, Math.min(to, start + KERNEL_ROWS));
      }),
    })),
  };
}

/** A table that workers count while the page goes on. */
export interface TableCount {
  cancel(): void;
  /** Settles when `state` changes. */
  readonly settled: Promise<void>;
  readonly state: 'done' | 'failed' | 'running';
  readonly table: Int32Array;
}

let tableNumber = 0;

export interface TableJob extends Omit<BlockJob, 'table' | 'tallies'> {
  /** Where a thread counts its rows, and how many numbers a table has. */
  readonly tableAt: number;
  readonly tableLength: number;
}

/** Some rows: their colors first, if the tables need them, and then their lines in every table. */
export interface TableStage {
  readonly paint?: Omit<BlockJob, 'tallies'>;
  readonly tables: readonly TableJob[];
}

/** Memory for the colors of one stage. Null when the page has to do it. */
export function openColorMemory(rowCount: number): Uint32Array | null {
  if (threads == null || threads.ready.length === 0) return null;
  let colors = threads.colors?.deref();
  if (colors === undefined || colors.rows.length < rowCount) {
    try {
      threads.colors = new WeakRef(colors = { rows: new Uint32Array(new SharedArrayBuffer(rowCount * 4)) });
    } catch {
      return null;
    }
  }
  return colors.rows;
}

/** Counts all tables side by side, one stage after the other. Null when the page has to do it. */
export function countOnThreads(stages: readonly TableStage[]): TableCount[] | null {
  if (threads == null || threads.ready.length === 0) return null;
  const canRead = ({ program: { columns } }: Pick<BlockJob, 'program'>) => columns.every(({ shift, values }) => shift === 5 || isShared(values));
  if (!stages.every(({ paint, tables }) => (paint === undefined || canRead(paint)) && tables.every(canRead))) return null;
  const { ready, tables } = threads;
  const copies = new Map<ArrayBufferView, Uint32Array>();
  const results = stages[0]!.tables.map(({ tableLength }) => ({ id: tableNumber += 1, table: new Int32Array(new SharedArrayBuffer(tableLength * 4)) }));
  const messages = stages.map(({ paint, tables: tableJobs }) => ({
    paint: paint && { ...shareJob({ ...paint, tallies: [] }, copies), output: { ...paint.output!, type: typeOf(paint.output!.out) } },
    tables: tableJobs.map(({ tableAt, tableLength, ...job }, index) => ({
      ...shareJob({ ...job, tallies: [] }, copies, paint?.output!.out), ...results[index]!, tableAt, tableBytes: getTableBytes(tableLength, job.program.isColored),
    })),
  }));
  const out = stages[0]!.paint?.output!.out;
  const memory = threads.colors?.deref();
  const colors = out !== undefined && memory?.rows === out ? memory : undefined;
  const users = { left: new Int32Array(new SharedArrayBuffer(4)), threadCount: ready.length };
  let openCount = results.length;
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
      tables.delete(id);
      settle();
    };
    tables.set(id, { colors, finish });
    return { cancel: () => { finish(false); }, settled, get state() { return state; }, table };
  });
  ready.forEach((worker, first) => { worker.postMessage({ first, left: users.left, previous: colors?.users, stages: messages }); });
  if (colors !== undefined) colors.users = users;
  return counts;
}

function stopJob({ control, groupCount }: { readonly control: Int32Array; readonly groupCount: number }): void {
  Atomics.store(control, CANCELLED, 1);
  Atomics.store(control, NEXT_GROUP, groupCount);
}

function copyToSharedMemory(values: Uint32Array): Uint32Array {
  const copy = new Uint32Array(new SharedArrayBuffer(values.byteLength));
  copy.set(values);
  return copy;
}
