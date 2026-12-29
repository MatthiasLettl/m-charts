import {
  EARTH_RADIUS_METERS, getWorldCopies, isPolar, measureDistance, unitsToLat, unitsToLon, unpackPoles, WORLD_UNITS,
} from './mercator.js';
import type { LayerData } from './scene.js';
import type { Area } from './spatialOrder.js';
import { getRayLength, isCurvedRay, MAX_PIECES } from './strokeTrace.js';
import type { MapColumns, MapRayLayer } from './types.js';

/** Whether the stroke of a row can touch an area. */
export type StrokeTest = ((row: number) => boolean) | null;

const DEGREES = Math.PI / 180;
/** Closer to the poles the straight pieces of a ray are too far away from its exact way. */
const MAX_LATITUDE = 80;
/** Below that latitude they are at most 400 meters away. */
const PIECE_ROOM_METERS = 500;
/** Longer rays have longer pieces. */
const MAX_RAY_METERS = MAX_PIECES * 50_000;
/** The simple test below needs less than a quarter of the way around the world. */
const MAX_REACH_METERS = 5_000_000;

/**
 * Tells quickly whether a segment or a ray can touch an area. Blocks only know
 * where all of their strokes are together, and thousands of them can start at
 * one place. Null when any stroke can, and one that does not can still be true.
 */
export function createReachTest(
  { ends, layer, order: { positions } }: LayerData, columns: MapColumns, area: Area | null,
  { originX, originY }: { readonly originX: number; readonly originY: number },
): StrokeTest {
  if (area === null || ends === undefined) return null;
  const { maxX, maxY, minX, minY } = area;
  const { x, y } = positions;
  const copies = getWorldCopies(minX, maxX, 1);
  const [first, last] = [(copies[0] ?? 0) * WORLD_UNITS, (copies.at(-1) ?? -1) * WORLD_UNITS];
  const [top, bottom] = [originY + minY, originY + maxY];
  // Millions of rows for a view, so this has no arrays.
  const isStraightNear = (row: number): boolean => {
    const startY = y[row]!;
    const endY = ends.y[row]!;
    if ((startY < top && endY < top) || (startY > bottom && endY > bottom)) return false;
    const startX = x[row]!;
    const fromX = (startX - originX) | 0;
    const wayX = (ends.x[row]! - startX) | 0;
    const left = Math.min(fromX, fromX + wayX);
    const right = Math.max(fromX, fromX + wayX);
    for (let shift = first; shift <= last; shift += WORLD_UNITS) {
      if (right + shift < minX || left + shift > maxX) continue;
      // Y is stretched next to a pole, so that the way is not straight there.
      if (isPolar(startY) || isPolar(endY)) return true;
      // Otherwise all corners of the area are on the same side of the way.
      const wayY = endY - startY;
      const a = wayX * (top - startY);
      const b = wayX * (bottom - startY);
      const c = wayY * (minX - shift - fromX);
      const d = wayY * (maxX - shift - fromX);
      if (Math.min(a, b) <= Math.max(c, d) && Math.max(a, b) >= Math.min(c, d)) return true;
    }
    return false;
  };
  if (ends.isCurved !== true) return isStraightNear;
  const isCurveNear = createCurveTest(layer as MapRayLayer, columns, positions, area, originX, originY);
  return (row) => (isCurvedRay(layer as MapRayLayer, columns, row) ? isCurveNear === null || isCurveNear(row) : isStraightNear(row));
}

/** For rays that follow the ground, which are a part of a great circle. Null for an area that is too large or too close to a pole. */
function createCurveTest(
  layer: MapRayLayer, columns: MapColumns, { x, y }: LayerData['order']['positions'], { maxX, maxY, minX, minY }: Area, originX: number, originY: number,
): StrokeTest {
  if (maxX - minX > WORLD_UNITS / 4) return null;
  const toPlace = (unitsX: number, unitsY: number) => ({ x: unitsToLon(unitsX), y: unitsToLat(unpackPoles(unitsY)) });
  const corners = [[minX, minY], [maxX, minY], [minX, maxY], [maxX, maxY]].map(([cornerX, cornerY]) => toPlace(originX + cornerX!, originY + cornerY!));
  if (corners.some((corner) => !(Math.abs(corner.y) <= MAX_LATITUDE))) return null;
  const middle = toPlace(originX + (minX + maxX) / 2, originY + (minY + maxY) / 2);
  const reach = Math.max(...corners.map((corner) => measureDistance(middle, corner))) + PIECE_ROOM_METERS;
  if (reach > MAX_REACH_METERS) return null;
  const room = reach / EARTH_RADIUS_METERS;
  const width = Math.sin(room);
  const [sine, cosine] = [Math.sin(middle.y * DEGREES), Math.cos(middle.y * DEGREES)];
  const angles = columns.y[layer.angleKey]!;
  // Many rays start at the place of the one before.
  let [lastX, lastY] = [-1, -1];
  // The middle of the area as seen from the start: along the way up, to the north and to the east.
  let [up, north, east] = [0, 0, 0];
  return (row) => {
    const meters = getRayLength(layer, columns, row);
    if (meters > MAX_RAY_METERS) return true;
    if (x[row] !== lastX || y[row] !== lastY) {
      [lastX, lastY] = [x[row]!, y[row]!];
      const start = toPlace(lastX, lastY);
      const longitude = (middle.x - start.x) * DEGREES;
      const [startSine, startCosine] = [Math.sin(start.y * DEGREES), Math.cos(start.y * DEGREES)];
      const ahead = cosine * Math.cos(longitude);
      up = startSine * sine + startCosine * ahead;
      north = startCosine * sine - startSine * ahead;
      east = cosine * Math.sin(longitude);
    }
    const bearing = angles[row]! * DEGREES;
    const [bearingSine, bearingCosine] = [Math.sin(bearing), Math.cos(bearing)];
    if (Math.abs(bearingSine * north - bearingCosine * east) > width) return false;
    const angle = Math.atan2(bearingCosine * north + bearingSine * east, up);
    const along = angle < 0 ? angle + 2 * Math.PI : angle;
    return along <= meters / EARTH_RADIUS_METERS + room || along >= 2 * Math.PI - room;
  };
}
