import type { ChartColumns, ExplorerTable } from './explorerTable.ts';
import { createFlightTable, FLIGHT_CHARTS } from './flights.ts';
import { createTaxiRides, TAXI_CHARTS } from './taxiRides.ts';
import { createTurbineTable, TURBINE_CHARTS } from './windTurbines.ts';

/** Tables that the explorer opens without a file. */
export type SampleId = 'flights' | 'rides' | 'wind';

export const SAMPLE_CHARTS: Readonly<Record<SampleId, ChartColumns>> = { flights: FLIGHT_CHARTS, rides: TAXI_CHARTS, wind: TURBINE_CHARTS };

const TABLES: Readonly<Record<SampleId, (count: number) => ExplorerTable>> = {
  flights: createFlightTable, rides: createTaxiRides, wind: createTurbineTable,
};

export const createSampleTable = (id: SampleId, count: number): ExplorerTable => TABLES[id](count);
