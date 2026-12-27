import { sampleRows, type TableSample } from './explorerTable.ts';
import { readTableFile, TableFileError, type ReadLimits, type TableFileData, type TableFileProblem } from './readTableFile.ts';
import { createPartReader, type PartReader } from './tableParts.ts';
import { receiveStream, type TableInput } from './tableSource.ts';

export interface TableFileQuestion {
  /** A file, the address of one, or a port from `sendStream`. */
  readonly input: Blob | MessagePort | string;
  readonly limits: ReadLimits;
  /** Whether the first rows are wanted while the rest is on its way. */
  readonly showsRows: boolean;
  readonly size: number | null;
}

/** The first rows of a large table come with a sample of them that shows in a moment. */
export interface TableFileRows { readonly data: TableFileData; readonly sample: TableSample | null }

export type TableFileReply =
  | TableFileRows & { readonly type: 'done' | 'rows' }
  /** `problem` is null for unexpected errors, which only the console shows. */
  | { readonly problem: TableFileProblem | null; readonly type: 'error' }
  | { readonly share: number; readonly type: 'progress' };

interface PartQuestion { readonly args: readonly unknown[]; readonly id: number; readonly method: keyof PartReader }
interface PartReply { readonly error: string | null; readonly id: number; readonly result: unknown }

const scope = self as unknown as {
  readonly crossOriginIsolated: boolean;
  readonly name: string;
  onmessage: (event: MessageEvent) => void;
  postMessage(message: PartReply | TableFileReply, transfer?: Transferable[]): void;
};
const PART_READER = 'part-reader';

/** One reader for this many bytes, as starting them takes time. */
const BYTES_PER_READER = 2_000_000;
const MAX_READERS = 16;

function openReaders(size: number | null): readonly PartReader[] {
  const wanted = Math.ceil((size ?? Infinity) / BYTES_PER_READER);
  const count = Math.min(wanted, MAX_READERS, navigator.hardwareConcurrency - 1);
  // Safari has workers in workers since version 16.4.
  return count < 2 || typeof Worker === 'undefined' ? [createPartReader()] : Array.from({ length: count }, startReader);
}

/** This script also runs in the workers that read parts. Terminating this worker ends them. */
function startReader(): PartReader {
  const worker = new Worker(self.location.href, { name: PART_READER, type: 'module' });
  const waiting = new Map<number, { readonly reject: (error: Error) => void; readonly resolve: (result: never) => void }>();
  let count = 0;
  const fail = (error: Error) => {
    for (const { reject } of waiting.values()) reject(error);
    waiting.clear();
  };
  worker.onerror = (event) => fail(new Error(event.message || 'The worker did not start.'));
  worker.onmessage = ({ data: { error, id, result } }: MessageEvent<PartReply>) => {
    const { reject, resolve } = waiting.get(id)!;
    waiting.delete(id);
    if (error === null) resolve(result as never);
    else reject(new Error(error));
  };
  const ask = <Method extends keyof PartReader>(method: Method, transfer: Transferable[], ...args: Parameters<PartReader[Method]>) =>
    new Promise<Awaited<ReturnType<PartReader[Method]>>>((resolve, reject) => {
      const id = count++;
      waiting.set(id, { reject, resolve });
      worker.postMessage({ args, id, method } satisfies PartQuestion, transfer);
    });
  return {
    countDecimals: (...args) => ask('countDecimals', [], ...args),
    drop: (part) => ask('drop', [], part),
    openCsv: (format, columns) => ask('openCsv', [], format, columns),
    openParquet: (file, metadata) => ask('openParquet', [], file, metadata),
    readCsv: (part) => ask('readCsv', part.bytes instanceof Blob ? [] : [part.bytes.buffer], part),
    readParquet: (part) => ask('readParquet', [], part),
    write: (targets) => ask('write', [], targets),
  };
}

function readParts(): void {
  const reader = createPartReader();
  scope.onmessage = async ({ data: { args, id, method } }: MessageEvent<PartQuestion>) => {
    try {
      const result = await (reader[method] as (...args: readonly unknown[]) => Promise<unknown>)(...args);
      const pieces = method === 'write' ? (result as Awaited<ReturnType<PartReader['write']>>) : [];
      scope.postMessage({ error: null, id, result }, pieces.flatMap((piece) => (piece === null ? [] : [piece.buffer])));
    } catch (error) {
      scope.postMessage({ error: String((error as Error).stack ?? error), id, result: null });
    }
  };
}

async function read({ input, limits, showsRows, size }: TableFileQuestion): Promise<void> {
  const isShared = scope.crossOriginIsolated;
  let isFirst = true;
  const send = (type: 'done' | 'rows', data: TableFileData) => {
    const sample = isFirst ? sampleRows(data) : null;
    isFirst = false;
    scope.postMessage({ data, sample, type }, [...data.columns, ...sample?.columns ?? []].flatMap(({ values }) => (values.buffer instanceof ArrayBuffer ? [values.buffer] : [])));
  };
  let shown = 0;
  try {
    const source: TableInput = typeof input === 'string' ? new URL(input) : input instanceof MessagePort ? receiveStream(input) : input;
    send('done', await readTableFile(source, limits, (share) => {
      if (share - shown < 0.01) return;
      shown = share;
      scope.postMessage({ share, type: 'progress' });
    }, {
      ...(showsRows ? { onRows: (data) => send('rows', data) } : {}), ...(size === null ? {} : { size }), workers: { isShared, open: openReaders },
    }));
  } catch (error) {
    if (!(error instanceof TableFileError)) console.error(error);
    scope.postMessage({ problem: findProblem(error), type: 'error' });
  }
}

/** Every browser has its own words for missing memory and lost connections, and another worker only sends the text. */
function findProblem(error: unknown): TableFileProblem | null {
  if (error instanceof TableFileError) return error.problem;
  const text = String(error);
  if (/out of memory|allocation failed|grow (?:instance )?memory/iu.test(text)) return 'This file needs more memory than this browser has.';
  return /failed to fetch|network|load failed|input stream/iu.test(text) ? 'The connection broke off before the end of the file.' : null;
}

if (scope.name === PART_READER) readParts();
else scope.onmessage = ({ data }: MessageEvent<TableFileQuestion>) => void read(data);
