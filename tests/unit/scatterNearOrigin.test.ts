import assert from 'node:assert/strict';

import { findNearerOrigin, findOriginMoves } from '../../packages/m-charts/src/m-scatter/core/nearOrigin.js';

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
// Plots with the same column share an origin that is fine for all of them.
const column = {};
const createUser = (min: number, size: number, origin = 0) => ({ column, origin, range: { max: min + size, min }, sizePx: 1000 });
const [wide, deep, deeper] = [createUser(0, 2e9), createUser(1e9, 1), createUser(1e9 + 0.2, 0.1)];
const [shared, ...others] = findOriginMoves([wide, deep, deeper]);
assert.deepEqual(others, []);
assert.equal(shared!.isReplaced, true);
assert.deepEqual(shared!.users, [wide, deep, deeper]);
assert.equal(shared!.origin, 1e9 + 0.25);
assert.deepEqual(findOriginMoves([wide, createUser(1, 2)]), []);
// The others keep theirs when a plot is deep in another place.
const near0 = createUser(0, 2);
const [own, ...rest] = findOriginMoves([near0, deep, deeper]);
assert.deepEqual(rest, []);
assert.equal(own!.isReplaced, false);
assert.deepEqual(own!.users, [deep, deeper]);
// Neither place is fine from a third one.
const far = findOriginMoves([createUser(0, 2, -1e12), createUser(1e9, 1, -1e12), { ...createUser(5, 1), column: {} }]);
assert.deepEqual(far.map(({ isReplaced, origin }) => [isReplaced, origin]), [[false, 1e9 + 0.5], [false, 1]]);
assert.deepEqual(findOriginMoves([createUser(Number.NaN, 1), createUser(5, 0)]), []);
