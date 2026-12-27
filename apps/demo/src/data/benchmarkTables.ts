import {
  BENCHMARK_COLUMN_TYPES, type BenchmarkColumn, benchmarkRowMaker, type BenchmarkRows, createRowId, getTimeSteps, packStyle,
  SIGNAL_STEP, TIME_ORIGIN_NS, TIME_STEP_MS, toLineColor,
} from './benchmarkRows.ts';
import { createSecondaryTable, DEMO_SAMPLES } from './demoSamples.ts';
import { createLazyIndexedArray, type SingleTableRecordIdentity } from './identity.ts';
import { loadRows } from './loadRows.ts';
import { MIXED_TABLE_NAMES, type MixedTableFixture, type MixedTableRecord } from './mixedTableFixtures.ts';
import { createColumns, createRandomFrom } from './rowMaker.ts';
import { SCATTER_SHAPES } from './types.ts';
import type { WebgpuServerStreamRecord } from './webgpuServerStreamProtocol.ts';

export const [PRIMARY_TABLE, SECONDARY_TABLE] = MIXED_TABLE_NAMES;
const PHASES = ['idle', 'ramp', 'steady', 'cooldown'];

/** The rows of the second table: the ones of a fixture, or else made here. */
export async function loadSecondaryRows(fixtureUrl: string | null, signal: AbortSignal): Promise<readonly MixedTableRecord[]> {
  if (fixtureUrl === null) {
    // Their random numbers follow the ones of the first table.
    return createSecondaryTable(DEMO_SAMPLES, createRandomFrom(DEMO_SAMPLES.seed, DEMO_SAMPLES.count * 3)).tables[0]!.records;
  }
  const response = await fetch(fixtureUrl.replace(/\.json(?=($|[?#]))/u, '.secondary.json'), { signal });
  if (!response.ok) throw new Error(`Mixed-table fixture not found at ${fixtureUrl}.`);
  return ((await response.json()) as MixedTableFixture).tables.flatMap(({ records }) => records);
}

/** What the rows of the second table and the ones of the server have in common. */
export type BenchmarkRecord = WebgpuServerStreamRecord & { readonly secondaryDrift?: number; readonly secondarySignal?: number };

const getColor = ({ color }: BenchmarkRecord) => Number.parseInt(color.slice(1), 16);
const getStyle = (record: BenchmarkRecord) =>
  packStyle(getColor(record), record.opacity, SCATTER_SHAPES.indexOf(record.shape), record.rotation, record.size);
const getTimeMs = ({ timestampNs }: BenchmarkRecord, originNs: bigint) => Number(BigInt(timestampNs) - originNs) / 1_000_000;

const RECORD_VALUES: Record<BenchmarkColumn, (record: BenchmarkRecord, originNs: bigint) => number> = {
  accepted: ({ accepted }) => (accepted ? 1 : 0),
  barColor: (record) => (getColor(record) << 8 | 0xff) >>> 0,
  coarseTime: () => Number.NaN,
  lineColor: (record) => toLineColor(getStyle(record)),
  look: ({ accepted, phase }) => PHASES.indexOf(phase) * 2 + (accepted ? 1 : 0),
  phase: ({ phase }) => PHASES.indexOf(phase),
  secondaryDrift: ({ secondaryDrift }) => secondaryDrift ?? Number.NaN,
  secondarySignal: ({ secondarySignal }) => secondarySignal ?? Number.NaN,
  signalSteps: ({ signalValue }) => Math.round(signalValue / SIGNAL_STEP),
  signalValue: ({ signalValue }) => signalValue,
  style: getStyle,
  table: ({ secondarySignal }) => (secondarySignal === undefined ? 0 : 1),
  timeMs: getTimeMs,
  timeShare: () => Number.NaN,
  timeSteps: (record, originNs) => Math.round(getTimeMs(record, originNs) / TIME_STEP_MS),
};

export type BenchmarkTables<Column extends BenchmarkColumn> = Required<Pick<BenchmarkRows, Column>>;

/** The first index from `start` to `end` that is past something. */
function findFirst(start: number, end: number, isPast: (index: number) => boolean): number {
  let [low, high] = [start, end];
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (isPast(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}

/**
 * Where the rows of the second table are among all rows. Both tables together keep the order of time, because a chart
 * finds the rows of a view much faster that way.
 */
export function placeSecondary(rows: number, secondary: readonly BenchmarkRecord[], originNs = TIME_ORIGIN_NS): readonly number[] {
  let before = 0;
  return secondary.map((record, index) => {
    const timeMs = getTimeMs(record, originNs);
    before = findFirst(before, rows, (row) => getTimeSteps(row) * TIME_STEP_MS > timeMs);
    return before + index;
  });
}

/** Puts records to their places. The other rows come after room for the records, and move there. */
function insertRecords<Column extends BenchmarkColumn>(
  target: BenchmarkTables<Column>, records: readonly BenchmarkRecord[], places: readonly number[], originNs: bigint,
) {
  for (const key of Object.keys(target) as Column[]) {
    const values = target[key]!;
    const getValue = RECORD_VALUES[key];
    records.forEach((record, index) => {
      const start = index === 0 ? 0 : places[index - 1]! + 1;
      const from = start + records.length - index;
      values.copyWithin(start, from, from + places[index]! - start);
      values[places[index]!] = getValue(record, originNs);
    });
  }
}

/** Columns of the records, and of the rows of `others` between them. */
export function encodeRecords<Column extends BenchmarkColumn>(
  columns: readonly Column[], records: readonly BenchmarkRecord[], originNs: bigint,
  others?: { readonly columns: BenchmarkTables<Column>; readonly count: number; readonly places: readonly number[] },
) {
  const types = Object.fromEntries(columns.map((key) => [key, BENCHMARK_COLUMN_TYPES[key]]));
  const values = createColumns(types, records.length + (others?.count ?? 0), (bytes) => new ArrayBuffer(bytes)) as BenchmarkTables<Column>;
  if (others !== undefined) for (const key of columns) values[key]!.set(others.columns[key]!, records.length);
  insertRecords(values, records, others?.places ?? records.map((_, index) => index), originNs);
  return values;
}

/** The rows of both tables. */
export async function loadBenchmarkTables<Column extends BenchmarkColumn>(
  { columns, rows, secondary, signal }: {
    readonly columns: readonly Column[]; readonly rows: number; readonly secondary: readonly MixedTableRecord[]; readonly signal: AbortSignal;
  },
) {
  const values = await loadRows(benchmarkRowMaker, { columns, rows }, signal, { extraRows: secondary.length }) as BenchmarkTables<Column>;
  insertRecords(values, secondary, placeSecondary(rows, secondary), TIME_ORIGIN_NS);
  return values;
}

/** What both tables have, or the second table alone. The values are rounded like the ones of the columns. */
export const getRange = (
  secondary: readonly MixedTableRecord[], key: 'secondaryDrift' | 'secondarySignal' | 'signalValue' | 'timeMs',
  first?: { readonly max: number; readonly min: number }, originNs = TIME_ORIGIN_NS,
) => {
  let { max, min } = first ?? { max: Number.NEGATIVE_INFINITY, min: Number.POSITIVE_INFINITY };
  for (const record of secondary) {
    const value = key === 'timeMs' ? getTimeMs(record, originNs) : Math.fround(record[key] ?? Number.NaN);
    if (value > max) max = value;
    if (value < min) min = value;
  }
  return max < min ? { max: 0, min: 0 } : { max, min };
};

/** The record of a row, or the number of the row in the first table. */
function findRecord(row: number, secondary: readonly MixedTableRecord[], places: readonly number[]): MixedTableRecord | number {
  const index = findFirst(0, places.length, (place) => places[place]! >= row);
  return places[index] === row ? secondary[index]! : row - index;
}

/** Names of the rows from `firstRow` on. They are made when somebody asks for them. */
export function nameRows(
  rows: number, secondary: readonly MixedTableRecord[], places = placeSecondary(rows, secondary), createId = createRowId(rows),
  firstRow = 0, count = rows + secondary.length,
) {
  const getId = (row: number) => {
    const found = findRecord(row, secondary, places);
    return typeof found === 'number' ? createId(found) : found.id;
  };
  const getTable = (row: number): string => (typeof findRecord(row, secondary, places) === 'number' ? PRIMARY_TABLE : SECONDARY_TABLE);
  return {
    ids: createLazyIndexedArray(count, (index) => getId(firstRow + index)),
    recordIdentityBySourceIndex: createLazyIndexedArray<SingleTableRecordIdentity>(count, (index) => ({
      id: getId(firstRow + index), sourceIndex: firstRow + index, table: getTable(firstRow + index),
    })),
    tableBySourceIndex: createLazyIndexedArray(count, (index) => getTable(firstRow + index)),
  };
}

/** Nanoseconds since 1970 of all rows. */
export const nameTimes = (rows: number, secondary: readonly MixedTableRecord[], places: readonly number[], originNs = TIME_ORIGIN_NS) =>
  createLazyIndexedArray(rows + secondary.length, (row) => {
    const found = findRecord(row, secondary, places);
    return typeof found === 'number' ? String(originNs + BigInt(getTimeSteps(found) * TIME_STEP_MS) * 1_000_000n) : found.timestampNs;
  });

export const describeTables = (rows: number, secondary: readonly MixedTableRecord[]) => {
  const tableRecordCounts: Readonly<Record<string, number>> = {
    [PRIMARY_TABLE]: rows, ...(secondary.length === 0 ? {} : { [SECONDARY_TABLE]: secondary.length }),
  };
  return { tableNames: Object.keys(tableRecordCounts), tableRecordCounts };
};
