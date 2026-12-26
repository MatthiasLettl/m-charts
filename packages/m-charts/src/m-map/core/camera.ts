import {
  clampLatitude, EARTH_CIRCUMFERENCE_METERS, EARTH_RADIUS_METERS, latToRowUnits, latToUnits, lonToUnits, packPoles, unitsToLat, unitsToLon,
  unpackPoles, WORLD_UNITS,
} from './mercator.js';
import type { MapPosition, MapProjection, MapViewport, ResolvedMapViewport } from './types.js';

/** Width of the world at zoom 0 in CSS pixels, the convention of MapLibre and Mapbox. */
export const TILE_SIZE_CSS_PX = 512;
/** Vertical field of view of MapLibre and Mapbox. */
export const FIELD_OF_VIEW = 0.6435011087932844;
export const MAX_PITCH = 85;
/** The globe turns into a flat map between these zoom levels. */
const GLOBE_MAX_ZOOM = 12;
/** Up to this zoom it is a sphere. */
export const GLOBE_ZOOM = GLOBE_MAX_ZOOM - 1;
const DEGREES = Math.PI / 180;
/** A globe that is this close to flat has no back. */
const HORIZON_TRANSITION = 0.999;

/** Column-major, like in WebGL. */
export type MapMatrix = ArrayLike<number>;

export interface MapGlobeMatrices {
  /** Hides the back: positions with `x * a + y * b + z * c + d` below 0. */
  readonly clippingPlane: ArrayLike<number>;
  /**
   * From the unit sphere to clip space. The sphere has the north pole at
   * (0, 1, 0) and the crossing of equator and prime meridian at (0, 0, 1).
   */
  readonly matrix: MapMatrix;
  /** 1 shows the globe and 0 the flat map. Positions in between are mixed in clip space. */
  readonly transition: number;
}

/** How a basemap draws its current frame. */
export interface MapCameraState {
  readonly globe?: MapGlobeMatrices;
  /**
   * From Web Mercator to clip space: x from 0 at 180 degrees west to 1, y from 0
   * in the north to 1, and heights as fractions of the width of the world.
   * Calculated from the viewport when missing.
   */
  readonly mercatorMatrix?: MapMatrix;
  /** What the basemap is set to. Without matrices it is also drawn like this. */
  readonly projection?: MapProjection;
  readonly viewport: MapViewport;
}

export function resolveMapViewport({ bearing = 0, center, pitch = 0, zoom }: MapViewport): ResolvedMapViewport {
  if (![bearing, center?.x, center?.y, pitch, zoom].every(Number.isFinite)) {
    throw new TypeError('A map viewport needs a finite center and zoom.');
  }
  return {
    bearing: normalizeBearing(bearing),
    center: { x: normalizeLongitude(center.x), y: clampLatitude(center.y) },
    pitch: Math.min(MAX_PITCH, Math.max(0, pitch)),
    zoom,
  };
}

const normalizeLongitude = (longitude: number) =>
  longitude >= -180 && longitude < 180 ? longitude : longitude - Math.floor((longitude + 180) / 360) * 360;

/** From -180 to 180. */
export function normalizeBearing(bearing: number): number {
  const angle = bearing - Math.floor((bearing + 180) / 360) * 360;
  return angle === 0 ? 0 : angle;
}

/**
 * Projects positions to the screen. Its matrices work in CSS pixels around the
 * center of the view: x to the east, y to the south, z up. Subtracting the
 * center as integers first keeps every position exact at any zoom.
 */
export class MapCamera {
  /** Center as whole steps, see `mercator.ts`. */
  readonly originX: number;
  readonly originY: number;
  readonly worldSize: number;
  /** CSS pixels per step at the center. */
  readonly pxPerUnit: number;
  readonly pxPerMeter: number;
  /** Mercator Y of the center in radians. */
  readonly originM: number;
  readonly radiusPx: number;
  /** 0 is a flat map, 1 a globe. */
  readonly globeness: number;
  readonly mercator: Float64Array;
  readonly globe: Float64Array;
  readonly plane: Float64Array;
  /** Smallest clip W in front of the camera. */
  readonly near: number;
  readonly viewport: ResolvedMapViewport;
  /** Result of the last `project`. */
  x = 0;
  y = 0;
  private inverse: Float64Array | null | undefined;
  private readonly clip = new Float64Array(4);

  constructor(state: MapCameraState, readonly width: number, readonly height: number) {
    const viewport = resolveMapViewport(state.viewport);
    this.viewport = viewport;
    const { center, zoom } = viewport;
    this.worldSize = TILE_SIZE_CSS_PX * 2 ** zoom;
    this.pxPerUnit = this.worldSize / WORLD_UNITS;
    this.originX = Math.floor(lonToUnits(center.x)) >>> 0;
    this.originY = Math.min(WORLD_UNITS - 1, Math.max(0, Math.floor(latToUnits(center.y))));
    this.originM = (0.5 - this.originY / WORLD_UNITS) * 2 * Math.PI;
    const shrink = 1 / Math.cos(center.y * DEGREES);
    this.pxPerMeter = this.worldSize / EARTH_CIRCUMFERENCE_METERS * shrink;
    this.radiusPx = this.worldSize / (2 * Math.PI) * shrink;
    this.near = Math.max(1, height) / 50;
    const own = createViewMatrix(viewport, Math.max(1, width), Math.max(1, height));
    const { globe, mercatorMatrix } = state;
    this.mercator = mercatorMatrix === undefined ? own.matrix : this.fromMercatorMatrix(mercatorMatrix);
    if (globe !== undefined) {
      this.globeness = globe.transition;
      ({ matrix: this.globe, plane: this.plane } = this.fromSphereMatrix(globe));
    } else {
      this.globeness = state.projection === 'globe' && mercatorMatrix === undefined ? Math.min(1, Math.max(0, GLOBE_MAX_ZOOM - zoom)) : 0;
      this.globe = own.matrix;
      // Visible positions are in front of the plane where rays from the camera touch the sphere.
      const [x, y, z] = own.position;
      const depth = z! + this.radiusPx;
      this.plane = Float64Array.of(
        x! / this.radiusPx, y! / this.radiusPx, depth / this.radiusPx, depth - this.radiusPx,
      );
    }
  }

  /** The same view with more space on every side, in CSS pixels. */
  withRoom(room: number): MapCamera {
    const [width, height] = [this.width + 2 * room, this.height + 2 * room];
    const shrink = (matrix: Float64Array) => matrix.map((value, index) =>
      (index % 4 === 0 ? value * this.width / width : index % 4 === 1 ? value * this.height / height : value));
    const changes = { clip: new Float64Array(4), globe: shrink(this.globe), height, inverse: undefined, mercator: shrink(this.mercator), width };
    return Object.assign(Object.create(MapCamera.prototype) as MapCamera, this, changes);
  }

  private fromMercatorMatrix(m: MapMatrix): Float64Array {
    const x = this.originX / WORLD_UNITS;
    const y = this.originY / WORLD_UNITS;
    const size = this.worldSize;
    const matrix = new Float64Array(16);
    for (let row = 0; row < 4; row += 1) {
      matrix[row] = m[row]! / size;
      matrix[row + 4] = m[row + 4]! / size;
      matrix[row + 8] = m[row + 8]! / size;
      matrix[row + 12] = m[row]! * x + m[row + 4]! * y + m[row + 12]!;
    }
    return matrix;
  }

  private fromSphereMatrix({ clippingPlane, matrix: m }: MapGlobeMatrices) {
    const longitude = unitsToLon(this.originX) * DEGREES;
    const latitude = unitsToLat(this.originY) * DEGREES;
    const [sinX, cosX, sinY, cosY] = [Math.sin(longitude), Math.cos(longitude), Math.sin(latitude), Math.cos(latitude)];
    const up = [sinX * cosY, sinY, cosX * cosY];
    const axes = [[cosX, 0, -sinX], [sinX * sinY, -cosY, cosX * sinY], up];
    const matrix = new Float64Array(16);
    const plane = new Float64Array(4);
    axes.forEach((axis, column) => {
      for (let row = 0; row < 4; row += 1) {
        matrix[column * 4 + row] =
          (m[row]! * axis[0]! + m[row + 4]! * axis[1]! + m[row + 8]! * axis[2]!) / this.radiusPx;
      }
      plane[column] = (clippingPlane[0]! * axis[0]! + clippingPlane[1]! * axis[1]! + clippingPlane[2]! * axis[2]!) / this.radiusPx;
    });
    for (let row = 0; row < 4; row += 1) {
      matrix[12 + row] = m[row]! * up[0]! + m[row + 4]! * up[1]! + m[row + 8]! * up[2]! + m[row + 12]!;
    }
    plane[3] = clippingPlane[0]! * up[0]! + clippingPlane[1]! * up[1]! + clippingPlane[2]! * up[2]! + clippingPlane[3]!;
    return { matrix, plane };
  }

  /**
   * Clip X, Y and W of a row relative to the center, and its distance in
   * front of the horizon. Behind the camera W is below `near`, on the back of
   * the globe the distance is below 0.
   */
  toClip(deltaX: number, deltaY: number, altitude: number, out: Float64Array, offset = 0): void {
    const { globeness, mercator: m } = this;
    let cx = 0;
    let cy = 0;
    let cw = 0;
    let horizon = 1;
    if (globeness < 1) {
      const x = deltaX * this.pxPerUnit;
      const { originY } = this;
      const y = (Math.min(WORLD_UNITS, Math.max(0, unpackPoles(originY + deltaY))) - originY) * this.pxPerUnit;
      const z = altitude * this.pxPerMeter;
      cx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
      cy = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
      cw = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
    }
    if (globeness > 0) {
      const { globe: g, originM, plane, radiusPx } = this;
      const angleX = deltaX / WORLD_UNITS * 2 * Math.PI;
      const angleM = (this.originY - unpackPoles(this.originY + deltaY)) / WORLD_UNITS * 2 * Math.PI;
      const cosh = Math.cosh(originM + angleM);
      const originCosh = Math.cosh(originM);
      const halfX = Math.sin(angleX / 2);
      const halfM = Math.sinh(angleM / 2);
      const lift = 1 + altitude / EARTH_RADIUS_METERS;
      const x = radiusPx * lift * Math.sin(angleX) / cosh;
      const y = -radiusPx * lift *
        (2 * Math.cosh(originM + angleM / 2) * halfM / originCosh + Math.tanh(originM) * 2 * halfX * halfX) / cosh;
      const z = radiusPx * (altitude / EARTH_RADIUS_METERS - lift * 2 * (halfM * halfM + halfX * halfX) / (cosh * originCosh));
      cx += (g[0]! * x + g[4]! * y + g[8]! * z + g[12]! - cx) * globeness;
      cy += (g[1]! * x + g[5]! * y + g[9]! * z + g[13]! - cy) * globeness;
      cw += (g[3]! * x + g[7]! * y + g[11]! * z + g[15]! - cw) * globeness;
      if (globeness > HORIZON_TRANSITION) horizon = plane[0]! * x + plane[1]! * y + plane[2]! * z + plane[3]!;
    }
    out[offset] = cx;
    out[offset + 1] = cy;
    out[offset + 2] = cw;
    out[offset + 3] = horizon;
  }

  /** Sets `x` and `y` to CSS pixels. False for a position behind the camera or on the back of the globe. */
  project(unitsX: number, unitsY: number, altitude = 0): boolean {
    return this.projectDelta((unitsX - this.originX) | 0, unitsY - this.originY, altitude);
  }

  /** Like `project`, with steps from the center. Other copies of the world are whole worlds away. */
  projectDelta(deltaX: number, deltaY: number, altitude = 0): boolean {
    const { clip } = this;
    this.toClip(deltaX, deltaY, altitude, clip);
    const w = clip[2]!;
    this.x = (clip[0]! / w + 1) * this.width / 2;
    this.y = (1 - clip[1]! / w) * this.height / 2;
    return w >= this.near && clip[3]! >= 0;
  }

  projectPosition({ x, y }: MapPosition, altitude = 0): { readonly visible: boolean; readonly x: number; readonly y: number } {
    const visible = this.project(Math.floor(lonToUnits(x)) >>> 0, latToRowUnits(y), altitude);
    return { visible, x: this.x, y: this.y };
  }

  /** Y of rows at a step that `unproject` found. */
  toRowY(deltaY: number): number {
    const { globeness, originY } = this;
    const y = originY + deltaY;
    // In between, `unproject` looks for rows. A flat map also has a way to points outside of the world.
    const isRow = (globeness > 0 && globeness < HORIZON_TRANSITION) || (globeness === 0 && (y < 0 || y > WORLD_UNITS));
    return isRow ? deltaY : packPoles(y) - originY;
  }

  /** CSS pixels from the top to where the ground becomes too flat to tell places apart, like in MapLibre. Negative when it is out of view. */
  get horizonY(): number {
    const { height, viewport: { pitch } } = this;
    return height / 2 * (1 - 0.85 / Math.tan(pitch * DEGREES) / Math.tan(FIELD_OF_VIEW / 2));
  }

  /** Steps from the center to the ground below a CSS pixel, on a globe also beyond the edge of Web Mercator. Null above the horizon. */
  unproject(x: number, y: number, altitude = 0): { readonly x: number; readonly y: number } | null {
    const clipX = x / this.width * 2 - 1;
    const clipY = 1 - y / this.height * 2;
    if (this.globeness >= HORIZON_TRANSITION) return this.unprojectGlobe(clipX, clipY, altitude);
    const flat = this.unprojectFlat(clipX, clipY, altitude);
    return flat === null || this.globeness === 0 ? flat : this.refine(clipX, clipY, altitude, flat);
  }

  unprojectPosition(x: number, y: number, altitude = 0): MapPosition | null {
    const units = this.unproject(x, y, altitude);
    return units && {
      x: normalizeLongitude(unitsToLon(this.originX + units.x)),
      y: unitsToLat(this.originY + units.y),
    };
  }

  private unprojectFlat(clipX: number, clipY: number, altitude: number) {
    const { mercator: m } = this;
    const z = altitude * this.pxPerMeter;
    const a = m[0]! - clipX * m[3]!;
    const b = m[4]! - clipX * m[7]!;
    const c = -(m[12]! - clipX * m[15]! + (m[8]! - clipX * m[11]!) * z);
    const d = m[1]! - clipY * m[3]!;
    const e = m[5]! - clipY * m[7]!;
    const f = -(m[13]! - clipY * m[15]! + (m[9]! - clipY * m[11]!) * z);
    const determinant = a * e - b * d;
    if (determinant === 0) return null;
    const x = (c * e - b * f) / determinant;
    const y = (a * f - c * d) / determinant;
    const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
    return w >= this.near ? { x: x / this.pxPerUnit, y: y / this.pxPerUnit } : null;
  }

  private unprojectGlobe(clipX: number, clipY: number, altitude: number) {
    if (this.inverse === undefined) this.inverse = invert(this.globe);
    const { inverse, originM, radiusPx } = this;
    if (inverse === null) return null;
    const from = transform(inverse, clipX, clipY, -1);
    const to = transform(inverse, clipX, clipY, 0.5);
    const direction = [to[0]! - from[0]!, to[1]! - from[1]!, to[2]! - from[2]!] as const;
    // The center of the sphere is one radius below the center of the view.
    const depth = from[2]! + radiusPx;
    const radius = radiusPx * (1 + altitude / EARTH_RADIUS_METERS);
    const a = direction[0] ** 2 + direction[1] ** 2 + direction[2] ** 2;
    const b = from[0]! * direction[0] + from[1]! * direction[1] + depth * direction[2];
    const c = from[0]! ** 2 + from[1]! ** 2 + depth * depth - radius * radius;
    const root = b * b - a * c;
    if (root < 0) return null;
    let step = (-b - Math.sqrt(root)) / a;
    if (step < 0) {
      // Below this altitude the way leads up to it, unless the ground is in between.
      if (c > 0 || (b < 0 && b * b > a * (c + radius * radius - radiusPx * radiusPx))) return null;
      step = (Math.sqrt(root) - b) / a;
    }
    const east = (from[0]! + direction[0] * step) / radius;
    const north = -(from[1]! + direction[1] * step) / radius;
    const up = (depth + direction[2] * step) / radius;
    const cosY = 1 / Math.cosh(originM);
    const sinY = Math.tanh(originM);
    const sine = Math.min(1 - 1e-12, Math.max(-1 + 1e-12, up * sinY + north * cosY));
    const angleX = Math.atan2(east, up * cosY - north * sinY);
    const m = Math.atanh(sine);
    return { x: angleX / (2 * Math.PI) * WORLD_UNITS, y: (originM - m) / (2 * Math.PI) * WORLD_UNITS };
  }

  /** Between globe and flat map there is no closed form, but the flat position is already close. */
  private refine(clipX: number, clipY: number, altitude: number, start: { readonly x: number; readonly y: number }) {
    let { x, y } = start;
    const step = 1 / this.pxPerUnit;
    const out = new Float64Array(12);
    for (let round = 0; round < 8; round += 1) {
      this.toClip(x, y, altitude, out, 0);
      this.toClip(x + step, y, altitude, out, 4);
      this.toClip(x, y + step, altitude, out, 8);
      const px = out[0]! / out[2]!;
      const py = out[1]! / out[2]!;
      const a = out[4]! / out[6]! - px;
      const b = out[8]! / out[10]! - px;
      const c = out[5]! / out[6]! - py;
      const d = out[9]! / out[10]! - py;
      const determinant = a * d - b * c;
      if (!(Math.abs(determinant) > 0)) return null;
      const errorX = clipX - px;
      const errorY = clipY - py;
      x += (errorX * d - b * errorY) / determinant * step;
      y += (a * errorY - c * errorX) / determinant * step;
      if (Math.abs(errorX) + Math.abs(errorY) < 1e-9) break;
    }
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }
}

/** From pixels around the center of the view to clip space, and the position of the camera in these pixels. */
function createViewMatrix({ bearing, pitch }: ResolvedMapViewport, width: number, height: number) {
  const distance = height / 2 / Math.tan(FIELD_OF_VIEW / 2);
  const [sinB, cosB] = [Math.sin(bearing * DEGREES), Math.cos(bearing * DEGREES)];
  const [sinP, cosP] = [Math.sin(pitch * DEGREES), Math.cos(pitch * DEGREES)];
  const near = height / 50;
  const far = distance * 100;
  const scaleY = 2 * distance / height;
  const scaleX = 2 * distance / width;
  // Eye space has x to the right, y up and z towards the camera. The direction of the bearing is at the top.
  const eye = [
    [cosB, sinB * cosP, -sinB * sinP],
    [sinB, -cosB * cosP, cosB * sinP],
    [0, sinP, cosP],
  ];
  const matrix = new Float64Array(16);
  const depthScale = (near + far) / (near - far);
  eye.forEach(([x, y, z], column) => {
    matrix[column * 4] = scaleX * x!;
    matrix[column * 4 + 1] = scaleY * y!;
    matrix[column * 4 + 2] = depthScale * z!;
    matrix[column * 4 + 3] = -z!;
  });
  matrix[14] = depthScale * -distance + 2 * near * far / (near - far);
  matrix[15] = distance;
  return {
    matrix,
    position: [eye[0]![2]! * distance, eye[1]![2]! * distance, eye[2]![2]! * distance],
  };
}

function transform(m: Float64Array, x: number, y: number, z: number): readonly number[] {
  const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
  return [0, 1, 2].map((row) => (m[row]! * x + m[row + 4]! * y + m[row + 8]! * z + m[row + 12]!) / w);
}

function invert(m: Float64Array): Float64Array | null {
  // Gauss-Jordan with pivots. Rows of `work` hold the matrix and the identity.
  const work = Array.from({ length: 4 }, (_, row) =>
    Float64Array.from({ length: 8 }, (__, column) => column < 4 ? m[column * 4 + row]! : Number(column - 4 === row)));
  for (let column = 0; column < 4; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < 4; row += 1) {
      if (Math.abs(work[row]![column]!) > Math.abs(work[pivot]![column]!)) pivot = row;
    }
    [work[column], work[pivot]] = [work[pivot]!, work[column]!];
    const line = work[column]!;
    const value = line[column]!;
    if (value === 0) return null;
    for (let index = 0; index < 8; index += 1) line[index]! /= value;
    for (let row = 0; row < 4; row += 1) {
      if (row === column) continue;
      const factor = work[row]![column]!;
      for (let index = 0; index < 8; index += 1) work[row]![index]! -= factor * line[index]!;
    }
  }
  const inverse = new Float64Array(16);
  for (let row = 0; row < 4; row += 1) for (let column = 0; column < 4; column += 1) inverse[column * 4 + row] = work[row]![4 + column]!;
  return inverse;
}
