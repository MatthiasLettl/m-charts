import assert from 'node:assert/strict';
import { GRID_SIZE, openTouchedWays } from '../../packages/m-charts/src/m-map/core/touchedWays.ts';
import { createPolygonGrid } from '../../packages/m-charts/src/xy-plot/core/polygonGrid.ts';
import { isPointInPolygon } from '../../packages/m-charts/src/xy-plot/core/selection.ts';

const WORLD = 2 ** 32;
let seed = 3;
const random = () => ((seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b_3c6d) + 0x9e37_79b9 | 0) >>> 0) / WORLD;

/** Corners around the origin, with a radius for each angle. */
const createShape = (corners: number, size: number, radius: (angle: number) => number) => Array.from({ length: corners }, (_, corner) => {
  const angle = (corner + 0.5) / corners * Math.PI * 2;
  return { x: Math.cos(angle) * radius(angle) * size, y: Math.sin(angle) * radius(angle) * size };
});
const shapes = {
  box: createShape(4, 3e8, () => 1),
  flower: createShape(200, 2e8, (angle) => 1 + 0.4 * Math.sin(5 * angle)),
  needle: [{ x: -4e8, y: -1e6 }, { x: 4e8, y: 3e5 }, { x: -4e8, y: 1e6 }],
  small: createShape(60, 900, (angle) => 1 + 0.8 * Math.sin(3 * angle)),
  spiral: [...createShape(150, 3e8, (angle) => angle / 7 + 0.05), ...createShape(150, 3e8, (angle) => angle / 7).reverse()],
  world: createShape(8, WORLD * 0.6, () => 1),
};
const rowCount = 8192;

// What the kernel says is right, and only a few rows next to a side are left for the exact test.
for (const [name, points] of Object.entries(shapes)) {
  const size = Math.max(...points.map(({ x }) => Math.abs(x)));
  for (const wayLength of [size * 0.01, size * 0.03, size * 3, WORLD * 0.4]) {
    for (const [originX, originY] of [[1_234_567, 2 ** 31], [WORLD - 5, 2 ** 31 + 99]] as const) {
      const copies = [0, -WORLD, WORLD];
      const outline = { grid: createPolygonGrid(points, GRID_SIZE)!, originX, originY };
      const [touched, plain] = [openTouchedWays(outline), openTouchedWays(outline, false)];
      const { found, open, points: rows, ways, x, y } = touched;
      const spread = Math.min(WORLD * 0.49, size * 1.5);
      for (let row = 0; row <= rowCount; row += 2) {
        // Both ends of a way through a place near the shape.
        const [left, top, angle, share] = [(random() * 2 - 1) * spread, (random() * 2 - 1) * spread, random() * Math.PI * 2, random()];
        for (const [index, steps] of [[row, -share * wayLength], [row + 1, (1 - share) * wayLength]] as const) {
          x[index] = originX + left + Math.cos(angle) * steps;
          y[index] = Math.min(WORLD - 1, Math.max(0, originY + top + Math.sin(angle) * steps));
        }
      }
      for (let word = 0; word < rowCount / 32; word += 1) [rows[word], ways[word]] = [random() * WORLD, random() * WORLD];
      touched.find(rowCount);
      for (const key of ['points', 'ways', 'x', 'y'] as const) plain[key].set(touched[key]);
      plain.find(rowCount);
      assert.deepEqual([plain.open.subarray(0, rowCount / 32), plain.found.some(Boolean)], [rows.subarray(0, rowCount / 32), false]);
      let [openCount, touchCount] = [0, 0];
      const has = (words: Uint32Array, row: number) => (words[row >>> 5]! >>> (row & 31) & 1) === 1;
      for (let row = 0; row < rowCount; row += 1) {
        const next = has(ways, row) ? row + 1 : row;
        const isTouched = has(rows, row) && copies.some((copy) => {
          const from = { x: ((x[row]! - originX) | 0) + copy, y: y[row]! - originY };
          const to = { x: from.x + ((x[next]! - x[row]!) | 0), y: y[next]! - originY };
          return isPointInPolygon(from, points) || isPointInPolygon(to, points) || points.some((corner, index) => {
            const end = points[(index + 1) % points.length]!;
            const side = (a: typeof from, b: typeof from, c: typeof from) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
            return side(corner, end, from) !== side(corner, end, to) && side(from, to, corner) !== side(from, to, end);
          });
        });
        touchCount += Number(isTouched);
        openCount += Number(has(open, row));
        if (!has(open, row)) assert.equal(has(found, row), isTouched, `${name}, ways of ${wayLength}, row ${row}`);
      }
      assert.ok(touchCount > 50 && openCount < rowCount * 0.03, `${name}, ways of ${wayLength}: ${openCount} open and ${touchCount} touched rows`);
    }
  }
}
