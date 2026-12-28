import { categoryDomain, type TableColumn } from './explorerTable.ts';
import { type COLUMN_TYPES, type ColumnType, createNormal, createRandomFrom, type RowMaker, splitRows } from './rowMaker.ts';
import type { SampleTable } from './sampleTables.ts';

const TAXI_COLUMN_TYPES = {
  distance: 'f32', duration: 'f32', fare: 'f32', hour: 'f32', tip: 'f32', zone: 'u8',
} as const satisfies Record<string, ColumnType>;
type TaxiRows = { readonly [Key in keyof typeof TAXI_COLUMN_TYPES]: InstanceType<(typeof COLUMN_TYPES)[(typeof TAXI_COLUMN_TYPES)[Key]]> };

const SEED = 20_261;
/** No ride takes more random numbers. */
const NUMBERS_PER_RIDE = 24;
const SPEEDS = [21, 34, 46];

const round = (value: number) => Math.round(value * 100) / 100;

/** Falls from 1 at 0 like `Math.exp(-(x ** 2))`, which browsers may round differently. */
function createBell(x: number): number {
  let share = 1 - x * x / 1024;
  for (let step = 0; step < 10; step += 1) share *= share;
  return share;
}

/** Made-up rides with patterns to discover, in no order. */
export const taxiRowMaker: RowMaker<{ readonly rows: number }, TaxiRows> = {
  countRows: ({ rows }) => rows,
  getColumns: () => TAXI_COLUMN_TYPES,
  kind: 'taxi',
  start({ rows }) {
    const starts = splitRows(rows);
    return {
      starts,
      fill(chunk, { distance, duration, fare, hour, tip, zone: zones }) {
        const random = createRandomFrom(SEED, starts[chunk]! * NUMBERS_PER_RIDE);
        const normal = createNormal(random);
        // Rides far beyond the others get rare bit by bit, so that a cloud of many millions has no edge.
        const normalFar = () => (normal() + normal()) * Math.SQRT1_2;
        for (let ride = 0; ride < zones.length; ride += 1) {
          const pick = random();
          const zone = pick < 0.68 ? 0 : pick < 0.86 ? 1 : 2;
          // Morning and evening rush hours, a quieter day and a few rides at night.
          const part = random();
          const time = part < 0.28 ? 8.3 + normal() * 1.1 : part < 0.62 ? 18.2 + normal() * 1.9 : random() * 24;
          const at = time < 0 ? time + 24 : time >= 24 ? time - 24 : time;
          const night = at < 5 || at >= 22;
          const rush = createBell((at - 8.3) / 1.5) + createBell((at - 18.2) / 2);
          const kilometers = zone === 0 ? 0.6 + Math.abs(normalFar()) * 3.2
            : zone === 1 ? 7 + Math.abs(normalFar()) * 7 : 23 + normalFar() * 1.6;
          const speed = SPEEDS[zone]! * (night ? 1.3 : 1 - 0.35 * rush) * (0.85 + random() * 0.3);
          const minutes = 1.5 + kilometers / speed * 60;
          // Airport rides have a fixed price for most drivers.
          const metered = (3.9 + kilometers * 2.1 + minutes * 0.35) * (night ? 1.25 : 1) * (0.95 + random() * 0.1);
          hour[ride] = round(at);
          distance[ride] = round(Math.min(40, kilometers));
          duration[ride] = round(Math.min(100, minutes));
          fare[ride] = round(Math.min(120, zone === 2 && random() < 0.7 ? 59 + normal() * 0.6 : metered));
          tip[ride] = random() < 0.24 ? 0 : round(Math.min(40, Math.max(0, (zone === 2 ? 17 : 12) + normal() * 4.5)));
          zones[ride] = zone;
        }
      },
    };
  },
};

export const TAXI_SAMPLE: SampleTable<{ readonly rows: number }, TaxiRows> = {
  charts: {
    axes: ['hour', 'distance', 'duration', 'fare', 'tip'],
    color: 'zone',
    histograms: ['hour', 'duration', 'tip'],
    x: 'distance',
    y: 'fare',
  },
  describe({ distance, duration, fare, hour, tip, zone }) {
    const number = (key: string, label: string, unit: string, max: number, values: Float32Array): TableColumn =>
      ({ decimals: 2, domain: { max, min: 0 }, key, kind: 'number', label, missing: 0, unit, values });
    return {
      columns: [
        number('hour', 'Hour', 'h', 24, hour),
        number('distance', 'Distance', 'km', 40, distance),
        number('duration', 'Duration', 'min', 100, duration),
        number('fare', 'Fare', '€', 120, fare),
        number('tip', 'Tip', '%', 40, tip),
        {
          categories: ['City', 'Suburbs', 'Airport'], domain: categoryDomain(3),
          key: 'zone', kind: 'category', label: 'Zone', values: zone,
        },
      ],
      name: 'Taxi rides', rowCount: zone.length, rowsLabel: 'simulated rides',
    };
  },
  getRequest: (rows) => ({ rows }),
  maker: taxiRowMaker,
};
