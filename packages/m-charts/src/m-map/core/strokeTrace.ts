import {
  EARTH_RADIUS_METERS, latToRowUnits, lonToUnits, movePosition, packPoles, unitsToLat, unitsToLon, unpackPoles, WORLD_UNITS, wrapLongitude,
  type MapPositions,
} from './mercator.js';
import { getColumnRange } from './columnRange.js';
import { findEndsWithKernels } from './mapKernels.js';
import { encodePositions, readRows } from './positions.js';
import { MIN_KERNEL_ROWS } from '../../plot-engine/core/rowKernels.js';
import { hasPosition, type BlockEnds } from './spatialOrder.js';
import { DEFAULT_MAP_RAY_LENGTH_METERS } from './spec.js';
import type { MapColumns, MapPosition, MapRayLayer, MapSegmentLayer } from './types.js';

/** The shortest way over the ground is a visible curve above this length. */
const CURVE_METERS = 50_000;
export const MAX_PIECES = 256;

/** Where the strokes of a layer end, one position per row. */
export type StrokeEnds = BlockEnds;

/** With `previous` only the rows after them are new. */
export function createStrokeEnds(layer: MapRayLayer | MapSegmentLayer, columns: MapColumns, previous?: StrokeEnds): StrokeEnds {
  const start = previous?.count ?? 0;
  if (layer.type === 'segment') return encodePositions(columns.y[layer.endXKey]!, columns.y[layer.endYKey]!, { previous, start });
  const count = columns.x.length;
  let ends = previous ?? encodePositions([], [], { capacity: count });
  for (let from = start; from < count;) {
    const to = Math.min(count, (Math.floor(from / RAY_ROWS) + 1) * RAY_ROWS);
    const { x, y } = findRayEnds(layer, columns, from, to);
    ends = encodePositions(x, y, { capacity: count, isTail: true, previous: ends, start: from });
    from = to;
  }
  const isCurved = previous?.isCurved === true || hasCurvedRays(layer, columns, start);
  return { ...ends, isCurved, ...(!isCurved && layer.lengthKey === undefined && { reach: layer.length ?? DEFAULT_MAP_RAY_LENGTH_METERS }) };
}

/** Rows whose ends are worked out at once, so that they stay in the caches of the processor. */
export const RAY_ROWS = 2 ** 16;

/** Where the rays of some rows end, in degrees, and NaN for the ones without an end. Only the rows of `own` have a length of their own, if given. */
export function findRayEnds(
  layer: MapRayLayer, columns: MapColumns, from: number, to: number, own: Uint32Array | null = null,
): { readonly x: Float64Array; readonly y: Float64Array } {
  const { angleKey, length = DEFAULT_MAP_RAY_LENGTH_METERS, lengthKey, xKey, yKey } = layer;
  const read = (values: ArrayLike<number>) => readRows(values, from, to);
  const [x, y, angle] = [xKey === undefined ? columns.x : columns.y[xKey]!, columns.y[yKey]!, columns.y[angleKey]!].map(read) as [Float64Array, Float64Array, Float64Array];
  const known = lengthKey === undefined ? undefined : read(columns.y[lengthKey]!);
  const lengths = own === null ? known : known && Float64Array.from(known, (value, index) => (hasPosition(own, from + index) ? value : Number.NaN));
  const out = { x: new Float64Array(to - from), y: new Float64Array(to - from) };
  const findEnd = (row: number) => {
    const meters = lengths === undefined || Number.isNaN(lengths[row]!) ? length : lengths[row]!;
    const end = meters > 0 ? movePosition({ x: x[row]!, y: y[row]! }, angle[row]!, meters) : { x: Number.NaN, y: Number.NaN };
    // Rows go up to 540 degrees, and a ray from there can end beyond.
    out.x[row] = Math.abs(end.x) > 540 ? wrapLongitude(end.x) : end.x;
    out.y[row] = end.y;
  };
  if (to - from >= MIN_KERNEL_ROWS && findEndsWithKernels({ angle, length, lengths, x, y }, out, findEnd)) return out;
  for (let row = 0; row < to - from; row += 1) findEnd(row);
  return out;
}

/** Whether rays from the row `start` on can be curves. */
export const hasCurvedRays = ({ length = DEFAULT_MAP_RAY_LENGTH_METERS, lengthKey }: MapRayLayer, columns: MapColumns, start = 0): boolean =>
  length > CURVE_METERS || (lengthKey !== undefined && getColumnRange(columns, columns.y[lengthKey]!, start).max > CURVE_METERS);

/** The places closest to a pole on the way of a long ray. They can be far beyond both ends. */
export function getRayPeaks(layer: MapRayLayer, columns: MapColumns, row: number, from: MapPosition): MapPosition[] {
  const meters = getRayLength(layer, columns, row);
  if (!(meters > CURVE_METERS && meters < Infinity)) return [];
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
