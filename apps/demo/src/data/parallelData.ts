import {
  createClientDataFingerprint,
  createParallelWebgpuBuffers,
  type ClientDataField,
  type ParallelAxisDomains,
  type ParallelBuffers,
  type ParallelFastAxisSpec,
  type ParallelFastColumns,
  type ParallelWebgpuPackedPage,
  type ParallelWebgpuStreamSource,
} from '@matthiaslettl/m-charts';

import { getTimeSteps, SIGNAL_COUNTS, SIGNAL_RANGE, TIME_ORIGIN_NS, TIME_STEP_MS } from './benchmarkRows.ts';
import { type BenchmarkBatch, type BenchmarkStreamOptions, openBenchmarkStream } from './benchmarkStream.ts';
import {
  type BenchmarkTables, describeTables, getRange, loadBenchmarkTables, nameRows, nameTimes, placeSecondary, PRIMARY_TABLE, SECONDARY_TABLE,
} from './benchmarkTables.ts';
import type { FastRouteTableMode } from './fastRouteDataMode.ts';
import { loadLargeColumns, LOOKS } from './largeRows.ts';
import type { MixedTableRecord } from './mixedTableFixtures.ts';

const PHASE_AXIS: ParallelFastAxisSpec = {
  categories: [
    { label: 'Idle', order: 0, value: 0 },
    { label: 'Ramp', order: 1, value: 1 },
    { label: 'Steady', order: 2, value: 2 },
    { label: 'Cooldown', order: 3, value: 3 },
  ],
  key: 'phase',
  kind: 'categorical',
  label: 'Process phase',
};
const ACCEPTED_AXIS: ParallelFastAxisSpec = {
  categories: [
    { label: 'Rejected', order: 0, value: false },
    { label: 'Accepted', order: 1, value: true },
  ],
  key: 'accepted',
  kind: 'boolean',
  label: 'Acceptance',
};
const SIGNAL_AXIS: ParallelFastAxisSpec = { key: 'signalValue', kind: 'numeric', label: 'Signal value', unit: 'a.u.' };

const AXES: Readonly<Record<FastRouteTableMode, readonly ParallelFastAxisSpec[]>> = {
  multi: [
    // Its values are milliseconds. `nameTimes` turns them into dates.
    { key: 'timestampNs', kind: 'numeric', label: 'Timestamp', unit: 'UTC' },
    SIGNAL_AXIS,
    PHASE_AXIS,
    ACCEPTED_AXIS,
    { key: 'secondarySignal', kind: 'numeric', label: 'Secondary signal', unit: 'a.u.' },
    { key: 'secondaryDrift', kind: 'numeric', label: 'Secondary drift', unit: 'a.u.' },
    {
      categories: [
        { label: PRIMARY_TABLE, order: 0, value: 0 },
        { label: SECONDARY_TABLE, order: 1, value: 1 },
      ],
      key: 'table',
      kind: 'categorical',
      label: 'Table',
    },
  ],
  single: [{ key: 'timestamp', kind: 'numeric', label: 'Timestamp position', unit: 'normalized' }, PHASE_AXIS, ACCEPTED_AXIS, SIGNAL_AXIS],
};

export function getParallelAxes(tableMode: FastRouteTableMode) {
  const axes = AXES[tableMode];
  return { axes, axisOrder: axes.map(({ key }) => key) };
}

const getTableMode = (secondary: readonly MixedTableRecord[]) => (secondary.length === 0 ? 'single' : 'multi');

const COLUMNS = ['phase', 'accepted', 'signalValue', 'lineColor'] as const;
const SECONDARY_COLUMNS = ['secondarySignal', 'secondaryDrift', 'table'] as const;
type ParallelTables = BenchmarkTables<(typeof COLUMNS)[number]> & Partial<BenchmarkTables<(typeof SECONDARY_COLUMNS)[number]>>;
const getColumns = (secondary: readonly MixedTableRecord[]) => [...COLUMNS, ...(secondary.length === 0 ? [] : SECONDARY_COLUMNS)];

function toParallelColumns(
  { lineColor, ...values }: ParallelTables, time: Float32Array | Float64Array, secondary: readonly MixedTableRecord[], names: ReturnType<typeof nameRows>,
): ParallelFastColumns {
  const { axes, axisOrder } = getParallelAxes(getTableMode(secondary));
  return {
    ...names,
    axes,
    axisOrder,
    color: new Uint8Array(lineColor.buffer, lineColor.byteOffset, lineColor.byteLength),
    colorFormat: 'rgba8',
    valuesByAxis: { ...values, [axisOrder.find((key) => key.startsWith('timestamp'))!]: time },
  };
}

/** Ranges of all axes and the number of rows without a value, so that nobody has to go through the rows for them. */
function describeAxes(
  rows: number, secondary: readonly MixedTableRecord[], time: { readonly max: number; readonly min: number },
  signalRange: { readonly max: number; readonly min: number } = SIGNAL_RANGE,
) {
  const ranges: Readonly<Record<string, { readonly max: number; readonly min: number }>> = {
    accepted: { max: 1.5, min: -0.5 },
    phase: { max: 3.5, min: -0.5 },
    secondaryDrift: getRange(secondary, 'secondaryDrift'),
    secondarySignal: getRange(secondary, 'secondarySignal'),
    signalValue: getRange(secondary, 'signalValue', signalRange),
    table: { max: 1.5, min: -0.5 },
    timestamp: time,
    timestampNs: time,
  };
  const { axisOrder } = getParallelAxes(getTableMode(secondary));
  return {
    domainsByAxis: Object.fromEntries(axisOrder.map((key) => {
      const { max, min } = ranges[key]!;
      return [key, { max, min, span: max - min }];
    })) as ParallelAxisDomains,
    missingValueCountByAxis: Object.fromEntries(axisOrder.map((key) => [
      key,
      key === 'secondarySignal' || key === 'secondaryDrift' ? rows + secondary.filter((record) => !Number.isFinite(record[key])).length : 0,
    ])),
  };
}

/** Shows the milliseconds of the time axis as dates. */
function addDates(buffers: ParallelBuffers, rows: number, secondary: readonly MixedTableRecord[]) {
  const { max, min } = buffers.domainsByAxis.timestampNs!;
  buffers.axisMetadataByAxis = {
    ...buffers.axisMetadataByAxis,
    timestampNs: {
      datetimeOriginNs: String(TIME_ORIGIN_NS),
      datetimeOriginNsBigInt: TIME_ORIGIN_NS,
      domain: { max, min },
      epochNsValues: nameTimes(rows, secondary, placeSecondary(rows, secondary)),
      key: 'timestampNs',
      kind: 'datetime-ns',
      label: 'Timestamp',
      unit: 'UTC',
    },
  };
}

export interface ParallelData {
  readonly buffers: ParallelBuffers;
  /** Fields of a table that is too large for the panel with all rules. */
  readonly largeFields?: Readonly<Record<string, ClientDataField>>;
  readonly streamingSource?: ParallelWebgpuStreamSource;
  readonly tableNames: readonly string[];
  readonly tableRecordCounts: Readonly<Record<string, number>>;
  /** Names the rows, so that nobody has to read them to find out whether a saved filter fits. */
  readonly version?: string;
}

export async function loadParallelData(rows: number, secondary: readonly MixedTableRecord[], signal: AbortSignal): Promise<ParallelData> {
  const hasSecondary = secondary.length > 0;
  const { timeMs, timeShare, ...values } = await loadBenchmarkTables({
    columns: [...getColumns(secondary), hasSecondary ? 'timeMs' : 'timeShare'], rows, secondary, signal,
  });
  const lastMs = rows === 0 ? 0 : getTimeSteps(rows - 1) * TIME_STEP_MS;
  const axes = describeAxes(rows, secondary, hasSecondary ? getRange(secondary, 'timeMs', { max: lastMs, min: 0 }) : { max: rows > 1 ? 1 : 0, min: 0 });
  const buffers = createParallelWebgpuBuffers(toParallelColumns(values, hasSecondary ? timeMs : timeShare, secondary, nameRows(rows, secondary)), {
    preparedDomainsByAxis: axes.domainsByAxis,
    preparedMissingValueCountByAxis: axes.missingValueCountByAxis,
    trustedEncodedTypedColumns: true,
  });
  if (hasSecondary) addDates(buffers, rows, secondary);
  return {
    buffers,
    ...describeTables(rows, secondary),
    version: createClientDataFingerprint({
      fields: { source: { kind: 'categorical', values: [JSON.stringify({ rows, secondary })] } }, rowCount: 1,
    }),
  };
}

const LARGE_AXES = [
  { key: 'coarseTime', kind: 'numeric', label: 'Time step' },
  { categories: LOOKS.map((label, order) => ({ label, order, value: order })), key: 'look', kind: 'categorical', label: 'Process phase' },
  { key: 'signalValue', kind: 'numeric', label: 'Raw signal', unit: 'counts' },
] satisfies ParallelFastAxisSpec[];

/** Three axes. */
export async function loadLargeParallelData(rows: number, signal: AbortSignal, onProgress: (share: number) => void): Promise<ParallelData> {
  const values = await loadLargeColumns(rows, signal, onProgress);
  const domains = { coarseTime: { max: values.coarseTime.at(-1)!, min: 0 }, look: { max: LOOKS.length - 0.5, min: -0.5 }, signalValue: SIGNAL_COUNTS };
  const axisOrder = LARGE_AXES.map(({ key }) => key);
  const buffers = createParallelWebgpuBuffers({ ...nameRows(rows, []), axes: LARGE_AXES, axisOrder, valuesByAxis: values }, {
    preparedDomainsByAxis: Object.fromEntries(Object.entries(domains).map(([key, { max, min }]) => [key, { max, min, span: max - min }])) as ParallelAxisDomains,
    preparedMissingValueCountByAxis: Object.fromEntries(axisOrder.map((key) => [key, 0])),
    trustedEncodedTypedColumns: true,
  });
  return {
    buffers, largeFields: { look: { kind: 'numeric', values: values.look } }, ...describeTables(rows, []), version: `large-${rows}`,
  };
}

const VALUE_STEPS = 65_534;
const MISSING_VALUE = 65_535;

/** The rows as the graphics memory keeps them. Without it the chart would only show few of the batches. */
function packPage(columns: ParallelFastColumns, domainsByAxis: ParallelAxisDomains, start: number, count: number): ParallelWebgpuPackedPage {
  const { axisOrder, valuesByAxis } = columns;
  const values = new Uint32Array(Math.max(1, Math.ceil(count * axisOrder.length / 2)));
  const steps = new Uint16Array(values.buffer);
  axisOrder.forEach((key, axis) => {
    const column = valuesByAxis[key] as ArrayLike<number>;
    const { min, span } = domainsByAxis[key]!;
    for (let row = 0, target = axis; row < count; row += 1, target += axisOrder.length) {
      const share = span === 0 ? 0.5 : (column[row]! - min) / span;
      steps[target] = Number.isNaN(share) ? MISSING_VALUE : Math.round(Math.max(0, Math.min(1, share)) * VALUE_STEPS);
    }
  });
  return { count, densityStyles: new Uint32Array(Math.max(1, Math.ceil(count / 2))), start, values };
}

export async function openParallelStream(options: BenchmarkStreamOptions): Promise<ParallelData> {
  const { kind, secondary } = options;
  // Records have any time. The other rows follow each other in even steps.
  const hasTimes = secondary.length > 0 || kind === 'function';
  const { batches, createId, first, originNs, places, rows, signalRange } = await openBenchmarkStream(
    [...getColumns(secondary), ...(hasTimes ? ['timeMs'] as const : [])], options,
  );
  const count = rows + secondary.length;
  const { max, min } = hasTimes ? getRange(secondary, 'timeMs', { max: getTimeSteps(rows - 1) * TIME_STEP_MS, min: 0 }, originNs) : { max: count - 1, min: 0 };
  const span = Math.max(1, max - min);
  // A stream does not know the dates of its axes yet, so the time goes from 0 to 1.
  const axes = describeAxes(rows, secondary, { max: 1, min: 0 }, signalRange);
  const toColumns = ({ columns: { timeMs, ...columns }, count: batchCount, firstRow }: BenchmarkBatch<keyof ParallelTables | 'timeMs'>) => {
    const time = new Float32Array(batchCount);
    for (let index = 0; index < batchCount; index += 1) time[index] = ((timeMs?.[index] ?? firstRow + index) - min) / span;
    return toParallelColumns(columns, time, secondary, nameRows(rows, secondary, places, createId, firstRow, batchCount));
  };
  return {
    buffers: createParallelWebgpuBuffers(toColumns(first), { preparedDomainsByAxis: axes.domainsByAxis, trustedEncodedTypedColumns: true }),
    streamingSource: {
      batches: {
        async *[Symbol.asyncIterator]() {
          for await (const batch of batches) {
            const columns = toColumns(batch);
            yield { columns, packedPage: packPage(columns, axes.domainsByAxis, batch.firstRow, batch.count) };
          }
        },
      },
      ...axes,
      expectedCount: count,
      initialCapacity: first.count,
    },
    ...describeTables(rows, secondary),
  };
}
