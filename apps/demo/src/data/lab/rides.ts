import { type RowMaker, splitRows } from '../rowMaker.ts';
import { createChunkRandom, createGaussian } from './random.ts';

export type RideColumn =
  | 'distance' | 'dropoffX' | 'dropoffY' | 'duration' | 'fare' | 'hour' | 'pickupX' | 'pickupY' | 'price' | 'speed' | 'tip' | 'wait';

/** Made-up taxi rides of one day, in the order of their time. */
export interface Rides extends Readonly<Record<RideColumn, Float32Array>> {
  /** City, suburbs or airport. */
  readonly zone: Uint8Array;
}

/** What the charts show of each column. Few rides lie outside. */
export const RIDE_DOMAINS: Readonly<Record<RideColumn, { readonly max: number; readonly min: number }>> = {
  distance: { max: 40, min: 0 }, dropoffX: { max: 24, min: -24 }, dropoffY: { max: 17, min: -17 }, duration: { max: 70, min: 0 },
  fare: { max: 110, min: 0 }, hour: { max: 24, min: 0 }, pickupX: { max: 24, min: -24 }, pickupY: { max: 17, min: -17 },
  price: { max: 14, min: 0 }, speed: { max: 70, min: 0 }, tip: { max: 32, min: 0 }, wait: { max: 20, min: 0 },
};

/** Villages around the city, in kilometers from its middle, and how many people live there. */
const VILLAGES = [
  [-15, 7, 1.7, 5], [-12, -9, 1.4, 4], [-3, 12.5, 1.6, 4], [5, -12, 1.8, 5], [13, -7, 1.3, 3], [10.5, 9, 1.5, 3], [-19, -2, 1, 2],
] as const;
const AIRPORT = [18.5, 4.5] as const;
const PEOPLE = VILLAGES.reduce((sum, village) => sum + village[3], 0);

/** Rush hours in the morning and in the evening, and a few rides at night. */
const RUSH = [8.2, 17.8] as const;

const SEED = 20_261;

export const wallRideMaker: RowMaker<{ readonly rows: number }, Rides> = {
  countRows: ({ rows }) => rows,
  getColumns: () => ({
    distance: 'f32', dropoffX: 'f32', dropoffY: 'f32', duration: 'f32', fare: 'f32', hour: 'f32', pickupX: 'f32', pickupY: 'f32',
    price: 'f32', speed: 'f32', tip: 'f32', wait: 'f32', zone: 'u8',
  }),
  kind: 'wall-rides',
  order: { key: 'hour', max: 24, min: 0 },
  start: ({ rows }) => ({ fill: fillRides, starts: splitRows(rows) }),
};

function fillRides(chunk: number, { hour, zone, ...rides }: Rides): void {
  const random = createChunkRandom(SEED, chunk);
  const normal = createGaussian(random);
  const place = [0, 0];
  const goTo = (x: number, y: number) => { [place[0], place[1]] = [x, y]; };
  /** Streets cross at right angles, and a river without bridges runs through the city. */
  const downtown = () => {
    let [x, y] = [normal() * 3.4, normal() * 2.7];
    if (random() < 0.5) x = Math.round(x * 1.6) / 1.6 + normal() * 0.03;
    else y = Math.round(y * 1.6) / 1.6 + normal() * 0.03;
    const river = Math.sin(x * 0.45) * 1.4 - 1;
    if (Math.abs(y - river) < 0.35) y = river + (y < river ? -0.35 : 0.35);
    goTo(x, y);
  };
  const village = () => {
    let person = random() * PEOPLE;
    const [x, y, size] = VILLAGES.find((candidate) => (person -= candidate[3]) < 0) ?? VILLAGES[0];
    goTo(x + normal() * size * 0.6, y + normal() * size * 0.5);
  };
  const airport = () => goTo(AIRPORT[0] + (random() - 0.5) * 1.4, AIRPORT[1] + (random() - 0.5) * 0.5 + normal() * 0.05);
  for (let ride = 0; ride < zone.length; ride += 1) {
    const part = random();
    const time = part < 0.24 ? RUSH[0] + normal() * 1.1 : part < 0.56 ? RUSH[1] + normal() * 1.8 : part < 0.92 ? 13.5 + normal() * 5 : 24 + normal() * 1.6;
    const at = (time + 24) % 24;
    hour[ride] = at;
    // From 1 at night to 0 during the day, without a jump.
    const night = Math.min(1, Math.max(0, at > 12 ? (at - 21) / 2.5 : (6.5 - at) / 2.5));
    const rush = Math.exp(-(((at - RUSH[0]) / 1.4) ** 2)) + Math.exp(-(((at - RUSH[1]) / 1.9) ** 2));
    const pick = random();
    // Flights leave in the morning and in the evening, and nobody flies at night.
    const kind = pick < 0.12 - 0.11 * night ? 2 : pick < 0.42 ? 1 : 0;
    // In the morning people go to the city, in the evening they go home.
    const isInbound = random() < (at < 12 ? 0.88 : 0.16);
    const outside = kind === 2 ? airport : kind === 1 ? village : downtown;
    (isInbound ? outside : downtown)();
    const [startX, startY] = [place[0]!, place[1]!];
    (isInbound ? downtown : outside)();
    const [endX, endY] = [place[0]!, place[1]!];
    const kilometers = 0.4 + Math.hypot(endX - startX, endY - startY) * (1.18 + random() * 0.25);
    // Longer rides use faster roads.
    const speed = (13 + 40 * (1 - Math.exp(-kilometers / 12))) * (1 + 0.3 * night - 0.38 * rush) * Math.exp(normal() * 0.13);
    const minutes = kilometers / speed * 60;
    const metered = (3.9 + kilometers * 2.1 + minutes * 0.35) * (1 + 0.25 * night) * (0.97 + random() * 0.06);
    // Most drivers have a fixed price for the airport.
    const fare = kind === 2 && random() < 0.6 ? 59 + normal() * 0.35 : metered;
    rides.distance[ride] = kilometers;
    rides.duration[ride] = minutes;
    rides.fare[ride] = fare;
    rides.speed[ride] = speed;
    rides.price[ride] = fare / kilometers;
    // Cash payments come without a tip, and many round to 10, 15 or 20 percent.
    const tip = random();
    rides.tip[ride] = tip < 0.2 ? 0 : tip < 0.5 ? [10, 15, 20][Math.floor(random() * 3)]! + normal() * 0.12 : Math.max(0, (kind === 2 ? 17 : 12) + normal() * 4.5);
    rides.wait[ride] = Math.max(0.2, (2.2 + 5 * rush + (kind === 1 && isInbound ? 2.5 : 0)) * Math.exp(normal() * 0.42));
    [rides.pickupX[ride], rides.pickupY[ride], rides.dropoffX[ride], rides.dropoffY[ride]] = [startX, startY, endX, endY];
    zone[ride] = kind;
  }
}

/** The first row with this value or a larger one. */
export function findRow(sorted: Float32Array, value: number): number {
  let [low, high] = [0, sorted.length];
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (sorted[middle]! < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** One bit per row, set from `start` up to but not including `end`. */
export function createRangeMask(rowCount: number, start: number, end: number): Uint32Array<ArrayBuffer> {
  const mask = new Uint32Array(Math.ceil(rowCount / 32));
  if (end <= start) return mask;
  const [first, last] = [start >>> 5, (end - 1) >>> 5];
  mask.fill(0xffff_ffff, first, last + 1);
  mask[first]! &= 0xffff_ffff << (start & 31);
  mask[last]! &= 0xffff_ffff >>> (31 - ((end - 1) & 31));
  return mask;
}
