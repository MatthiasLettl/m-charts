import type { ClientStyleRule, MapColumns, MapStreamSource } from '@matthiaslettl/m-charts';

import { ALTITUDE_COLORS, type FlightRequest, flightRowMaker, type FlightRows, MAX_ALTITUDE_METERS } from './flights.ts';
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

/** The positions with their height and their flight in twelve bytes. */
export async function loadCompactFlightColumns(rows: number, signal: AbortSignal, onProgress: (share: number) => void): Promise<MapColumns> {
  const { altitudeMeters, latitude, longitude, series } = await loadRows(
    flightRowMaker, { columns: ['altitudeMeters', 'latitude', 'longitude', 'series'], rows }, signal, { onProgress },
  );
  return {
    ids: createLazyIndexedArray(rows, (row) => `row-${row + 1}`), series: series!, x: longitude!, xKey: 'longitude', y: { altitude: altitudeMeters!, latitude: latitude! },
  };
}

const HALF_WAY = MAX_ALTITUDE_METERS / 2;
const [LOW, MIDDLE, HIGH] = ALTITUDE_COLORS.map((color) => `#${color.map((value) => value.toString(16).padStart(2, '0')).join('')}`) as [string, string, string];
/** The colors of the heights as a rule, so that no row needs a color in memory. */
export const ALTITUDE_STYLES: readonly ClientStyleRule[] = [
  { channels: { color: { clamp: true, domain: [0, HALF_WAY], field: 'altitude', op: 'continuous', range: [LOW, MIDDLE] } }, id: 'altitude' },
  {
    channels: { color: { clamp: true, domain: [HALF_WAY, MAX_ALTITUDE_METERS], field: 'altitude', op: 'continuous', range: [MIDDLE, HIGH] } }, id: 'altitude-2',
    when: { field: 'altitude', op: 'gt', value: HALF_WAY },
  },
];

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
