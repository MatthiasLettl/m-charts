import type { MapColumns, MapStreamSource } from '@matthiaslettl/m-charts';

import type { FlightRows } from './flights.ts';
import { createLazyIndexedArray } from './identity.ts';
import { createRowWorker } from './workerRows.ts';

const BATCH_ROWS = 65_536;
export const MAX_ALTITUDE_METERS = 12_000;
/** Heights are hard to see on a map of a continent. */
export const RAISED_FACTOR = 10;
/** From the ground to the highest flights. Clear on light and dark maps, and away from the yellow of a selection. */
export const ALTITUDE_COLORS = [[13, 178, 166], [56, 120, 245], [139, 60, 230]] as const;

const createId = (row: number) => `row-${row + 1}`;

const ramp = Uint32Array.from({ length: 256 }, (_, index) => {
  const place = index / 255 * (ALTITUDE_COLORS.length - 1);
  const low = Math.min(ALTITUDE_COLORS.length - 2, Math.floor(place));
  const channels = ALTITUDE_COLORS[low]!.map((value, channel) => Math.round(value + (ALTITUDE_COLORS[low + 1]![channel]! - value) * (place - low)));
  return new Uint32Array(Uint8Array.of(...channels, 255).buffer)[0]!;
});

function toColumns({ series, x, y }: FlightRows, firstRow: number, isRaised: boolean): MapColumns {
  const color = new Uint32Array(x.length);
  for (let row = 0; row < color.length; row += 1) color[row] = ramp[Math.min(255, Math.max(0, Math.round(y.altitude[row]! / MAX_ALTITUDE_METERS * 255)))]!;
  return {
    color: new Uint8Array(color.buffer),
    colorFormat: 'rgba8',
    ids: createLazyIndexedArray(x.length, (row) => createId(firstRow + row)),
    series,
    x,
    xKey: 'longitude',
    y: isRaised ? { ...y, raised: y.altitude.map((altitude) => altitude * RAISED_FACTOR) } : y,
  };
}

function createFlightWorker(signal: AbortSignal) {
  signal.throwIfAborted();
  return createRowWorker<number, FlightRows>(new Worker(new URL('./flights.worker.ts', import.meta.url), { type: 'module' }), signal);
}

/** All rows at once. */
export async function loadFlightColumns(rows: number, signal: AbortSignal): Promise<MapColumns> {
  const worker = createFlightWorker(signal);
  try {
    return toColumns((await worker.ask({ count: rows, start: rows }))!, 0, true);
  } finally {
    worker.stop();
  }
}

/** The same rows, batch by batch. */
export function createFlightBatches(count: number, signal: AbortSignal): MapStreamSource['batches'] {
  return {
    async *[Symbol.asyncIterator]() {
      const worker = createFlightWorker(signal);
      try {
        let rows = await worker.ask({ count: BATCH_ROWS, start: count });
        for (let row = 0; rows !== null; row += rows.x.length, rows = await worker.ask({ count: BATCH_ROWS })) {
          yield { columns: toColumns(rows, row, false) };
        }
      } finally {
        worker.stop();
      }
    },
  };
}
