import assert from 'node:assert/strict';

import type { MapCameraState } from '../../packages/m-charts/src/m-map/core/camera.ts';
import { WORLD_UNITS } from '../../packages/m-charts/src/m-map/core/mercator.ts';
import { MapScene } from '../../packages/m-charts/src/m-map/core/scene.ts';
import { createScreenBounds } from '../../packages/m-charts/src/m-map/core/screenBounds.ts';
import { selectMapRows } from '../../packages/m-charts/src/m-map/core/selection.ts';
import { resolveMapSpec } from '../../packages/m-charts/src/m-map/core/spec.ts';
import { StrokeProjection } from '../../packages/m-charts/src/m-map/core/strokeGeometry.ts';
import type { MapColumns, MapLayerSpec } from '../../packages/m-charts/src/m-map/core/types.ts';

let state = 11;
/** Without the gaps that simpler generators leave between pairs of numbers. */
function random(): number {
  let value = state = (state + 0x6d2b_79f5) | 0;
  value = Math.imul(value ^ value >>> 15, value | 1);
  value ^= value + Math.imul(value ^ value >>> 7, value | 61);
  return ((value ^ value >>> 14) >>> 0) / 2 ** 32;
}

const [width, height] = [800, 600];
/** Next to one of the rows. */
const createView = (projection: 'globe' | 'mercator', zoom: number, pitch: number): MapCameraState => {
  const row = Math.floor(random() * count);
  const center = { x: (longitude[row]! + 540) % 360 - 180, y: Math.min(80, Math.max(-80, latitude[row]!)) };
  return { projection, viewport: { bearing: random() * 360 - 180, center, pitch, zoom } };
};
const views: Readonly<Record<string, () => MapCameraState>> = {
  'a flat map': () => createView('mercator', random() * 8, random() * 40),
  'a globe': () => createView('globe', random() * 5, random() * 60),
  'a view up to the horizon': () => createView('mercator', 1 + random() * 8, 60 + random() * 25),
  'the way from a globe to a flat map': () => createView('globe', 5 + random(), random() * 60),
};

/** Paths over the world, some of them over a pole or the antimeridian, and a few rows that jump. */
const count = 12_000;
const longitude = new Float64Array(count);
const latitude = new Float64Array(count);
const altitude = new Float32Array(count);
for (let row = 0, angle = 0; row < count; row += 1) {
  if (row % 400 === 0) {
    [longitude[row], latitude[row], angle] = [random() * 360 - 180, random() * 180 - 90, random() * Math.PI * 2];
  } else {
    angle += random() - 0.5;
    const step = row % 97 === 0 ? 20 : 0.2;
    longitude[row] = longitude[row - 1]! + Math.cos(angle) * step;
    latitude[row] = Math.min(90, Math.max(-90, latitude[row - 1]! + Math.sin(angle) * step));
  }
  altitude[row] = (row % 400) * 30;
}
const series = Uint32Array.from({ length: count }, (_, row) => Math.floor(row / 400));
const activeMask = Uint32Array.from({ length: count / 32 }, (_, word) => (word % 5 === 0 ? random() * 2 ** 32 : 0xffff_ffff));

interface Place { readonly x: number; readonly y: number }
const isInside = ({ x, y }: Place, outline: readonly Place[]) => outline.reduce((inside, point, index) => {
  const last = outline[(index + outline.length - 1) % outline.length]!;
  return (point.y > y) !== (last.y > y) && x < (last.x - point.x) * (y - point.y) / (last.y - point.y) + point.x ? !inside : inside;
}, false);
const touches = (from: Place, to: Place, outline: readonly Place[]) => isInside(from, outline) || isInside(to, outline) || outline.some((corner, index) => {
  const next = outline[(index + 1) % outline.length]!;
  const side = (a: Place, b: Place, c: Place) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  return side(corner, next, from) !== side(corner, next, to) && side(from, to, corner) !== side(from, to, next);
});

// A lasso on the screen finds the same rows as a look at every single one, whatever the view.
for (const [name, create] of Object.entries(views)) {
  let [found, skipped] = [0, 0];
  for (let round = 0; round < 24; round += 1) {
    const camera = create();
    const connectGaps = round % 8 > 3;
    const layer = { connectGaps, ...(round % 3 !== 0 && { altitudeKey: 'altitude' }), type: round % 2 === 0 ? 'line' : 'point', yKey: 'latitude' } as MapLayerSpec;
    const columns: MapColumns = { ids: [], series, x: longitude, y: { altitude, latitude }, ...(round % 4 > 1 && { activeMask }) };
    const scene = new MapScene({ columns, spec: resolveMapSpec({ layers: [layer], projection: camera.projection! }) }, camera);
    scene.resize(width, height, 1);
    const [centerX, centerY, size, corners] = [random() * width, random() * height, 40 + random() * 300, 3 + Math.floor(random() * 30)];
    const outline = Array.from({ length: corners }, (_, index) => {
      const radius = size * (0.5 + random() / 2);
      return { x: centerX + Math.cos(index / corners * Math.PI * 2) * radius, y: centerY + Math.sin(index / corners * Math.PI * 2) * radius };
    });
    const selected = selectMapRows(scene, columns, { kind: 'screen', points: outline });
    const isActive = (row: number) => columns.activeMask === undefined || (activeMask[row >>> 5]! >>> (row & 31) & 1) === 1;

    const { camera: own } = scene;
    const { positions: { x, y } } = scene.getLayers()[0]!.order;
    // As many worlds next to each other as a map shows up to its horizon.
    const copies = own.globeness > 0 ? [0] : [-2, -1, 0, 1, 2];
    const projections = copies.map((copy) => new StrokeProjection(own, columns, copy));
    const toAltitude = (row: number) => (layer.altitudeKey === undefined ? 0 : altitude[row]!);
    for (let row = 0; row < count; row += 1) {
      let isFound = copies.some((copy) => own.projectDelta(((x[row]! - own.originX) | 0) + copy * WORLD_UNITS, y[row]! - own.originY, toAltitude(row)) && isInside(own, outline));
      let next = row + 1;
      while (connectGaps && next < count && !isActive(next)) next += 1;
      if (layer.type === 'line' && isActive(row) && isActive(next) && series[row] === series[next]) {
        isFound ||= projections.some((projection) => projection.visitWay(x[row]!, y[row]!, toAltitude(row), x[next]!, y[next]!, toAltitude(next), () => (
          touches({ x: projection.ax, y: projection.ay }, { x: projection.bx, y: projection.by }, outline)
        )));
      }
      const isSelected = (selected[row >>> 5]! >>> (row & 31) & 1) === 1;
      if (layer.type === 'line' && !isActive(row)) continue;
      found += Number(isFound);
      assert.equal(isSelected, isFound, `${name}, round ${round}, ${layer.type} row ${row}, ${JSON.stringify(camera)}`);
    }

    // The bounds of a box hold for all places in it.
    const getBounds = createScreenBounds(own, [0, 12_000]);
    for (let box = 0; box < 300; box += 1) {
      const [boxWidth, boxHeight] = [random() ** 6 * WORLD_UNITS / 4, random() ** 6 * WORLD_UNITS / 4];
      const minX = (random() - 0.5) * (WORLD_UNITS - 2 * boxWidth) - boxWidth / 2;
      const minY = random() * (WORLD_UNITS - 1 - boxHeight) - own.originY;
      const bounds = getBounds(minX, minY, minX + boxWidth, minY + boxHeight);
      if (bounds === 'unknown') continue;
      skipped += 1;
      for (let place = 0; place < 20; place += 1) {
        const isVisible = own.projectDelta(minX + random() * boxWidth, minY + random() * boxHeight, random() * 12_000);
        assert.equal(isVisible, bounds !== 'outside', name);
        if (bounds !== 'outside') assert.ok(own.x >= bounds.minX && own.x <= bounds.maxX && own.y >= bounds.minY && own.y <= bounds.maxY, `${name}: ${own.x}, ${own.y} in ${JSON.stringify(bounds)}`);
      }
    }
  }
  assert.ok(found > 100 && skipped > 4_000, `${name}: ${found} rows and ${skipped} boxes`);
}
