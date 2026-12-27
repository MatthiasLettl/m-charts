import type { FastScatterDisplayColumns, LineColumns, LineStreamSource } from '@matthiaslettl/m-charts';

import type { LineTexts } from '../intl/texts/line.ts';
import { createLazyIndexedArray } from './identity.ts';
import { loadRows, makeRowChunks } from './loadRows.ts';
import { openScatterStream } from './scatterData.ts';
import { COMPACT_FORMATS, getCompactTimeFormat, hasCoarseTime, type TurbineRequest, turbineRowMaker, type TurbineRows } from './windTurbines.ts';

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

/** Two bytes for each measurement and four for the time, or two when there are too many rows. */
export async function loadCompactTurbineColumns(rows: number, signal: AbortSignal, onProgress: (share: number) => void): Promise<LineColumns & Pick<FastScatterDisplayColumns, 'axisByColumn'>> {
  const keys = getCompactKeys(rows);
  const timeKey = hasCoarseTime(rows) ? 'coarseTime' : 'timeSteps';
  const { domain: timeDomain, origin, scale: timeScale } = getCompactTimeFormat(rows);
  const values = await loadRows(
    turbineRowMaker, { columns: [timeKey, ...keys.map((key) => `${key}Steps` as const)], rows, turbines: 1 }, signal, { onProgress },
  );
  const originNs = BigInt(origin) * 1_000_000n;
  const time = values[timeKey]!;
  return {
    axisByColumn: {
      time: {
        columnKey: 'time', datetimeOriginNs: String(originNs), datetimeOriginNsBigInt: originNs, domain: timeDomain, encodedScaleMs: timeScale,
        epochNsValues: createLazyIndexedArray(rows, (row) => String(originNs + BigInt(Math.round(time[row]! * timeScale)) * 1_000_000n)), kind: 'datetime-ns', parameterName: 'Time', title: 'Time',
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
