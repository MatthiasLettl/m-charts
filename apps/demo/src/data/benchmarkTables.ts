import {
  BENCHMARK_COLUMN_TYPES, type BenchmarkColumn, benchmarkRowMaker, type BenchmarkRows, createRowId, getTimeSteps, packStyle,
  SIGNAL_STEP, TIME_ORIGIN_NS, toLineColor,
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
const getTimeMs = ({ timestampNs }: BenchmarkRecord, originNs = TIME_ORIGIN_NS) => Number(BigInt(timestampNs) - originNs) / 1_000_000;

const RECORD_VALUES: Record<BenchmarkColumn, (record: BenchmarkRecord, row: number, originNs: bigint) => number> = {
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
  timeMs: (record, _, originNs) => getTimeMs(record, originNs),
  timeShare: () => Number.NaN,
  timeSteps: (_, row) => getTimeSteps(row),
};

export type BenchmarkTables<Column extends BenchmarkColumn> = Required<Pick<BenchmarkRows, Column>>;

/** Writes records into the columns, the first one to `start`. It is row `firstRow` of all. */
function writeRecords<Column extends BenchmarkColumn>(
  target: BenchmarkTables<Column>, records: readonly BenchmarkRecord[], start: number, firstRow: number, originNs: bigint,
) {
  for (const key of Object.keys(target) as Column[]) {
    const getValue = RECORD_VALUES[key];
    records.forEach((record, index) => { target[key]![start + index] = getValue(record, firstRow + index, originNs); });
  }
}

export function encodeRecords<Column extends BenchmarkColumn>(
  columns: readonly Column[], records: readonly BenchmarkRecord[], firstRow: number, originNs = TIME_ORIGIN_NS,
) {
  const types = Object.fromEntries(columns.map((key) => [key, BENCHMARK_COLUMN_TYPES[key]]));
  const values = createColumns(types, records.length, (bytes) => new ArrayBuffer(bytes)) as BenchmarkTables<Column>;
  writeRecords(values, records, 0, firstRow, originNs);
  return values;
}

/** The rows of the first table, and after them the ones of the second. */
export async function loadBenchmarkTables<Column extends BenchmarkColumn>(
  { columns, rows, secondary, signal }: {
    readonly columns: readonly Column[]; readonly rows: number; readonly secondary: readonly MixedTableRecord[]; readonly signal: AbortSignal;
  },
) {
  const values = await loadRows(benchmarkRowMaker, { columns, rows }, signal, { extraRows: secondary.length }) as BenchmarkTables<Column>;
  writeRecords(values, secondary, rows, rows, TIME_ORIGIN_NS);
  return values;
}

/** What both tables have, or the second table alone. */
export const getRange = (secondary: readonly MixedTableRecord[], key: 'secondaryDrift' | 'secondarySignal' | 'signalValue' | 'timeMs', first?: { readonly max: number; readonly min: number }) => {
  let { max, min } = first ?? { max: Number.NEGATIVE_INFINITY, min: Number.POSITIVE_INFINITY };
  for (const record of secondary) {
    const value = key === 'timeMs' ? getTimeMs(record) : record[key] ?? Number.NaN;
    if (value > max) max = value;
    if (value < min) min = value;
  }
  return max < min ? { max: 0, min: 0 } : { max, min };
};

/** Names of the rows from `firstRow` on. They are made when somebody asks for them. */
export function nameRows(rows: number, secondary: readonly MixedTableRecord[], createId = createRowId(rows), firstRow = 0, count = rows + secondary.length) {
  const getId = (row: number) => (row < rows ? createId(row) : secondary[row - rows]!.id);
  const getTable = (row: number): string => (row < rows ? PRIMARY_TABLE : SECONDARY_TABLE);
  return {
    ids: createLazyIndexedArray(count, (index) => getId(firstRow + index)),
    recordIdentityBySourceIndex: createLazyIndexedArray<SingleTableRecordIdentity>(count, (index) => ({
      id: getId(firstRow + index), sourceIndex: firstRow + index, table: getTable(firstRow + index),
    })),
    tableBySourceIndex: createLazyIndexedArray(count, (index) => getTable(firstRow + index)),
  };
}

export const describeTables = (rows: number, secondary: readonly MixedTableRecord[]) => {
  const tableRecordCounts: Readonly<Record<string, number>> = {
    [PRIMARY_TABLE]: rows, ...(secondary.length === 0 ? {} : { [SECONDARY_TABLE]: secondary.length }),
  };
  return { tableNames: Object.keys(tableRecordCounts), tableRecordCounts };
};
