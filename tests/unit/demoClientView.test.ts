import assert from 'node:assert/strict';

import { findRange, hasKeptRows, keepRows, narrowRows, removeKeptRows } from '../../apps/demo/src/state/demoClientView.ts';
import { createRowMask, createTableClientDataView, rowMaskToIndices } from '../../packages/m-charts/src/index.ts';

const rowCount = 100;
const list = (mask: Uint32Array) => [...rowMaskToIndices(mask)];
const rows = Uint32Array.from({ length: 40 }, (_, index) => index * 2 + 20);
const rest = Array.from({ length: rowCount }, (_, row) => row).filter((row) => !rows.includes(row));
const inside = narrowRows(null, { sourceIndices: rows }, rowCount, true);
assert.deepEqual(list(inside), [...rows]);
// The last word of the mask has bits for rows that do not exist.
assert.deepEqual(list(narrowRows(null, { sourceIndices: rows }, rowCount, false)), rest);
const odd = { sourceIndices: Uint32Array.of(3, 22, 98) };
assert.deepEqual(list(narrowRows(inside, odd, rowCount, true)), [22, 98]);
assert.deepEqual(list(narrowRows(inside, odd, rowCount, false)), [...rows].filter((row) => row !== 22 && row !== 98));

const view = createTableClientDataView({ columns: { values: { value: new Float64Array(rowCount) } } });
keepRows(view, { sourceIndices: rows }, true);
keepRows(view, odd, false);
assert.ok(hasKeptRows(view));
assert.equal(view.evaluate().metrics.activeRowCount, 38);
removeKeptRows(view);
assert.ok(!hasKeptRows(view));
assert.equal(view.evaluate().metrics.activeRowCount, rowCount);

assert.deepEqual(findRange([4, NaN, -2, null, 'a', Infinity, 7]), { max: 7, min: -2 });
assert.deepEqual(findRange([4, 9, -2, 7], createRowMask([0, 3], 4)), { max: 7, min: 4 });
assert.equal(findRange([NaN]), null);
assert.equal(findRange(undefined), null);

console.log('demo client view tests passed');
