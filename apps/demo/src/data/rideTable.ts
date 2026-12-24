/** Made-up taxi rides for the table, in the order in which they started. The same rows always have the same values. */
export interface RideRequest { readonly rows: number }

export interface RideRows {
  readonly distance: Float32Array;
  readonly driver: Uint8Array;
  readonly duration: Float32Array;
  readonly fare: Float32Array;
  /** Seconds since `RIDES_START_MS`. */
  readonly pickup: Uint32Array;
  readonly ride: Uint32Array;
  readonly tip: Float32Array;
  readonly zone: Uint8Array;
}

export const RIDES_START_MS = Date.UTC(2026, 0, 1);
export const RIDE_ZONES = ['City', 'Suburbs', 'Airport'] as const;
const FIRST_NAMES = ['Ada', 'Amir', 'Bea', 'Chen', 'Dana', 'Emil', 'Fatma', 'Goran', 'Hanna', 'Ines', 'Jonas', 'Kofi', 'Lena', 'Milo', 'Nora', 'Omar', 'Pia', 'Rosa', 'Sami', 'Tessa'];
const INITIALS = ['A.', 'B.', 'D.', 'F.', 'H.', 'K.', 'L.', 'M.', 'P.', 'R.', 'S.', 'W.'];
export const RIDE_DRIVERS: readonly string[] = FIRST_NAMES.flatMap((name) => INITIALS.map((initial) => `${name} ${initial}`));

/** How busy each hour of a day is, compared to the average. */
const RUSH = [0.45, 0.3, 0.2, 0.15, 0.2, 0.45, 0.9, 1.7, 2, 1.5, 1, 1, 1.1, 1.05, 1, 1.1, 1.4, 1.9, 2.1, 1.7, 1.2, 1, 0.85, 0.65];
const MONTH_SECONDS = 31 * 86_400;

const round = (value: number) => Math.round(value * 100) / 100;

/** Returns the next rows each time, and null after the last one. The rows fill one month, whatever their number. */
export function createRideGenerator({ rows }: RideRequest): (count: number) => RideRows | null {
  let seed = 20_261;
  const random = () => (seed = seed * 48_271 % 2_147_483_647) / 2_147_483_647;
  const normal = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
  const pace = MONTH_SECONDS / rows;
  let time = 0;
  let next = 0;
  return (requested) => {
    const count = Math.min(requested, rows - next);
    if (count <= 0) return null;
    const batch: RideRows = {
      distance: new Float32Array(count), driver: new Uint8Array(count), duration: new Float32Array(count), fare: new Float32Array(count),
      pickup: new Uint32Array(count), ride: new Uint32Array(count), tip: new Float32Array(count), zone: new Uint8Array(count),
    };
    for (let row = 0; row < count; row += 1) {
      const hour = Math.floor(time / 3600) % 24;
      const rush = RUSH[hour]!;
      time += pace / rush * 2 * random();
      const pick = random();
      const zone = pick < 0.68 ? 0 : pick < 0.86 ? 1 : 2;
      const distance = zone === 0 ? 0.6 + Math.abs(normal()) * 3.2 : zone === 1 ? 7 + Math.abs(normal()) * 7 : 23 + normal() * 1.6;
      const speed = [21, 34, 46][zone]! * (1.25 - 0.22 * rush) * (0.85 + random() * 0.3);
      const duration = 1.5 + distance / speed * 60;
      const isNight = hour < 5 || hour >= 22;
      // Airport rides have a fixed price for most drivers.
      const fare = zone === 2 && random() < 0.7 ? 59 : (3.9 + distance * 2.1 + duration * 0.35) * (isNight ? 1.25 : 1);
      batch.ride[row] = next + row + 1;
      batch.pickup[row] = time;
      batch.driver[row] = Math.floor(random() * RIDE_DRIVERS.length);
      batch.zone[row] = zone;
      batch.distance[row] = round(distance);
      batch.duration[row] = round(duration);
      batch.fare[row] = round(fare);
      // About one of a hundred rides has no entry.
      batch.tip[row] = random() < 0.01 ? Number.NaN : random() < 0.24 ? 0 : round(Math.max(0, fare * (0.12 + normal() * 0.045)));
    }
    next += count;
    return batch;
  };
}
