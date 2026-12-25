import { categoryDomain, type ChartColumns, type ExplorerTable, type TableColumn } from './explorerTable.ts';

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
const START_MS = Date.UTC(2026, 9, 1);
const ROWS_PER_FLIGHT = 500;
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

export interface Flight {
  readonly from: string;
  readonly name: string;
  readonly note?: string;
  readonly to: string;
}

interface Plan {
  readonly climbKm: number;
  readonly cruiseMeters: number;
  readonly distanceKm: number;
  readonly from: number;
  readonly hold: boolean;
  readonly hours: number;
  readonly kmh: number;
  readonly phases: readonly [number, number, number];
  /** Kilometers to the side of the direct way. */
  readonly sideKm: number;
  readonly to: number;
  /** Where the flight turns back. */
  readonly turnKm?: number;
}

export interface FlightRows {
  /** Flight of each row. */
  readonly series: Uint16Array;
  readonly x: Float64Array;
  readonly y: Readonly<Record<'altitude' | 'heading' | 'latitude' | 'speed' | 'time' | 'toLatitude' | 'toLongitude', Float32Array | Float64Array>>;
}

function createRandom(): () => number {
  let seed = 20_261;
  return () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4_294_967_296;
  };
}

const toVector = (longitude: number, latitude: number): readonly [number, number, number] => {
  const across = Math.cos(latitude * DEGREES);
  return [across * Math.cos(longitude * DEGREES), across * Math.sin(longitude * DEGREES), Math.sin(latitude * DEGREES)];
};
const VECTORS = AIRPORTS.map(([, longitude, latitude]) => toVector(longitude, latitude));

function measureKm(from: number, to: number): number {
  const [a, b] = [VECTORS[from]!, VECTORS[to]!];
  return Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) * EARTH_KM;
}

/** Made-up flights of one day. The same number of rows always gives the same flights. */
function createPlans(rows: number, random: () => number): readonly Plan[] {
  const traffic = AIRPORTS.flatMap(([, , , share], airport) => Array.from({ length: share }, () => airport));
  const pick = () => traffic[Math.floor(random() * traffic.length)]!;
  const newYork = AIRPORTS.findIndex(([name]) => name === 'New York');
  return Array.from({ length: Math.max(TURNING_FLIGHT + 1, Math.round(rows / ROWS_PER_FLIGHT)) }, (_, index): Plan => {
    let [from, to, distanceKm] = [0, 0, 0];
    // Most flights are short.
    while (distanceKm < 450 || random() > Math.exp(-distanceKm / 5500)) {
      from = pick();
      to = index < HOLDING_FLIGHTS ? 0 : pick();
      if (index === TURNING_FLIGHT) [from, to] = [0, newYork];
      distanceKm = measureKm(from, to);
      if (index === TURNING_FLIGHT) break;
    }
    const kmh = 780 + random() * 140;
    const turnKm = index === TURNING_FLIGHT ? distanceKm * 0.55 : undefined;
    const hold = index < HOLDING_FLIGHTS;
    const flownKm = turnKm === undefined ? distanceKm : turnKm * 2;
    return {
      climbKm: 130 + random() * 60,
      cruiseMeters: 9100 + Math.floor(random() * 10) * 305,
      distanceKm, from, hold,
      hours: flownKm / kmh + RAMP_HOURS * (1 - SLOW) + (hold ? HOLD_HOURS : 0),
      kmh,
      phases: [random() * 6.28, random() * 6.28, random() * 6.28],
      sideKm: Math.min(170, distanceKm * 0.035) * (random() - 0.5) * 2,
      to,
      ...(turnKm === undefined ? {} : { turnKm }),
    };
  });
}

export const listFlights = (rows: number): readonly Flight[] => createPlans(rows, createRandom()).map(({ from, hold, to, turnKm }, index) => ({
  from: AIRPORTS[from]![0],
  name: `MC ${101 + index}`,
  ...(hold ? { note: 'Circled before landing' } : turnKm === undefined ? {} : { note: 'Turned back' }),
  to: AIRPORTS[to]![0],
}));

/** Rows in order of time, so the paths of all flights grow together. */
export function createFlightGenerator(rows: number): (count: number) => FlightRows | null {
  const random = createRandom();
  const plans = createPlans(rows, random);
  const stepHours = plans.reduce((sum, { hours }) => sum + hours, 0) / rows;
  const counts = plans.map(({ hours }) => Math.max(2, Math.floor(hours / stepHours)));
  let rest = rows - counts.reduce((sum, count) => sum + count, 0);
  for (let index = 0; rest > 0; index = (index + 1) % counts.length, rest -= 1) counts[index]! += 1;
  const starts = counts.map((count) => Math.floor(random() * Math.max(1, 24 / stepHours - count)));
  const waiting = [...plans.keys()].sort((left, right) => starts[left]! - starts[right]!);
  const flying: number[] = [];
  const last = new Float64Array(plans.length * 2);
  /** Where the current flight is: longitude and latitude. */
  let [x, y, altitude, speed] = [0, 0, 0, 0];

  /** Moves the current position by kilometers. */
  const shift = (east: number, north: number) => {
    x += east / (KM_PER_DEGREE * Math.cos(y * DEGREES));
    y += north / KM_PER_DEGREE;
  };
  /** From the direct way to the runway, `km` before it or after it. */
  const alignWithRunway = (airport: number, km: number, { far, near }: typeof ARRIVAL | typeof DEPARTURE, heading: number) => {
    const [, longitude, latitude] = AIRPORTS[airport]!;
    const eastKm = KM_PER_DEGREE * Math.cos(latitude * DEGREES);
    // The end of the runway line is the start of a curve to the direct way.
    const [outX, outY] = [Math.sin(heading * DEGREES), Math.cos(heading * DEGREES)];
    let [east, north] = [outX * km, outY * km];
    if (km > near) {
      const [directX, directY] = [((x - longitude + 540) % 360 - 180) * eastKm, (y - latitude) * KM_PER_DEGREE];
      const length = Math.hypot(directX, directY) || 1;
      // Flights from the other side pass the airport and turn around.
      const opposite = Math.max(0, -(directX * outX + directY * outY) / length);
      const side = (directX * outY - directY * outX > 0 ? 1 : -1) * opposite * far * 0.75;
      const t = (km - near) / (far - near);
      const [a, b, c, d] = [(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t * t, t ** 3];
      const turn = near + (far - near) * 0.5;
      const scale = far / length;
      east = a * outX * near + b * outX * turn + c * (directX * scale * 0.65 + outY * side) + d * directX * scale;
      north = a * outY * near + b * outY * turn + c * (directY * scale * 0.65 - outX * side) + d * directY * scale;
    }
    [x, y] = [longitude, latitude];
    shift(east, north);
  };

  const locate = (index: number, progress: number) => {
    const { climbKm, cruiseMeters, distanceKm, from, hold, hours, kmh, phases, sideKm, to, turnKm } = plans[index]!;
    const flownKm = turnKm === undefined ? distanceKm : turnKm * 2;
    const movingHours = hours - (hold ? HOLD_HOURS : 0);
    const landing = turnKm === undefined ? to : from;
    let time = progress * hours;
    let circling = -1;
    if (hold) {
      // The time at which the arrival starts, where the plane is still fast.
      const slowKm = kmh * RAMP_HOURS * (1 + SLOW) / 2;
      const arrivalAt = movingHours - RAMP_HOURS * Math.min(1, Math.sqrt(ARRIVAL.far / slowKm));
      if (time > arrivalAt + HOLD_HOURS) time -= HOLD_HOURS;
      else if (time > arrivalAt) {
        circling = (time - arrivalAt) / HOLD_HOURS;
        time = arrivalAt;
      }
    }
    const left = Math.max(0, Math.min(time, movingHours - time));
    const ramp = Math.min(1, left / RAMP_HOURS);
    speed = kmh * (SLOW + (1 - SLOW) * ramp);
    const nearKm = kmh * (left < RAMP_HOURS ? SLOW * left + (1 - SLOW) * left * left / (2 * RAMP_HOURS) : left - RAMP_HOURS * (1 - SLOW) / 2);
    const isFirstHalf = time * 2 < movingHours;
    const flown = isFirstHalf ? nearKm : flownKm - nearKm;
    const along = turnKm === undefined ? flown / distanceKm : (flown <= turnKm ? flown : flownKm - flown) / distanceKm;

    const angle = distanceKm / EARTH_KM;
    const [weightFrom, weightTo] = [Math.sin((1 - along) * angle) / Math.sin(angle), Math.sin(along * angle) / Math.sin(angle)];
    const [start, end] = [VECTORS[from]!, VECTORS[to]!];
    // Winds and traffic move flights to the side of the direct way.
    const swell = Math.sin(Math.PI * Math.min(1, flown / flownKm));
    const sideKmHere = swell * (sideKm * (0.7 + 0.3 * Math.sin(6.28 * along + phases[0])) + Math.sin(18 * along + phases[1]) * 9 + Math.sin(47 * along + phases[2]) * 2.5)
      + (turnKm !== undefined && !isFirstHalf ? swell * 60 : 0);
    const side = sideKmHere / EARTH_KM / Math.sin(angle);
    const vx = start[0] * weightFrom + end[0] * weightTo + (start[1] * end[2] - start[2] * end[1]) * side;
    const vy = start[1] * weightFrom + end[1] * weightTo + (start[2] * end[0] - start[0] * end[2]) * side;
    const vz = start[2] * weightFrom + end[2] * weightTo + (start[0] * end[1] - start[1] * end[0]) * side;
    x = Math.atan2(vy, vx) / DEGREES;
    y = Math.atan2(vz, Math.hypot(vx, vy)) / DEGREES;

    const toGo = flownKm - flown;
    if (toGo < ARRIVAL.far) alignWithRunway(landing, toGo, ARRIVAL, AIRPORTS[landing]![4] + 180);
    else if (flown < DEPARTURE.far) alignWithRunway(from, flown, DEPARTURE, AIRPORTS[from]![4]);
    const climb = 1 - Math.max(0, 1 - flown / climbKm) ** 1.4;
    const descent = 1 - Math.max(0, 1 - toGo / 240) ** 1.3;
    const ground = AIRPORTS[flown * 2 < flownKm ? from : landing]![5];
    altitude = ground + (cruiseMeters - ground) * Math.min(climb, descent);
    if (circling >= 0) {
      const turn = circling * 5 * 2 * Math.PI + phases[0];
      shift(HOLD_RADIUS_KM * (Math.cos(turn) - Math.cos(phases[0])), HOLD_RADIUS_KM * 0.6 * (Math.sin(turn) - Math.sin(phases[0])));
    }
    x = (x + 540) % 360 - 180;
  };

  let row = 0;
  let step = -1;
  let position = 0;
  let next = 0;
  return (count) => {
    const length = Math.min(count, rows - row);
    if (length <= 0) return null;
    const series = new Uint16Array(length);
    const longitudes = new Float64Array(length);
    const columns = {
      altitude: new Float32Array(length), heading: new Float32Array(length), latitude: new Float64Array(length),
      speed: new Float32Array(length), time: new Float64Array(length), toLatitude: new Float32Array(length).fill(Number.NaN), toLongitude: new Float32Array(length).fill(Number.NaN),
    };
    for (let index = 0; index < length; index += 1, row += 1) {
      while (position === flying.length) {
        // The next moment of the day, with the flights that start in it.
        step += 1;
        position = 0;
        for (let slot = flying.length - 1; slot >= 0; slot -= 1) {
          if (step >= starts[flying[slot]!]! + counts[flying[slot]!]!) flying.splice(slot, 1);
        }
        while (next < waiting.length && starts[waiting[next]!]! <= step) flying.push(waiting[next++]!);
        if (flying.length === 0) step = starts[waiting[next]!]! - 1;
      }
      const flight = flying[position++]!;
      const reports = step - starts[flight]!;
      locate(flight, reports / (counts[flight]! - 1));
      const [lastX, lastY] = [last[flight * 2]!, last[flight * 2 + 1]!];
      series[index] = flight;
      longitudes[index] = x;
      columns.latitude[index] = y;
      columns.altitude[index] = altitude;
      columns.speed[index] = speed;
      columns.time[index] = START_MS + step * stepHours * 3_600_000;
      columns.heading[index] = reports === 0 ? AIRPORTS[plans[flight]!.from]![4]
        : (Math.atan2(((x - lastX + 540) % 360 - 180) * Math.cos(y * DEGREES), y - lastY) / DEGREES + 360) % 360;
      if (reports === 0) {
        const [, toLongitude, toLatitude] = AIRPORTS[plans[flight]!.to]!;
        columns.toLongitude[index] = toLongitude;
        columns.toLatitude[index] = toLatitude;
      }
      last[flight * 2] = x;
      last[flight * 2 + 1] = y;
    }
    return { series, x: longitudes, y: columns };
  };
}

export const FLIGHT_CHARTS: ChartColumns = {
  axes: ['hour', 'altitude', 'speed', 'heading', 'latitude', 'longitude'],
  color: 'altitude',
  histograms: ['altitude', 'speed', 'hour'],
  x: 'longitude',
  y: 'latitude',
};

/** The positions of the flights for the explorer. */
export function createFlightTable(count: number): ExplorerTable {
  const rows = count === 0 ? null : createFlightGenerator(count)(count);
  const none = new Float32Array();
  const { altitude = none, heading = none, latitude = none, speed = none, time = none } = rows?.y ?? {};
  const series = rows?.series ?? [];
  const phases = new Uint8Array(count);
  const last = new Map<number, number>();
  for (let row = 0; row < count; row += 1) {
    const change = altitude[row]! - (last.get(series[row]!) ?? altitude[row]! - LEVEL_METERS * 2);
    phases[row] = change > LEVEL_METERS ? 0 : change < -LEVEL_METERS ? 2 : 1;
    last.set(series[row]!, altitude[row]!);
  }
  const phaseNames = ['Climb', 'Cruise', 'Descent'];
  const number = (key: string, label: string, unit: string, min: number, max: number, values: Float32Array | Float64Array, decimals = 0): TableColumn =>
    ({ decimals, domain: { max, min }, key, kind: 'number', label, unit, values });
  return {
    columns: [
      number('longitude', 'Longitude', '°', -180, 180, rows?.x ?? none, 3),
      number('latitude', 'Latitude', '°', -90, 90, latitude, 3),
      number('altitude', 'Altitude', 'm', 0, 12_000, altitude),
      number('speed', 'Speed', 'km/h', 0, 1000, speed),
      number('heading', 'Heading', '°', 0, 360, heading),
      number('hour', 'Hour', 'h', 0, 24, Float32Array.from(time, (value) => (value - START_MS) / 3_600_000), 1),
      { categories: phaseNames, domain: categoryDomain(phaseNames.length), key: 'phase', kind: 'category', label: 'Phase', values: phases },
    ],
    name: 'Flights', rowCount: count, rowsLabel: 'simulated positions',
  };
}
