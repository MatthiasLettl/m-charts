import type { ExplorerTable } from './explorerTable.ts';
import { loadRows } from './loadRows.ts';
import type { ReadLimits, ReadNotes, TableFileProblem } from './readTableFile.ts';
import { type SampleId, SAMPLES } from './sampleTables.ts';
import { sendStream, type TableInput } from './tableSource.ts';
import type { TableFileQuestion, TableFileReply, TableFileRows } from './tableFile.worker.ts';

const DAMAGED = 'This file could not be read. It may be damaged or use an unusual format.';

/** A table from a file, and what the page tells about reading it. */
export interface FileTable extends ExplorerTable, ReadNotes {
  /** Where it came from, or the size of a file of the visitor. */
  readonly origin: { readonly host: string } | { readonly size: number };
  /** Null when the file goes on after the rows shown. */
  readonly totalRows: number | null;
}

export interface FileRows {
  /** Some of the first rows of a large file, which show in a moment. */
  readonly sample: FileTable | null;
  readonly table: FileTable;
}

/** Runs a worker for one answer. `read` returns undefined for messages before the answer. */
function ask<T>(
  worker: Worker, question: unknown, signal: AbortSignal, read: (message: unknown) => T | undefined, transfer: Transferable[] = [],
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }) => {
      try {
        const answer = read(data);
        if (answer !== undefined) resolve(answer);
      } catch (error) { reject(error); }
    };
    worker.onerror = (event) => reject(new Error(event.message || 'The worker did not start.'));
    if (signal.aborted) abort();
    else worker.postMessage(question, transfer);
  }).finally(() => worker.terminate());
}

export async function loadSampleTable(id: SampleId, count: number, signal: AbortSignal): Promise<ExplorerTable> {
  const { describe, getRequest, maker } = SAMPLES[id];
  return describe(await loadRows(maker, getRequest(count), signal));
}

/** Phones and computers with few cores or without a GPU start with fewer rows. */
export function isSmallDevice(): boolean {
  return matchMedia('(pointer: coarse)').matches || navigator.hardwareConcurrency <= 4 || drawsOnCpu();
}

/** Renderers that draw without a graphics card. */
export const isSoftwareName = (name: string) => /swiftshader|llvmpipe|lavapipe|softpipe|swrast|software|basic render/iu.test(name);

let onCpu: boolean | null = null;

/** Then every new frame takes long. */
export function drawsOnCpu(): boolean {
  onCpu ??= findSoftwareRenderer();
  return onCpu;
}

function findSoftwareRenderer(): boolean {
  const gl = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true });
  if (gl === null) return true;
  // Chrome also hands out its software renderer when it was started with it.
  const name = String(gl.getParameter(gl.RENDERER));
  // Firefox names the renderer here, and warns about the extension that others need.
  const names = name === 'WebKit WebGL' ? gl.getExtension('WEBGL_debug_renderer_info') : null;
  const unmasked = names === null ? name : String(gl.getParameter(names.UNMASKED_RENDERER_WEBGL));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return isSoftwareName(unmasked);
}

/** What the memory of the device has room for next to the charts. Firefox and Safari do not tell its size. */
function getLimits(): ReadLimits {
  if (isSmallDevice()) return { rows: 1_000_000, values: 10_000_000 };
  const { deviceMemory = 8, hardwareConcurrency } = navigator as Navigator & { readonly deviceMemory?: number };
  return hardwareConcurrency >= 8 && deviceMemory >= 8 ? { rows: 100_000_000, values: 600_000_000 } : { rows: 25_000_000, values: 150_000_000 };
}

export interface LoadOptions {
  readonly onProgress?: (share: number) => void;
  /** Gets the first rows, and more of them a few times, while the rest is on its way. */
  readonly onRows?: (rows: TableFileRows) => void;
  /** Bytes of a stream, if somebody knows them. */
  readonly size?: number;
}

/**
 * Reads a CSV or Parquet file in this browser: a file of the visitor, a file on a server, or the bytes of a running
 * response. Rejects with text for the page, or with null for unexpected errors.
 */
export function loadTableData(
  input: TableInput, signal: AbortSignal, { onProgress, onRows, size }: LoadOptions = {},
): Promise<TableFileRows> {
  const worker = new Worker(new URL('./tableFile.worker.ts', import.meta.url), { type: 'module' });
  const sent = input instanceof ReadableStream ? sendStream(input) : null;
  const question: TableFileQuestion = {
    input: input instanceof ReadableStream ? sent!.port : input instanceof URL ? input.href : input, limits: getLimits(), showsRows: onRows !== undefined, size: size ?? null,
  };
  return ask(worker, question, signal, (message) => {
    const reply = message as TableFileReply;
    if (reply.type === 'done') return reply;
    if (reply.type === 'error') throw new TableReadError(reply.problem);
    if (reply.type === 'progress') onProgress?.(reply.share);
    else onRows?.(reply);
    return undefined;
  }, sent === null ? [] : [sent.port]).finally(() => sent?.stop());
}

function describe({ data, sample }: TableFileRows, about: Pick<FileTable, 'name' | 'origin'>): FileRows {
  const table = { ...data, ...about, rowsLabel: 'rows' };
  return { sample: sample && { ...table, ...sample }, table };
}

export const loadTableFile = async (file: File, signal: AbortSignal, onProgress: (share: number) => void): Promise<FileRows> =>
  describe(await loadTableData(file, signal, { onProgress }), { name: file.name, origin: { size: file.size } });

/** Reads a file from a server. `onRows` gets the first rows long before the end of a large one. */
export async function loadTableAddress(
  address: URL, signal: AbortSignal, onProgress: (share: number) => void, onRows: (rows: FileRows) => void,
): Promise<FileRows> {
  const about = { name: nameAddress(address), origin: { host: address.host } };
  return describe(await loadTableData(address, signal, { onProgress, onRows: (rows) => { if (!signal.aborted) onRows(describe(rows, about)); } }), about);
}

/** The last part of the path, as a download would be called. */
export function nameAddress({ host, pathname }: URL): string {
  const name = pathname.split('/').filter((part) => part !== '').at(-1);
  if (name === undefined) return host;
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** The address of a file on a server, or null for other texts. */
export function parseAddress(text: string | null): URL | null {
  if (text === null || !URL.canParse(text)) return null;
  const address = new URL(text);
  return /^https?:$/u.test(address.protocol) ? address : null;
}

/** The page shows the problem in the language of the visitor. */
export class TableReadError extends Error {
  readonly problem: TableFileProblem | typeof DAMAGED;
  constructor(problem: TableFileProblem | null) {
    super(problem ?? DAMAGED);
    this.problem = problem ?? DAMAGED;
  }
}
