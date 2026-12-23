import type { ChartColumns, ExplorerTable } from './explorerTable.ts';
import { createTaxiRides, TAXI_CHARTS } from './taxiRides.ts';
import { createTurbineTable, TURBINE_CHARTS } from './windTurbines.ts';

/** Tables that the explorer opens without a file. */
export type SampleId = 'rides' | 'wind';

export const SAMPLE_CHARTS: Readonly<Record<SampleId, ChartColumns>> = { rides: TAXI_CHARTS, wind: TURBINE_CHARTS };

export const createSampleTable = (id: SampleId, count: number): ExplorerTable =>
  (id === 'wind' ? createTurbineTable(count) : createTaxiRides(count));
