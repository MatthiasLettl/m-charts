import type { MapColumns, MapStreamSource } from '@matthiaslettl/m-charts';

import { type FlightRequest, flightRowMaker, type FlightRows } from './flights.ts';
import { createLazyIndexedArray } from './identity.ts';
import { loadRows, makeRowChunks } from './loadRows.ts';

const COLUMNS = ['altitude', 'color', 'heading', 'hour', 'latitude', 'longitude', 'series', 'speed', 'toLatitude', 'toLongitude'] as const;

function toColumns({ color, longitude, series, ...y }: FlightRows, firstRow = 0): MapColumns {
  return {
    color: new Uint8Array(color!.buffer, color!.byteOffset, color!.byteLength),
    colorFormat: 'rgba8',
    ids: createLazyIndexedArray(color!.length, (row) => `row-${firstRow + row + 1}`),
    series: series!,
    x: longitude!,
    xKey: 'longitude',
    y: y as MapColumns['y'],
  };
}

/** All rows at once. */
export async function loadFlightColumns(rows: number, signal: AbortSignal): Promise<MapColumns> {
  const request: FlightRequest = { columns: [...COLUMNS, 'raised'], rows };
  return toColumns(await loadRows(flightRowMaker, request, signal));
}

/** The same rows, batch by batch. */
export const createFlightBatches = (rows: number, signal: AbortSignal): MapStreamSource['batches'] => ({
  async *[Symbol.asyncIterator]() {
    let firstRow = 0;
    for await (const batch of makeRowChunks(flightRowMaker, { columns: COLUMNS, rows }, signal)) {
      yield { columns: toColumns(batch, firstRow) };
      firstRow += batch.color!.length;
    }
  },
});
