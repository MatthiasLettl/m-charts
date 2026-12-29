import { CHUNK_ROWS, createColumns, makeRows, type RowColumns, type RowMaker } from './rowMaker.ts';
import { CELL_STARTS, planParts } from './rowOrder.ts';
import type { RowAnswer, RowTask, SharedRows } from './rows.worker.ts';

/** One core stays free for the page. More threads than these gain little, because the memory limits them. */
const MAX_WORKERS = 10;
/** Chunks per worker that a page asks for before it reads them. */
const CHUNKS_AHEAD = 2;

/** Memory that the workers share with the page where they may. */
export const allocate = (bytes: number): ArrayBufferLike => (globalThis.crossOriginIsolated ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes));

type Reply = (answer: RowAnswer | Error) => void;
const workers: { readonly replies: Map<string, Reply>; readonly thread: Worker }[] = [];
let jobs = 0;

/** The workers stay for the next rows of the page. */
function getWorkers() {
  const count = Math.max(1, Math.min(MAX_WORKERS, navigator.hardwareConcurrency - 1));
  while (workers.length < count) {
    const thread = new Worker(new URL('./rows.worker.ts', import.meta.url), { type: 'module' });
    const replies = new Map<string, Reply>();
    thread.onmessage = ({ data }: MessageEvent<RowAnswer>) => {
      const key = `${data.job}:${data.chunk}`;
      replies.get(key)?.(data);
      replies.delete(key);
    };
    thread.onerror = ({ message }) => {
      for (const reply of replies.values()) reply(new Error(message || 'The worker that makes the rows stopped.'));
      replies.clear();
    };
    workers.push({ replies, thread });
  }
  return workers;
}

/** Starts the workers, so that they are there when the page asks for rows. */
export function prepareRowWorkers() {
  try {
    getWorkers();
  } catch {
    // The page tells about it when it asks for rows.
  }
}

const ask = ({ replies, thread }: (typeof workers)[number], task: RowTask) => new Promise<RowAnswer>((resolve, reject) => {
  replies.set(`${task.job}:${task.chunk}`, (answer) => (answer instanceof Error ? reject(answer) : resolve(answer)));
  thread.postMessage(task);
});

/** The rows chunk by chunk in their order, a few of them made ahead. */
export async function* makeRowChunks<Request, Columns>(
  maker: RowMaker<Request, Columns>, request: Request, signal: AbortSignal,
): AsyncGenerator<Columns, void, undefined> {
  const threads = getWorkers();
  const job = jobs += 1;
  const askFor = (chunk: number) => {
    const answer = ask(threads[chunk % threads.length]!, { chunk, job, kind: maker.kind, request });
    // Chunks that nobody waits for any more may fail in silence.
    answer.catch(() => undefined);
    return answer;
  };
  const answers = Array.from({ length: threads.length * CHUNKS_AHEAD }, (_, chunk) => askFor(chunk));
  try {
    for (let chunk = 0; ; chunk += 1) {
      const { columns } = await answers[chunk % answers.length]!;
      signal.throwIfAborted();
      if (columns === undefined) return;
      answers[chunk % answers.length] = askFor(chunk + answers.length);
      yield columns as Columns;
    }
  } finally {
    // What the rows are made from may be large.
    for (const { thread } of threads) thread.postMessage({ chunk: Infinity, job, kind: maker.kind, request: null } satisfies RowTask);
  }
}

interface LoadRowsOptions<Columns> {
  /** Room before the first row. Not for rows in an order. */
  readonly extraRows?: number;
  /** Gets shares from 0 to 1 when the workers need a while. */
  readonly onProgress?: ((share: number) => void) | undefined;
  /** Columns that nobody needs any more. Their memory takes the new rows when it has the right size. */
  readonly spare?: Columns | undefined;
}
const PROGRESS_MS = 100;

/** All rows at once. */
export async function loadRows<Request, Columns>(
  maker: RowMaker<Request, Columns>, request: Request, signal: AbortSignal, { extraRows = 0, onProgress, spare }: LoadRowsOptions<Columns> = {},
): Promise<Columns> {
  signal.throwIfAborted();
  const types = maker.getColumns(request);
  const rows = maker.countRows(request) + extraRows;
  if (!globalThis.crossOriginIsolated) {
    if (maker.order !== undefined || maker.isLarge) {
      const { columns } = await ask(getWorkers()[0]!, { chunk: null, job: jobs += 1, kind: maker.kind, request });
      signal.throwIfAborted();
      return columns as Columns;
    }
    const columns = createColumns(types, rows, (bytes) => new ArrayBuffer(bytes));
    let start = extraRows;
    for await (const chunk of makeRowChunks(maker, request, signal)) {
      const parts = Object.entries(chunk as typeof columns);
      for (const [key, values] of parts) columns[key]!.set(values, start);
      start += parts[0]![1].length;
    }
    return columns as Columns;
  }
  // All workers write into the same memory, so nothing is copied.
  const free = Object.values((spare ?? {}) as RowColumns).map(({ buffer }) => buffer);
  const columns = createColumns(types, rows, (bytes) => {
    const place = free.findIndex(({ byteLength }) => byteLength === bytes);
    return place < 0 ? allocate(bytes) : free.splice(place, 1)[0]!;
  });
  const written = extraRows === 0 ? columns : Object.fromEntries(Object.entries(columns).map(([key, values]) => [key, values.subarray(extraRows)]));
  const next = new Int32Array(allocate(4));
  const job = jobs += 1;
  const chunks = Math.ceil(rows / CHUNK_ROWS);
  /** Every worker takes one step after the other until none is left. */
  const run = (shared: Omit<SharedRows, 'columns' | 'next'>) => {
    Atomics.store(next, 0, 0);
    return Promise.all(getWorkers().map((worker, chunk) => ask(worker, { chunk, job, kind: maker.kind, request, shared: { ...shared, columns: written, next } })));
  };
  const stop = () => Atomics.store(next, 0, 0x4000_0000);
  signal.addEventListener('abort', stop, { once: true });
  let done = 0;
  let steps = maker.order === undefined ? chunks : chunks * 2;
  const timer = onProgress === undefined ? undefined : setInterval(() => onProgress(Math.min(1, (done + Atomics.load(next, 0)) / steps)), PROGRESS_MS);
  try {
    if (maker.order === undefined) {
      await run({});
      signal.throwIfAborted();
      return columns as Columns;
    }
    const cellStarts = new Uint32Array(allocate(chunks * CELL_STARTS * 4));
    await run({ cellStarts });
    signal.throwIfAborted();
    const [parts, sorted] = [planParts(cellStarts), createColumns(types, rows, allocate)];
    [done, steps] = [chunks, chunks + parts.length];
    await run({ cellStarts, sorting: { parts, sorted } });
    signal.throwIfAborted();
    return sorted as Columns;
  } finally {
    clearInterval(timer);
    signal.removeEventListener('abort', stop);
  }
}

/** Rows that follow from columns that the page already has. Without shared memory the page makes them itself, as copies would take longer. */
export const deriveRows = async <Request, Columns>(
  maker: RowMaker<Request, Columns>, request: Request, signal: AbortSignal, spare?: Columns,
): Promise<Columns> => (globalThis.crossOriginIsolated ? loadRows(maker, request, signal, { spare }) : makeRows(maker, request, spare));
