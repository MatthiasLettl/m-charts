import { type COLUMN_TYPES, type ColumnType, createNormal, createRandomFrom, type RowMaker, splitRows } from './rowMaker.ts';

/** Made-up taxi rides for the table, in the order in which they started. The same rows always have the same values. */
export interface RideRequest { readonly rows: number }

const RIDE_COLUMN_TYPES = {
  distance: 'f32',
  driver: 'u8',
  duration: 'f32',
  fare: 'f32',
  /** Seconds since `RIDES_START_MS`. */
  pickup: 'u32',
  ride: 'u32',
  tip: 'f32',
  zone: 'u8',
} as const satisfies Record<string, ColumnType>;
export type RideRows = { readonly [Key in keyof typeof RIDE_COLUMN_TYPES]: InstanceType<(typeof COLUMN_TYPES)[(typeof RIDE_COLUMN_TYPES)[Key]]> };

export const RIDES_START_MS = Date.UTC(2026, 0, 1);
export const RIDE_ZONES = ['City', 'Suburbs', 'Airport'] as const;
const FIRST_NAMES = ['Ada', 'Amir', 'Bea', 'Chen', 'Dana', 'Emil', 'Fatma', 'Goran', 'Hanna', 'Ines', 'Jonas', 'Kofi', 'Lena', 'Milo', 'Nora', 'Omar', 'Pia', 'Rosa', 'Sami', 'Tessa'];
const INITIALS = ['A.', 'B.', 'D.', 'F.', 'H.', 'K.', 'L.', 'M.', 'P.', 'R.', 'S.', 'W.'];
export const RIDE_DRIVERS: readonly string[] = FIRST_NAMES.flatMap((name) => INITIALS.map((initial) => `${name} ${initial}`));

const SPEEDS = [21, 34, 46];
/** How busy each hour of a day is, compared to the average. */
const RUSH = [0.45, 0.3, 0.2, 0.15, 0.2, 0.45, 0.9, 1.7, 2, 1.5, 1, 1, 1.1, 1.05, 1, 1.1, 1.4, 1.9, 2.1, 1.7, 1.2, 1, 0.85, 0.65];
/** The share of a day's rides that starts before each hour. */
const STARTED = RUSH.reduce<readonly number[]>((sums, rush) => [...sums, sums.at(-1)! + rush], [0]).map((sum, _, sums) => sum / sums.at(-1)!);
const DAYS = 31;

const SEED = 20_261;
/** No ride takes more random numbers. */
const NUMBERS_PER_RIDE = 16;

const round = (value: number) => Math.round(value * 100) / 100;

/** The rows fill one month, whatever their number. */
export const rideRowMaker: RowMaker<RideRequest, RideRows> = {
  countRows: ({ rows }) => rows,
  getColumns: () => RIDE_COLUMN_TYPES,
  kind: 'rides',
  start({ rows }) {
    const starts = splitRows(rows);
    return {
      starts,
      fill(chunk, batch) {
        const first = starts[chunk]!;
        const random = createRandomFrom(SEED, first * NUMBERS_PER_RIDE);
        const normal = createNormal(random);
        let hour = 0;
        for (let row = 0; row < batch.ride.length; row += 1) {
          const at = (first + row + random()) / rows * DAYS;
          const day = Math.floor(at);
          const share = at - day;
          if (share < STARTED[hour]!) hour = 0;
          while (share >= STARTED[hour + 1]!) hour += 1;
          const rush = RUSH[hour]!;
          const pick = random();
          const zone = pick < 0.68 ? 0 : pick < 0.86 ? 1 : 2;
          const distance = zone === 0 ? 0.6 + Math.abs(normal()) * 3.2 : zone === 1 ? 7 + Math.abs(normal()) * 7 : 23 + normal() * 1.6;
          const speed = SPEEDS[zone]! * (1.25 - 0.22 * rush) * (0.85 + random() * 0.3);
          const duration = 1.5 + distance / speed * 60;
          const isNight = hour < 5 || hour >= 22;
          // Airport rides have a fixed price for most drivers.
          const fare = zone === 2 && random() < 0.7 ? 59 : (3.9 + distance * 2.1 + duration * 0.35) * (isNight ? 1.25 : 1);
          batch.ride[row] = first + row + 1;
          batch.pickup[row] = (day * 24 + hour + (share - STARTED[hour]!) / (STARTED[hour + 1]! - STARTED[hour]!)) * 3600;
          batch.driver[row] = Math.floor(random() * RIDE_DRIVERS.length);
          batch.zone[row] = zone;
          batch.distance[row] = round(distance);
          batch.duration[row] = round(duration);
          batch.fare[row] = round(fare);
          // About one of a hundred rides has no entry.
          batch.tip[row] = random() < 0.01 ? Number.NaN : random() < 0.24 ? 0 : round(Math.max(0, fare * (0.12 + normal() * 0.045)));
        }
      },
    };
  },
};
