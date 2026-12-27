import { categoryDomain, type TableColumn } from './explorerTable.ts';
import { createLazyIndexedArray } from './identity.ts';
import { arctangent, CHUNK_ROWS, type COLUMN_TYPES, type ColumnType, cosine, createRandomFrom, type RowMaker, sine } from './rowMaker.ts';
import type { SampleTable } from './sampleTables.ts';

/** Name, longitude, latitude, share of the traffic, direction of the landings and meters above the sea. */
export const AIRPORTS = [
  ['Frankfurt', 8.5608, 50.0389, 10, 249.6, 111], ['London', -0.4614, 51.47, 10, 270, 25], ['Paris', 2.55, 49.0097, 8, 266, 119],
  ['Amsterdam', 4.7639, 52.3086, 7, 184, -3], ['Munich', 11.7861, 48.3538, 5, 263, 453], ['Madrid', -3.5676, 40.4936, 6, 323, 610],
  ['Rome', 12.2389, 41.8003, 4, 163, 4], ['Istanbul', 28.7414, 41.2753, 8, 354, 99], ['Vienna', 16.5697, 48.1103, 3, 296, 183],
  ['Zurich', 8.5492, 47.4647, 6, 137, 432], ['Lisbon', -9.1359, 38.7742, 3, 24, 114], ['Dublin', -6.2701, 53.4213, 3, 276, 74],
  ['Copenhagen', 12.656, 55.618, 3, 221, 5], ['Stockholm', 17.9186, 59.6519, 2, 186, 42], ['Oslo', 11.1004, 60.1939, 2, 14, 208],
  ['Helsinki', 24.9633, 60.3172, 2, 222, 55], ['Reykjavik', -22.6056, 63.985, 1, 180, 52], ['Athens', 23.9445, 37.9364, 3, 33, 94],
  ['Barcelona', 2.0785, 41.2974, 4, 246, 4], ['Warsaw', 20.9671, 52.1657, 2, 330, 110], ['Cairo', 31.4056, 30.1219, 3, 53, 116],
  ['Casablanca', -7.5899, 33.3675, 1, 350, 200], ['Lagos', 3.3212, 6.5774, 2, 182, 41], ['Accra', -0.1668, 5.6052, 1, 209, 62],
  ['Addis Ababa', 38.7993, 8.9779, 2, 72, 2334], ['Nairobi', 36.9278, -1.3192, 2, 60, 1624], ['Johannesburg', 28.246, -26.1392, 3, 15, 1694],
  ['Cape Town', 18.6017, -33.9648, 2, 170, 46], ['Dubai', 55.3644, 25.2528, 9, 300, 19], ['Doha', 51.608, 25.2731, 5, 336, 4],
  ['Riyadh', 46.6988, 24.9576, 3, 333, 625], ['Tel Aviv', 34.8867, 32.0114, 2, 121, 41], ['Delhi', 77.1, 28.5562, 6, 283, 237],
  ['Mumbai', 72.8679, 19.0887, 5, 268, 11], ['Bengaluru', 77.7063, 13.1986, 3, 266, 915], ['Colombo', 79.8841, 7.1808, 1, 220, 9],
  ['Bangkok', 100.7501, 13.69, 6, 194, 2], ['Kuala Lumpur', 101.7099, 2.7456, 5, 326, 21], ['Singapore', 103.9915, 1.3644, 7, 203, 7],
  ['Jakarta', 106.6559, -6.1256, 5, 249, 10], ['Manila', 121.0194, 14.5086, 3, 239, 23], ['Hanoi', 105.8072, 21.2212, 2, 107, 12],
  ['Hong Kong', 113.9185, 22.308, 7, 253, 9], ['Guangzhou', 113.2988, 23.3924, 5, 14, 15], ['Shanghai', 121.8083, 31.1443, 7, 347, 4],
  ['Beijing', 116.5975, 40.0799, 7, 354, 35], ['Chengdu', 104.0, 30.5785, 4, 22, 495], ['Seoul', 126.4407, 37.4602, 6, 326, 7],
  ['Tokyo', 139.7798, 35.5494, 8, 337, 6], ['Osaka', 135.2441, 34.4347, 3, 238, 5], ['Almaty', 77.0405, 43.3521, 1, 50, 681],
  ['Sydney', 151.1772, -33.9461, 5, 348, 6], ['Melbourne', 144.8433, -37.6733, 4, 350, 132], ['Perth', 115.967, -31.9403, 2, 195, 21],
  ['Auckland', 174.785, -37.0082, 2, 250, 7], ['Honolulu', -157.9224, 21.3187, 2, 90, 4], ['Anchorage', -149.9964, 61.1744, 1, 87, 46],
  ['Vancouver', -123.1939, 49.1947, 3, 100, 4], ['Seattle', -122.3118, 47.4502, 4, 180, 132], ['San Francisco', -122.379, 37.6213, 6, 298, 4],
  ['Los Angeles', -118.4085, 33.9416, 9, 263, 38], ['Denver', -104.6737, 39.8561, 6, 180, 1655], ['Dallas', -97.0403, 32.8998, 8, 180, 185],
  ['Chicago', -87.9073, 41.9742, 8, 270, 204], ['Atlanta', -84.4277, 33.6407, 10, 270, 313], ['Miami', -80.2906, 25.7959, 6, 93, 3],
  ['New York', -73.7781, 40.6413, 9, 211, 4], ['Toronto', -79.6248, 43.6777, 5, 237, 173], ['Mexico City', -99.0721, 19.4363, 5, 59, 2230],
  ['Panama City', -79.3835, 9.0714, 2, 30, 41], ['Bogota', -74.1469, 4.7016, 4, 313, 2548], ['Lima', -77.1143, -12.0219, 3, 149, 34],
  ['Santiago', -70.7858, -33.393, 3, 174, 474], ['Buenos Aires', -58.5358, -34.8222, 3, 101, 20], ['Sao Paulo', -46.4731, -23.4356, 6, 74, 750],
  ['Rio de Janeiro', -43.2505, -22.81, 3, 127, 9],
] as const satisfies readonly (readonly [string, number, number, number, number, number])[];

const EARTH_KM = 6371;
const KM_PER_DEGREE = 111.195;
const DEGREES = Math.PI / 180;
export const FLIGHTS_START_MS = Date.UTC(2026, 9, 1);
const ROWS_PER_FLIGHT = 500;
/** What the numbers of the flights have room for. More rows are more positions per flight. */
export const MAX_FLIGHTS = 65_535;
const SLOW = 0.3;
const RAMP_HOURS = 1 / 3;
/** The last part of a flight leaves the direct way and lines up with the runway. */
const ARRIVAL = { far: 95, near: 26 } as const;
const DEPARTURE = { far: 70, near: 9 } as const;
const HOLD_RADIUS_KM = 9;
const HOLD_HOURS = 0.55;
/** The first flights have something to find. */
const HOLDING_FLIGHTS = 3;
const TURNING_FLIGHT = HOLDING_FLIGHTS;
/** Changes from one position to the next that count as level. */
const LEVEL_METERS = 5;
/**
 * Away from airports and poles, only a few positions of a flight are exact, this share of its way apart. The ones between
 * follow a curve and are less than 500 meters and two degrees off, which makes the rows of a large table in a quarter of the time.
 */
const CURVE_SHARE = 0.015;
const chooseCurve = (positions: number) => Math.min(16, Math.floor(CURVE_SHARE * positions));
/** Flights take less time than this between an airport and the direct way. */
const RUNWAY_HOURS = 0.25;
const MAX_CURVE_LATITUDE = 75;
/** Longer chunks reuse more of the exact positions. */
const CURVES_PER_CHUNK = 4;

export const MAX_ALTITUDE_METERS = 12_000;
/** Heights are hard to see on a map of a continent. */
export const RAISED_FACTOR = 10;
/** From the ground to the highest flights. Clear on light and dark maps, and away from the yellow of a selection. */
export const ALTITUDE_COLORS = [[13, 178, 166], [56, 120, 245], [139, 60, 230]] as const;
const RAMP = Uint32Array.from({ length: 256 }, (_, index) => {
  const place = index / 255 * (ALTITUDE_COLORS.length - 1);
  const low = Math.min(ALTITUDE_COLORS.length - 2, Math.floor(place));
  const channels = ALTITUDE_COLORS[low]!.map((value, channel) => Math.round(value + (ALTITUDE_COLORS[low + 1]![channel]! - value) * (place - low)));
  return new Uint32Array(Uint8Array.of(...channels, 255).buffer)[0]!;
});

export interface Flight {
  readonly from: string;
  readonly name: string;
  readonly note?: string;
  readonly to: string;
}

interface Plan {
  readonly climbKm: number;
  readonly cruiseMeters: number;
  readonly from: number;
  readonly hours: number;
  readonly kmh: number;
  readonly phases: readonly [number, number, number];
  /** Kilometers to the side of the direct way. */
  readonly sideKm: number;
  /** Share of the day, less the flight, at which it starts. */
  readonly start: number;
  readonly to: number;
  /** Where the flight turns back, or 0. */
  readonly turnKm: number;
}

const FLIGHT_COLUMN_TYPES = {
  altitude: 'f32',
  /** In half the bytes, for tables with compact columns. */
  altitudeMeters: 'u16',
  /** By the altitude, as `rgba8`. */
  color: 'u32',
  heading: 'f32',
  /** Since `FLIGHTS_START_MS`. */
  hour: 'f32',
  latitude: 'f32',
  longitude: 'f32',
  /** 0 climbs, 1 stays level, 2 descends. */
  phase: 'u8',
  /** The altitude times `RAISED_FACTOR`. */
  raised: 'f32',
  /** Flight of each row. */
  series: 'u16',
  speed: 'f32',
  /** Only the first row of a flight has the place where it goes. */
  toLatitude: 'f32',
  toLongitude: 'f32',
} as const satisfies Record<string, ColumnType>;
type FlightColumn = keyof typeof FLIGHT_COLUMN_TYPES;

export interface FlightRequest {
  readonly columns: readonly FlightColumn[];
  readonly rows: number;
}
export type FlightRows = { readonly [Key in FlightColumn]?: InstanceType<(typeof COLUMN_TYPES)[(typeof FLIGHT_COLUMN_TYPES)[Key]]> };

const toVector = (longitude: number, latitude: number): readonly [number, number, number] => {
  const across = cosine(latitude * DEGREES);
  return [across * cosine(longitude * DEGREES), across * sine(longitude * DEGREES), sine(latitude * DEGREES)];
};
const VECTORS = AIRPORTS.map(([, longitude, latitude]) => toVector(longitude, latitude));
/** Direction of the runway to the east and the north, and the length of a degree to the east. */
const RUNWAYS = AIRPORTS.map(([, , latitude, , heading]) => ({
  across: sine(heading * DEGREES), along: cosine(heading * DEGREES), eastKm: KM_PER_DEGREE * cosine(latitude * DEGREES),
}));
const GROUNDS = Float64Array.from(AIRPORTS, ([, , , , , meters]) => meters);
const TRAFFIC = AIRPORTS.flatMap(([, , , share], airport) => Array.from({ length: share }, () => airport));
const NEW_YORK = AIRPORTS.findIndex(([name]) => name === 'New York');
const ANGLES = VECTORS.map((a) => VECTORS.map((b) => {
  const along = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return arctangent(Math.sqrt(Math.max(0, 1 - along * along)), along);
}));

const SEED = 20_261;
/** Random numbers that each flight has for itself. */
const NUMBERS_PER_FLIGHT = 100;

const countFlights = (rows: number) => Math.min(MAX_FLIGHTS, Math.max(TURNING_FLIGHT + 1, Math.round(rows / ROWS_PER_FLIGHT)));

/** A made-up flight. Its number says all about it. */
function createPlan(index: number): Plan {
  const random = createRandomFrom(SEED, index * NUMBERS_PER_FLIGHT);
  const pick = () => TRAFFIC[Math.floor(random() * TRAFFIC.length)]!;
  let [from, to, distanceKm] = [0, 0, 0];
  // Most flights are short.
  while (distanceKm < 450 || random() * (1 + distanceKm / 4000) > 1) {
    from = pick();
    to = index < HOLDING_FLIGHTS ? 0 : pick();
    if (index === TURNING_FLIGHT) [from, to] = [0, NEW_YORK];
    distanceKm = ANGLES[from]![to]! * EARTH_KM;
    if (index === TURNING_FLIGHT) break;
  }
  const kmh = 780 + random() * 140;
  const turnKm = index === TURNING_FLIGHT ? distanceKm * 0.55 : 0;
  return {
    climbKm: 130 + random() * 60,
    cruiseMeters: 9100 + Math.floor(random() * 10) * 305,
    from,
    hours: (turnKm === 0 ? distanceKm : turnKm * 2) / kmh + RAMP_HOURS * (1 - SLOW) + (index < HOLDING_FLIGHTS ? HOLD_HOURS : 0),
    kmh,
    phases: [random() * 6.28, random() * 6.28, random() * 6.28],
    sideKm: Math.min(170, distanceKm * 0.035) * (random() - 0.5) * 2,
    start: random(),
    to,
    turnKm,
  };
}

/** The flights of so many rows. Each is described when somebody asks for it. */
export const listFlights = (rows: number): readonly Flight[] => createLazyIndexedArray(countFlights(rows), (index) => {
  const { from, to, turnKm } = createPlan(index);
  return {
    from: AIRPORTS[from]![0],
    name: `MC ${101 + index}`,
    ...(index < HOLDING_FLIGHTS ? { note: 'Circled before landing' } : turnKm === 0 ? {} : { note: 'Turned back' }),
    to: AIRPORTS[to]![0],
  };
});

/** From -180 to 180. */
const wrapDegrees = (degrees: number) => (degrees > 180 ? degrees - 360 : degrees < -180 ? degrees + 360 : degrees);

interface Place { altitude: number; speed: number; x: number; y: number }

/** Moves a place by kilometers. */
function shift(place: Place, east: number, north: number) {
  place.x += east / (KM_PER_DEGREE * cosine(place.y * DEGREES));
  place.y += north / KM_PER_DEGREE;
}

/** From the direct way to the runway, `km` before it or after it. `side` is 1 behind the runway and -1 ahead of it. */
function alignWithRunway(place: Place, airport: number, km: number, { far, near }: typeof ARRIVAL | typeof DEPARTURE, sideOf: 1 | -1) {
  const [, longitude, latitude] = AIRPORTS[airport]!;
  const { across, along, eastKm } = RUNWAYS[airport]!;
  // The end of the runway line is the start of a curve to the direct way.
  const [outX, outY] = [across * sideOf, along * sideOf];
  let [east, north] = [outX * km, outY * km];
  if (km > near) {
    const [directX, directY] = [wrapDegrees(place.x - longitude) * eastKm, (place.y - latitude) * KM_PER_DEGREE];
    const length = Math.sqrt(directX * directX + directY * directY) || 1;
    // Flights from the other side pass the airport and turn around.
    const opposite = Math.max(0, -(directX * outX + directY * outY) / length);
    const side = (directX * outY - directY * outX > 0 ? 1 : -1) * opposite * far * 0.75;
    const t = (km - near) / (far - near);
    const rest = 1 - t;
    const [a, b, c, d] = [rest * rest * rest, 3 * rest * rest * t, 3 * rest * t * t, t * t * t];
    const turn = near + (far - near) * 0.5;
    const scale = far / length;
    east = a * outX * near + b * outX * turn + c * (directX * scale * 0.65 + outY * side) + d * directX * scale;
    north = a * outY * near + b * outY * turn + c * (directY * scale * 0.65 - outX * side) + d * directY * scale;
  }
  [place.x, place.y] = [longitude, latitude];
  shift(place, east, north);
}

/** The numbers of a plan that every position needs, side by side in memory. */
const PLAN_NUMBERS = 22;
function writePlan(target: Float64Array, at: number, index: number, { climbKm, cruiseMeters, from, hours, kmh, phases, sideKm, to, turnKm }: Plan) {
  const angle = ANGLES[from]![to]!;
  const distanceKm = angle * EARTH_KM;
  const [start, end] = [VECTORS[from]!, VECTORS[to]!];
  // The direction to the side of the direct way.
  const side = [start[1] * end[2] - start[2] * end[1], start[2] * end[0] - start[0] * end[2], start[0] * end[1] - start[1] * end[0]].map((value) => value / EARTH_KM);
  const slowKm = kmh * RAMP_HOURS * (1 + SLOW) / 2;
  const movingHours = hours - (index < HOLDING_FLIGHTS ? HOLD_HOURS : 0);
  // The time at which an arrival starts that has to wait, where the plane is still fast.
  const holdAt = index < HOLDING_FLIGHTS ? movingHours - RAMP_HOURS * Math.min(1, Math.sqrt(ARRIVAL.far / slowKm)) : 0;
  target.set([
    angle, 1 / sine(angle), distanceKm, movingHours, kmh, sideKm, ...phases, ...start, ...end, ...side, climbKm, cruiseMeters, from, to,
  ], at);
  return { holdAt, turnKm };
}

/** Where a flight is after `time` hours. */
function locate(plans: Float64Array, at: number, hours: number, holdAt: number, turnKm: number, place: Place) {
  const angle = plans[at]!;
  const scale = plans[at + 1]!;
  const distanceKm = plans[at + 2]!;
  const movingHours = plans[at + 3]!;
  const kmh = plans[at + 4]!;
  const from = plans[at + 20]!;
  const phase = plans[at + 6]!;
  const flownKm = turnKm === 0 ? distanceKm : turnKm * 2;
  const landing = turnKm === 0 ? plans[at + 21]! : from;
  let time = hours;
  let circling = -1;
  if (holdAt > 0) {
    if (time > holdAt + HOLD_HOURS) time -= HOLD_HOURS;
    else if (time > holdAt) {
      circling = (time - holdAt) / HOLD_HOURS;
      time = holdAt;
    }
  }
  const isFirstHalf = time * 2 < movingHours;
  const left = Math.max(0, isFirstHalf ? time : movingHours - time);
  place.speed = left < RAMP_HOURS ? kmh * (SLOW + (1 - SLOW) * left / RAMP_HOURS) : kmh;
  const nearKm = kmh * (left < RAMP_HOURS ? SLOW * left + (1 - SLOW) * left * left / (2 * RAMP_HOURS) : left - RAMP_HOURS * (1 - SLOW) / 2);
  const flown = isFirstHalf ? nearKm : flownKm - nearKm;
  const along = (turnKm === 0 || flown <= turnKm ? flown : flownKm - flown) / distanceKm;

  const weightFrom = sine((1 - along) * angle) * scale;
  const weightTo = sine(along * angle) * scale;
  // Winds and traffic move flights to the side of the direct way.
  const swell = sine(Math.PI * Math.min(1, flown / flownKm));
  const side = swell * scale * (plans[at + 5]! * (0.7 + 0.3 * sine(6.28 * along + phase)) + sine(18 * along + plans[at + 7]!) * 9 + sine(47 * along + plans[at + 8]!) * 2.5
    + (turnKm !== 0 && !isFirstHalf ? 60 : 0));
  const vx = plans[at + 9]! * weightFrom + plans[at + 12]! * weightTo + plans[at + 15]! * side;
  const vy = plans[at + 10]! * weightFrom + plans[at + 13]! * weightTo + plans[at + 16]! * side;
  const vz = plans[at + 11]! * weightFrom + plans[at + 14]! * weightTo + plans[at + 17]! * side;
  place.x = arctangent(vy, vx) / DEGREES;
  place.y = arctangent(vz, Math.sqrt(vx * vx + vy * vy)) / DEGREES;

  const toGo = flownKm - flown;
  if (toGo < ARRIVAL.far) alignWithRunway(place, landing, toGo, ARRIVAL, -1);
  else if (flown < DEPARTURE.far) alignWithRunway(place, from, flown, DEPARTURE, 1);
  const low = Math.max(0, 1 - flown / plans[at + 18]!);
  const late = Math.max(0, 1 - toGo / 240);
  const ground = GROUNDS[isFirstHalf ? from : landing]!;
  place.altitude = ground + (plans[at + 19]! - ground) * (1 - Math.max(low * Math.sqrt(low), late * Math.sqrt(late)));
  if (circling >= 0) {
    const turn = circling * 5 * 2 * Math.PI + phase;
    shift(place, HOLD_RADIUS_KM * (cosine(turn) - cosine(phase)), HOLD_RADIUS_KM * 0.6 * (sine(turn) - sine(phase)));
  }
  place.x = wrapDegrees(place.x);
}

/** Positions in order of time, so the paths of all flights grow together. */
export const flightRowMaker: RowMaker<FlightRequest, FlightRows> = {
  countRows: ({ rows }) => rows,
  getColumns: ({ columns }) => Object.fromEntries(columns.map((key) => [key, FLIGHT_COLUMN_TYPES[key]])),
  kind: 'flights',
  start({ rows }) {
    const unordered = Array.from({ length: countFlights(rows) }, (_, index) => createPlan(index));
    const flights = unordered.length;
    const stepHours = unordered.reduce((sum, { hours }) => sum + hours, 0) / Math.max(1, rows);
    /** Positions of each flight. */
    const counts = Uint32Array.from(unordered, ({ hours }) => Math.max(2, Math.floor(hours / stepHours)));
    let rest = rows - counts.reduce((sum, count) => sum + count, 0);
    for (let index = 0; rest > 0; index = (index + 1) % flights, rest -= 1) counts[index]! += 1;
    // A flight to the other side of the earth can take longer than a day.
    const steps = counts.reduce((most, count) => Math.max(most, count), Math.ceil(24 / stepHours));
    // From here on the flights stand in the order in which they start, like their rows.
    const starting = Uint32Array.from(unordered, ({ start }, index) => Math.floor(start * Math.max(1, steps - counts[index]!)));
    /** How many flights start before each step. */
    const startsBefore = new Uint32Array(steps + 2);
    for (const step of starting) startsBefore[step + 1]! += 1;
    for (let step = 0; step <= steps; step += 1) startsBefore[step + 1]! += startsBefore[step]!;
    const places = startsBefore.slice();
    const [numbers, first, end] = [new Uint32Array(flights), new Uint32Array(flights), new Uint32Array(flights)];
    const [plans, hours, holds, turns] = [new Float64Array(flights * PLAN_NUMBERS), new Float64Array(flights), new Float64Array(flights), new Float64Array(flights)];
    /** Positions from one exact one to the next. */
    const curveSteps = new Uint8Array(flights);
    unordered.forEach((plan, index) => {
      const place = places[starting[index]!]++;
      const { holdAt, turnKm } = writePlan(plans, place * PLAN_NUMBERS, index, plan);
      numbers[place] = index;
      first[place] = starting[index]!;
      end[place] = starting[index]! + counts[index]!;
      hours[place] = plan.hours / (counts[index]! - 1);
      holds[place] = holdAt;
      turns[place] = turnKm;
      if (index > TURNING_FLIGHT) curveSteps[place] = chooseCurve(counts[index]!);
    });

    // Chunks hold whole steps, so that they need nothing from the ones before.
    const changes = new Int32Array(steps + 2);
    for (let place = 0; place < flights; place += 1) {
      changes[first[place]!]! += 1;
      changes[end[place]!]! -= 1;
    }
    const chunkLength = chooseCurve(rows / flights) * CURVES_PER_CHUNK;
    /** First row of each step. */
    const stepRows = new Uint32Array(steps + 2);
    const starts = [0];
    const chunkSteps = [0];
    for (let step = 0, flying = 0, row = 0; row < rows; step += 1) {
      flying += changes[step]!;
      row += flying;
      stepRows[step + 1] = row;
      if ((row - starts.at(-1)! < CHUNK_ROWS || step + 1 - chunkSteps.at(-1)! < chunkLength) && row < rows) continue;
      starts.push(row);
      chunkSteps.push(step + 1);
    }

    const position: Place = { altitude: 0, speed: 0, x: 0, y: 0 };
    const move = (place: number, step: number) =>
      locate(plans, place * PLAN_NUMBERS, (step - first[place]!) * hours[place]!, holds[place]!, turns[place]!, position);
    /** Four exact positions, each with its longitude, latitude, altitude and speed, and the curve between the middle ones. */
    const [knots, curve] = [new Float64Array(16), new Float64Array(16)];
    const setKnot = (knot: number, place: number, step: number) => {
      move(place, step);
      knots[knot * 4] = position.x;
      knots[knot * 4 + 1] = position.y;
      knots[knot * 4 + 2] = position.altitude;
      knots[knot * 4 + 3] = position.speed;
    };
    /** False where the way has corners. `isNext` when the last curve ended here. */
    const startCurve = (place: number, step: number, isNext: boolean) => {
      const time = (step - first[place]!) * hours[place]!;
      const length = curveSteps[place]!;
      const duration = length * hours[place]!;
      if (length < 2 || time - duration < RUNWAY_HOURS || time + 2 * duration > plans[place * PLAN_NUMBERS + 3]! - RUNWAY_HOURS) return false;
      if (isNext) knots.copyWithin(0, 4);
      else for (let knot = 0; knot < 3; knot += 1) setKnot(knot, place, step + (knot - 1) * length);
      setKnot(3, place, step + 2 * length);
      if (Math.max(Math.abs(knots[5]!), Math.abs(knots[9]!)) > MAX_CURVE_LATITUDE) return false;
      // The way may cross the date line.
      for (const knot of [0, 8, 12]) knots[knot] = knots[4]! + wrapDegrees(knots[knot]! - knots[4]!);
      for (let at = 0; at < 4; at += 1) {
        const before = knots[at]!;
        const from = knots[at + 4]!;
        const to = knots[at + 8]!;
        const after = knots[at + 12]!;
        const square = (before + to) / 2 - from;
        const cube = (after - before) / 6 + (from - to) / 2;
        curve[at] = from;
        curve[at + 4] = to - from - square - cube;
        curve[at + 8] = square;
        curve[at + 12] = cube;
      }
      return true;
    };
    /** The direction of the curve, from 0 at its start to 1 at its end. */
    const getAngle = (share: number) => arctangent(
      (curve[4]! + (2 * curve[8]! + 3 * curve[12]! * share) * share) * cosine((share === 0 ? knots[5]! : knots[9]!) * DEGREES),
      curve[5]! + (2 * curve[9]! + 3 * curve[13]! * share) * share,
    ) / DEGREES;
    const follow = (at: number, share: number) => ((curve[at + 12]! * share + curve[at + 8]!) * share + curve[at + 4]!) * share + curve[at]!;

    return {
      starts,
      fill(chunk, { altitude, altitudeMeters, color, heading, hour, latitude, longitude, phase, raised, series, speed, toLatitude, toLongitude }) {
        const firstStep = chunkSteps[chunk]!;
        const endStep = chunkSteps[chunk + 1]!;
        toLatitude?.fill(Number.NaN);
        toLongitude?.fill(Number.NaN);
        /** The next row of each step. The flights of a step come in the order in which they started. */
        const next = stepRows.slice(firstStep, endStep);
        const needsLast = heading !== undefined || phase !== undefined;
        for (let place = 0; place < startsBefore[endStep]!; place += 1) {
          const [start, stop] = [Math.max(first[place]!, firstStep), Math.min(end[place]!, endStep)];
          if (start >= stop) continue;
          if (needsLast && start > first[place]!) move(place, start - 1);
          let [lastX, lastY, lastAltitude] = [position.x, position.y, position.altitude];
          let curveStart = -1;
          let [angle, turn] = [0, 0];
          for (let step = start; step < stop; step += 1) {
            if (curveStart < 0 || step === curveStart + curveSteps[place]!) {
              curveStart = startCurve(place, step, curveStart >= 0) ? step : -1;
              if (heading !== undefined && curveStart >= 0) {
                angle = getAngle(0);
                turn = wrapDegrees(getAngle(1) - angle);
              }
            }
            if (curveStart < 0) move(place, step);
            else {
              const share = (step - curveStart) / curveSteps[place]!;
              position.x = wrapDegrees(follow(0, share));
              position.y = follow(1, share);
              position.altitude = follow(2, share);
              position.speed = follow(3, share);
            }
            const index = next[step - firstStep]!++ - starts[chunk]!;
            const isFirst = step === first[place];
            const x = position.x;
            const y = position.y;
            if (longitude !== undefined) longitude[index] = x;
            if (latitude !== undefined) latitude[index] = y;
            if (altitude !== undefined) altitude[index] = position.altitude;
            if (altitudeMeters !== undefined) altitudeMeters[index] = Math.max(0, Math.round(position.altitude));
            if (raised !== undefined) raised[index] = position.altitude * RAISED_FACTOR;
            if (color !== undefined) color[index] = RAMP[Math.min(255, Math.max(0, Math.round(position.altitude / MAX_ALTITUDE_METERS * 255)))]!;
            if (speed !== undefined) speed[index] = position.speed;
            if (hour !== undefined) hour[index] = step * stepHours;
            if (series !== undefined) series[index] = numbers[place]!;
            if (heading !== undefined) {
              const direction = isFirst ? AIRPORTS[plans[place * PLAN_NUMBERS + 20]!]![4]
                : curveStart >= 0 ? wrapDegrees(angle + turn * (step - curveStart) / curveSteps[place]!)
                  : arctangent(wrapDegrees(x - lastX) * cosine(y * DEGREES), y - lastY) / DEGREES;
              heading[index] = direction < 0 ? direction + 360 : direction;
            }
            if (phase !== undefined) {
              const change = isFirst ? LEVEL_METERS * 2 : position.altitude - lastAltitude;
              phase[index] = change > LEVEL_METERS ? 0 : change < -LEVEL_METERS ? 2 : 1;
            }
            if (isFirst) {
              const [, toX, toY] = AIRPORTS[plans[place * PLAN_NUMBERS + 21]!]!;
              if (toLongitude !== undefined) toLongitude[index] = toX;
              if (toLatitude !== undefined) toLatitude[index] = toY;
            }
            lastX = x;
            lastY = y;
            lastAltitude = position.altitude;
          }
        }
      },
    };
  },
};

const PHASE_NAMES = ['Climb', 'Cruise', 'Descent'];

/** The positions of the flights for the explorer. */
export const FLIGHT_SAMPLE: SampleTable<FlightRequest, FlightRows> = {
  charts: {
    axes: ['hour', 'altitude', 'speed', 'heading', 'latitude', 'longitude'],
    color: 'altitude',
    histograms: ['altitude', 'speed', 'hour'],
    x: 'longitude',
    y: 'latitude',
  },
  describe({ altitude, heading, hour, latitude, longitude, phase, speed }) {
    const number = (key: string, label: string, unit: string, min: number, max: number, values: Float32Array, decimals = 0): TableColumn =>
      ({ decimals, domain: { max, min }, key, kind: 'number', label, missing: 0, unit, values });
    return {
      columns: [
        number('longitude', 'Longitude', '°', -180, 180, longitude!, 3),
        number('latitude', 'Latitude', '°', -90, 90, latitude!, 3),
        number('altitude', 'Altitude', 'm', 0, 12_000, altitude!),
        number('speed', 'Speed', 'km/h', 0, 1000, speed!),
        number('heading', 'Heading', '°', 0, 360, heading!),
        number('hour', 'Hour', 'h', 0, 24, hour!, 1),
        { categories: PHASE_NAMES, domain: categoryDomain(PHASE_NAMES.length), key: 'phase', kind: 'category', label: 'Phase', values: phase! },
      ],
      name: 'Flights', rowCount: phase!.length, rowsLabel: 'simulated positions',
    };
  },
  getRequest: (rows) => ({ columns: ['altitude', 'heading', 'hour', 'latitude', 'longitude', 'phase', 'speed'], rows }),
  maker: flightRowMaker,
};
