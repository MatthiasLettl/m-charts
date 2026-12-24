import type { LineColumns, LineStreamSource } from '@matthiaslettl/m-charts';

import type { LineTexts } from '../intl/texts/line.ts';
import { createLazyIndexedArray } from './identity.ts';
import { prepareScatterWebgpuDemoStream } from './scatterWebgpuStreaming.ts';
import type { TurbineRequest, TurbineRows } from './windTurbines.ts';
import { createRowWorker } from './workerRows.ts';

// Small enough that a batch never takes longer than a frame.
const BATCH_ROWS = 65_536;
const createId = (row: number) => `row-${row + 1}`;

function createTurbineWorker(signal: AbortSignal) {
  signal.throwIfAborted();
  return createRowWorker<TurbineRequest, TurbineRows>(new Worker(new URL('./windTurbines.worker.ts', import.meta.url), { type: 'module' }), signal);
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
export async function loadServerSource(signal: AbortSignal, t: LineTexts): Promise<LineStreamSource> {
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
    spec: {
      ...source.spec,
      plots: source.spec.plots.filter(({ yKey }) => yKey === 'signalValue').map((plot) => ({ ...plot, label: t.known(plot.label) })),
      xLabel: t.known(source.spec.xLabel),
    },
  };
}
