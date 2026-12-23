import assert from 'node:assert/strict';

import { MapCamera, type MapCameraState } from '../../packages/m-charts/src/m-map/core/camera.ts';
import {
  encodePositions, latToUnits, lonToUnits, measureBearing, measureDistance, movePosition, unitsToLat, unitsToLon,
} from '../../packages/m-charts/src/m-map/core/mercator.ts';
import {
  calculateMapDomain, fitMapBounds, getVisibleMapBounds, interpolateMapViewport, moveMapViewport, zoomMapToRectangle,
} from '../../packages/m-charts/src/m-map/core/viewport.ts';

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

// An area can cross the antimeridian.
{
  const domain = calculateMapDomain(
    { ids: [], x: Float64Array.of(170, 175, -175, Number.NaN), y: { lat: Float64Array.of(1, 2, 3, 4) } },
    { layers: [{ type: 'point', yKey: 'lat' }] },
  );
  assert.deepEqual(domain, { x: { max: 185, min: 170 }, y: { max: 3, min: 1 } });
  near(lonToUnits(185) - lonToUnits(170), 15 / 360 * 2 ** 32, 1);
}
