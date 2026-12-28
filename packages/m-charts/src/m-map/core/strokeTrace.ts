import {
  EARTH_RADIUS_METERS, latToRowUnits, lonToUnits, movePosition, packPoles, unitsToLat, unitsToLon, unpackPoles, WORLD_UNITS, wrapLongitude,
  type MapPositions,
} from './mercator.js';
import { encodePositions } from './positions.js';
import { DEFAULT_MAP_RAY_LENGTH_METERS } from './spec.js';
import type { MapColumns, MapPosition, MapRayLayer, MapSegmentLayer } from './types.js';

/** The shortest way over the ground is a visible curve above this length. */
const CURVE_METERS = 50_000;
export const MAX_PIECES = 256;

/** Where the strokes of a layer end, one position per row. */
export interface StrokeEnds extends MapPositions {
  readonly isCurved?: boolean;
}

/** With `previous` only the rows after them are new. */
export function createStrokeEnds(layer: MapRayLayer | MapSegmentLayer, columns: MapColumns, previous?: StrokeEnds): StrokeEnds {
  const start = previous?.count ?? 0;
  if (layer.type === 'segment') return encodePositions(columns.y[layer.endXKey]!, columns.y[layer.endYKey]!, { previous, start });
  const count = columns.x.length;
  const longitudes = new Float64Array(count - start);
  const latitudes = new Float64Array(count - start);
  let isCurved = previous?.isCurved ?? false;
  for (let row = start; row < count; row += 1) {
    if (isCurvedRay(layer, columns, row)) isCurved = true;
    const end = getStrokeEnd(layer, columns, row);
    // Rows go up to 540 degrees, and a ray from there can end beyond.
    longitudes[row - start] = end === null ? Number.NaN : Math.abs(end.x) > 540 ? wrapLongitude(end.x) : end.x;
    latitudes[row - start] = end?.y ?? Number.NaN;
  }
  return { ...encodePositions(longitudes, latitudes, { isTail: true, previous, start }), isCurved };
}

/** Null for a ray without a length. The numbers can still be missing. */
export function getStrokeEnd(layer: MapRayLayer | MapSegmentLayer, columns: MapColumns, row: number): MapPosition | null {
  const { x, y } = columns;
  if (layer.type === 'segment') return { x: y[layer.endXKey]![row]!, y: y[layer.endYKey]![row]! };
  const meters = getRayLength(layer, columns, row);
  if (!(meters > 0)) return null;
  return movePosition({ x: (layer.xKey === undefined ? x : y[layer.xKey]!)[row]!, y: y[layer.yKey]![row]! }, y[layer.angleKey]![row]!, meters);
}

/** The places closest to a pole on the way of a long ray. They can be far beyond both ends. */
export function getRayPeaks(layer: MapRayLayer, columns: MapColumns, row: number, from: MapPosition): MapPosition[] {
  const meters = getRayLength(layer, columns, row);
  if (!(meters > CURVE_METERS)) return [];
  const bearing = columns.y[layer.angleKey]![row]!;
  const angle = Math.atan2(Math.cos(bearing * Math.PI / 180), Math.tan(from.y * Math.PI / 180));
  // The other pole is half a turn away.
  return [angle, angle + Math.PI, angle + 2 * Math.PI].map((turn) => turn * EARTH_RADIUS_METERS)
    .flatMap((peak) => peak > 0 && peak < meters ? movePosition(from, bearing, peak) : []);
}

/** Whether a ray is drawn as a curve. */
export const isCurvedRay = (layer: MapRayLayer, columns: MapColumns, row: number): boolean => getRayLength(layer, columns, row) > CURVE_METERS;

export function getRayLength({ length = DEFAULT_MAP_RAY_LENGTH_METERS, lengthKey }: MapRayLayer, { y }: MapColumns, row: number): number {
  const own = lengthKey === undefined ? Number.NaN : y[lengthKey]![row]!;
  return Number.isNaN(own) ? length : own;
}

/** The points of one stroke as steps from its start. */
export class StrokeTrace {
  count = 0;
  readonly x = new Float64Array(MAX_PIECES + 1);
  readonly y = new Float64Array(MAX_PIECES + 1);

  /**
   * A straight line on a flat map. The globe needs pieces of at most
   * `pieceUnits`, so that they follow its surface.
   */
  setLine(fromX: number, fromY: number, toX: number, toY: number, pieceUnits: number): void {
    const x = (toX - fromX) | 0;
    // Even pieces also where the steps are longer near a pole.
    const start = unpackPoles(fromY);
    const y = unpackPoles(toY) - start;
    const pieces = getPieces(Math.max(Math.abs(x), Math.abs(y)), pieceUnits);
    this.count = pieces + 1;
    for (let index = 1; index <= pieces; index += 1) {
      this.x[index] = x * index / pieces;
      this.y[index] = packPoles(start + y * index / pieces) - fromY;
    }
  }

  /** A ray that starts in a direction and follows the ground. */
  setRay(layer: MapRayLayer, columns: MapColumns, row: number, positions: MapPositions, ends: StrokeEnds, pieceUnits: number): void {
    const fromX = positions.x[row]!;
    const fromY = positions.y[row]!;
    const meters = ends.isCurved === true ? getRayLength(layer, columns, row) : 0;
    if (meters <= CURVE_METERS) {
      this.setLine(fromX, fromY, ends.x[row]!, ends.y[row]!, pieceUnits);
      return;
    }
    const start = { x: unitsToLon(fromX), y: unitsToLat(unpackPoles(fromY)) };
    const bearing = columns.y[layer.angleKey]![row]!;
    const units = Math.max(Math.abs((ends.x[row]! - fromX) | 0), Math.abs(ends.y[row]! - fromY));
    const pieces = Math.max(getPieces(units, pieceUnits), Math.min(MAX_PIECES, Math.ceil(meters / CURVE_METERS)));
    this.count = pieces + 1;
    for (let index = 1; index <= pieces; index += 1) {
      const position = movePosition(start, bearing, meters * index / pieces);
      this.x[index] = lonToUnits(position.x) - fromX;
      this.y[index] = latToRowUnits(position.y) - fromY;
    }
  }
}

const getPieces = (units: number, pieceUnits: number) => Math.min(MAX_PIECES, Math.max(1, Math.ceil(units / pieceUnits)));

/** On a globe with this radius a straight piece is less than half a pixel away from the surface. */
export const getPieceUnits = (radiusPx: number): number => WORLD_UNITS / (Math.PI * Math.sqrt(Math.max(1, radiusPx)));
