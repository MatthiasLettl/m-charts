import assert from 'node:assert/strict';

import { findNearerOrigin, getNarrowestYRanges } from '../../packages/m-charts/src/m-scatter/core/nearOrigin.js';

const year = 365 * 864e5;
const start = 1.7e12;
const view = { max: start + 0.9 * year + 1000, min: start + 0.9 * year };
// The whole year is fine from its start, and a second in it is not.
assert.equal(findNearerOrigin({ max: start + year, min: start }, start, 4000), undefined);
const near = findNearerOrigin(view, start, 1000)!;
assert.ok(near > view.min && near < view.max);
// The new origin holds for the view, deeper ones in it, wider ones around it and those nearby.
assert.equal(findNearerOrigin(view, near, 8000), undefined);
assert.equal(findNearerOrigin({ max: near + 1.5, min: near + 1 }, near, 4000), undefined);
assert.equal(findNearerOrigin({ max: start + year, min: start }, near, 4000), undefined);
assert.equal(findNearerOrigin({ max: view.max + 1e6, min: view.min + 1e6 }, near, 1000), undefined);
// Positions drawn from it are exact to a fraction of a pixel.
for (const value of [view.min, view.min + 123.4, view.max]) {
  const drawn = (Math.fround(value - near) - Math.fround(view.min - near)) * 4000 / (view.max - view.min);
  assert.ok(Math.abs(drawn - (value - view.min) * 4000 / (view.max - view.min)) < 0.25);
}
for (const range of [{ max: Number.NaN, min: 0 }, { max: 3, min: 3 }, { max: Infinity, min: 0 }]) {
  assert.equal(findNearerOrigin(range, 1e9, 1000), undefined);
}
// Plots with the same column share the origin of the narrowest view.
const ranges = getNarrowestYRanges(
  [{ plotId: 'a', yKey: 'y' }, { plotId: 'b', yKey: 'y' }, { plotId: 'c', yKey: 'z' }, { plotId: 'd', yKey: 'none' }],
  { x: view, yByPlot: { a: { max: 10, min: 0 }, b: { max: 7, min: 6 }, c: { max: 1, min: 0 } } },
);
assert.deepEqual([...ranges], [['y', { max: 7, min: 6 }], ['z', { max: 1, min: 0 }]]);
