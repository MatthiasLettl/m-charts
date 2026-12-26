import assert from 'node:assert/strict';

import { LineLevels, NO_POSITION } from '../../packages/m-charts/src/m-line/core/lineLevels.ts';
import {
  appendLineRows, appendLineValues, createActiveBits, createLineRows, createLineValues, createStreamedRows, findNearPosition, findPosition,
  findRowPosition, moveLineValues,
} from '../../packages/m-charts/src/m-line/core/lineRows.ts';
import type { LineColumns } from '../../packages/m-charts/src/m-line/core/types.ts';

let state = 7;
const random = () => (state = (state * 1_103_515_245 + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;

// The index finds the same rows as reading all of them, with gaps, filters and an order.
{
  const count = 5_000;
  const y = Float32Array.from({ length: count }, (_, row) =>
    row % 97 === 0 ? Number.NaN : row % 211 === 0 ? Infinity : random() * 100);
  const mask = Uint32Array.from({ length: Math.ceil(count / 32) }, (_, word) =>
    word > 40 && word < 60 ? 0 : Math.floor(random() * 0xffff_ffff));
  const reversed = Uint32Array.from({ length: count }, (_, position) => count - 1 - position);
  for (const order of [null, reversed]) {
    for (const activeMask of [undefined, mask]) {
      const toRow = (position: number) => order?.[position] ?? position;
      const isActive = (position: number) => {
        const row = toRow(position);
        return Number.isFinite(y[row]) && (activeMask === undefined || (activeMask[row >>> 5]! >>> (row & 31) & 1) === 1);
      };
      const column = createLineValues(y, { ends: Uint32Array.of(count), order, size: count, starts: Uint32Array.of(0), x: y });
      const levels = new LineLevels(column.values, count, createActiveBits(column, order, activeMask, 0, count));
      for (let round = 0; round < 500; round += 1) {
        const start = Math.floor(random() * count);
        const end = start + Math.floor(random() * (count - start + 1));
        const active = Array.from({ length: end - start }, (_, index) => start + index).filter(isActive);
        const values = active.map((position) => y[toRow(position)]!);
        assert.equal(levels.first(start, end), active[0] ?? NO_POSITION);
        assert.equal(levels.last(start, end), active.at(-1) ?? NO_POSITION);
        levels.find(start, end);
        const read = (position: number) => position === NO_POSITION ? undefined : y[toRow(position)];
        assert.deepEqual([read(levels.min), read(levels.max)],
          values.length === 0 ? [undefined, undefined] : [Math.min(...values), Math.max(...values)]);
      }
    }
  }
}

// Rows added at the end give the same index as building it once.
{
  const y = Float64Array.from({ length: 20_000 }, random);
  let previous = 10;
  const grown = new LineLevels(y.subarray(0, previous), previous);
  for (const count of [11, 64, 65, 900, 901, 9_000, 20_000]) {
    grown.update(y.subarray(0, count), count, previous, count, null);
    previous = count;
    const fresh = new LineLevels(y, count);
    for (const [start, end] of [[0, count], [3, count - 1], [Math.floor(count / 3), count]] as const) {
      grown.find(start, end);
      fresh.find(start, end);
      assert.deepEqual([grown.min, grown.max], [fresh.min, fresh.max]);
    }
  }
}

// A new level also summarizes the rows from before it existed, and a gap can come later.
{
  const values = new Float64Array(4_096);
  values[16] = 100;
  const grown = new LineLevels(values.subarray(0, 128), 128);
  assert.equal(grown.hasGaps, false);
  values[140] = Number.NaN;
  grown.update(values, 4_096, 128, 4_096, createActiveBits({ isComplete: false, max: 100, min: 0, values }, null, undefined, 128, 4_096));
  grown.find(0, 256);
  assert.equal(grown.max, 16);
  assert.deepEqual([grown.isComplete(0, 140), grown.isComplete(0, 141), grown.isComplete(141, 4_096)], [true, false, true]);
  assert.deepEqual([grown.firstMissing(0, 4_096), grown.firstMissing(141, 4_096)], [140, 4_096]);
  assert.deepEqual([grown.first(140, 4_096), grown.last(0, 141), grown.first(140, 141)], [141, 139, NO_POSITION]);
}

const base = { ids: [], y: {} };
assert.deepEqual(createLineRows({ ...base, x: Float64Array.of(1, 2, 3) }), {
  ends: Uint32Array.of(3), order: null, size: 3, starts: Uint32Array.of(0), x: Float64Array.of(1, 2, 3),
});
// One series after the other needs no order.
assert.deepEqual(createLineRows({ ...base, series: Uint8Array.of(2, 2, 0, 0, 0), x: Float64Array.of(4, 4, 1, 2, 3) }), {
  ends: Uint32Array.of(5, 0, 2), order: null, size: 5, starts: Uint32Array.of(2, 0, 0), x: Float64Array.of(4, 4, 1, 2, 3),
});
{
  // Rows without a position on X belong to no line.
  const { ends, order } = createLineRows({ ...base, x: Float64Array.of(3, Number.NaN, 1, 2) });
  assert.deepEqual(Array.from(order!.subarray(0, ends[0])), [2, 3, 0]);
}
for (const x of [Float64Array.of(5, 4, 1, 2, 0), Float64Array.of(1, 2, 5, 4, 0), Float64Array.of(1, 2, 5, 4, Number.NaN)]) {
  const series = Uint8Array.of(1, 0, 1, 0, 3);
  const { ends, order, starts } = createLineRows({ ...base, series, x });
  const rowsBySeries = [0, 1, 2, 3].map((code) => Array.from(order!.subarray(starts[code], ends[code])));
  assert.deepEqual(rowsBySeries, [0, 1, 2, 3].map((code) => Array.from(x.keys())
    .filter((row) => series[row] === code && Number.isFinite(x[row])).sort((left, right) => x[left]! - x[right]!)));
}
assert.throws(
  () => createLineRows({ ...base, series: Uint32Array.of(4_000_000_000), x: Float64Array.of(1) }),
  /Series codes must be below 65536/u,
);

// Streamed rows of many series are where sorting all of them would put them, whatever order they arrive in.
for (const [seriesCount, lateness] of [[1, 0], [1, 5], [7, 0], [7, 40], [300, 3]] as const) {
  const total = 6_000;
  const x = Float64Array.from({ length: total }, (_, row) => row % 401 === 400 ? Number.NaN : Math.round(row / 3 - random() * lateness));
  const series = seriesCount === 1 ? undefined : Uint16Array.from({ length: total }, (_, row) =>
    // Some of the series arrive later than the others.
    Math.floor(random() * Math.min(seriesCount, 1 + row / 10)));
  const y = Float32Array.from({ length: total }, (_, row) => row > 3_000 && row % 97 === 0 ? Number.NaN : random());
  const read = (count: number): LineColumns => ({
    ids: [], x: x.subarray(0, count), y: { a: y.subarray(0, count) }, ...(series && { series: series.subarray(0, count) }),
  });
  let count = 50;
  let rows = createLineRows(read(count));
  let column = createLineValues(read(count).y.a!, rows);
  let levels = new LineLevels(column.values, rows.size, createActiveBits(column, rows.order, undefined, 0, rows.size));
  while (count < total) {
    const from = count;
    count = Math.min(total, count + 1 + Math.floor(random() * 700));
    const columns = read(count);
    let changes = appendLineRows(rows, columns, from);
    if (changes === null) {
      const roomy = createStreamedRows(rows, count);
      column = moveLineValues(column, rows, roomy);
      changes = appendLineRows(roomy, columns, from)!;
      rows = changes.rows;
      column = appendLineValues(column, columns.y.a!, changes);
      levels = new LineLevels(column.values, rows.size, createActiveBits(column, rows.order, undefined, 0, rows.size));
    } else {
      rows = changes.rows;
      column = appendLineValues(column, columns.y.a!, changes);
      for (let range = 0; range < changes.ranges.length; range += 2) {
        const [start, end] = [changes.ranges[range]!, changes.ranges[range + 1]!];
        levels.update(column.values, rows.size, start, end, createActiveBits(column, rows.order, undefined, start, end));
      }
    }
    const fresh = createLineRows(columns);
    assert.equal(rows.starts.length, fresh.starts.length);
    for (let code = 0; code < fresh.starts.length; code += 1) {
      const [start, end] = [rows.starts[code]!, rows.ends[code]!];
      const expected = Array.from({ length: fresh.ends[code]! - fresh.starts[code]! }, (_, index) =>
        fresh.order?.[fresh.starts[code]! + index] ?? fresh.starts[code]! + index);
      const own = Array.from({ length: end - start }, (_, index) => rows.order?.[start + index] ?? start + index);
      assert.deepEqual(own, expected);
      assert.deepEqual(own.map((_, index) => rows.x[start + index]), expected.map((row) => x[row]));
      assert.deepEqual(own.map((_, index) => column.values[start + index]), expected.map((row) => y[row]));
      const active = own.map((row) => y[row]!).filter(Number.isFinite);
      levels.find(start, end);
      assert.deepEqual([levels.min, levels.max].map((position) => position === NO_POSITION ? undefined : column.values[position]),
        active.length === 0 ? [undefined, undefined] : [Math.min(...active), Math.max(...active)]);
      assert.equal(levels.isComplete(start, end), active.length === own.length);
      if (own.length > 0) assert.equal(findRowPosition(rows, columns, own[own.length >> 1]!), start + (own.length >> 1));
    }
  }
}

{
  const x = Float64Array.of(1, 2, 2, 2, 5, 9);
  for (const target of [0, 1, 2, 3, 5, 9, 10]) {
    const expected = x.findIndex((value) => value >= target);
    for (const guess of [1, 2, 6]) {
      assert.equal(findPosition(x, target, 0, x.length, guess), expected < 0 ? x.length : expected);
    }
    assert.equal(findNearPosition(x, target, 0, x.length), expected < 0 ? x.length : expected);
  }
}

console.log('line level tests passed');
