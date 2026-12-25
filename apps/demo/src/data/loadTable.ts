import type { ExplorerTable } from './explorerTable.ts';
import type { ReadLimits, ReadNotes, TableFileProblem } from './readTableFile.ts';
import type { SampleId } from './sampleTables.ts';
import type { TableFileReply } from './tableFile.worker.ts';

const DAMAGED = 'This file could not be read. It may be damaged or use an unusual format.';

/** A table from a file, and what the page tells about reading it. */
export interface FileTable extends ExplorerTable, ReadNotes {
  readonly fileSize: number;
  /** Null when the file goes on after the rows shown. */
  readonly totalRows: number | null;
}

/** Runs a worker for one answer. `read` returns undefined for messages before the answer. */
function ask<T>(worker: Worker, question: unknown, signal: AbortSignal, read: (message: unknown) => T | undefined): Promise<T> {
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
    else worker.postMessage(question);
  }).finally(() => worker.terminate());
}

export function loadSampleTable(id: SampleId, count: number, signal: AbortSignal): Promise<ExplorerTable> {
  const worker = new Worker(new URL('./sampleTable.worker.ts', import.meta.url), { type: 'module' });
  return ask(worker, { count, id }, signal, (table) => table as ExplorerTable);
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

/** Reads a file of the visitor in this browser. Rejects with text for the page, or with null for unexpected errors. */
export async function loadTableFile(file: File, signal: AbortSignal, onProgress: (share: number) => void): Promise<FileTable> {
  const limits: ReadLimits = isSmallDevice() ? { rows: 1_000_000, values: 10_000_000 } : { rows: 5_000_000, values: 50_000_000 };
  const worker = new Worker(new URL('./tableFile.worker.ts', import.meta.url), { type: 'module' });
  const data = await ask(worker, { file, limits }, signal, (message) => {
    const reply = message as TableFileReply;
    if (reply.type === 'progress') {
      onProgress(reply.share);
      return undefined;
    }
    if (reply.type === 'error') throw new TableReadError(reply.problem);
    return reply.data;
  });
  return { ...data, fileSize: file.size, name: file.name, rowsLabel: 'rows' };
}

/** The page shows the problem in the language of the visitor. */
export class TableReadError extends Error {
  readonly problem: TableFileProblem | typeof DAMAGED;
  constructor(problem: TableFileProblem | null) {
    super(problem ?? DAMAGED);
    this.problem = problem ?? DAMAGED;
  }
}
