import { AIRPORTS } from '../flights.ts';
import { LAND_COLUMNS, LAND_ROWS, readLand } from './land.ts';
import { createRandom } from './random.ts';

/** The shortest way between two airports, as unit vectors and the angle between them. */
export interface Route { readonly angle: number; readonly from: Vector; readonly to: Vector }
type Vector = readonly [x: number, y: number, z: number];

/** Lights on land, followed by the points of all routes. What does not belong to a row is NaN. */
export interface Earth {
  readonly altitude: Float32Array<ArrayBuffer>;
  readonly dark: Uint32Array<ArrayBuffer>;
  readonly light: Uint32Array<ArrayBuffer>;
  readonly lightLatitude: Float32Array<ArrayBuffer>;
  readonly longitude: Float32Array<ArrayBuffer>;
  readonly route: Uint16Array<ArrayBuffer>;
  readonly routeLatitude: Float32Array<ArrayBuffer>;
  readonly routes: readonly Route[];
  readonly size: Float32Array<ArrayBuffer>;
}

const DEGREES = Math.PI / 180;
const ROUTES = 900;
const STEPS = 40;
/** How high the longest routes rise, in meters. Far more than planes do, so that the curves stand out. */
const TOP = 700_000;

const toVector = (longitude: number, latitude: number): Vector => [
  Math.cos(latitude * DEGREES) * Math.cos(longitude * DEGREES), Math.cos(latitude * DEGREES) * Math.sin(longitude * DEGREES), Math.sin(latitude * DEGREES),
];

/** Longitude, latitude and altitude after a share of the way. Writes into `out`, as this runs for every plane in every picture. */
export function travel({ angle, from, to }: Route, share: number, out: Float64Array): void {
  const [start, end] = [Math.sin((1 - share) * angle) / Math.sin(angle), Math.sin(share * angle) / Math.sin(angle)];
  out[0] = Math.atan2(from[1] * start + to[1] * end, from[0] * start + to[0] * end) / DEGREES;
  out[1] = Math.asin(Math.max(-1, Math.min(1, from[2] * start + to[2] * end))) / DEGREES;
  out[2] = 4 * share * (1 - share) * TOP * Math.min(1, angle / 2.2);
}

function createRoutes(random: () => number): readonly Route[] {
  const traffic = AIRPORTS.reduce((sum, airport) => sum + airport[3], 0);
  const pick = () => {
    let place = random() * traffic;
    return AIRPORTS.find((airport) => (place -= airport[3]) < 0) ?? AIRPORTS[0];
  };
  return Array.from({ length: ROUTES }, () => {
    for (;;) {
      const [from, to] = [pick(), pick()].map(([, longitude, latitude]) => toVector(longitude, latitude)) as [Vector, Vector];
      const angle = Math.acos(Math.min(1, from[0] * to[0] + from[1] * to[1] + from[2] * to[2]));
      // Neither next to each other nor on opposite sides, where every direction is the shortest.
      if (angle > 0.08 && angle < 3) return { angle, from, to };
    }
  });
}

const pack = (red: number, green: number, blue: number, alpha: number) => ((red << 24) | (green << 16) | (blue << 8) | alpha) >>> 0;

export function createEarth(lights: number, onProgress: (share: number) => void = () => {}): Earth {
  const random = createRandom(1972);
  const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const land = readLand();
  const isLand = (longitude: number, latitude: number) => land[
    Math.min(LAND_ROWS - 1, Math.floor((90 - latitude) / 180 * LAND_ROWS)) * LAND_COLUMNS + Math.min(LAND_COLUMNS - 1, Math.floor((longitude + 180) / 360 * LAND_COLUMNS))
  ] === 1;
  const routes = createRoutes(random);
  const count = lights + routes.length * STEPS;
  const [altitude, longitude, lightLatitude, routeLatitude, size] = Array.from({ length: 5 }, () => new Float32Array(count)) as [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>];
  const [dark, light, route] = [new Uint32Array(count), new Uint32Array(count), new Uint16Array(count)];
  lightLatitude.fill(Number.NaN, lights);
  routeLatitude.fill(Number.NaN, 0, lights);
  // Towns without an airport of their own.
  const towns: (readonly [longitude: number, latitude: number, size: number])[] = AIRPORTS.map(([, x, y, traffic]) => [x, y, traffic]);
  while (towns.length < 1400) {
    const [nearX, nearY] = towns[Math.floor(random() * AIRPORTS.length)]!;
    const [x, y] = [nearX + normal() * 9, nearY + normal() * 6];
    if (Math.abs(x) < 180 && Math.abs(y) < 75 && isLand(x, y)) towns.push([x, y, 0.15 + random() ** 4 * 2]);
  }
  const weights = towns.map(((sum) => ([, , weight]) => (sum += weight))(0));
  const findTown = () => {
    const place = random() * weights.at(-1)!;
    let [low, high] = [0, weights.length - 1];
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (weights[middle]! < place) low = middle + 1;
      else high = middle;
    }
    return towns[low]!;
  };
  for (let row = 0; row < lights; row += 1) {
    if ((row & 0xffff) === 0) onProgress(row / lights);
    const isTown = random() < 0.4;
    let x: number;
    let y: number;
    let near = 0;
    do {
      if (isTown) {
        const [townX, townY, weight] = findTown();
        const spread = 0.25 + 0.9 * Math.sqrt(weight / 10);
        const far = Math.abs(normal()) * (random() < 0.3 ? 2.4 : 1);
        const angle = random() * 2 * Math.PI;
        [x, y, near] = [townX + Math.cos(angle) * far * spread / Math.cos(townY * DEGREES), townY + Math.sin(angle) * far * spread, Math.exp(-far)];
      } else {
        // The same number of points per square kilometer everywhere.
        [x, y] = [random() * 360 - 180, Math.asin(random() * 2 - 1) / DEGREES];
      }
    } while (Math.abs(x) >= 180 || Math.abs(y) >= 90 || !isLand(x, y));
    longitude[row] = x;
    lightLatitude[row] = y;
    size[row] = isTown ? 1 + near : 1;
    dark[row] = isTown ? pack(255, 190 + Math.round(50 * near), 110 + Math.round(110 * near), 70 + Math.round(150 * near)) : pack(88, 124, 190, 120);
    light[row] = isTown ? pack(214, 92 - Math.round(50 * near), 20, 90 + Math.round(150 * near)) : pack(72, 98, 146, 120);
  }
  const out = new Float64Array(3);
  routes.forEach((way, index) => {
    for (let step = 0; step < STEPS; step += 1) {
      const row = lights + index * STEPS + step;
      travel(way, step / (STEPS - 1), out);
      [longitude[row], routeLatitude[row], altitude[row]] = [out[0]!, out[1]!, out[2]!];
      route[row] = index;
      size[row] = 1;
      dark[row] = pack(96, 220, 255, 255);
      light[row] = pack(10, 116, 180, 255);
    }
  });
  onProgress(1);
  return { altitude, dark, light, lightLatitude, longitude, route, routeLatitude, routes, size };
}
