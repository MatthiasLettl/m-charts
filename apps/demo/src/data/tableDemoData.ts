import type { TableColumns, TableColumnSpec, TablePlotSpec, TableStreamSource } from '@matthiaslettl/m-charts';

import type { TableTexts } from '../intl/texts/table.ts';
import { RIDE_DRIVERS, RIDE_ZONES, RIDES_START_MS, type RideRequest, type RideRows } from './rideTable.ts';
import { createRowWorker } from './workerRows.ts';

// Small enough that a batch never takes longer than a frame.
const BATCH_ROWS = 65_536;
/** After the stored rides, a few new ones arrive at a time. */
const LIVE_ROWS = 20_000;
const LIVE_PAUSE_MS = 400;

function createRideWorker(signal: AbortSignal) {
  signal.throwIfAborted();
  return createRowWorker<RideRequest, RideRows>(new Worker(new URL('./rideTable.worker.ts', import.meta.url), { type: 'module' }), signal);
}

const describeCategories = (columnKey: string, title: string, values: readonly string[], labels = values) => ({
  categories: values.map((value, encoded) => ({ encoded, label: labels[encoded]!, value })),
  columnKey, domain: { max: values.length - 0.5, min: -0.5 }, kind: 'categorical' as const, parameterName: columnKey, title,
});

/** What the numbers of a ride mean. */
export const createRideAxes = (t: TableTexts): NonNullable<TableColumns['axisByColumn']> => ({
  driver: describeCategories('driver', t('Driver'), RIDE_DRIVERS),
  pickup: {
    columnKey: 'pickup', datetimeOriginNs: `${RIDES_START_MS}000000`, datetimeOriginNsBigInt: BigInt(RIDES_START_MS) * 1_000_000n,
    domain: { max: 31 * 86_400, min: 0 }, encodedScaleMs: 1000, epochNsValues: [], kind: 'datetime-ns', parameterName: 'pickup', title: t('Pickup'),
  },
  zone: describeCategories('zone', t('Zone'), RIDE_ZONES, RIDE_ZONES.map((zone) => t(zone))),
});

/** `render` fills the column for details, and `getMutedColor` follows the theme of the page. */
export const createRideSpec = (t: TableTexts, render: NonNullable<TableColumnSpec['render']>, getMutedColor: () => string): TablePlotSpec => ({
  columns: [
    { key: 'ride', label: t('Ride'), pinned: true },
    { id: 'info', pinned: true, render, width: 36 },
    { key: 'pickup' },
    { key: 'driver', width: 130 },
    { key: 'zone', width: 120 },
    { bar: true, key: 'distance', label: t('Distance'), unit: 'km', width: 110 },
    { bar: true, key: 'duration', label: t('Duration'), unit: 'min', width: 110 },
    { bar: true, key: 'fare', label: t('Fare'), unit: '€', width: 110 },
    { bar: true, cellStyle: (tip) => (tip === 0 ? { color: getMutedColor() } : undefined), key: 'tip', label: t('Tip'), unit: '€', width: 100 },
  ],
});

/** All rides at once. */
export async function loadRides(start: RideRequest, signal: AbortSignal): Promise<RideRows> {
  const worker = createRideWorker(signal);
  try {
    return (await worker.ask({ count: start.rows, start }))!;
  } finally {
    worker.stop();
  }
}

export const createRideColumns = (rides: RideRows, t: TableTexts): TableColumns =>
  ({ axisByColumn: createRideAxes(t), rowCount: rides.ride.length, values: { ...rides } });

/** The same rides batch by batch, the last ones slowly like a live feed. */
export function createRideBatches({ rows }: RideRequest, signal: AbortSignal, t: TableTexts): TableStreamSource['batches'] {
  return {
    async *[Symbol.asyncIterator]() {
      const worker = createRideWorker(signal);
      const axisByColumn = createRideAxes(t);
      try {
        let count = 0;
        let rides = await worker.ask({ count: Math.min(BATCH_ROWS, rows), start: { rows: rows + LIVE_ROWS } });
        while (rides !== null) {
          yield { columns: { axisByColumn, values: { ...rides } } };
          count += rides.ride.length;
          const isLive = count >= rows;
          if (isLive) await new Promise((resolve) => setTimeout(resolve, LIVE_PAUSE_MS));
          rides = await worker.ask({ count: isLive ? 1 + Math.floor(Math.random() * 6) : Math.min(BATCH_ROWS, rows - count) });
        }
      } finally {
        worker.stop();
      }
    },
  };
}
