import type { TableColumns, TableColumnSpec, TablePlotSpec, TableStreamSource } from '@matthiaslettl/m-charts';

import type { TableTexts } from '../intl/texts/table.ts';
import { loadRows, makeRowChunks } from './loadRows.ts';
import {
  COMPACT_STEP, hasCompactColumns, RIDE_DRIVERS, RIDE_ZONES, type RideRequest, rideRowMaker, type RideRows, RIDES_START_MS, SECONDS_PER_MINUTE,
} from './rideTable.ts';
import { sliceColumns } from './rowMaker.ts';

/** After the stored rides, a few new ones arrive at a time. */
const LIVE_ROWS = 20_000;
const LIVE_PAUSE_MS = 400;

const describeCategories = (columnKey: string, title: string, values: readonly string[], labels = values) => ({
  categories: values.map((value, encoded) => ({ encoded, label: labels[encoded]!, value })),
  columnKey, domain: { max: values.length - 0.5, min: -0.5 }, kind: 'categorical' as const, parameterName: columnKey, title,
});

const describeCompactNumber = (columnKey: string, title: string) =>
  ({ columnKey, domain: { max: 65_535, min: 0 }, encodedScale: COMPACT_STEP, kind: 'numeric' as const, parameterName: columnKey, title });

/** What the numbers of a ride mean. */
const createRideAxes = (t: TableTexts, isCompact = false): NonNullable<TableColumns['axisByColumn']> => ({
  driver: describeCategories('driver', t('Driver'), RIDE_DRIVERS),
  ...(isCompact && { distance: describeCompactNumber('distance', t('Distance')), fare: describeCompactNumber('fare', t('Fare')) }),
  pickup: {
    columnKey: 'pickup', datetimeOriginNs: `${RIDES_START_MS}000000`, datetimeOriginNsBigInt: BigInt(RIDES_START_MS) * 1_000_000n,
    domain: { max: 31 * 86_400 / (isCompact ? SECONDS_PER_MINUTE : 1), min: 0 }, encodedScaleMs: isCompact ? SECONDS_PER_MINUTE * 1000 : 1000,
    epochNsValues: [], kind: 'datetime-ns', parameterName: 'pickup', title: t('Pickup'),
  },
  zone: describeCategories('zone', t('Zone'), RIDE_ZONES, RIDE_ZONES.map((zone) => t(zone))),
});

/** `render` fills the column for details, and `getMutedColor` follows the theme of the page. */
export const createRideSpec = (t: TableTexts, render: NonNullable<TableColumnSpec['render']>, getMutedColor: () => string, rides?: RideRows | null): TablePlotSpec => ({
  columns: ([
    { key: 'ride', label: t('Ride'), pinned: true },
    { id: 'info', pinned: true, render, width: 36 },
    { key: 'pickup' },
    { key: 'driver', width: 130 },
    { key: 'zone', width: 120 },
    { bar: true, key: 'distance', label: t('Distance'), unit: 'km', width: 110 },
    { bar: true, key: 'duration', label: t('Duration'), unit: 'min', width: 110 },
    { bar: true, key: 'fare', label: t('Fare'), unit: '€', width: 110 },
    { bar: true, cellStyle: (tip) => (tip === 0 ? { color: getMutedColor() } : undefined), key: 'tip', label: t('Tip'), unit: '€', width: 100 },
  ] satisfies TableColumnSpec[]).filter(({ key }) => rides == null || !hasCompactColumns(rides) || (key !== undefined && key in rides)),
});

/** All rides at once. */
export const loadRides = (request: RideRequest, signal: AbortSignal, onProgress?: (share: number) => void): Promise<RideRows> =>
  loadRows(rideRowMaker, request, signal, { onProgress });

export const createRideColumns = (rides: RideRows, t: TableTexts): TableColumns =>
  ({ axisByColumn: createRideAxes(t, hasCompactColumns(rides)), rowCount: rides.pickup.length, values: { ...rides } });

/** The same rides batch by batch, the last ones slowly like a live feed. */
export function createRideBatches({ rows }: RideRequest, signal: AbortSignal, t: TableTexts): TableStreamSource['batches'] {
  return {
    async *[Symbol.asyncIterator]() {
      const axisByColumn = createRideAxes(t);
      let count = 0;
      for await (const rides of makeRowChunks(rideRowMaker, { rows: rows + LIVE_ROWS }, signal)) {
        for (let start = 0; start < rides.pickup.length;) {
          const isLive = count >= rows;
          if (isLive) await new Promise((resolve) => setTimeout(resolve, LIVE_PAUSE_MS));
          signal.throwIfAborted();
          const end = Math.min(rides.pickup.length, start + (isLive ? 1 + Math.floor(Math.random() * 6) : rows - count));
          yield { columns: { axisByColumn, values: sliceColumns(rides, start, end) } };
          count += end - start;
          start = end;
        }
      }
    },
  };
}
