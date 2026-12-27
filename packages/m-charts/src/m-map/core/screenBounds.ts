import { HORIZON_TRANSITION, type MapCamera } from './camera.js';
import { EARTH_RADIUS_METERS, isPolar, unpackPoles, WORLD_UNITS } from './mercator.js';

/** Larger parts of a globe are too round for a few corners. */
const MAX_RADIANS = 0.5;
/** Rounding, in CSS pixels. */
const ROOM_PX = 0.01;

/** `outside` when everything is behind the camera or the horizon, and `unknown` when only a part of it is, or when it is too large to tell. */
export type ScreenBounds = 'outside' | 'unknown' | { readonly maxX: number; readonly maxY: number; readonly minX: number; readonly minY: number };

/**
 * Tells between which CSS pixels all places of a box are, which goes from one
 * step around the center to another one and up to some height. On a flat map
 * the corners tell, since a projection keeps straight lines straight. A globe
 * bends the ground between them by at most an eighth of the square of its
 * angle: that is how far a curve can be from the line through two of its
 * points, and no second derivative of a place on a sphere is above one in
 * these coordinates.
 */
export function createScreenBounds(camera: MapCamera, altitudes: readonly [number, number]): (minX: number, minY: number, maxX: number, maxY: number) => ScreenBounds {
  const { globe, globeness, height, near, originY, plane, radiusPx, width } = camera;
  const heights = altitudes[0] === altitudes[1] ? [altitudes[0]] : altitudes;
  const lift = radiusPx * (1 + Math.max(0, altitudes[1]) / EARTH_RADIUS_METERS);
  /** How far each clip coordinate can be off for every pixel of the bend. */
  const slopes = [0, 1, 3].map((row) => globeness * Math.hypot(globe[row]!, globe[row + 4]!, globe[row + 8]!));
  slopes.push(globeness > HORIZON_TRANSITION ? Math.hypot(plane[0]!, plane[1]!, plane[2]!) : 0);
  const [slopeX, slopeY, slopeW, slopeHorizon] = slopes as [number, number, number, number];
  const clip = new Float64Array(4);
  return (minX, minY, maxX, maxY) => {
    let bend = 0;
    if (globeness > 0) {
      const toRadians = 2 * Math.PI / WORLD_UNITS;
      const angleX = (maxX - minX) * toRadians;
      const angleY = (unpackPoles(originY + maxY) - unpackPoles(originY + minY)) * toRadians;
      // On the way to a flat map only the globe has places beyond the edge of Web Mercator.
      if (!(angleX < MAX_RADIANS && angleY < MAX_RADIANS) || (globeness < 1 && (isPolar(originY + minY) || isPolar(originY + maxY)))) return 'unknown';
      bend = lift * (angleX ** 2 + angleY ** 2) / 8;
    }
    let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
    let [minW, maxW, minHorizon, maxHorizon] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const altitude of heights) {
      for (let corner = 0; corner < 4; corner += 1) {
        camera.toClip((corner & 1) === 0 ? minX : maxX, corner < 2 ? minY : maxY, altitude, clip);
        const [x, y, w, horizon] = [clip[0]!, clip[1]!, clip[2]!, clip[3]!];
        minW = Math.min(minW, w - bend * slopeW);
        maxW = Math.max(maxW, w + bend * slopeW);
        minHorizon = Math.min(minHorizon, horizon - bend * slopeHorizon);
        maxHorizon = Math.max(maxHorizon, horizon + bend * slopeHorizon);
        for (const depth of bend === 0 ? [w] : [w - bend * slopeW, w + bend * slopeW]) {
          left = Math.min(left, (x - bend * slopeX) / depth);
          right = Math.max(right, (x + bend * slopeX) / depth);
          top = Math.min(top, -(y + bend * slopeY) / depth);
          bottom = Math.max(bottom, -(y - bend * slopeY) / depth);
        }
      }
    }
    if (maxW < near || maxHorizon < 0) return 'outside';
    if (minW < near || minHorizon < 0) return 'unknown';
    return {
      maxX: (right + 1) * width / 2 + ROOM_PX, maxY: (bottom + 1) * height / 2 + ROOM_PX,
      minX: (left + 1) * width / 2 - ROOM_PX, minY: (top + 1) * height / 2 - ROOM_PX,
    };
  };
}
