import { createColumns, type RowMaker } from './rowMaker.ts';
import type { RowAnswer, RowTask } from './rows.worker.ts';

/** One core stays free for the page. More threads than these gain little, because the memory limits them. */
const MAX_WORKERS = 10;
/** Chunks per worker that a page asks for before it reads them. */
const CHUNKS_AHEAD = 2;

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
export const prepareRowWorkers = () => void getWorkers();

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
  for (let chunk = 0; ; chunk += 1) {
    const { columns } = await answers[chunk % answers.length]!;
    signal.throwIfAborted();
    if (columns === undefined) return;
    answers[chunk % answers.length] = askFor(chunk + answers.length);
    yield columns as Columns;
  }
}

/** All rows at once, with room for `extraRows` at the end. */
export async function loadRows<Request, Columns>(
  maker: RowMaker<Request, Columns>, request: Request, signal: AbortSignal, extraRows = 0,
): Promise<Columns> {
  signal.throwIfAborted();
  const types = maker.getColumns(request);
  const rows = maker.countRows(request) + extraRows;
  if (!globalThis.crossOriginIsolated) {
    const columns = createColumns(types, rows, (bytes) => new ArrayBuffer(bytes));
    let start = 0;
    for await (const chunk of makeRowChunks(maker, request, signal)) {
      const parts = Object.entries(chunk as typeof columns);
      for (const [key, values] of parts) columns[key]!.set(values, start);
      start += parts[0]![1].length;
    }
    return columns as Columns;
  }
  // All workers write into the same memory, so nothing is copied.
  const columns = createColumns(types, rows, (bytes) => new SharedArrayBuffer(bytes));
  const next = new Int32Array(new SharedArrayBuffer(4));
  const job = jobs += 1;
  const stop = () => Atomics.store(next, 0, 0x4000_0000);
  signal.addEventListener('abort', stop, { once: true });
  try {
    await Promise.all(getWorkers().map((worker, chunk) => ask(worker, { chunk, job, kind: maker.kind, request, shared: { columns, next } })));
  } finally {
    signal.removeEventListener('abort', stop);
  }
  signal.throwIfAborted();
  return columns as Columns;
}
