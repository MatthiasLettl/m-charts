import assert from 'node:assert/strict';

import { MapCamera, type MapCameraState } from '../../packages/m-charts/src/m-map/core/camera.ts';
import {
  latToUnits, lonToUnits, measureBearing, measureDistance, movePosition, unitsToLat, unitsToLon,
} from '../../packages/m-charts/src/m-map/core/mercator.ts';
import { findMeasuredCopy, getMeasuredPath } from '../../packages/m-charts/src/m-map/core/measuredPath.ts';
import { encodePositions } from '../../packages/m-charts/src/m-map/core/positions.ts';
import { createMapMeasurement } from '../../packages/m-charts/src/m-map/engine/createMapEngine.ts';
import {
  calculateMapDomain, clampMapViewport, extendMapDomain, fitMapBounds, getVisibleMapBounds, interpolateMapViewport, moveMapViewport, zoomMapToRectangle,
} from '../../packages/m-charts/src/m-map/core/viewport.ts';
import type { MapBounds, MapPlotSpec } from '../../packages/m-charts/src/m-map/core/types.ts';

const near = (actual: number, expected: number, tolerance: number, message?: string) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? 'value'}: ${actual} is not close to ${expected}`);

// Integers keep a position to a centimeter, and rows without a position have no bit.
{
  const { valid, x, y } = encodePositions([11.5755, Number.NaN, 180, -190], [48.1374, 10, 0, 91]);
  near(unitsToLon(x[0]!), 11.5755, 1e-7);
  near(unitsToLat(y[0]!), 48.1374, 1e-7);
  assert.deepEqual([0, 1, 2, 3].map((row) => valid![0]! >>> row & 1), [1, 0, 1, 0]);
  near(latToUnits(0), 2 ** 31, 1);
}

// Appending gives the same positions as encoding all rows at once.
{
  const longitudes = Array.from({ length: 100 }, (_, row) => row % 7 === 0 && row > 40 ? Number.NaN : row);
  const latitudes = longitudes.map((_, row) => row / 2);
  const all = encodePositions(longitudes, latitudes);
  let grown = encodePositions(longitudes.slice(0, 33), latitudes.slice(0, 33));
  grown = encodePositions(longitudes, latitudes, { previous: grown, start: 33 });
  for (let row = 0; row < 100; row += 1) {
    const isValid = all.valid![row >>> 5]! >>> (row & 31) & 1;
    assert.equal(grown.valid![row >>> 5]! >>> (row & 31) & 1, isValid, `row ${row}`);
    if (isValid === 1) assert.equal(grown.x[row], all.x[row]);
  }
}

// Distances and directions over the ground.
{
  const munich = { x: 11.5755, y: 48.1374 };
  const berlin = { x: 13.405, y: 52.52 };
  near(measureDistance(munich, berlin), 504_000, 2_000);
  const bearing = measureBearing(munich, berlin);
  const moved = movePosition(munich, bearing, measureDistance(munich, berlin));
  near(moved.x, berlin.x, 1e-6);
  near(moved.y, berlin.y, 1e-6);
}

const states: Record<string, MapCameraState> = {
  flat: { viewport: { center: { x: 11.5, y: 48.1 }, zoom: 12 } },
  tilted: { viewport: { bearing: 30, center: { x: 11.5, y: 48.1 }, pitch: 60, zoom: 15 } },
  globe: { projection: 'globe', viewport: { bearing: -20, center: { x: 11.5, y: 48.1 }, pitch: 30, zoom: 3 } },
  between: { projection: 'globe', viewport: { bearing: 10, center: { x: 11.5, y: 48.1 }, pitch: 20, zoom: 11.5 } },
  deep: { viewport: { bearing: 70, center: { x: -122.4, y: 37.7 }, pitch: 45, zoom: 21 } },
};

// The ground below a pixel is drawn at this pixel, in every kind of view.
for (const [name, state] of Object.entries(states)) {
  const camera = new MapCamera(state, 800, 600);
  camera.project(camera.originX, camera.originY);
  near(camera.x, 400, 0.01, `${name} center x`);
  near(camera.y, 300, 0.01, `${name} center y`);
  for (const [x, y] of [[400, 300], [250, 420], [600, 250], [390, 590]] as const) {
    for (const altitude of [0, 100 / camera.pxPerMeter]) {
      const units = camera.unproject(x, y, altitude);
      assert.ok(units !== null, `${name} ${x},${y} has a position`);
      const clip = new Float64Array(4);
      camera.toClip(units.x, units.y, altitude, clip);
      near((clip[0]! / clip[2]! + 1) * 400, x, 0.01, `${name} x`);
      near((1 - clip[1]! / clip[2]!) * 300, y, 0.01, `${name} y`);
    }
  }
}

// North is at the top, and a bearing of 90 degrees puts east there.
{
  const camera = new MapCamera(states.flat!, 800, 600);
  const north = camera.projectPosition({ x: 11.5, y: 48.11 });
  assert.ok(north.y < 300 && Math.abs(north.x - 400) < 1e-3);
  const turned = new MapCamera({ viewport: { ...states.flat!.viewport, bearing: 90 } }, 800, 600);
  const east = turned.projectPosition({ x: 11.51, y: 48.1 });
  assert.ok(east.y < 300 && Math.abs(east.x - 400) < 1e-3);
}

// Globe and flat map agree around the center, and the back of the globe is hidden.
{
  const flat = new MapCamera({ viewport: { center: { x: 11.5, y: 48.1 }, zoom: 9 } }, 800, 600);
  const globe = new MapCamera({ projection: 'globe', viewport: { center: { x: 11.5, y: 48.1 }, zoom: 9 } }, 800, 600);
  const place = { x: 11.6, y: 48.15 };
  near(globe.projectPosition(place).x, flat.projectPosition(place).x, 0.5);
  near(globe.projectPosition(place).y, flat.projectPosition(place).y, 0.5);
  const world = new MapCamera({ projection: 'globe', viewport: { center: { x: 0, y: 0 }, zoom: 1 } }, 800, 600);
  assert.equal(world.projectPosition({ x: 180, y: 0 }).visible, false);
  assert.equal(world.projectPosition({ x: 40, y: 10 }).visible, true);
  assert.equal(world.unproject(5, 5), null);
}

// Moving keeps the ground below the pointer.
for (const [name, state] of Object.entries(states)) {
  const camera = new MapCamera(state, 800, 600);
  const from = { x: 300, y: 380 };
  const before = camera.unprojectPosition(from.x, from.y)!;
  const zoom = camera.viewport.zoom + 0.5;
  const viewport = moveMapViewport(camera, { from, to: { x: 420, y: 330 }, zoom });
  const after = new MapCamera({ ...state, viewport }, 800, 600).projectPosition(before);
  near(after.x, 420, 0.5, `${name} moved x`);
  near(after.y, 330, 0.5, `${name} moved y`);
}

// A drag turns a small globe to the poles without changing its size. A flat map keeps its lowest zoom.
{
  for (const direction of [-1, 1]) {
    const camera = new MapCamera({ projection: 'globe', viewport: { center: { x: 12, y: 28 * direction }, zoom: 0.8 } }, 390, 844);
    const moved = moveMapViewport(camera, { from: { x: 195, y: 422 }, to: { x: 195, y: 422 + 110 * direction } });
    assert.ok(moved.zoom < 0);
    const viewport = clampMapViewport(moved, 0, 22, 'globe');
    near(new MapCamera({ projection: 'globe', viewport }, 390, 844).radiusPx, camera.radiusPx, 0.01, 'radius');
  }
  const smallest = (latitude: number) => new MapCamera(
    { projection: 'globe', viewport: clampMapViewport({ center: { x: 0, y: latitude }, zoom: -9 }, 0, 22, 'globe') }, 390, 844,
  ).radiusPx;
  near(smallest(80), smallest(0), 0.01, 'smallest radius');
  assert.equal(clampMapViewport({ center: { x: 0, y: 80 }, zoom: -9 }, 0, 22, 'mercator').zoom, 0);
}

// A drag turns a globe evenly wherever it starts, also from the ground just in front of a pole or behind it, and stops at the pole.
for (const side of [-1, 1]) for (const latitude of [28, 84]) for (const start of [-60, -42, -10, 0, 40]) {
  const viewport = { center: { x: 12, y: latitude * side }, zoom: latitude === 28 ? 0.8 : -2.3 };
  const camera = new MapCamera({ projection: 'globe', viewport }, 390, 844);
  const from = { x: 195, y: 422 + start * side };
  const dragBy = (x: number, y: number) =>
    clampMapViewport(moveMapViewport(camera, { from, to: { x: from.x + x, y: from.y + y } }), 0, 22, 'globe').center;
  for (let step = 1; step <= 15; step += 1) {
    for (const direction of [-1, 1]) {
      const [before, after] = [dragBy(0, 8 * direction * (step - 1)), dragBy(0, 8 * direction * step)];
      near(after.x, 12, 1e-6, 'direction');
      assert.ok((after.y - before.y) * direction >= 0 && Math.abs(after.y - before.y) < 5);
    }
    const turned = dragBy(8 * (step - 1), 0).x - dragBy(8 * step, 0).x;
    near(turned - 360 * Math.round(turned / 360), 8 / camera.radiusPx * 180 / Math.PI / Math.max(0.5, Math.cos(latitude * Math.PI / 180)), 1e-6, 'turn');
  }
}
// Two fingers that zoom move the ground the same way before, at and after the scale of the start.
{
  const camera = new MapCamera({ projection: 'globe', viewport: { center: { x: 0, y: 0 }, zoom: 0 } }, 390, 844);
  const [below, same, above] = [-1e-4, 0, 1e-4].map((zoom) => moveMapViewport(camera, { from: { x: 271, y: 422 }, to: { x: 119, y: 422 }, zoom }).center.x);
  near(below!, same!, 0.1, 'smaller');
  near(above!, same!, 0.1, 'larger');
}
// Large, and away from the poles, the ground stays below the pointer.
{
  const camera = new MapCamera({ projection: 'globe', viewport: { center: { x: 12, y: 28 }, zoom: 6 } }, 800, 600);
  const viewport = moveMapViewport(camera, { from: { x: 200, y: 150 }, to: { x: 420, y: 330 } });
  const ground = new MapCamera({ projection: 'globe', viewport }, 800, 600).projectPosition(camera.unprojectPosition(200, 150)!);
  near(ground.x, 420, 0.1, 'ground x');
  near(ground.y, 330, 0.1, 'ground y');
}

// Fits, rectangles and the way between two views.
{
  const bounds = { x: { max: 12, min: 11 }, y: { max: 49, min: 48 } };
  const viewport = fitMapBounds(bounds, { height: 600, width: 800 }, { padding: 0 });
  const visible = getVisibleMapBounds(new MapCamera({ viewport }, 800, 600))!;
  near(visible.y.max, 49, 1e-3);
  near(visible.y.min, 48, 1e-3);
  assert.ok(visible.x.min < 11 && visible.x.max > 12);

  const camera = new MapCamera(states.tilted!, 800, 600);
  const target = zoomMapToRectangle(camera, { height: 150, width: 200, x: 100, y: 300 });
  near(target.zoom, 17, 1e-9);
  const middle = camera.unprojectPosition(200, 375)!;
  near(target.center.x, middle.x, 1e-6);
  near(target.center.y, middle.y, 1e-6);

  const way = interpolateMapViewport(fitMapBounds(bounds, { height: 600, width: 800 }), camera.viewport, 0.5);
  assert.ok(way.zoom > viewport.zoom && way.zoom < camera.viewport.zoom);
}

// A view of all rows stays above the highest one, however close they are to each other.
for (const width of [0, 0.01, 3]) for (const projection of ['mercator', 'globe'] as const) {
  const x = Float64Array.of(8.54, 8.54 + width);
  const data = { ids: [], x, y: { height: Float64Array.of(10_000, 500), lat: Float64Array.of(47.38, 47.38 + width / 2) } };
  const domain = calculateMapDomain(data, { layers: [{ altitudeKey: 'height', type: 'point', yKey: 'lat' }] })!;
  assert.equal(domain.altitude, 10_000);
  const fitted = new MapCamera({ projection, viewport: fitMapBounds(domain, { height: 600, width: 800 }, { projection }) }, 800, 600);
  for (let row = 0; row < 2; row += 1) {
    const place = fitted.projectPosition({ x: x[row]!, y: data.y.lat[row]! }, data.y.height[row]);
    assert.ok(place.visible && place.x >= 31 && place.x <= 769 && place.y >= 31 && place.y <= 569, JSON.stringify({ place, projection, width }));
  }
}

// An area can cross the antimeridian.
{
  const domain = calculateMapDomain(
    { ids: [], x: Float64Array.of(170, 175, -175, Number.NaN), y: { lat: Float64Array.of(1, 2, 3, 4) } },
    { layers: [{ type: 'point', yKey: 'lat' }] },
  );
  assert.deepEqual(domain, { x: { max: 185, min: 170 }, y: { max: 3, min: 1 } });
  near(lonToUnits(185) - lonToUnits(170), 15 / 360 * 2 ** 32, 1);
}

// The area of the data has whole strokes, and nothing that no layer draws.
{
  const data = {
    ids: [], x: Float64Array.of(8.5, 8.6, Number.NaN), y: {
      angle: Float64Array.of(90, 0, 0), high: Float64Array.of(100, 9000, 9000), lat: Float64Array.of(47, 80, 47),
      length: Float64Array.of(10_000, 0, 10), toLat: Float64Array.of(47.1, Number.NaN, 47), toLon: Float64Array.of(8.4, -122, 8),
    },
  };
  const segment = calculateMapDomain(data, { layers: [{ altitudeKey: 'high', endXKey: 'toLon', endYKey: 'toLat', type: 'segment', yKey: 'lat' }] });
  assert.deepEqual(segment, { altitude: 100, x: { max: 8.5, min: 8.4 }, y: { max: 47.1, min: 47 } });
  const ray = calculateMapDomain(data, { layers: [{ altitudeKey: 'high', angleKey: 'angle', lengthKey: 'length', type: 'ray', yKey: 'lat' }] })!;
  assert.equal(ray.altitude, 100);
  near(ray.x.min, 8.5, 1e-9);
  near(ray.x.max, 8.5 + 10_000 / 111_195 / Math.cos(47 * Math.PI / 180), 1e-3);
  // A long ray bends towards a pole and back, wherever it starts and turns.
  for (const [lat, angle, length] of [[55, 30, 8e6], [-40, 100, 9e6], [10, 200, 15e6], [60, 270, 5e6], [30, 45, 25e6], [20, 10, 39e6]] as const) {
    const long = { ids: [], x: Float64Array.of(0), y: { angle: Float64Array.of(angle), lat: Float64Array.of(lat) } };
    const { y } = calculateMapDomain(long, { layers: [{ angleKey: 'angle', length, type: 'ray', yKey: 'lat' }] })!;
    const way = Array.from({ length: 4001 }, (_, step) => movePosition({ x: 0, y: lat }, angle, length * step / 4000).y);
    near(y.max, Math.max(...way), 0.01);
    near(y.min, Math.min(...way), 0.01);
  }
  // The same positions without the marks of the strokes count for points.
  assert.equal(calculateMapDomain(data, { layers: [{ type: 'point', yKey: 'lat' }] })!.y.max, 80);
}

// Rows that arrive one after the other end up in the same area.
{
  let state = 3;
  const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;
  const spec: MapPlotSpec = { layers: [{ type: 'point', yKey: 'lat' }, { type: 'point', xKey: 'to', yKey: 'lat' }] };
  const count = 3_000;
  const pick = (from: number, size: number, isLost: (row: number) => boolean) =>
    Float64Array.from({ length: count }, (_, row) => (isLost(row) ? [Number.NaN, Infinity, 95][row % 3]! : from + random() * size * (0.2 + row / count)));
  const [lat, to, x] = [pick(40, 9, (row) => row % 50 === 7), pick(-3, 20, (row) => row % 80 === 11), pick(2, 9, (row) => row % 90 === 13 && row % 3 !== 2)];
  let area: MapBounds | null = null;
  for (let from = 0, size = 1; from < count; from += size, size = 1 + Math.floor(random() * 90)) {
    const cut = (values: Float64Array, start: number) => values.subarray(start, from + size);
    area = extendMapDomain(area, { ids: [], x: cut(x, from), y: { lat: cut(lat, from), to: cut(to, from) } }, spec);
    assert.deepEqual(area, calculateMapDomain({ ids: [], x: cut(x, 0), y: { lat: cut(lat, 0), to: cut(to, 0) } }, spec));
  }
}

// Rows behind the end of a mask are hidden, however many there are and whatever was measured before.
{
  const spec: MapPlotSpec = { layers: [
    { altitudeKey: 'height', type: 'point', yKey: 'lat' }, { endXKey: 'toX', endYKey: 'toY', type: 'segment', yKey: 'lat' }, { angleKey: 'angle', length: 1000, type: 'ray', yKey: 'lat' },
  ] };
  for (const count of [300, 4_096, 40_003]) {
    const cut = (end: number, activeMask?: Uint32Array) => {
      const create = (read: (row: number) => number) => Float64Array.from({ length: end }, (_, row) => read(row));
      const step = 40 / count;
      return {
        activeMask, ids: [], x: create((row) => row * step), y: {
          angle: create((row) => row % 360), height: create((row) => row), lat: create((row) => row * step), toX: create((row) => row * step + 1), toY: create((row) => row * step + 1),
        },
      };
    };
    for (const words of [0, 1, 7]) {
      calculateMapDomain(cut(count), spec);
      const mask = new Uint32Array(words).fill(0xffff_ffff);
      const shown = calculateMapDomain(cut(count, mask), spec);
      assert.deepEqual(shown, words === 0 ? null : calculateMapDomain(cut(words * 32), spec), `${count} rows, ${words} words`);
    }
  }
}

// A globe keeps places near the poles apart, and a flat map ends before them.
{
  const { x, y } = encodePositions([10, 10, 10, 10, 10], [85, 86, 88, 89.9, -89]);
  assert.ok(y[0]! > y[1]! && y[1]! > y[2]! && y[2]! > y[3]!);
  for (const viewport of [{ center: { x: 40, y: 85 }, zoom: -1 }, { center: { x: 0, y: -85 }, zoom: -1 }]) {
    const camera = new MapCamera({ projection: 'globe', viewport }, 800, 600);
    // Along a meridian a degree is always as long on the ground.
    const pole = camera.projectPosition({ x: 10, y: 90 * Math.sign(viewport.center.y) });
    for (const row of viewport.center.y > 0 ? [1, 2, 3] : [4]) {
      const latitude = [85, 86, 88, 89.9, -89][row]!;
      assert.ok(camera.project(x[row]!, y[row]!));
      const { x: px, y: py } = camera;
      const back = camera.unprojectPosition(px, py)!;
      near(back.y, latitude, 1e-3);
      near(back.x, 10, 0.1);
      const distance = Math.hypot(px - pole.x, py - pole.y);
      near(distance / camera.radiusPx, (90 - Math.abs(latitude)) * Math.PI / 180, 0.004);
    }
  }
  const flat = new MapCamera({ viewport: { center: { x: 0, y: 84 }, zoom: 3 } }, 800, 600);
  near(flat.projectPosition({ x: 0, y: 89 }).y, flat.projectPosition({ x: 0, y: 85.0511 }).y, 0.5);
}

// The visible area ends at the horizon, and next to a globe it is the front of it.
{
  const getBounds = (state: MapCameraState) => getVisibleMapBounds(new MapCamera(state, 1000, 700))!;
  const tilted = getBounds({ viewport: { center: { x: 11.5, y: 48.1 }, pitch: 80, zoom: 14 } });
  assert.ok(tilted.y.min < 48.1 && tilted.y.max > 48.12 && tilted.y.max < 48.6);
  assert.deepEqual(getBounds({ projection: 'globe', viewport: { center: { x: 11.5, y: 48.1 }, zoom: 1 } }).x, { max: 180, min: -180 });
  const camera = new MapCamera({ projection: 'globe', viewport: { center: { x: 170, y: 0 }, zoom: 1 } }, 1000, 700);
  const world = getVisibleMapBounds(camera)!;
  for (const [bound, inside] of [[world.x.max, -1], [world.x.min, 1]] as const) {
    assert.equal(camera.projectPosition({ x: bound + inside, y: 0 }).visible, true);
    assert.equal(camera.projectPosition({ x: bound - inside, y: 0 }).visible, false);
  }
  near(world.y.max, -world.y.min, 1e-9);
  assert.equal(camera.projectPosition({ x: 170, y: world.y.max - 1 }).visible, true);
  assert.equal(camera.projectPosition({ x: 170, y: world.y.max + 1 }).visible, false);
}

// The ground beyond 85 degrees is visible, and an area there fits, but only on a globe.
{
  const camera = new MapCamera({ projection: 'globe', viewport: { center: { x: 0, y: 85 }, zoom: 4 } }, 1000, 700);
  const { y } = getVisibleMapBounds(camera)!;
  near(y.max, camera.unprojectPosition(500, 0)!.y, 0.3);
  assert.ok(y.max > 86);
  assert.ok(getVisibleMapBounds(new MapCamera({ viewport: { center: { x: 0, y: 85 }, zoom: 4 } }, 1000, 700))!.y.max < 85.06);
  for (const bounds of [
    { x: { max: 20, min: 20 }, y: { max: 89, min: 89 } }, { x: { max: 60, min: -60 }, y: { max: 89, min: 80 } },
    { x: { max: 20, min: 0 }, y: { max: -84, min: -89.9 } }, { x: { max: 30, min: 0 }, y: { max: 85, min: 40 } },
  ]) {
    const viewport = fitMapBounds(bounds, { height: 700, width: 1000 }, { projection: 'globe' });
    const fitted = new MapCamera({ projection: 'globe', viewport }, 1000, 700);
    for (const x of [bounds.x.min, bounds.x.max]) for (const latitude of [bounds.y.min, bounds.y.max]) {
      const place = fitted.projectPosition({ x, y: latitude });
      assert.ok(place.visible && place.x >= 31 && place.x <= 969 && place.y >= 31 && place.y <= 669, JSON.stringify({ bounds, place, viewport }));
    }
  }
}

// A globe turns away the edges of a wide area until they are visible, but leaves the whole world alone.
{
  const size = { height: 700, width: 1000 };
  const viewport = fitMapBounds({ x: { max: 80, min: -80 }, y: { max: 0, min: 0 } }, size, { projection: 'globe' });
  const camera = new MapCamera({ projection: 'globe', viewport }, 1000, 700);
  for (const x of [-80, 80]) assert.equal(camera.projectPosition({ x, y: 0 }).visible, true);
  const world = { x: { max: 180, min: -180 }, y: { max: 75, min: -60 } };
  assert.deepEqual(fitMapBounds(world, size, { projection: 'globe' }), fitMapBounds(world, size));
}

// Every visible place around a pole is inside of the visible area, however the globe is turned.
for (const bearing of [0, 25, 60, 140]) for (const y of [60, 70, -78]) for (const zoom of [2.5, 3, 4]) {
  const camera = new MapCamera({ projection: 'globe', viewport: { bearing, center: { x: 0, y }, zoom } }, 1000, 700);
  const bounds = getVisibleMapBounds(camera)!;
  for (let place = 0; place < 2000; place += 1) {
    const position = { x: place * 7.3 % 360 - 180, y: Math.sign(y) * (90 - place % 41 * 0.5) };
    const { visible, x, y: top } = camera.projectPosition(position);
    if (!visible || x < 0 || x > 1000 || top < 0 || top > 700) continue;
    assert.ok(position.y <= bounds.y.max && position.y >= bounds.y.min, JSON.stringify({ bearing, bounds, position, y, zoom }));
  }
}

// Also of a tilted globe on its way to a flat map.
for (const zoom of [11.05, 11.1, 11.3, 11.6, 11.9]) for (const pitch of [60, 67, 69, 75, 80]) for (const bearing of [0, 30, 135]) for (const y of [0, 48, -70]) {
  const camera = new MapCamera({ projection: 'globe', viewport: { bearing, center: { x: 0, y }, pitch, zoom } }, 1200, 800);
  const bounds = getVisibleMapBounds(camera)!;
  const top = Math.max(0, camera.horizonY);
  for (let place = 0; place < 2000; place += 1) {
    const ground = camera.unprojectPosition(place * 37 % 1201, top + place * 0.17 % (800 - top));
    if (ground === null) continue;
    const isInside = ground.y <= bounds.y.max && ground.y >= bounds.y.min &&
      [0, 360, -360].some((turn) => ground.x + turn >= bounds.x.min && ground.x + turn <= bounds.x.max);
    assert.ok(isInside, JSON.stringify({ bearing, bounds, ground, pitch, y, zoom }));
  }
}

// A flat map shows the last meters before its edge at their place.
{
  const camera = new MapCamera({ viewport: { center: { x: 20, y: 85.05 }, zoom: 16 } }, 1000, 700);
  near(camera.projectPosition({ x: 20, y: 85.05 }).y, 350, 0.01);
  const back = camera.unprojectPosition(500, 100)!;
  near(camera.projectPosition(back).y, 100, 0.01);
}

// A measured distance stays on the copy of the world below the pointer.
{
  const camera = new MapCamera({ viewport: { center: { x: 0, y: 20 }, zoom: 0 } }, 1200, 700);
  const measure = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const measured = createMapMeasurement(camera.unprojectPosition(from.x, from.y)!, camera.unprojectPosition(to.x, to.y)!);
    return getMeasuredPath(camera, measured, findMeasuredCopy(camera, measured, to));
  };
  for (const [from, to] of [[850, 870], [870, 850], [340, 360], [1000, 1040]] as const) {
    const path = measure({ x: from, y: 300 }, { x: to, y: 300 });
    assert.ok(path.length > 2);
    near(path[0]!.x, from, 0.01);
    near(path.at(-1)!.x, to, 0.01);
    for (const [index, { x }] of path.entries()) if (index > 0) assert.ok(Math.abs(x - path[index - 1]!.x) < 3);
  }
}

// A drag into the sky stops at the horizon instead of going back to its start.
{
  const camera = new MapCamera({ viewport: { center: { x: 11.5, y: 48.1 }, pitch: 80, zoom: 14 } }, 800, 600);
  const drag = (y: number) => moveMapViewport(camera, { from: { x: 400, y: 400 }, to: { x: 400, y } }).center.y;
  assert.ok(drag(300) < 48.1 && drag(5) < drag(300));
  assert.equal(drag(5), drag(0));
}
