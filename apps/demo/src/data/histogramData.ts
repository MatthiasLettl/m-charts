import type {
  ClientDataField,
  HistogramColumns,
  HistogramDatasetAdapterMetadata,
  HistogramParameterSpec,
  HistogramPlotSpec,
  HistogramWebgpuStreamSource,
} from '@matthiaslettl/m-charts';

import { SIGNAL_COUNTS, SIGNAL_RANGE } from './benchmarkRows.ts';
import { type BenchmarkBatch, type BenchmarkStreamOptions, openBenchmarkStream } from './benchmarkStream.ts';
import {
  type BenchmarkTables, describeTables, getRange, loadBenchmarkTables, nameRows, PRIMARY_TABLE, SECONDARY_TABLE,
} from './benchmarkTables.ts';
import { loadLargeColumns, LOOKS } from './largeRows.ts';
import type { MixedTableRecord } from './mixedTableFixtures.ts';

const COLUMNS = ['phase', 'accepted', 'signalValue', 'barColor'] as const;
const SECONDARY_VALUES = ['secondarySignal', 'secondaryDrift'] as const;
type HistogramTables = BenchmarkTables<(typeof COLUMNS)[number] | (typeof SECONDARY_VALUES)[number]>;
const getColumns = (secondary: readonly MixedTableRecord[]) => [...COLUMNS, ...(secondary.length === 0 ? [] : SECONDARY_VALUES)];

function getHistogramSpec(secondary: readonly MixedTableRecord[], signalRange: { readonly max: number; readonly min: number } = SIGNAL_RANGE): HistogramPlotSpec {
  const hasSecondary = secondary.length > 0;
  const sourceTables = [PRIMARY_TABLE, ...(hasSecondary ? [SECONDARY_TABLE] : [])];
  const parameters: HistogramParameterSpec[] = [
    {
      categories: ['Idle', 'Ramp', 'Steady', 'Cooldown'].map((label, order) => ({ encoded: order, label, order, value: label.toLowerCase() })),
      domain: { max: 3.5, min: -0.5 },
      key: 'phase',
      kind: 'categorical',
      label: 'Process phase',
      sourceTables,
    },
    {
      categories: [false, true].map((value, order) => ({ encoded: order, label: String(value), order, value })),
      domain: { max: 1.5, min: -0.5 },
      key: 'accepted',
      kind: 'boolean',
      label: 'Acceptance',
      sourceTables,
    },
    { domain: getRange(secondary, 'signalValue', signalRange), key: 'signalValue', kind: 'numeric', label: 'Signal value', sourceTables, unit: 'a.u.' },
    ...(hasSecondary ? SECONDARY_VALUES.map((key): HistogramParameterSpec => ({
      domain: getRange(secondary, key),
      key,
      kind: 'numeric',
      label: key === 'secondarySignal' ? 'Secondary signal' : 'Secondary drift',
      sourceTables: [SECONDARY_TABLE],
      unit: 'a.u.',
    })) : []),
  ];
  return {
    mode: 'histogram',
    parameters,
    subplots: parameters.map(({ key, label }) => ({ id: key, label, parameterKey: key })),
  };
}

const toHistogramColumns = (
  { barColor, ...valuesByParameter }: HistogramTables, { parameters }: HistogramPlotSpec, names: ReturnType<typeof nameRows>,
): HistogramColumns => ({ ...names, color: barColor, colorFormat: 'rgba32', parameters, valuesByParameter });

const describe = (rows: number, secondary: readonly MixedTableRecord[]): HistogramDatasetAdapterMetadata =>
  ({ recordCount: rows + secondary.length, ...describeTables(rows, secondary) });

export interface HistogramData {
  readonly columns: HistogramColumns;
  readonly metadata: HistogramDatasetAdapterMetadata;
  readonly spec: HistogramPlotSpec;
}

export async function loadHistogramData(rows: number, secondary: readonly MixedTableRecord[], signal: AbortSignal): Promise<HistogramData> {
  const values = await loadBenchmarkTables({ columns: getColumns(secondary), rows, secondary, signal });
  const spec = getHistogramSpec(secondary);
  return { columns: toHistogramColumns(values, spec, nameRows(rows, secondary)), metadata: describe(rows, secondary), spec };
}

/** Two charts. The time is only there for formulas. */
export async function loadLargeHistogramData(
  rows: number, signal: AbortSignal, onProgress: (share: number) => void,
): Promise<HistogramData & { readonly largeFields: Readonly<Record<string, ClientDataField>> }> {
  const { coarseTime, look, signalValue } = await loadLargeColumns(rows, signal, onProgress);
  const parameters: HistogramParameterSpec[] = [
    {
      categories: LOOKS.map((label, order) => ({ encoded: order, label, order, value: String(order) })),
      domain: { max: LOOKS.length - 0.5, min: -0.5 },
      key: 'look',
      kind: 'categorical',
      label: 'Process phase',
      sourceTables: [PRIMARY_TABLE],
    },
    { domain: SIGNAL_COUNTS, key: 'signalValue', kind: 'numeric', label: 'Raw signal', sourceTables: [PRIMARY_TABLE], unit: 'counts' },
  ];
  return {
    columns: { ...nameRows(rows, []), parameters, valuesByParameter: { look, signalValue } },
    largeFields: { coarseTime: { kind: 'numeric', values: coarseTime }, look: { kind: 'numeric', values: look } },
    metadata: describe(rows, []),
    spec: { mode: 'histogram', parameters, subplots: parameters.map(({ key, label }) => ({ id: key, label, parameterKey: key })) },
  };
}

export async function openHistogramStream(options: BenchmarkStreamOptions): Promise<HistogramData & { readonly source: HistogramWebgpuStreamSource }> {
  const { secondary } = options;
  const { batches, createId, first, places, rows, signalRange } = await openBenchmarkStream(getColumns(secondary), options);
  const spec = getHistogramSpec(secondary, signalRange);
  const toBatch = ({ columns, count, firstRow }: BenchmarkBatch<keyof HistogramTables>) => ({
    columns: toHistogramColumns(columns, spec, nameRows(rows, secondary, places, createId, firstRow, count)),
  });
  return {
    columns: toBatch(first).columns,
    metadata: describe(rows, secondary),
    source: {
      batches: { async *[Symbol.asyncIterator]() { for await (const batch of batches) yield toBatch(batch); } },
      expectedCount: rows + secondary.length,
      initialCapacity: first.count,
      spec,
    },
    spec,
  };
}
