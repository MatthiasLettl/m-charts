import assert from 'node:assert/strict';

import { LineLevels, NO_POSITION } from '../../packages/m-charts/src/m-line/core/lineLevels.ts';
import { createLineRows, findPosition, sortValues } from '../../packages/m-charts/src/m-line/core/lineRows.ts';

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
      const levels = new LineLevels(sortValues(y, order, Uint32Array.of(0, count)), order, activeMask, count);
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
  const grown = new LineLevels(y.subarray(0, 10), null, undefined, 10);
  for (const count of [11, 64, 65, 900, 901, 9_000, 20_000]) {
    grown.append(y.subarray(0, count), null, undefined, count);
    const fresh = new LineLevels(y, null, undefined, count);
    for (const [start, end] of [[0, count], [3, count - 1], [Math.floor(count / 3), count]] as const) {
      grown.find(start, end);
      fresh.find(start, end);
      assert.deepEqual([grown.min, grown.max], [fresh.min, fresh.max]);
    }
  }
}

// A new level also summarizes the rows from before it existed.
{
  const values = new Float64Array(4_096);
  values[16] = 100;
  values[40] = Number.NaN;
  const grown = new LineLevels(values.subarray(0, 128), null, undefined, 128);
  grown.append(values, null, undefined, 4_096);
  grown.find(0, 256);
  assert.equal(grown.max, 16);
  assert.deepEqual([grown.isComplete(0, 32), grown.isComplete(0, 33), grown.isComplete(64, 4_096)], [true, false, true]);
  assert.deepEqual([grown.firstMissing(0, 4_096), grown.firstMissing(41, 4_096)], [40, 4_096]);
}

const base = { ids: [], y: {} };
assert.deepEqual(createLineRows({ ...base, x: Float64Array.of(1, 2, 3) }), {
  order: null, starts: Uint32Array.of(0, 3), x: Float64Array.of(1, 2, 3),
});
{
  // Rows without a position on X belong to no line.
  const { order, starts } = createLineRows({ ...base, x: Float64Array.of(3, Number.NaN, 1, 2) });
  assert.deepEqual(Array.from(order!.subarray(0, starts[1])), [2, 3, 0]);
}
for (const x of [Float64Array.of(5, 4, 1, 2, 0), Float64Array.of(1, 2, 5, 4, 0), Float64Array.of(1, 2, 5, 4, Number.NaN)]) {
  const series = Uint8Array.of(1, 0, 1, 0, 3);
  const { order, starts } = createLineRows({ ...base, series, x });
  const rowsBySeries = [0, 1, 2, 3].map((code) => Array.from(order!.subarray(starts[code], starts[code + 1])));
  assert.deepEqual(rowsBySeries, [0, 1, 2, 3].map((code) => Array.from(x.keys())
    .filter((row) => series[row] === code && Number.isFinite(x[row])).sort((left, right) => x[left]! - x[right]!)));
}
assert.throws(
  () => createLineRows({ ...base, series: Uint32Array.of(4_000_000_000), x: Float64Array.of(1) }),
  /Series codes must be below 65536/u,
);

{
  const x = Float64Array.of(1, 2, 2, 2, 5, 9);
  for (const target of [0, 1, 2, 3, 5, 9, 10]) {
    const expected = x.findIndex((value) => value >= target);
    for (const guess of [1, 2, 6]) {
      assert.equal(findPosition(x, target, 0, x.length, guess), expected < 0 ? x.length : expected);
    }
  }
}

console.log('line level tests passed');
