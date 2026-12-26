import type { LineColumns, LineStreamSource } from '@matthiaslettl/m-charts';

import type { LineTexts } from '../intl/texts/line.ts';
import { createLazyIndexedArray } from './identity.ts';
import { loadRows, makeRowChunks } from './loadRows.ts';
import { openScatterStream } from './scatterData.ts';
import { type TurbineRequest, turbineRowMaker, type TurbineRows } from './windTurbines.ts';

export type TurbineChoice = Pick<TurbineRequest, 'rows' | 'turbines'>;
const createRequest = (choice: TurbineChoice): TurbineRequest => ({
  ...choice, columns: ['expected', 'gearbox', 'outside', 'power', ...(choice.turbines > 1 ? ['series' as const] : []), 'time', 'wind'],
});

const toColumns = ({ expected, gearbox, outside, power, series, time, wind }: TurbineRows, firstRow = 0): LineColumns => ({
  ids: createLazyIndexedArray(time!.length, (row) => `row-${firstRow + row + 1}`),
  ...(series === undefined ? {} : { series }),
  x: time!,
  xKey: 'time',
  y: { expected: expected!, gearbox: gearbox!, outside: outside!, power: power!, wind: wind! },
});

/** All rows at once. */
export const loadTurbineColumns = async (choice: TurbineChoice, signal: AbortSignal): Promise<LineColumns> =>
  toColumns(await loadRows(turbineRowMaker, createRequest(choice), signal));

/** The same rows, batch by batch. */
export const createTurbineBatches = (choice: TurbineChoice, signal: AbortSignal): LineStreamSource['batches'] => ({
  async *[Symbol.asyncIterator]() {
    let firstRow = 0;
    for await (const rows of makeRowChunks(turbineRowMaker, createRequest(choice), signal)) {
      yield { columns: toColumns(rows, firstRow) };
      firstRow += rows.time!.length;
    }
  },
});

/** The stream that also feeds the scatter plot. Only its signal has the shape of a line. */
export async function loadServerSource(signal: AbortSignal, t: LineTexts): Promise<LineStreamSource> {
  const { source } = await openScatterStream({ kind: 'function', rows: 0, secondary: [], signal });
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
