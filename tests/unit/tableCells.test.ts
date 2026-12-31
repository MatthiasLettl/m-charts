import assert from 'node:assert/strict';

import { getRows, RowList } from '../../packages/m-charts/src/client-data-view/core/rowList.ts';
import { BLOCK_ROWS } from '../../packages/m-charts/src/m-table/core/levels.ts';
import { createListedOrder, createPlainOrder, hasRow } from '../../packages/m-charts/src/m-table/core/rows.ts';
import { runNow } from '../../packages/m-charts/src/m-table/core/work.ts';
import { clipCellRanges, indexCells, selectCellRange } from '../../packages/m-charts/src/m-table/engine/cellSelection.ts';

const sourceOf = (row: number) => row;
const columnIds = ['x', 'y'];
const count = 10_000_000;
const order = createPlainOrder(count);
const visible = new Set(columnIds);

// Dragging over five cells at the end of a large table needs neither a full mask nor a scan of all its rows.
{
  const last = count - 1;
  const block = selectCellRange({ columnIds, from: last, to: last - 4 }, { ...order, mark: () => assert.fail() }, count)!;
  const rows = Uint32Array.of(last - 4, last - 3, last - 2, last - 1, last);
  assert.deepEqual(block.sourceIndices, rows);
  order.read(0, 10);
  assert.deepEqual(block.sourceIndices, rows);
  const marks = indexCells([block], sourceOf);
  assert.deepEqual(marks.rowsToCopy(visible, order, count, true, 2), [last - 4, last - 3]);
  assert.deepEqual(marks.rowsToCopy(new Set(['z']), order, count, true, 2), []);
  assert.equal(marks.has(last, 'x'), true);
  assert.equal(marks.has(last - 5, 'x'), false);
  const grouped = runNow(marks.overview(order, true));
  assert.equal(hasRow(grouped.get('x')![0]!, Math.floor(last / BLOCK_ROWS)), true);
  assert.equal(grouped.get('x')![0], grouped.get('y')![0]);
  assert.deepEqual(clipCellRanges([block], last - 4), []);
}

// A large drag keeps its row mask, including across command and state round trips.
{
  const block = selectCellRange({ columnIds, from: 6, to: count }, order, count)!;
  const rows = getRows(block, 'sourceIndices');
  assert.ok(rows instanceof RowList);
  assert.equal(rows.count, count - 6);
  assert.equal(getRows(selectCellRange(block, order, count)!, 'sourceIndices'), rows);
  const marks = indexCells([block], sourceOf);
  assert.equal(marks.has(5, 'x'), false);
  assert.equal(marks.has(count - 1, 'y'), true);
  assert.equal(marks.has(8, 'z'), false);
  assert.equal(hasRow(runNow(marks.overview(order, true)).get('y')![0]!, 0), true);
  assert.deepEqual(marks.rowsToCopy(visible, order, count, true, 2), [6, 7]);
  assert.deepEqual(clipCellRanges([block], 9)[0]!.sourceIndices, Uint32Array.of(6, 7, 8));
}

// Positions in a sorted view, original row numbers, and sparse source IDs address the same cells.
{
  const source = Uint32Array.of(500, 7, 2 ** 32 - 1, 21);
  const sorted = createListedOrder(Uint32Array.of(3, 0, 2));
  const a = selectCellRange({ columnIds, from: 2, to: 1 }, sorted, 4, source)!;
  const b = selectCellRange({ columnIds, rows: { count: 2, mask: Uint32Array.of(0b0101) } }, sorted, 4, source);
  const c = selectCellRange({ columnIds: ['x', 'x', 'y'], sourceIndices: [2 ** 32 - 1, 500, 500] }, sorted, 4, source);
  assert.deepEqual(a, b);
  assert.deepEqual(a, c);
  const marks = indexCells([a], (row) => source[row]!);
  assert.deepEqual(marks.rowsToCopy(visible, sorted, 4, false, 5), Uint32Array.of(0b0101));
  assert.equal(hasRow(runNow(marks.overview(sorted, false)).get('x')![0]!, 0), true);
  assert.equal(selectCellRange({ columnIds, from: 3, to: 4 }, sorted, 4, source), null);
  assert.equal(selectCellRange({ columnIds: [], from: 0, to: 1 }, sorted, 4, source), null);
  assert.throws(() => selectCellRange({ columnIds, sourceIndices: [-1] }, sorted, 4, source), /Uint32/u);
}
