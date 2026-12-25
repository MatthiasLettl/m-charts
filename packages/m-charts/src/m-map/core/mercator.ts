import type { MapPosition } from './types.js';

/**
 * Positions are 32-bit integers per axis: the whole Web Mercator world is 2^32
 * steps wide, about 9 mm at the equator. The difference of two integers is exact
 * and wraps around the antimeridian by itself, on the CPU and in shaders.
 */
export const WORLD_UNITS = 0x1_0000_0000;
/** The latitude where the Web Mercator world ends. */
export const MAX_LATITUDE = 85.0511287798066;
export const EARTH_RADIUS_METERS = 6_371_008.8;
const DEGREES = Math.PI / 180;
export const EARTH_CIRCUMFERENCE_METERS = 2 * Math.PI * EARTH_RADIUS_METERS;

/** Longitude in degrees to steps from 0 to 2^32, without wrapping. */
export const lonToUnits = (longitude: number): number => (longitude / 360 + 0.5) * WORLD_UNITS;

export function latToUnits(latitude: number): number {
  const sine = Math.sin(clampLatitude(latitude) * DEGREES);
  return (0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI)) * WORLD_UNITS;
}

/**
 * Web Mercator ends at 85 degrees, but a globe also shows the poles. So the
 * outermost steps of Y in both directions, about 200 meters on the ground, are
 * `1 + POLAR_STRETCH` times as long and reach almost to the pole. Each of them
 * is about 20 meters at the edge, which only matters for these last 200 meters.
 */
export const POLAR_STEPS = 0x4_0000;
const SOUTH_STEPS = WORLD_UNITS - POLAR_STEPS;
/** Mercator Y in radians where the steps end, 10 meters from the pole. */
const POLAR_RADIANS = 14;
export const POLAR_STRETCH = (POLAR_RADIANS - Math.PI) / (2 * Math.PI) * WORLD_UNITS / POLAR_STEPS;

/** Y of a row from a Mercator Y that can be beyond the edge of the world. */
export const packPoles = (y: number): number =>
  y < POLAR_STEPS ? Math.max(0, POLAR_STEPS - (POLAR_STEPS - y) / (1 + POLAR_STRETCH))
    : y > SOUTH_STEPS ? Math.min(WORLD_UNITS - 1, SOUTH_STEPS + (y - SOUTH_STEPS) / (1 + POLAR_STRETCH)) : y;

/** The Mercator Y of a row. */
export const unpackPoles = (y: number): number =>
  y < POLAR_STEPS ? y - (POLAR_STEPS - y) * POLAR_STRETCH : y > SOUTH_STEPS ? y + (y - SOUTH_STEPS) * POLAR_STRETCH : y;

export const isPolar = (y: number): boolean => y < POLAR_STEPS || y > SOUTH_STEPS;

/** Y of a row with this latitude, see `POLAR_STEPS`. */
export function latToRowUnits(latitude: number): number {
  const sine = Math.min(1 - 1e-13, Math.max(1e-13 - 1, Math.sin(latitude * DEGREES)));
  return packPoles((0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI)) * WORLD_UNITS);
}

/** Cubic curves through the exact values up to this latitude. Beyond it they would need more parts. */
const CURVE_LATITUDE = 80;
const CURVE_PARTS = 4096;
const CURVE_SCALE = CURVE_PARTS / (2 * CURVE_LATITUDE);
/** The curves are at most 0.0025 steps off. */
const CURVE_ERROR = 0.004;
let curves: Float64Array | null = null;

function createCurves(): Float64Array {
  const values = new Float64Array(CURVE_PARTS * 4);
  const slope = (latitude: number) => -WORLD_UNITS / (2 * Math.PI) / Math.cos(latitude * DEGREES) * DEGREES / CURVE_SCALE;
  for (let part = 0; part < CURVE_PARTS; part += 1) {
    const [from, to] = [part / CURVE_SCALE - CURVE_LATITUDE, (part + 1) / CURVE_SCALE - CURVE_LATITUDE];
    const [start, end] = [latToUnits(from), latToUnits(to)];
    const [startSlope, endSlope] = [slope(from), slope(to)];
    values.set([
      start, startSlope, 3 * (end - start) - 2 * startSlope - endSlope, 2 * (start - end) + startSlope + endSlope,
    ], part * 4);
  }
  return values;
}

export const unitsToLon = (units: number): number => (units / WORLD_UNITS - 0.5) * 360;

export const unitsToLat = (units: number): number =>
  Math.atan(Math.sinh((0.5 - units / WORLD_UNITS) * 2 * Math.PI)) / DEGREES;

export const clampLatitude = (latitude: number): number => Math.min(MAX_LATITUDE, Math.max(-MAX_LATITUDE, latitude));

/** To the range from -180 to 180. */
export const wrapLongitude = (longitude: number): number =>
  longitude >= -180 && longitude <= 180 ? longitude : longitude - Math.floor((longitude + 180) / 360) * 360;

/** Whether a mark can be there. Also false for NaN. */
export const isPosition = (longitude: number, latitude: number): boolean => Math.abs(longitude) <= 540 && Math.abs(latitude) <= 90;

/** Copies of the world in which positions around a center reach into a range of steps. `reach` is how far they go to both sides, in worlds. */
export function getWorldCopies(min: number, max: number, reach = 0.5): readonly number[] {
  const first = Math.max(-3, Math.ceil(min / WORLD_UNITS - reach));
  const last = Math.min(3, Math.floor(max / WORLD_UNITS + reach));
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => first + index);
}

/** Meters above the ground. A missing height is the ground. */
export function toAltitude(values: ArrayLike<number> | undefined, row: number): number {
  const altitude = values?.[row] ?? 0;
  return Number.isFinite(altitude) ? altitude : 0;
}

export interface MapPositions {
  readonly count: number;
  /** One bit per row with a position. Null when every row has one. */
  readonly valid: Uint32Array | null;
  readonly x: Uint32Array;
  readonly y: Uint32Array;
}

/** Longitudes and latitudes in degrees as integers, one per row. */
export function encodePositions(
  longitudes: ArrayLike<number>, latitudes: ArrayLike<number>,
  { capacity = 0, end, isTail = false, previous, start = 0 }: {
    /** Rows that will follow. By default none. */
    readonly capacity?: number;
    readonly end?: number;
    /** The arrays begin with the row `start`. */
    readonly isTail?: boolean;
    /** Positions of the rows before `start`, in arrays with room for more. */
    readonly previous?: MapPositions;
    readonly start?: number;
  } = {},
): MapPositions {
  const offset = isTail ? start : 0;
  const count = end ?? longitudes.length + offset;
  let x = previous?.x;
  let y = previous?.y;
  if (x === undefined || y === undefined || x.length < count) {
    const length = Math.max(count, capacity, previous === undefined ? 0 : previous.x.length * 2);
    x = new Uint32Array(length);
    y = new Uint32Array(length);
    if (previous !== undefined) {
      x.set(previous.x.subarray(0, start));
      y.set(previous.y.subarray(0, start));
    }
  }
  let valid = previous?.valid ?? null;
  if (valid !== null && valid.length * 32 < count) valid = resizeMask(valid, x.length);
  const parts = curves ??= createCurves();
  for (let row = start; row < count; row += 1) {
    const longitude = longitudes[row - offset]!;
    const latitude = latitudes[row - offset]!;
    if (isPosition(longitude, latitude)) {
      x[row] = Math.floor(lonToUnits(longitude)) >>> 0;
      let units = -1;
      if (latitude > -CURVE_LATITUDE && latitude < CURVE_LATITUDE) {
        const place = (latitude + CURVE_LATITUDE) * CURVE_SCALE;
        const part = place | 0;
        const share = place - part;
        const at = part * 4;
        const value = ((parts[at + 3]! * share + parts[at + 2]!) * share + parts[at + 1]!) * share + parts[at]!;
        const whole = value >>> 0;
        // Close to a whole number the exact value can be on the other side.
        if (value - whole > CURVE_ERROR && value - whole < 1 - CURVE_ERROR) units = whole;
      }
      y[row] = units < 0 ? latToRowUnits(latitude) : units;
      if (valid !== null) valid[row >>> 5]! |= 1 << (row & 31);
    } else {
      if (valid === null) {
        valid = new Uint32Array(Math.ceil(x.length / 32));
        valid.fill(0xffff_ffff, 0, row >>> 5);
        if ((row & 31) > 0) valid[row >>> 5] = 0xffff_ffff >>> (32 - (row & 31));
      }
      valid[row >>> 5]! &= ~(1 << (row & 31));
    }
  }
  return { count, valid, x, y };
}

function resizeMask(mask: Uint32Array, count: number): Uint32Array {
  const next = new Uint32Array(Math.ceil(count / 32));
  next.set(mask);
  return next;
}

/** Along the ground in meters. */
export function measureDistance(from: MapPosition, to: MapPosition): number {
  const latitudes = Math.sin((to.y - from.y) * DEGREES / 2);
  const longitudes = Math.sin((to.x - from.x) * DEGREES / 2);
  const square = latitudes * latitudes +
    Math.cos(from.y * DEGREES) * Math.cos(to.y * DEGREES) * longitudes * longitudes;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(square)));
}

/** Direction at `from` towards `to` in degrees clockwise from north, from 0 to 360. */
export function measureBearing(from: MapPosition, to: MapPosition): number {
  const longitude = (to.x - from.x) * DEGREES;
  const start = from.y * DEGREES;
  const end = to.y * DEGREES;
  const angle = Math.atan2(
    Math.sin(longitude) * Math.cos(end),
    Math.cos(start) * Math.sin(end) - Math.sin(start) * Math.cos(end) * Math.cos(longitude),
  ) / DEGREES;
  return (angle + 360) % 360;
}

/** The position in a direction and distance, along the ground. */
export function movePosition(from: MapPosition, bearingDegrees: number, meters: number): MapPosition {
  const angle = meters / EARTH_RADIUS_METERS;
  const bearing = bearingDegrees * DEGREES;
  const start = from.y * DEGREES;
  const sine = Math.sin(start) * Math.cos(angle) + Math.cos(start) * Math.sin(angle) * Math.cos(bearing);
  return {
    x: from.x + Math.atan2(
      Math.sin(bearing) * Math.sin(angle) * Math.cos(start), Math.cos(angle) - Math.sin(start) * sine,
    ) / DEGREES,
    y: Math.asin(Math.min(1, Math.max(-1, sine))) / DEGREES,
  };
}
