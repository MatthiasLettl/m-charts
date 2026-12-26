import { checkZones, KERNEL_ROWS, TYPES, typeOf } from './rowKernelProgram.js';
import type { BlockJob, BlockOutput, KernelModule } from './rowKernels.js';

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
/** A thread takes this many blocks at once. */
const GROUP_BLOCKS = 8;
const MAX_WORKERS = 15;
/** A worker that takes longer has died. */
const MAX_WAIT_MS = 1000;

/** The counters of a job in shared memory. */
const NEXT_GROUP = 0;
const DONE_GROUPS = 1;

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
  const { bytes, columns, control, foundCount, from, groupCount, opCount, output, results, stride, tally, to, zoned } = data;
  const { base, exports: { memory, run } } = kernels;
  const missing = base + bytes.byteLength - memory.buffer.byteLength;
  if (missing > 0) memory.grow(Math.ceil(missing / 65536));
  const { buffer } = memory;
  const own = new Uint8Array(buffer);
  own.set(bytes, base);
  const found = new Float64Array(buffer, kernels.found, foundCount);
  const written = output && new TYPES[output.type](buffer, kernels[output.place], ${KERNEL_ROWS});
  const slots = columns.map(({ type }, slot) => new TYPES[type](buffer, kernels.columns + slot * ${KERNEL_ROWS * 8}, ${KERNEL_ROWS}));
  let start, end, doneCount = 0;
  load = (slot) => {
    const { shift, values } = columns[slot];
    slots[slot].set(values.subarray(start >>> shift, Math.ceil(end / 2 ** shift)));
  };
  const blockCount = Math.ceil((to - from) / ${KERNEL_ROWS});
  for (let group = Atomics.add(control, ${NEXT_GROUP}, 1); group < groupCount; group = Atomics.add(control, ${NEXT_GROUP}, 1)) {
    for (let block = group * ${GROUP_BLOCKS}; block < Math.min(blockCount, (group + 1) * ${GROUP_BLOCKS}); block += 1) {
      start = from + block * ${KERNEL_ROWS};
      end = Math.min(to, start + ${KERNEL_ROWS});
      for (const { at, verdicts } of zoned) own[at] = verdicts[block];
      if (tally) new DataView(buffer).setUint32(base + tally.rowAt, start, true);
      found.fill(0);
      results[block * stride] = run(base, opCount, end - start);
      results.set(found, block * stride + 1);
      if (output) output.out.set(written.subarray(0, Math.ceil((end - start) / 2 ** output.shift)), output.at + (block * ${KERNEL_ROWS} >>> output.shift));
    }
    doneCount += 1;
    if (!tally) Atomics.add(control, ${DONE_GROUPS}, 1);
  }
  if (tally && doneCount) {
    tally.out.set(own.subarray(base + tally.start, base + tally.end));
    Atomics.add(control, ${DONE_GROUPS}, doneCount);
  }
};`;

interface Threads {
  /** The ones that answered. */
  readonly ready: Worker[];
  /** For marks and colors on their way to memory that is not shared. */
  output: SharedArrayBuffer | null;
}

let threads: Threads | null | undefined;

const isShared = ({ buffer }: ArrayBufferView): boolean =>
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

/** Starts the workers. They help from the next job on that comes after their answer. */
function startThreads({ base, columns, found, mask, module, numbers, painted }: KernelModule): Threads | null {
  const count = Math.min(MAX_WORKERS, (globalThis.navigator?.hardwareConcurrency ?? 1) - 1);
  if (typeof Worker === 'undefined' || count < 1) return null;
  const started: Threads = { output: null, ready: [] };
  const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
  let openCount = count;
  try {
    for (let index = 0; index < count; index += 1) {
      const worker = new Worker(url, { name: 'm-charts kernels' });
      const settle = () => {
        openCount -= 1;
        if (openCount === 0) URL.revokeObjectURL(url);
      };
      worker.onmessage = () => {
        started.ready.push(worker);
        settle();
      };
      // The rules of a page can forbid such workers. Then the page works alone.
      worker.onerror = (event) => {
        event.preventDefault();
        settle();
      };
      worker.postMessage({ base, columns, found, mask, module, numbers, painted });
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
  const { from, output, program: { bytes, columns, foundCount, opCount, tally, zoned }, results, stride, tallies, to } = job;
  if (to - from < MIN_ROWS || !columns.every(({ shift, values }) => shift === 5 || isShared(values)) ||
    !columns.some(({ values }) => isShared(values))) return null;
  if (threads === undefined) threads = startThreads(kernels);
  if (threads === null || threads.ready.length === 0) return null;

  const blockCount = Math.ceil((to - from) / KERNEL_ROWS);
  const groupCount = Math.ceil(blockCount / GROUP_BLOCKS);
  const control = new Int32Array(new SharedArrayBuffer(8));
  const sharedResults = new Float64Array(new SharedArrayBuffer(results.byteLength));
  let sharedOutput = output;
  const shift = output?.place === 'mask' ? 5 : 0;
  const outputLength = Math.ceil((to - from) / 2 ** shift);
  if (output !== undefined && !isShared(output.out)) {
    const byteLength = outputLength * output.out.BYTES_PER_ELEMENT;
    if (threads.output === null || threads.output.byteLength < byteLength) threads.output = new SharedArrayBuffer(byteLength);
    const out = new TYPES[typeOf(output.out)]!(threads.output as unknown as ArrayBuffer, 0, outputLength) as BlockOutput['out'];
    sharedOutput = { ...output, at: 0, out };
  }
  const message = {
    bytes,
    columns: columns.map(({ shift, values }) => ({
      shift, type: typeOf(values), values: isShared(values) ? values : copyToSharedMemory(values as Uint32Array),
    })),
    control, foundCount, from, groupCount, opCount, output: sharedOutput && { ...sharedOutput, shift, type: typeOf(sharedOutput.out) }, results: sharedResults, stride, to,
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

  const run = createLoop({ ...job, output: sharedOutput, results: sharedResults });
  for (let group = Atomics.add(control, NEXT_GROUP, 1); group < groupCount; group = Atomics.add(control, NEXT_GROUP, 1)) {
    run(group * GROUP_BLOCKS, Math.min(blockCount, (group + 1) * GROUP_BLOCKS));
    Atomics.add(control, DONE_GROUPS, 1);
  }
  const deadline = performance.now() + MAX_WAIT_MS;
  while (Atomics.load(control, DONE_GROUPS) < groupCount) {
    if (performance.now() < deadline) continue;
    for (const worker of threads.ready) worker.terminate();
    threads = null;
    return null;
  }
  results.set(sharedResults);
  tallies.push(...counted);
  if (output !== undefined && sharedOutput !== output) {
    output.out.set(sharedOutput!.out, output.at);
  }
  return job;
}

function copyToSharedMemory(values: Uint32Array): Uint32Array {
  const copy = new Uint32Array(new SharedArrayBuffer(values.byteLength));
  copy.set(values);
  return copy;
}
