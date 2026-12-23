import type { LineColumns, LineStreamSource } from '@matthiaslettl/m-charts';

import { createLazyIndexedArray } from './identity.ts';
import { prepareScatterWebgpuDemoStream } from './scatterWebgpuStreaming.ts';
import type { TurbineRequest, TurbineRows } from './windTurbines.ts';

// Small enough that a batch never takes longer than a frame.
const BATCH_ROWS = 65_536;
const createId = (row: number) => `row-${row + 1}`;

function createTurbineWorker(signal: AbortSignal) {
  signal.throwIfAborted();
  const worker = new Worker(new URL('./windTurbines.worker.ts', import.meta.url), { type: 'module' });
  let fail: (reason: unknown) => void = () => {};
  signal.addEventListener('abort', () => {
    worker.terminate();
    fail(signal.reason);
  }, { once: true });
  return {
    ask: (message: { count: number; start?: TurbineRequest }) => new Promise<TurbineRows | null>((resolve, reject) => {
      signal.throwIfAborted();
      fail = reject;
      worker.onmessage = ({ data }: MessageEvent<TurbineRows | null>) => resolve(data);
      worker.onerror = ({ message: text }) => reject(new Error(text || 'The worker that makes the measurements stopped.'));
      worker.postMessage(message);
    }),
    stop: () => worker.terminate(),
  };
}

const toColumns = ({ series, time, y }: TurbineRows, firstRow: number): LineColumns => ({
  ids: createLazyIndexedArray(time.length, (row) => createId(firstRow + row)),
  ...(series === undefined ? {} : { series }),
  x: time,
  xKey: 'time',
  y,
});

/** All rows at once. */
export async function loadTurbineColumns(start: TurbineRequest, signal: AbortSignal): Promise<LineColumns> {
  const worker = createTurbineWorker(signal);
  try {
    return toColumns((await worker.ask({ count: start.rows, start }))!, 0);
  } finally {
    worker.stop();
  }
}

/** The same rows, batch by batch. */
export function createTurbineBatches(start: TurbineRequest, signal: AbortSignal): LineStreamSource['batches'] {
  return {
    async *[Symbol.asyncIterator]() {
      const worker = createTurbineWorker(signal);
      try {
        let rows = await worker.ask({ count: BATCH_ROWS, start });
        for (let row = 0; rows !== null; row += rows.time.length, rows = await worker.ask({ count: BATCH_ROWS })) {
          yield { columns: toColumns(rows, row) };
        }
      } finally {
        worker.stop();
      }
    },
  };
}

/** The stream that also feeds the scatter plot. Only its signal has the shape of a line. */
export async function loadServerSource(signal: AbortSignal): Promise<LineStreamSource> {
  const { source } = await prepareScatterWebgpuDemoStream({ kind: 'function', pointCount: 0, signal });
  return {
    batches: {
      async *[Symbol.asyncIterator]() {
        for await (const { columns } of source.batches) {
          yield { columns: { ...columns, color: undefined, opacity: undefined } };
        }
      },
    },
    expectedCount: source.expectedCount,
    spec: { ...source.spec, plots: source.spec.plots.filter(({ yKey }) => yKey === 'signalValue') },
  };
}
