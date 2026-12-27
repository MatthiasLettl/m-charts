import assert from 'node:assert/strict';

import {
  addRowMask, defineRows, extendWithRows, getRows, getRowsCount, getSelectedRowMask, hasSameRows, RowList, selectRowMask,
} from '../../packages/m-charts/src/client-data-view/core/rowList.ts';
import { createRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { createSelectionBits, getKnownBits, SelectedRows } from '../../packages/m-charts/src/m-scatter/core/selectionBits.ts';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';

const list = Uint32Array.from({ length: 400 }, (_, index) => index * 7 + index % 3);
const rowCount = 3000;
const rows = new RowList(createRowMask(list, rowCount), rowCount);

assert.equal(rows.count, list.length);
for (const limit of [0, 1, 5, 399, 1000]) assert.deepEqual(rows.getFirstRows(limit), list.slice(0, limit));
assert.equal(rows.gave(list), false);
assert.deepEqual(rows.read(), list);
assert.ok(rows.gave(rows.read()));

// Copies keep the rows. Getters of an application become values, as with a spread.
let reads = 0;
const options = { get mode() { reads += 1; return 'zoom'; }, size: 1 };
const extended = extendWithRows(defineRows({ size: 0 }, 'selected', rows), options);
assert.equal(getRows(extended, 'selected'), rows);
assert.deepEqual({ ...extended }, { mode: 'zoom', selected: list, size: 1 });
assert.equal(extended.mode + extended.mode, 'zoomzoom');
assert.equal(reads, 1);
assert.equal(getRows(extendWithRows(extended, { selected: list }), 'selected'), list);
assert.equal(getRowsCount(getRows({}, 'selected')), 0);

assert.ok(hasSameRows(rows, new RowList(createRowMask(list, 9000), 9000)));
assert.ok(hasSameRows(rows, list.slice()));
assert.ok(!hasSameRows(rows, new RowList(createRowMask(list.map((row) => row + 1), rowCount), rowCount)));
assert.ok(!hasSameRows(rows, undefined));

// The bits for a renderer are the same as those from the list.
const sourceIndex = Uint32Array.from({ length: rowCount }, (_, row) => rowCount - row);
for (const { capacity, ids, pointCount } of [
  { capacity: rowCount, ids: undefined, pointCount: rowCount },
  { capacity: 8000, ids: undefined, pointCount: 3100 },
  { capacity: 1000, ids: undefined, pointCount: 1000 },
  { capacity: rowCount, ids: sourceIndex, pointCount: rowCount },
]) {
  const columns = { sourceIndex: ids, x: new Float32Array(pointCount) };
  const known = getKnownBits(rows, columns, capacity);
  // A mask says nothing about rows with other source indices, or about fewer rows.
  assert.equal(known === null, ids !== undefined || pointCount < rowCount);
  const expected = createSelectionBits(list, pointCount, ids, undefined, capacity);
  if (known !== null) assert.deepEqual(known, expected);
  if (capacity === pointCount) assert.deepEqual(runNow(new SelectedRows().find(rows, columns)), expected);
}

// A mask as an option is the list of its rows for everyone who reads it, no matter what happens to the mask.
const mask = createRowMask(list, rowCount);
const option = selectRowMask(mask, rowCount);
mask.fill(0);
assert.deepEqual({ ...option }, { selectedSourceIndices: list });
assert.equal(option.selectedSourceIndices, option.selectedSourceIndices);
assert.ok(getRows(option, 'selectedSourceIndices') instanceof RowList);
for (const [words, count] of [[1, rowCount], [94, 2999]] as const) assert.throws(() => selectRowMask(new Uint32Array(words).fill(0xffff_ffff), count), TypeError);

// The rows of an event come from where the plot has them.
const expected = createRowMask(list, rowCount);
let lists = 0;
const event = { get sourceIndices() { lists += 1; return list; } };
assert.deepEqual(getSelectedRowMask(event, rowCount), expected);
assert.equal(lists, 1);
addRowMask(event, () => expected.subarray(0, (list.at(-1)! >>> 5) + 1));
const own = getSelectedRowMask(event, rowCount);
assert.deepEqual(own, expected);
own.fill(0);
assert.deepEqual(getSelectedRowMask(event, rowCount), expected);
assert.deepEqual(getSelectedRowMask(defineRows({}, 'sourceIndices', rows), rowCount), expected);
assert.equal(lists, 1);
assert.throws(() => getSelectedRowMask(event, 100), TypeError);
assert.throws(() => getSelectedRowMask({ sourceIndices: list }, 100), TypeError);
addRowMask(event, () => null);
assert.deepEqual(getSelectedRowMask(event, rowCount), expected);

console.log('row list tests passed');
