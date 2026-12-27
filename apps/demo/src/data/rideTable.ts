import { type COLUMN_TYPES, type ColumnType, createColumns, createNormal, createRandomFrom, type RowMaker, splitRows } from './rowMaker.ts';

/** Made-up taxi rides for the table, in the order in which they started. The same rows always have the same values. */
export interface RideRequest {
  /** Without the columns that a very large table can do without, and with two bytes at most for each value of the others. */
  readonly isCompact?: boolean;
  readonly rows: number;
}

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
/** Distances and fares have two decimals, so nothing of them gets lost. A month has more seconds than two bytes can count, but not more minutes. */
const COMPACT_COLUMN_TYPES = { distance: 'u16', fare: 'u16', pickup: 'u16', zone: 'u8' } as const satisfies Partial<Record<keyof typeof RIDE_COLUMN_TYPES, ColumnType>>;
type Rows<Types extends Readonly<Record<string, ColumnType>>> = { readonly [Key in keyof Types]: InstanceType<(typeof COLUMN_TYPES)[Types[Key]]> };
type AllRideRows = Rows<typeof RIDE_COLUMN_TYPES>;
type CompactRideRows = Rows<typeof COMPACT_COLUMN_TYPES>;
export type RideRows = Partial<Omit<AllRideRows, keyof CompactRideRows>> & { readonly [Key in keyof CompactRideRows]: AllRideRows[Key] | CompactRideRows[Key] };

/** With more rows, a page would need more than 7 GB for its columns. */
export const MAX_ROWS_WITH_DRIVERS = 250_000_000;
export const SECONDS_PER_MINUTE = 60;
/** What one step of a compact distance or fare stands for. */
export const COMPACT_STEP = 0.01;
export const hasCompactColumns = ({ pickup }: Pick<RideRows, 'pickup'>) => pickup instanceof Uint16Array;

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

/** Larger tables take their rides from a day with `RIDES_OF_DAY`, as making each of their own would take ten times as long. */
const MAX_OWN_RIDES = 25_000_000;
const RIDES_OF_DAY = 1 << 18;

const round = (value: number) => Math.round(value * 100) / 100;

/** The rides from `first` on, of a table with so many `rows` in so many `days`. */
function fillRides(batch: AllRideRows, first: number, rows: number, days: number) {
  const random = createRandomFrom(SEED, first * NUMBERS_PER_RIDE);
  const normal = createNormal(random);
  let hour = 0;
  for (let row = 0; row < batch.pickup.length; row += 1) {
    const at = (first + row + random()) / rows * days;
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
}

/** The rows fill one month, whatever their number. */
export const rideRowMaker: RowMaker<RideRequest, RideRows> = {
  countRows: ({ rows }) => rows,
  getColumns: ({ isCompact, rows }) => (!isCompact ? RIDE_COLUMN_TYPES : rows > MAX_ROWS_WITH_DRIVERS ? COMPACT_COLUMN_TYPES : { ...COMPACT_COLUMN_TYPES, driver: 'u8' }),
  kind: 'rides',
  start({ isCompact, rows }) {
    const starts = splitRows(rows);
    if (!isCompact && rows <= MAX_OWN_RIDES) return { fill: (chunk, batch) => fillRides(batch as AllRideRows, starts[chunk]!, rows, DAYS), starts };
    const day = createColumns(RIDE_COLUMN_TYPES, RIDES_OF_DAY, (bytes) => new ArrayBuffer(bytes)) as unknown as AllRideRows;
    fillRides(day, 0, RIDES_OF_DAY, 1);
    const toSteps = (values: Float32Array) => (isCompact ? Uint16Array.from(values, (value) => Math.round(value / COMPACT_STEP)) : values);
    const [distances, fares] = [toSteps(day.distance), toSteps(day.fare)];
    const secondsPerStep = isCompact ? SECONDS_PER_MINUTE : 1;
    return {
      starts,
      fill(chunk, { distance, driver, duration, fare, pickup, ride, tip, zone }) {
        const first = starts[chunk]!;
        for (let index = 0; index < pickup.length; index += 1) {
          const row = first + index;
          const at = row / rows * DAYS;
          const date = Math.floor(at);
          const place = Math.floor((at - date) * RIDES_OF_DAY);
          // One of 4096 rides that started at about the same time. Steps of the golden ratio lead to another one for each row.
          const source = place + (Math.imul(row, 0x9e37_79b1) >>> 20) & RIDES_OF_DAY - 1;
          pickup[index] = (date * 86_400 + day.pickup[place]!) / secondsPerStep;
          distance[index] = distances[source]!;
          fare[index] = fares[source]!;
          zone[index] = day.zone[source]!;
          if (driver !== undefined) driver[index] = day.driver[source]!;
          if (ride !== undefined) ride[index] = row + 1;
          if (duration !== undefined) duration[index] = day.duration[source]!;
          if (tip !== undefined) tip[index] = day.tip[source]!;
        }
      },
    };
  },
};
