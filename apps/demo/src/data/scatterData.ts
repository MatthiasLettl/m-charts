import {
  calculateFastScatterDomain,
  createAxisTitle,
  createFastScatterClientDataView,
  type FastScatterDatasetSchema,
  type FastScatterDisplayColumns,
  type FastScatterEncodedAxis,
  type FastScatterPlotSpec,
  type FastScatterPointColumns,
  type FastScatterWebgpuPackedStyles,
  type FastScatterWebgpuStreamBatch,
  type FastScatterWebgpuStreamSource,
} from '@matthiaslettl/m-charts';

import { benchmarkRowMaker, getCoarseTimeMs, getTimeSteps, MAX_POINT_SIZE, SIGNAL_RANGE, SIGNAL_STEP, TIME_ORIGIN_NS, TIME_STEP_MS } from './benchmarkRows.ts';
import { type BenchmarkBatch, type BenchmarkStreamOptions, openBenchmarkStream } from './benchmarkStream.ts';
import { type BenchmarkTables, getRange, loadBenchmarkTables, nameRows, nameTimes, placeSecondary } from './benchmarkTables.ts';
import { getLargeViewOptions } from './largeRows.ts';
import { loadRows } from './loadRows.ts';
import type { MixedTableRecord } from './mixedTableFixtures.ts';

const SCATTER_SCHEMA: FastScatterDatasetSchema = {
  version: 1,
  columns: [
    { key: 'id', role: 'id' },
    { axisType: 'datetime-ns', key: 'timestampNs', parameterName: 'Timestamp', role: 'x', unit: 'UTC' },
    {
      axisType: 'categorical',
      categories: [
        { label: 'Idle', order: 0, value: 'idle' },
        { label: 'Ramp', order: 1, value: 'ramp' },
        { label: 'Steady', order: 2, value: 'steady' },
        { label: 'Cooldown', order: 3, value: 'cooldown' },
      ],
      key: 'phase',
      parameterName: 'Process phase',
      role: 'y',
    },
    {
      axisType: 'boolean',
      categories: [
        { label: 'Rejected', value: false },
        { label: 'Accepted', value: true },
      ],
      key: 'accepted',
      parameterName: 'Acceptance',
      role: 'y',
    },
    { axisType: 'numeric', key: 'signalValue', parameterName: 'Signal value', role: 'y', unit: 'a.u.' },
    { key: 'color', role: 'style' },
    { key: 'opacity', role: 'style' },
    { key: 'rotation', role: 'style', unit: 'deg' },
    { key: 'size', role: 'style', unit: 'px' },
    { key: 'shape', role: 'style' },
  ],
  plots: [
    { id: 'phase', y: { column: 'phase' } },
    { id: 'accepted', y: { column: 'accepted' } },
    { id: 'signal', y: { column: 'signalValue' } },
  ],
  x: { column: 'timestampNs' },
};
const SECONDARY_COLUMNS: FastScatterDatasetSchema['columns'] = [
  { axisType: 'numeric', key: 'secondarySignal', parameterName: 'Secondary signal', role: 'y', unit: 'a.u.' },
  { axisType: 'numeric', key: 'secondaryDrift', parameterName: 'Secondary drift', role: 'y', unit: 'a.u.' },
];
const STYLE_PAGE_ROWS = 1_048_576;

export function getScatterSpec(hasSecondary: boolean): FastScatterPlotSpec {
  const getColumn = (key: string) => SCATTER_SCHEMA.columns.find((column) => column.key === key)!;
  return {
    plots: [
      ...SCATTER_SCHEMA.plots.map(({ id, y }) => ({ id, label: createAxisTitle(getColumn(y.column)), yKey: y.column })),
      ...(hasSecondary ? SECONDARY_COLUMNS.map(({ key, parameterName }) => ({ id: key, label: parameterName!, yKey: key })) : []),
    ],
    xLabel: createAxisTitle(getColumn(SCATTER_SCHEMA.x.column)),
  };
}

/** Axes of `rows` rows and the ones of the second table. */
function getScatterAxes(
  rows: number, secondary: readonly MixedTableRecord[], isExact = false, places: readonly number[] = [], originNs = TIME_ORIGIN_NS,
  signalRange: { readonly max: number; readonly min: number } = SIGNAL_RANGE,
): Readonly<Record<string, FastScatterEncodedAxis>> {
  const signal = getRange(secondary, 'signalValue', signalRange);
  const time = getRange(secondary, 'timeMs', { max: rows === 0 ? 0 : getTimeSteps(rows - 1) * TIME_STEP_MS, min: 0 }, originNs);
  const signalStep = isExact ? 1 : SIGNAL_STEP;
  const timeStepMs = isExact ? 1 : TIME_STEP_MS;
  const domains: Readonly<Record<string, { readonly max: number; readonly min: number }>> = {
    accepted: { max: 1, min: 0 },
    phase: { max: 3.5, min: -0.5 },
    secondaryDrift: getRange(secondary, 'secondaryDrift'),
    secondarySignal: getRange(secondary, 'secondarySignal'),
    signalValue: { max: signal.max / signalStep, min: signal.min / signalStep },
    timestampNs: { max: time.max / timeStepMs, min: time.min / timeStepMs },
  };
  const columns = [...SCATTER_SCHEMA.columns, ...(secondary.length === 0 ? [] : SECONDARY_COLUMNS)];
  return Object.fromEntries(columns.flatMap((column): [string, FastScatterEncodedAxis][] => {
    const domain = domains[column.key];
    if (domain === undefined) return [];
    const axis = { columnKey: column.key, domain, parameterName: column.parameterName ?? column.key, title: createAxisTitle(column), unit: column.unit };
    if (column.axisType === 'datetime-ns') {
      return [[column.key, {
        ...axis,
        datetimeOriginNs: String(originNs),
        datetimeOriginNsBigInt: originNs,
        encodedScaleMs: timeStepMs,
        epochNsValues: nameTimes(rows, secondary, places, originNs),
        kind: 'datetime-ns',
      }]];
    }
    if (column.categories === undefined) {
      return [[column.key, { ...axis, ...(column.key === 'signalValue' ? { encodedScale: signalStep } : {}), kind: 'numeric' }]];
    }
    return [[column.key, {
      ...axis,
      categories: column.categories.map(({ label, order, value }, index) => ({ encoded: order ?? index, label: label ?? String(value), value: String(value) })),
      kind: column.axisType === 'boolean' ? 'boolean' : 'categorical',
    }]];
  }));
}

const COLUMNS = ['phase', 'accepted', 'style'] as const;
/** Half as large, for rows that are made in these steps. */
const COMPACT_COLUMNS = ['timeSteps', 'signalSteps'] as const;
/** Records have any time and signal. */
const EXACT_COLUMNS = ['timeMs', 'signalValue'] as const;
const SECONDARY_VALUES = ['secondarySignal', 'secondaryDrift'] as const;
type ScatterTables = BenchmarkTables<(typeof COLUMNS | typeof COMPACT_COLUMNS | typeof EXACT_COLUMNS | typeof SECONDARY_VALUES)[number]>;
const getColumns = (isExact: boolean, hasSecondary: boolean) =>
  [...COLUMNS, ...(isExact ? EXACT_COLUMNS : COMPACT_COLUMNS), ...(hasSecondary ? SECONDARY_VALUES : [])];

const toScatterColumns = (
  { accepted, phase, secondaryDrift, secondarySignal, signalSteps, signalValue, timeMs, timeSteps }: ScatterTables, isExact: boolean, hasSecondary: boolean,
) => ({
  x: isExact ? timeMs : timeSteps,
  xKey: SCATTER_SCHEMA.x.column,
  y: { accepted, phase, signalValue: isExact ? signalValue : signalSteps, ...(hasSecondary ? { secondaryDrift, secondarySignal } : {}) },
});

export async function loadScatterColumns(rows: number, secondary: readonly MixedTableRecord[], signal: AbortSignal): Promise<{
  readonly byteLength: number;
  readonly columns: FastScatterDisplayColumns;
  readonly packedStyles: FastScatterWebgpuPackedStyles;
}> {
  const count = rows + secondary.length;
  const hasSecondary = secondary.length > 0;
  const places = placeSecondary(rows, secondary);
  const values = await loadBenchmarkTables({ columns: getColumns(hasSecondary, hasSecondary), rows, secondary, signal });
  return {
    byteLength: Object.values(values).reduce((sum, { byteLength }) => sum + byteLength, 0),
    columns: {
      ...nameRows(rows, secondary, places), ...toScatterColumns(values, hasSecondary, hasSecondary),
      axisByColumn: getScatterAxes(rows, secondary, hasSecondary, places),
    },
    packedStyles: {
      async *createPages() {
        for (let start = 0; start < count; start += STYLE_PAGE_ROWS) {
          yield { data: values.style.subarray(start, start + STYLE_PAGE_ROWS), startPoint: start };
        }
      },
      maxPointSize: MAX_POINT_SIZE,
      pointCount: count,
      styleStrideBytes: 4,
    },
  };
}

/**
 * One chart with five bytes per row: the signal over a coarse time, and a look. That is all the memory that computers
 * have for hundreds of millions of rows.
 */
export async function loadLargeScatterColumns(rows: number, signal: AbortSignal, onProgress: (share: number) => void): Promise<{
  readonly byteLength: number;
  readonly columns: FastScatterDisplayColumns;
  readonly look: Uint8Array;
  readonly spec: FastScatterPlotSpec;
}> {
  const { coarseTime, look, signalSteps } = await loadRows(benchmarkRowMaker, { columns: ['coarseTime', 'look', 'signalSteps'], rows }, signal, { onProgress });
  const { signalValue, timestampNs } = getScatterAxes(rows, []);
  const encodedScaleMs = getCoarseTimeMs(rows);
  const { plots, xLabel } = getScatterSpec(false);
  return {
    byteLength: coarseTime!.byteLength + look!.byteLength + signalSteps!.byteLength,
    columns: {
      ...nameRows(rows, []),
      axisByColumn: {
        signalValue: signalValue!,
        timestampNs: { ...timestampNs, domain: { max: Math.floor(getTimeSteps(rows - 1) * TIME_STEP_MS / encodedScaleMs), min: 0 }, encodedScaleMs } as FastScatterEncodedAxis,
      },
      x: coarseTime!,
      xKey: SCATTER_SCHEMA.x.column,
      y: { signalValue: signalSteps! },
    },
    look: look!,
    spec: { plots: plots.filter(({ yKey }) => yKey === 'signalValue'), xLabel },
  };
}

export const createLargeScatterView = (columns: FastScatterPointColumns, look: Uint8Array) =>
  createFastScatterClientDataView({ columns, ...getLargeViewOptions('scatter', { coarseTime: { kind: 'numeric', values: columns.x }, look: { kind: 'numeric', values: look } }) });

export async function openScatterStream(options: BenchmarkStreamOptions): Promise<{
  readonly firstBatch: FastScatterWebgpuStreamBatch;
  readonly rows: number;
  readonly source: FastScatterWebgpuStreamSource;
  readonly url: string;
}> {
  const { kind, secondary } = options;
  const hasSecondary = secondary.length > 0;
  const isExact = hasSecondary || kind === 'function';
  const { batches, createId, first, originNs, places, rows, signalRange, url } = await openBenchmarkStream(getColumns(isExact, hasSecondary), options);
  const count = rows + secondary.length;
  const axisByColumn = getScatterAxes(rows, secondary, isExact, places, originNs, signalRange);
  const spec = getScatterSpec(hasSecondary);
  const toBatch = ({ columns, count: batchCount, firstRow }: BenchmarkBatch<keyof ScatterTables>): FastScatterWebgpuStreamBatch => {
    const { ids } = nameRows(rows, secondary, places, createId, firstRow, batchCount);
    const encoded = { ...toScatterColumns(columns, isExact, hasSecondary), axisByColumn, ids } as FastScatterPointColumns;
    return { columns: encoded, packedStyles: columns.style };
  };
  const firstBatch = toBatch(first);
  const { ids } = nameRows(rows, secondary, places, createId);
  return {
    firstBatch,
    rows,
    source: {
      batches: { async *[Symbol.asyncIterator]() { for await (const batch of batches) yield toBatch(batch); } },
      domain: calculateFastScatterDomain(firstBatch.columns, spec),
      // The HTTP sample shows a chart that grows, because it does not know how many rows come.
      ...(kind === 'http' && !hasSecondary ? { initialCapacity: first.count } : { expectedCount: count }),
      idAt: (row) => ids[row]!,
      maxPointSize: MAX_POINT_SIZE,
      spec,
    },
    url,
  };
}
