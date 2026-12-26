import type { ChartColumns, ExplorerTable } from './explorerTable.ts';
import { FLIGHT_SAMPLE } from './flights.ts';
import { makeRows, type RowMaker } from './rowMaker.ts';
import { TAXI_SAMPLE } from './taxiRides.ts';
import { TURBINE_SAMPLE } from './windTurbines.ts';

/** Tables that the explorer opens without a file. */
export type SampleId = 'flights' | 'rides' | 'wind';

export interface SampleTable<Request, Rows> {
  /** What the plots show at first. */
  readonly charts: ChartColumns;
  readonly describe: (rows: Rows) => ExplorerTable;
  readonly getRequest: (rows: number) => Request;
  readonly maker: RowMaker<Request, Rows>;
}

export const SAMPLES = { flights: FLIGHT_SAMPLE, rides: TAXI_SAMPLE, wind: TURBINE_SAMPLE } as unknown as Readonly<Record<SampleId, SampleTable<unknown, unknown>>>;

export const SAMPLE_CHARTS: Readonly<Record<SampleId, ChartColumns>> = { flights: FLIGHT_SAMPLE.charts, rides: TAXI_SAMPLE.charts, wind: TURBINE_SAMPLE.charts };

/** On this thread, for few rows. */
export function createSampleTable(id: SampleId, count: number): ExplorerTable {
  const { describe, getRequest, maker } = SAMPLES[id];
  return describe(makeRows(maker, getRequest(count)));
}
