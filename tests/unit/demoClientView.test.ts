import assert from 'node:assert/strict';

import { findRange, hasKeptRows, keepRows, removeKeptRows } from '../../apps/demo/src/state/demoClientView.ts';
import { getFirstRows, goThroughRows, listRows, narrowRows } from '../../apps/demo/src/state/selectedRows.ts';
import { createRowMask, createTableClientDataView } from '../../packages/m-charts/src/index.ts';

const rowCount = 100;
const list = (mask: Uint32Array | null) => [...listRows(mask)];
const rows = Uint32Array.from({ length: 40 }, (_, index) => index * 2 + 20);
const rest = Array.from({ length: rowCount }, (_, row) => row).filter((row) => !rows.includes(row));
const selected = createRowMask(rows, rowCount);
const inside = narrowRows(null, selected, rowCount, true);
assert.deepEqual(list(inside), [...rows]);
assert.deepEqual(list(null), []);
assert.deepEqual([...getFirstRows(selected, 8)], [...rows.subarray(0, 8)]);
assert.deepEqual([...getFirstRows(selected, rowCount)], [...rows]);
// The last word of the mask has bits for rows that do not exist.
assert.deepEqual(list(narrowRows(null, selected, rowCount, false)), rest);
const odd = createRowMask([3, 22, 98], rowCount);
assert.deepEqual(list(narrowRows(inside, odd, rowCount, true)), [22, 98]);
assert.deepEqual(list(narrowRows(inside, odd, rowCount, false)), [...rows].filter((row) => row !== 22 && row !== 98));

const view = createTableClientDataView({ columns: { values: { value: new Float64Array(rowCount) } } });
keepRows(view, selected, true);
keepRows(view, odd, false);
assert.ok(hasKeptRows(view));
assert.equal(view.evaluate().metrics.activeRowCount, 38);
removeKeptRows(view);
assert.ok(!hasKeptRows(view));
assert.equal(view.evaluate().metrics.activeRowCount, rowCount);

// The first rows are done at once, and the rest without stopping the page.
const parts: (readonly [number, number])[] = [];
const all = goThroughRows(5_000_000, () => true, (start, end) => parts.push([start, end]));
assert.equal(parts.length, 1);
assert.equal(await all, true);
assert.deepEqual([parts.length, parts[0]![0], parts.at(-1)![1]], [3, 0, 5_000_000]);
assert.ok(parts.every(([start], index) => start % 32 === 0 && (index === 0 || start === parts[index - 1]![1])));
assert.equal(await goThroughRows(5_000_000, () => parts.length < 5, (start, end) => parts.push([start, end])), false);
assert.equal(parts.length, 5);

assert.deepEqual(findRange([4, NaN, -2, null, 'a', Infinity, 7]), { max: 7, min: -2 });
assert.deepEqual(findRange([4, 9, -2, 7], createRowMask([0, 3], 4)), { max: 7, min: 4 });
assert.equal(findRange([NaN]), null);
assert.equal(findRange(undefined), null);

console.log('demo client view tests passed');
