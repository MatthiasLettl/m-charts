import assert from 'node:assert/strict';
import { lookupMapRow } from '../../packages/m-charts/src/m-map/core/lookup.ts';
import { latToRowUnits, lonToUnits, WORLD_UNITS } from '../../packages/m-charts/src/m-map/core/mercator.ts';
import { MapScene } from '../../packages/m-charts/src/m-map/core/scene.ts';
import { resolveMapSpec } from '../../packages/m-charts/src/m-map/core/spec.ts';
import { createReachTest } from '../../packages/m-charts/src/m-map/core/strokeReach.ts';
import { getPieceUnits, StrokeTrace } from '../../packages/m-charts/src/m-map/core/strokeTrace.ts';
import type { MapColumns, MapRayLayer, MapSegmentLayer } from '../../packages/m-charts/src/m-map/core/types.ts';

let seed = 11;
const random = () => ((seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b_3c6d) + 0x9e37_79b9 | 0) >>> 0) / 2 ** 32;
const count = 400;
const ray: MapRayLayer = { angleKey: 'angle', lengthKey: 'meters', type: 'ray', yKey: 'lat' };
const segment: MapSegmentLayer = { endXKey: 'endLon', endYKey: 'endLat', type: 'segment', yKey: 'lat' };

const createScene = (columns: MapColumns, layer: MapRayLayer | MapSegmentLayer, projection: 'globe' | 'mercator', zoom = 3, center = { x: 0, y: 0 }) => {
  const scene = new MapScene({ columns, spec: resolveMapSpec({ layers: [layer], projection }) }, { projection, viewport: { bearing: 0, center, pitch: 0, zoom } });
  scene.resize(800, 600, 1);
  scene.finishOrders();
  scene.getFrame(false);
  return scene;
};
const createRows = (rows: number, getRow: (row: number) => readonly number[]): MapColumns => {
  const values = Array.from({ length: rows }, (_, row) => getRow(row));
  const [x, lat, angle, meters, endLon, endLat] = Array.from({ length: 6 }, (_, index) => Float64Array.from(values, (value) => value[index]!));
  return { ids: [], x: x!, y: { angle: angle!, endLat: endLat!, endLon: endLon!, lat: lat!, meters: meters! } };
};

// No stroke whose pieces touch an area is left out, and most of the others are.
for (const [name, layer, maxMeters] of [['long rays', ray, 1.5e7], ['rays', ray, 5e5], ['short rays', ray, 6e4], ['segments', segment, 0]] as const) {
  let [touched, passed, kept] = [0, 0, 0];
  for (let round = 0; round < 120; round += 1) {
    const place = { x: random() * 1000 - 500, y: (random() * 2 - 1) * (round % 10 === 0 ? 90 : 75) };
    const spread = round % 3 === 0 ? 0 : 10 ** (random() * 3 - 1.5);
    const columns = createRows(count, () => {
      const [x, y] = [Math.min(540, Math.max(-540, place.x + (random() - 0.5) * spread)), Math.min(90, Math.max(-90, place.y + (random() - 0.5) * spread))];
      return [x, y, random() * 720 - 360, random() ** 2 * maxMeters, x + (random() - 0.5) * 40, Math.min(90, Math.max(-90, y + (random() - 0.5) * 40))];
    });
    for (const projection of ['mercator', 'globe'] as const) {
      const state = createScene(columns, layer, projection).getLayers()[0]!;
      const { ends, order: { positions } } = state;
      const trace = new StrokeTrace();
      const pieceUnits = projection === 'globe' ? getPieceUnits(2000) : Infinity;
      const setTrace = (row: number) => {
        const [x, y] = [positions.x[row]!, positions.y[row]!];
        if (layer === ray) trace.setRay(ray, columns, row, positions, ends!, pieceUnits);
        else trace.setLine(x, y, ends!.x[row]!, ends!.y[row]!, pieceUnits);
        return [x, y] as const;
      };
      let size = 10 ** (random() * 4 + 4.5);
      let [originX, originY] = [Math.floor(lonToUnits(place.x + (random() - 0.5) * 60)) >>> 0, Math.floor(latToRowUnits(Math.max(-85, Math.min(85, place.y + (random() - 0.5) * 20))))];
      if (round % 2 === 0) {
        // A small area in the middle of a piece, which is the furthest away from the exact way.
        const [x, y] = setTrace(Math.floor(random() * count));
        const index = 1 + Math.floor(random() * (trace.count - 1));
        size = 10 ** (random() * 3 + 1);
        [originX, originY] = [Math.floor(x + (trace.x[index]! + trace.x[index - 1]!) / 2) >>> 0, Math.floor(y + (trace.y[index]! + trace.y[index - 1]!) / 2)];
      }
      const area = { maxX: size * random(), maxY: size * random(), minX: -size * random(), minY: -size * random() };
      const isNear = createReachTest(state, columns, area, { originX, originY })!;
      for (let row = 0; row < count; row += 1) {
        const [x, y] = setTrace(row);
        const touches = [-2, -1, 0, 1, 2].some((copy) => {
          const [left, top] = [((x - originX) | 0) + copy * WORLD_UNITS, y - originY];
          for (let index = 1; index < trace.count; index += 1) {
            // Cuts the piece at every side of the area.
            let [from, to] = [0, 1];
            const [ax, ay] = [left + trace.x[index - 1]!, top + trace.y[index - 1]!];
            const [wayX, wayY] = [left + trace.x[index]! - ax, top + trace.y[index]! - ay];
            for (const [way, room] of [[-wayX, ax - area.minX], [wayX, area.maxX - ax], [-wayY, ay - area.minY], [wayY, area.maxY - ay]] as const) {
              if (way === 0) { if (room < 0) from = 2; } else if (way < 0) from = Math.max(from, room / way); else to = Math.min(to, room / way);
            }
            if (from <= to) return true;
          }
          return false;
        });
        if (touches) {
          touched += 1;
          assert.ok(isNear(row), `${name} ${projection} round ${round} row ${row}`);
        } else if (isNear(row)) kept += 1;
        else passed += 1;
      }
    }
  }
  assert.ok(touched > 300, `${name}: ${touched} touch`);
  // Areas next to a pole and rays far around the world get no quick answer.
  assert.ok(kept < passed * 0.15, `${name}: ${kept} kept, ${passed} passed`);
}

// Thousands of strokes from one place: the closest one is the same as with a look at each of them alone.
for (const [layer, projection] of [[ray, 'mercator'], [ray, 'globe'], [segment, 'mercator'], [segment, 'globe']] as const) {
  const center = { x: 11.6, y: 48.2 };
  const values = Array.from({ length: 5000 }, () => [11.5, 48.1, random() * 360, random() * 3e5, 11.5 + (random() - 0.5) * 6, 48.1 + (random() - 0.5) * 6]);
  const columns = createRows(values.length, (row) => values[row]!);
  const scene = createScene(columns, layer, projection, 6, center);
  for (const [x, y] of [[391, 316], [400, 300], [450, 200], [300, 420]] as const) {
    const hit = lookupMapRow(scene, columns, { source: 'hover', x, y })!;
    const own = createRows(1, () => values[hit.sourcePointIndex]!);
    const alone = lookupMapRow(createScene(own, layer, projection, 6, center), own, { source: 'hover', x, y })!;
    assert.ok(Math.abs(alone.distancePx - hit.distancePx) < 1e-6 && Math.abs(alone.canvasPoint.canvasX - hit.canvasPoint.canvasX) < 1e-6);
    const distance = Math.hypot(hit.canvasPoint.canvasX - x, hit.canvasPoint.canvasY - y);
    for (let row = 0; row < values.length; row += 97) {
      const other = createRows(1, () => values[row]!);
      const found = lookupMapRow(createScene(other, layer, projection, 6, center), other, { source: 'hover', x, y });
      if (found !== null) assert.ok(Math.hypot(found.canvasPoint.canvasX - x, found.canvasPoint.canvasY - y) >= distance - 1e-6, `row ${row}`);
    }
  }
}

// A ray from a row beyond 360 degrees can end beyond 540, where the map repeats.
{
  const columns = createRows(3, (row) => [[539.9, 179.9, 426.8][row]!, [10, 10, -90][row]!, [90, 90, -194][row]!, 700_000]);
  const { ends } = createScene(columns, ray, 'mercator').getLayers()[0]!;
  assert.equal(ends!.valid, null);
  assert.ok(Math.abs((ends!.x[0]! - ends!.x[1]!) | 0) < 4 && ends!.y[0] === ends!.y[1]);
}

console.log('map stroke reach: ok');
