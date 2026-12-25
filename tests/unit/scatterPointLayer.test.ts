import assert from 'node:assert/strict';
import { createSelectionBits } from '../../packages/m-charts/src/m-scatter/core/selectionBits.js';
import { getVisibleRows } from '../../packages/m-charts/src/m-scatter/core/visibleRows.js';
import { packForm } from '../../packages/m-charts/src/m-scatter/core/webgl/pointLayer.js';

/** What `unpackHalf2x16` does in the shader. */
function readHalf(bits: number): number {
  const exponent = (bits >>> 10) & 31;
  const fraction = (bits & 1023) / 1024;
  return exponent === 0 ? fraction * 2 ** -14 : (1 + fraction) * 2 ** (exponent - 15);
}
const read = (form: number) => ({ rotation: ((form >>> 3) & 8191) * Math.PI * 2 / 8192, shape: form & 7, size: readHalf(form >>> 16) });

for (const size of [0.5, 1, 3.3, 4, 17.25, 250, 65_504]) {
  assert.ok(Math.abs(read(packForm(0, 0, size)).size / size - 1) <= 2 ** -11, `size ${size}`);
}
for (const size of [0, -3, Number.NaN]) assert.equal(read(packForm(0, 0, size)).size, 0, `size ${size}`);
assert.equal(read(packForm(0, 0, Infinity)).size, 65_504);
for (const rotation of [0, 0.7, 3, 6.2]) {
  const form = read(packForm(4, rotation, 9.5));
  assert.ok(Math.abs(form.rotation - rotation) <= Math.PI / 8192, `rotation ${rotation}`);
  assert.deepEqual([form.shape, form.size], [4, 9.5]);
}
assert.ok(Math.abs(read(packForm(1, -Math.PI / 2, 4)).rotation - Math.PI * 1.5) < 1e-3, 'negative rotations');

const x = Float64Array.of(1, 2, 2, 3, 5, 8, Number.NaN);
assert.deepEqual(getVisibleRows(x, { max: 5, min: 2 }, true), { end: 5, start: 1 });
assert.deepEqual(getVisibleRows(x, { max: 2, min: 5 }, true), { end: 5, start: 1 }, 'reversed axis');
assert.deepEqual(getVisibleRows(x, { max: 99, min: -99 }, true), { end: 6, start: 0 });
assert.deepEqual(getVisibleRows(x, { max: 7, min: 6 }, true), { end: 5, start: 5 });
assert.deepEqual(getVisibleRows(x, { max: 2, min: 1 }, false), { end: 7, start: 0 });

const selection = createSelectionBits(Uint32Array.of(1, 33, 33, 70), 40, undefined, undefined, 96);
assert.deepEqual([[...selection.bitset], selection.count, selection.pending], [[2, 2, 64], 2, true]);
const mapped = createSelectionBits(Uint32Array.of(500, 7), 3, Uint32Array.of(7, 8, 500));
assert.deepEqual([[...mapped.bitset], mapped.count, mapped.pending], [[5], 2, false]);
