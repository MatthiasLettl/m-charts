import { FIELD_OF_VIEW, GLOBE_MAX_ZOOM, GLOBE_ZOOM, MapCamera, normalizeBearing, resolveMapViewport, TILE_SIZE_CSS_PX, type MapCameraState } from './camera.js';
import {
  clampLatitude, EARTH_CIRCUMFERENCE_METERS, isPosition, latToRowUnits, latToUnits, lonToUnits, MAX_LATITUDE, unitsToLat, unitsToLon, WORLD_UNITS, wrapLongitude,
} from './mercator.js';
import { getValueRows } from '../../client-data-view/core/formulaColumn.js';
import { createRowRunner, MIN_KERNEL_ROWS, type KernelNumbers, type RowKernel } from '../../plot-engine/core/rowKernels.js';
import { observedRange } from '../../xy-plot/core/transforms.js';
import { canUseKernels, isTyped } from './mapKernels.js';
import { readRows } from './positions.js';
import { hasPosition, pickInGroup } from './spatialOrder.js';
import { findRayEnds, getRayPeaks, hasCurvedRays, RAY_ROWS } from './strokeTrace.js';
import type { MapBounds, MapColumns, MapPlotSpec, MapProjection, MapViewport, ResolvedMapViewport } from './types.js';

export const DEFAULT_MIN_ZOOM = 0;
export const DEFAULT_MAX_ZOOM = 22;
const DEGREES = Math.PI / 180;
/** Rows of a large table that find most of its area. */
const SAMPLE_ROWS = 2 ** 16;

export interface MapSize {
  readonly height: number;
  readonly width: number;
}

export function isMapBounds(viewport: MapBounds | MapViewport): viewport is MapBounds {
  return 'x' in viewport && 'y' in viewport;
}

type NumberRange = MapBounds['x'];

/** The rows of a layer whose places are all in columns. */
interface PlacedRows {
  readonly heights: readonly { readonly mask: Uint32Array | undefined; readonly values: ArrayLike<number> }[];
  readonly mask: Uint32Array | undefined;
  /** A segment has two and is only drawn with both. */
  readonly places: readonly { readonly x: ArrayLike<number>; readonly y: ArrayLike<number> }[];
}

interface PlacedRanges {
  readonly altitude: number;
  /** Longitude and latitude of each place. */
  readonly places: readonly { readonly x: NumberRange; readonly y: NumberRange }[];
}

/** Finds the rows that are drawn. */
function createPlaceKernel({ mask, places }: PlacedRows): RowKernel | null {
  const args: RowKernel[] = mask === undefined ? [] : [{ mask, op: 'mask' }];
  for (const { x, y } of places) {
    if (!isTyped(x) || !isTyped(y)) return null;
    args.push({ max: 540, min: -540, op: 'range', values: x }, { max: 90, min: -90, op: 'range', values: y });
  }
  return { args, op: 'and' };
}

/** The smallest and largest places, which is much faster than placing each row. */
function measurePlaces(rows: PlacedRows): PlacedRanges {
  const { heights, mask, places } = rows;
  const count = places[0]!.x.length;
  const drawn = count < MIN_KERNEL_ROWS || !heights.every(({ values }) => isTyped(values)) ? null : createPlaceKernel(rows);
  const measure = (columns: readonly ArrayLike<number>[], start: RowKernel) =>
    createRowRunner(columns.reduce<RowKernel>((arg, values) => ({ arg, op: 'measure', values: values as KernelNumbers }), start))?.run(0, count).ranges;
  const same = heights.filter((height) => height.mask === mask);
  const other = heights.filter((height) => height.mask !== mask);
  const ranges = drawn && measure([...places.flatMap(({ x, y }) => [x, y]), ...same.map(({ values }) => values)], drawn);
  if (drawn === null || ranges == null) return measureEachPlace(rows);
  const altitudes = [...ranges.slice(places.length * 2), ...other.flatMap(({ mask: own, values }) =>
    measure([values], own === undefined ? drawn : { args: [drawn, { mask: own, op: 'mask' }], op: 'and' }) ?? [])];
  return { altitude: Math.max(0, ...altitudes.map(({ max }) => max)), places: places.map((_, index) => ({ x: ranges[index * 2]!, y: ranges[index * 2 + 1]! })) };
}

/** The same for a few rows, and in a browser that needs the slower way. */
function measureEachPlace({ heights, mask, places }: PlacedRows): PlacedRanges {
  const ranges = places.flatMap(({ x, y }) => [x, y]).map((values) => ({ max: -Infinity, min: Infinity, values }));
  let altitude = 0;
  for (let row = 0; row < places[0]!.x.length; row += 1) {
    if (!hasPosition(mask ?? null, row) || !places.every(({ x, y }) => isPosition(x[row]!, y[row]!))) continue;
    for (const range of ranges) {
      const value = range.values[row]!;
      if (value < range.min) range.min = value;
      if (value > range.max) range.max = value;
    }
    for (const { mask: own, values } of heights) {
      if (values[row]! > altitude && values[row]! < Infinity && hasPosition(own ?? null, row)) altitude = values[row]!;
    }
  }
  return { altitude, places: places.map((_, index) => ({ x: ranges[index * 2]!, y: ranges[index * 2 + 1]! })) };
}

/** A mask of the rows with every place. */
function findDrawn(rows: PlacedRows): Uint32Array {
  const { mask, places } = rows;
  const count = places[0]!.x.length;
  const kernel = createPlaceKernel(rows);
  const runner = kernel && createRowRunner(kernel);
  const marks = runner?.createMask(count) ?? new Uint32Array(Math.ceil(count / 32));
  if (runner !== null) {
    runner.run(0, count, marks);
    return marks;
  }
  for (let row = 0; row < count; row += 1) {
    if (hasPosition(mask ?? null, row) && places.every(({ x, y }) => isPosition(x[row]!, y[row]!))) marks[row >>> 5]! |= 1 << (row & 31);
  }
  return marks;
}

/** Longitudes form a circle. The area leaves out the widest empty part of it, so every half degree has limits of its own. */
class Extent {
  readonly highs = new Float64Array(720).fill(-Infinity);
  readonly lows = new Float64Array(720).fill(Infinity);
  maxY = -Infinity;
  minY = Infinity;

  add(longitude: number, latitude: number): void {
    const { highs, lows } = this;
    if (latitude < this.minY) this.minY = latitude;
    if (latitude > this.maxY) this.maxY = latitude;
    const wrapped = wrapLongitude(longitude);
    const slot = Math.min(719, Math.floor((wrapped + 180) * 2));
    if (wrapped < lows[slot]!) lows[slot] = wrapped;
    if (wrapped > highs[slot]!) highs[slot] = wrapped;
  }

  /** The same for whole columns. After a sample few rows of a large table can still change the area. */
  addRows(rows: PlacedRows, ranges?: PlacedRanges): void {
    const mask = rows.places.length === 1 ? rows.mask : findDrawn(rows);
    const size = Math.floor(rows.places[0]!.x.length / SAMPLE_ROWS);
    const { places } = size >= 2 && rows.places.every(canUseKernels) ? ranges ?? measurePlaces(rows) : { places: [] };
    rows.places.forEach((place, index) => {
      if (places[index] === undefined || !this.addSampled({ heights: [], mask, places: [place] }, places[index], size)) this.addAll(place.x, place.y, mask);
    });
  }

  /** False when this browser needs the slower way. */
  private addSampled(rows: PlacedRows, { x: longitudes, y: latitudes }: PlacedRanges['places'][number], size: number): boolean {
    const { mask, places: [place] } = rows;
    const { x, y } = place as { readonly x: KernelNumbers; readonly y: KernelNumbers };
    const isPlace = createPlaceKernel(rows)!;
    this.minY = Math.min(this.minY, latitudes.min);
    this.maxY = Math.max(this.maxY, latitudes.max);
    for (let group = 0; group < SAMPLE_ROWS; group += 1) {
      const row = group * size + pickInGroup(group, size);
      if (isPosition(x[row]!, y[row]!) && hasPosition(mask ?? null, row)) this.add(x[row]!, y[row]!);
    }
    const isFilled = (slot: number) => this.lows[(slot + 720) % 720]! < Infinity;
    const ranges: { max: number; min: number }[] = [];
    for (let slot = 0; slot < 720; slot += 1) {
      // Next to rows on both sides the gaps are too small to matter.
      if (slot % 719 !== 0 && [slot - 1, slot, slot + 1].every(isFilled)) continue;
      const min = slot / 2 - 180;
      const last = ranges.at(-1);
      if (last?.max === min) last.max += 0.5;
      else ranges.push({ max: min + 0.5, min });
    }
    // Rounded to another copy of the world, a longitude can get to the next slot.
    const near = [-360, 0, 360].flatMap((shift) => ranges.map(({ max, min }) => ({ max: max + shift + 1e-9, min: min + shift - 1e-9 })))
      .filter(({ max, min }) => min <= longitudes.max && max >= longitudes.min);
    if (near.length === 0) return true;
    const runner = createRowRunner({ args: [isPlace, { args: near.map((range) => ({ ...range, op: 'range', values: x })), op: 'or' }], op: 'and' });
    const marks = new Uint32Array(Math.ceil(x.length / 32));
    if (runner === null) return false;
    runner.run(0, x.length, marks);
    for (let word = 0; word < marks.length; word += 1) {
      for (let bits = marks[word]!; bits !== 0; bits &= bits - 1) {
        const row = word * 32 + 31 - Math.clz32(bits & -bits);
        this.add(x[row]!, y[row]!);
      }
    }
    return true;
  }

  /** Most longitudes need no other copy of the world. */
  private addAll(x: ArrayLike<number>, y: ArrayLike<number>, mask: Uint32Array | undefined): void {
    const { highs, lows } = this;
    let { maxY, minY } = this;
    for (let row = 0; row < x.length; row += 1) {
      const longitude = x[row]!;
      const latitude = y[row]!;
      if (mask !== undefined && (mask[row >>> 5]! >>> (row & 31) & 1) === 0) continue;
      if (longitude >= -180 && longitude < 180 && latitude >= -90 && latitude <= 90) {
        if (latitude < minY) minY = latitude;
        if (latitude > maxY) maxY = latitude;
        const slot = (longitude + 180) * 2 | 0;
        if (longitude < lows[slot]!) lows[slot] = longitude;
        if (longitude > highs[slot]!) highs[slot] = longitude;
      } else if (isPosition(longitude, latitude)) {
        this.add(longitude, latitude);
      }
    }
    this.maxY = Math.max(maxY, this.maxY);
    this.minY = Math.min(minY, this.minY);
  }
}

/** Smallest area with every mark that the visible layers draw. Null without any. */
export function calculateMapDomain(columns: MapColumns, spec: MapPlotSpec): MapBounds | null {
  const extent = new Extent();
  const { y: values } = columns;
  // Hidden rows have no value of a formula.
  const getRows = (used: readonly (object | undefined)[]) => columns.activeMask ?? getValueRows(columns, used) ?? undefined;
  // A path and its points often have the same positions.
  const parts = new Map<string, () => PlacedRows>();
  for (const layer of spec.layers) {
    if (layer.visible === false) continue;
    const x = layer.xKey === undefined ? columns.x : values[layer.xKey];
    const y = values[layer.yKey];
    if (x === undefined || y === undefined) continue;
    const heights = [layer.altitudeKey, layer.type === 'segment' ? layer.endAltitudeKey : undefined]
      .flatMap((name) => name === undefined || values[name] === undefined ? [] : { mask: getRows([values[name]]), values: values[name] });
    const ends = layer.type === 'segment' ? [layer.endXKey, layer.endYKey] : [];
    const key = JSON.stringify([layer.xKey, layer.yKey, layer.altitudeKey, ...ends, layer.type === 'segment' && layer.endAltitudeKey]);
    if (layer.type !== 'ray') {
      const [endX, endY] = ends.map((name) => values[name]);
      if (ends.length > 0 && (endX === undefined || endY === undefined)) continue;
      const rows = { heights, mask: getRows([x, y, endX, endY]), places: [{ x, y }, ...(ends.length === 0 ? [] : [{ x: endX!, y: endY! }])] };
      parts.set(key, () => rows);
      continue;
    }
    const mask = getRows([x, y, values[layer.angleKey]]);
    const own = layer.lengthKey === undefined ? null : getValueRows(columns, [values[layer.lengthKey]]);
    for (let from = 0; from < x.length; from += RAY_ROWS) {
      const to = Math.min(x.length, from + RAY_ROWS);
      const cut = (rows: Uint32Array | undefined) => rows?.subarray(from / 32, Math.ceil(to / 32));
      parts.set(`${from} ${JSON.stringify(layer)}`, () => ({
        heights: heights.map((height) => ({ mask: cut(height.mask), values: readRows(height.values, from, to) })), mask: cut(mask),
        places: [{ x: readRows(x, from, to), y: readRows(y, from, to) }, findRayEnds(layer, columns, from, to, own)],
      }));
    }
    if (!hasCurvedRays(layer, columns)) continue;
    const plain = { ...layer, lengthKey: undefined };
    for (let row = 0; row < x.length; row += 1) {
      const start = { x: x[row]!, y: y[row]! };
      if (!isPosition(start.x, start.y) || !hasPosition(mask ?? null, row)) continue;
      for (const peak of getRayPeaks(hasPosition(own, row) ? layer : plain, columns, row, start)) extent.add(peak.x, peak.y);
    }
  }
  const { highs, lows } = extent;
  let west = lows.reduce((least, low) => Math.min(least, low));
  let east = highs.reduce((most, high) => Math.max(most, high));
  // Without a row on the other half of the world, no gap between rows can be wider than the one around them.
  let isNear = !(east - west > 180);
  const known: PlacedRanges[] = [];
  for (const read of parts.values()) {
    if (!isNear) break;
    const ranges = measurePlaces(read());
    known.push(ranges);
    for (const { x } of ranges.places) [west, east] = [Math.min(west, x.min), Math.max(east, x.max)];
    isNear = !(east - west > 180) && !(west < -180) && !(east > 180);
  }
  let altitude = 0;
  [...parts.values()].forEach((read, index) => {
    const rows = isNear ? null : read();
    const ranges = known[index] ?? (rows!.heights.length > 0 ? measurePlaces(rows!) : undefined);
    altitude = Math.max(altitude, ranges?.altitude ?? 0);
    if (rows !== null) extent.addRows(rows, ranges);
    else for (const { x, y } of ranges!.places) {
      if (x.min > x.max) continue;
      extent.add(x.min, y.min);
      extent.add(x.max, y.max);
    }
  });
  const { maxY, minY } = extent;
  if (minY > maxY) return null;
  const filled = [...lows.keys()].filter((slot) => lows[slot]! < Infinity);
  let start = filled[0]!;
  let end = filled.at(-1)!;
  let widest = lows[start]! + 360 - highs[end]!;
  for (let index = 1; index < filled.length; index += 1) {
    const gap = lows[filled[index]!]! - highs[filled[index - 1]!]!;
    // Areas that cross the antimeridian are harder to work with, so they need a clear reason.
    if (gap > widest + 1) {
      widest = gap;
      start = filled[index]!;
      end = filled[index - 1]!;
    }
  }
  const min = lows[start]!;
  const max = highs[end]!;
  return { ...(altitude > 0 && { altitude }), x: { max: max < min ? max + 360 : max, min }, y: { max: maxY, min: minY } };
}

/** The area with more rows, for example those of a stream. */
export function extendMapDomain(bounds: MapBounds | null, added: MapColumns, spec: MapPlotSpec): MapBounds | null {
  return isInside(bounds, added, spec) ? bounds : mergeMapBounds(bounds, calculateMapDomain(added, spec));
}

/** Whether rows cannot make the area larger. Reading only their smallest and largest values is much faster than placing all of them. */
function isInside(bounds: MapBounds | null, { x, y }: MapColumns, { layers }: MapPlotSpec): boolean {
  if (bounds === null) return false;
  const isWithin = (values: ArrayLike<number> | undefined, { max, min }: { readonly max: number; readonly min: number }) => {
    const range = observedRange(values);
    return range === undefined || (range.min >= min && range.max <= max);
  };
  return layers.every((layer) => layer.visible === false || (
    layer.type !== 'ray' && layer.type !== 'segment' && layer.altitudeKey === undefined &&
    isWithin(layer.xKey === undefined ? x : y[layer.xKey], bounds.x) && isWithin(y[layer.yKey], bounds.y)
  ));
}

/** Longitudes form a circle, so the second area moves to where both together stay smallest. */
function mergeMapBounds(left: MapBounds | null, right: MapBounds | null): MapBounds | null {
  if (left === null || right === null) return left ?? right;
  const altitude = Math.max(left.altitude ?? 0, right.altitude ?? 0);
  const shared = { ...(altitude > 0 && { altitude }), y: mergeRange(left.y, right.y) };
  const [x] = [0, -360, 360]
    .map((shift) => ({ max: Math.max(left.x.max, right.x.max + shift), min: Math.min(left.x.min, right.x.min + shift) }))
    .sort((first, second) => first.max - first.min - (second.max - second.min));
  if (x!.max - x!.min >= 360) return { ...shared, x: { max: 180, min: -180 } };
  const offset = x!.min < -180 ? 360 : x!.min >= 180 ? -360 : 0;
  return { ...shared, x: { max: x!.max + offset, min: x!.min + offset } };
}

const mergeRange = (left: MapBounds['y'], right: MapBounds['y']) => ({ max: Math.max(left.max, right.max), min: Math.min(left.min, right.min) });

/** The closest view that shows all of `bounds`. */
export function fitMapBounds(
  bounds: MapBounds, { height, width }: MapSize,
  { maxZoom = 16, minZoom = DEFAULT_MIN_ZOOM, padding = 32, projection = 'mercator' }: {
    /** Default 16. Only matters for a small area. */
    readonly maxZoom?: number;
    readonly minZoom?: number;
    /** In CSS pixels. Default 32. */
    readonly padding?: number;
    readonly projection?: MapProjection;
  } = {},
): ResolvedMapViewport {
  const left = lonToUnits(bounds.x.min);
  const right = lonToUnits(bounds.x.max);
  const top = latToUnits(bounds.y.max);
  const bottom = latToUnits(bounds.y.min);
  const inset = Math.min(padding, width / 4, height / 4);
  const scale = Math.min(
    Math.max(1, width - 2 * inset) / Math.max(right - left, 1e-9),
    Math.max(1, height - 2 * inset) / Math.max(bottom - top, 1e-9),
  );
  const center = { x: unitsToLon((left + right) / 2), y: unitsToLat((top + bottom) / 2) };
  // Marks look farther apart the closer they are to the camera, which stays twice as high as they are.
  const heightUnits = (bounds.altitude ?? 0) * WORLD_UNITS / EARTH_CIRCUMFERENCE_METERS / Math.cos(center.y * DEGREES);
  const nearness = heightUnits / (height / 2 / Math.tan(FIELD_OF_VIEW / 2));
  const zoom = Math.log2(WORLD_UNITS / TILE_SIZE_CSS_PX / Math.max(1 / scale + nearness, 2 * nearness));
  const viewport = resolveMapViewport({
    center,
    zoom: Math.min(maxZoom, Math.max(minZoom, zoom)),
  });
  return projection === 'globe' ? fitGlobe(viewport, bounds, { height, width }, inset, minZoom) : viewport;
}

/** Moves away until a globe also shows the corners and edges of the area. A view cannot be centered on a pole. */
function fitGlobe(
  viewport: ResolvedMapViewport, { x, y }: MapBounds, { height, width }: MapSize, inset: number, minZoom: number,
): ResolvedMapViewport {
  const places = [x.min, (x.min + x.max) / 2, x.max].flatMap((longitude) => [y.min, (y.min + y.max) / 2, y.max].map((latitude) =>
    ({ x: Math.floor(lonToUnits(longitude)), y: latToRowUnits(latitude) })));
  // Closer up the globe turns into a flat map, which ends before the poles.
  const isPolar = Math.max(-y.min, y.max) > MAX_LATITUDE;
  let zoom = isPolar ? Math.min(viewport.zoom, GLOBE_ZOOM) : viewport.zoom;
  const createCamera = (at: number) => new MapCamera({ projection: 'globe', viewport: { ...viewport, zoom: at } }, width, height);
  // From farther away more of the globe is visible, but never all of it.
  const farthest = createCamera(minZoom);
  const isPossible = places.every((place) => farthest.project(place.x, place.y));
  for (let round = 0; round < 32; round += 1) {
    const camera = createCamera(zoom);
    const excess = Math.max(...places.map((place) => {
      const isHidden = !camera.project(place.x, place.y) && isPossible;
      return Math.max(
        isHidden ? 1.2 : 0, Math.abs(camera.x - width / 2) / (width / 2 - inset), Math.abs(camera.y - height / 2) / (height / 2 - inset),
      );
    }));
    if (excess <= 1.001 || zoom <= minZoom) break;
    zoom -= Math.log2(excess);
  }
  return { ...viewport, zoom: Math.max(minZoom, zoom) };
}

interface Point { readonly x: number; readonly y: number }

export interface MapMove {
  readonly bearing?: number;
  readonly pitch?: number;
  /** Position on the screen before and after in CSS pixels. */
  readonly from: Point;
  readonly to?: Point;
  /** With a zoom, also the same one, the ground stays below the pointer where possible. Otherwise a small globe turns by the distance. */
  readonly zoom?: number;
}

/** Changes the view so that the ground below `from` is below `to` afterwards. */
export function moveMapViewport(camera: MapCamera, { bearing, from, pitch, to = from, zoom }: MapMove): ResolvedMapViewport {
  const { globeness, height, viewport, width } = camera;
  const next = resolveMapViewport({
    bearing: bearing ?? viewport.bearing,
    center: viewport.center,
    pitch: pitch ?? viewport.pitch,
    zoom: zoom ?? viewport.zoom,
  });
  const projection: MapProjection = globeness > 0 ? 'globe' : 'mercator';
  // Farther away from the poles than any drag gets, the ground follows the pointer exactly.
  const reachesPole = camera.radiusPx * (90 - Math.abs(viewport.center.y)) * DEGREES < Math.hypot(width, height) * 2.5;
  if (projection === 'globe' && reachesPole && zoom === undefined) return turnGlobe(camera, next, from, to);
  const anchor = camera.unproject(from.x, from.y);
  if (anchor === null) {
    // Next to the globe or above the horizon. Move by the same distance at the center.
    const scale = 1 / camera.pxPerUnit;
    return globeness > 0 ? keepGlobeSize(viewport, next, {
      x: camera.originX - (to.x - from.x) * scale,
      y: camera.originY - (to.y - from.y) * scale,
    }) : next;
  }
  const target = { x: camera.originX + anchor.x, y: camera.originY + anchor.y };
  if (projection === 'mercator') {
    const moved = new MapCamera({ projection, viewport: next }, width, height);
    // A drag into the sky stops at the horizon.
    const offset = moved.unproject(to.x, Math.max(to.y, Math.min(from.y, moved.horizonY)));
    return offset === null ? next : withCenter(next, { x: target.x - offset.x, y: target.y - offset.y });
  }
  // A move on the globe also turns it, so approach the center step by step.
  let result = next;
  for (let round = 0; round < 6; round += 1) {
    const probe = new MapCamera({ projection, viewport: result }, width, height);
    const current = probe.unproject(to.x, to.y);
    if (current === null) return round === 0 ? next : result;
    const x = (target.x - probe.originX - current.x) / WORLD_UNITS;
    const deltaX = (x - Math.round(x)) * WORLD_UNITS;
    const deltaY = target.y - probe.originY - current.y;
    result = keepGlobeSize(viewport, { ...next, center: result.center }, { x: probe.originX + deltaX, y: probe.originY + deltaY });
    if (Math.abs(deltaX) + Math.abs(deltaY) < 0.01 / camera.pxPerUnit) break;
  }
  return result;
}

/**
 * Turns the globe by how far a drag went, like MapLibre. The ground cannot follow the pointer everywhere without turning
 * the globe around at once, since north stays up.
 */
function turnGlobe({ height, originX, radiusPx, viewport, width }: MapCamera, next: ResolvedMapViewport, from: Point, to: Point): ResolvedMapViewport {
  const { bearing, center: { y: latitude }, pitch } = viewport;
  const [sin, cos] = [Math.sin(bearing * DEGREES), Math.cos(bearing * DEGREES)];
  const [right, down] = [(to.x - from.x) / radiusPx, (to.y - from.y) / radiusPx / Math.cos(Math.min(60, pitch) * DEGREES)];
  // Close to a pole that is in view, a few pixels would turn it around.
  const slowest = Math.min(0.5, Math.hypot(width, height) / 4 / radiusPx);
  const east = (down * sin - right * cos) / Math.max(slowest, Math.cos(latitude * DEGREES));
  return keepGlobeSize(viewport, next, {
    x: originX + east / (2 * Math.PI) * WORLD_UNITS, y: latToUnits(latitude + (right * sin + down * cos) / DEGREES),
  });
}

function withCenter(viewport: ResolvedMapViewport, units: { readonly x: number; readonly y: number }): ResolvedMapViewport {
  const y = Math.min(WORLD_UNITS, Math.max(0, units.y));
  return resolveMapViewport({ ...viewport, center: { x: unitsToLon(units.x), y: unitsToLat(y) } });
}

/** The same zoom shows a larger globe closer to the poles. Moving around should not change its size. */
function keepGlobeSize(
  start: ResolvedMapViewport, next: ResolvedMapViewport, units: { readonly x: number; readonly y: number },
): ResolvedMapViewport {
  const moved = withCenter(next, units);
  const change = Math.log2(Math.cos(moved.center.y * DEGREES) / Math.cos(start.center.y * DEGREES));
  return { ...moved, zoom: next.zoom + change };
}

/** The lowest zoom at a latitude. A globe is as large there as with `minZoom` at the equator, like in MapLibre. */
export function getLowestZoom(minZoom: number, latitude: number, projection: MapProjection): number {
  return projection === 'globe' && minZoom < GLOBE_MAX_ZOOM ? minZoom + Math.log2(Math.cos(clampLatitude(latitude) * DEGREES)) : minZoom;
}

/** Limits zoom, tilt and center to what can be shown. */
export function clampMapViewport(viewport: MapViewport, minZoom: number, maxZoom: number, projection: MapProjection): ResolvedMapViewport {
  const resolved = resolveMapViewport(viewport);
  return {
    ...resolved,
    center: { x: resolved.center.x, y: clampLatitude(resolved.center.y) },
    zoom: Math.min(maxZoom, Math.max(getLowestZoom(minZoom, resolved.center.y, projection), resolved.zoom)),
  };
}

/** The view that shows a rectangle of the screen as large as possible. */
export function zoomMapToRectangle(
  camera: MapCamera, rect: { readonly height: number; readonly width: number; readonly x: number; readonly y: number },
): ResolvedMapViewport {
  const { height, viewport, width } = camera;
  const zoom = viewport.zoom + Math.log2(Math.min(width / Math.max(1, rect.width), height / Math.max(1, rect.height)));
  return moveMapViewport(camera, {
    from: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 },
    to: { x: width / 2, y: height / 2 },
    zoom,
  });
}

/** A view on the way from one to another. While zooming, the point that both show at the same place stays there. */
export function interpolateMapViewport(from: ResolvedMapViewport, to: ResolvedMapViewport, progress: number): ResolvedMapViewport {
  if (progress <= 0) return from;
  if (progress >= 1) return to;
  const zoom = from.zoom + (to.zoom - from.zoom) * progress;
  const total = 1 - 2 ** (from.zoom - to.zoom);
  const weight = Math.abs(total) < 1e-6 ? progress : (1 - 2 ** (from.zoom - zoom)) / total;
  const startX = lonToUnits(from.center.x);
  const startY = latToUnits(from.center.y);
  const wayX = (lonToUnits(to.center.x) - startX) / WORLD_UNITS;
  return {
    bearing: normalizeBearing(from.bearing + normalizeBearing(to.bearing - from.bearing) * progress),
    center: {
      x: wrapLongitude(unitsToLon(startX + (wayX - Math.round(wayX)) * WORLD_UNITS * weight)),
      y: unitsToLat(startY + (latToUnits(to.center.y) - startY) * weight),
    },
    pitch: from.pitch + (to.pitch - from.pitch) * progress,
    zoom,
  };
}

export function equalMapViewports(left: ResolvedMapViewport, right: ResolvedMapViewport): boolean {
  return left.zoom === right.zoom && left.bearing === right.bearing && left.pitch === right.pitch &&
    left.center.x === right.center.x && left.center.y === right.center.y;
}

/** Smallest area around the visible ground. Null when only the sky is visible. */
export function getVisibleMapBounds(camera: MapCamera): MapBounds | null {
  const { height, horizonY, width } = camera;
  const top = Math.max(0, horizonY);
  if (top >= height) return null;
  // Between a globe and a flat map, the ground next to the horizon can be anywhere.
  if (top > 0 && camera.globeness > 0 && camera.globeness < 1) return { x: { max: 180, min: -180 }, y: { max: 90, min: -90 } };
  const area = getGroundInRectangle(camera, { height: height - top, width, x: 0, y: top }, 0, 0, 64);
  if (area === null) return camera.globeness > 0 ? getHemisphereBounds(camera) : null;
  // Only a globe has a ground beyond the edge of Web Mercator.
  const [first, last] = camera.globeness > 0 ? [-Infinity, Infinity] : [0, WORLD_UNITS];
  const y = {
    max: unitsToLat(Math.max(first, camera.originY + area.minY)),
    min: unitsToLat(Math.min(last, camera.originY + area.maxY)),
  };
  if (area.maxX - area.minX >= WORLD_UNITS) return { x: { max: 180, min: -180 }, y };
  const min = wrapLongitude(unitsToLon(camera.originX + area.minX));
  return { x: { max: min + (area.maxX - area.minX) / WORLD_UNITS * 360, min }, y };
}

/** The part of a globe that is not on its back. Its corners or a pole have no simple limits. */
function getHemisphereBounds({ plane: [a, b, c, d], radiusPx, viewport: { center } }: MapCamera): MapBounds {
  // The middle of this part, as a direction from the middle of the globe: east, south and up at the center of the view.
  const length = Math.hypot(a!, b!, c!);
  const [east, north, up] = [a! / length, -b! / length, c! / length];
  const angle = Math.acos(Math.min(1, Math.max(-1, radiusPx * up - d! / length) / radiusPx)) / DEGREES;
  const [sine, cosine] = [Math.sin(center.y * DEGREES), Math.cos(center.y * DEGREES)];
  const latitude = Math.asin(Math.min(1, Math.max(-1, up * sine + north * cosine))) / DEGREES;
  const y = { max: Math.min(90, latitude + angle), min: Math.max(-90, latitude - angle) };
  if (y.max === 90 || y.min === -90) return { x: { max: 180, min: -180 }, y };
  const longitude = center.x + Math.atan2(east, up * cosine - north * sine) / DEGREES;
  const width = Math.asin(Math.min(1, Math.sin(angle * DEGREES) / Math.cos(latitude * DEGREES))) / DEGREES;
  const min = wrapLongitude(longitude - width);
  return { x: { max: min + 2 * width, min }, y };
}

export interface UnitArea {
  readonly maxX: number;
  readonly maxY: number;
  readonly minX: number;
  readonly minY: number;
}

/** @internal The visible ground as steps from the center, with a margin in CSS pixels. Null when it has no simple limits. */
export function getVisibleUnits(camera: MapCamera, margin: number, minAltitude: number, maxAltitude: number): UnitArea | null {
  return getUnitsInRectangle(
    camera, { height: camera.height + 2 * margin, width: camera.width + 2 * margin, x: -margin, y: -margin }, minAltitude, maxAltitude,
  );
}

/** @internal The ground below a rectangle of the screen as steps from the center. Null when it has no simple limits. */
export function getUnitsInRectangle(
  camera: MapCamera, rect: { readonly height: number; readonly width: number; readonly x: number; readonly y: number },
  minAltitude: number, maxAltitude: number,
): UnitArea | null {
  const area = getGroundInRectangle(camera, rect, minAltitude, maxAltitude);
  return area && { ...area, maxY: camera.toRowY(area.maxY), minY: camera.toRowY(area.minY) };
}

/** Like `getUnitsInRectangle`, but Y is Web Mercator, also beyond its edge. */
function getGroundInRectangle(
  camera: MapCamera, rect: { readonly height: number; readonly width: number; readonly x: number; readonly y: number },
  minAltitude: number, maxAltitude: number, stepsPerSide = 8,
): UnitArea | null {
  const { globeness } = camera;
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  // Straight edges stay straight on a flat map. On the globe they are curves.
  const steps = globeness > 0 ? stepsPerSide : 1;
  const [left, top, right, bottom] = [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height];
  for (const altitude of minAltitude === maxAltitude ? [minAltitude] : [minAltitude, maxAltitude]) {
    for (let index = 0; index < 4 * steps; index += 1) {
      const side = Math.floor(index / steps);
      const share = index % steps / steps;
      const x = side === 0 ? left + (right - left) * share : side === 1 ? right : side === 2 ? right - (right - left) * share : left;
      const y = side === 0 ? top : side === 1 ? top + (bottom - top) * share : side === 2 ? bottom : bottom - (bottom - top) * share;
      const units = camera.unproject(x, y, altitude);
      if (units === null) return null;
      minX = Math.min(minX, units.x);
      maxX = Math.max(maxX, units.x);
      minY = Math.min(minY, units.y);
      maxY = Math.max(maxY, units.y);
    }
  }
  if (globeness > 0) {
    // A pole or the antimeridian inside of the view has no limits in longitude. Next to it the closest place can be between two steps.
    if (hasPole(camera, rect, Math.max(rect.height, rect.width) / steps) || maxX - minX > WORLD_UNITS / 2) return null;
    // On the way to a flat map the edges are less even.
    const curve = globeness < 1 ? 0.1 : 0.05;
    const roomX = (maxX - minX) * curve;
    const roomY = (maxY - minY) * curve;
    [minX, maxX, minY, maxY] = [minX - roomX, maxX + roomX, minY - roomY, maxY + roomY];
  }
  return { maxX, maxY, minX, minY };
}

/** @internal Whether a globe shows a pole in a rectangle of the screen or up to `margin` next to it. */
export const hasPole = (
  camera: MapCamera, { height, width, x, y }: { readonly height: number; readonly width: number; readonly x: number; readonly y: number },
  margin = 0,
): boolean => camera.globeness > 0 && [0, WORLD_UNITS - 1].some((pole) => camera.project(camera.originX, pole) &&
  camera.x >= x - margin && camera.x <= x + width + margin && camera.y >= y - margin && camera.y <= y + height + margin);

/** @internal */
export function createMapCamera(state: MapCameraState, { height, width }: MapSize): MapCamera {
  return new MapCamera(state, width, height);
}
