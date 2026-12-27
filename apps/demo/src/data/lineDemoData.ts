import type { FastScatterDisplayColumns, LineColumns, LineStreamSource } from '@matthiaslettl/m-charts';

import type { LineTexts } from '../intl/texts/line.ts';
import { createLazyIndexedArray } from './identity.ts';
import { loadRows, makeRowChunks } from './loadRows.ts';
import { openScatterStream } from './scatterData.ts';
import { COMPACT_FORMATS, COMPACT_TIME_FORMAT, type TurbineRequest, turbineRowMaker, type TurbineRows } from './windTurbines.ts';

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

/** With a billion rows, two of the three measurements are all that computers have the memory for. */
const getCompactKeys = (rows: number) => (rows > 250_000_000 ? ['wind', 'gearbox'] as const : ['wind', 'power', 'gearbox'] as const);
/** What a table with compact columns leaves out. */
export const getMissingLines = (rows: number): readonly string[] =>
  ['expected', 'gearbox', 'outside', 'power', 'wind'].filter((key) => !(getCompactKeys(rows) as readonly string[]).includes(key));

/** Four bytes for the time and two for each measurement. */
export async function loadCompactTurbineColumns(rows: number, signal: AbortSignal, onProgress: (share: number) => void): Promise<LineColumns & Pick<FastScatterDisplayColumns, 'axisByColumn'>> {
  const keys = getCompactKeys(rows);
  const values = await loadRows(
    turbineRowMaker, { columns: ['timeSteps', ...keys.map((key) => `${key}Steps` as const)], rows, turbines: 1 }, signal, { onProgress },
  );
  const originNs = BigInt(COMPACT_TIME_FORMAT.origin!) * 1_000_000n;
  const time = values.timeSteps!;
  return {
    axisByColumn: {
      time: {
        columnKey: 'time', datetimeOriginNs: String(originNs), datetimeOriginNsBigInt: originNs, domain: COMPACT_TIME_FORMAT.domain, encodedScaleMs: 1,
        epochNsValues: createLazyIndexedArray(rows, (row) => String(originNs + BigInt(time[row]!) * 1_000_000n)), kind: 'datetime-ns', parameterName: 'Time', title: 'Time',
      },
      ...Object.fromEntries(keys.map((key) => {
        const { domain, label, scale, unit } = COMPACT_FORMATS[key]!;
        return [key, { columnKey: key, domain, encodedScale: scale!, kind: 'numeric' as const, parameterName: label, title: label, ...(unit === undefined ? {} : { unit }) }];
      })),
    },
    ids: createLazyIndexedArray(rows, (row) => `row-${row + 1}`),
    x: time,
    xKey: 'time',
    y: Object.fromEntries(keys.map((key) => [key, values[`${key}Steps`]!])),
  };
}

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
