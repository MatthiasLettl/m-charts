import assert from 'node:assert/strict';

import { createRowMask, type RowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.js';
import { hasRow, type NumberColumn } from '../../packages/m-charts/src/m-histogram/core/binCounts.js';
import type { BinGrid } from '../../packages/m-charts/src/m-histogram/core/binGrid.js';
import { BinRows, type CountMeans } from '../../packages/m-charts/src/m-histogram/core/binRows.js';
import { NumberRows } from '../../packages/m-charts/src/m-histogram/core/histogramRows.js';
import { ValueOrder } from '../../packages/m-charts/src/m-histogram/core/valueOrder.js';

// Once the rows are in order, no other bins, filters or selections of a few rows have to look at all of them. The bars stay the same.
const rowCount = 2 ** 17 + 45;
let seed = 11;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const pickRows = (share: number, count = rowCount) => createRowMask(Uint32Array.from({ length: count }, (_, row) => row).filter(() => random() < share), rowCount);
const special = [Number.NaN, Infinity, -Infinity, 0, -0, 1.5, -20, 40];
const noise = Float64Array.from({ length: rowCount }, (_, row) => row % 97 === 0 ? special[row % special.length]! : random() * 60 - 20);
const columns: Record<string, NumberColumn> = {
  bytes: Uint8Array.from(noise, (value) => value + 20), doubles: noise, equal: new Float64Array(rowCount).fill(3), floats: Float32Array.from(noise), nothing: new Float32Array(rowCount).fill(Number.NaN),
  words: Int16Array.from(noise, (value) => value * 9), wholes: Int32Array.from(noise, (value) => value * 1e6),
};
const masks = [null, pickRows(0.5), pickRows(0.01), pickRows(0.7, rowCount / 2).slice(0, 2_000), new Uint32Array(Math.ceil(rowCount / 32))];
// The last one is beyond the end of the rows.
const marks = [null, pickRows(0.01), pickRows(0.5), Uint32Array.of(0xffffffff), new Uint32Array(Math.ceil(rowCount / 32) + 9).fill(0xffffffff, Math.ceil(rowCount / 32) - 1)];
// Only visible rows are marked.
const show = (rows: RowMask | null, mask: RowMask | null) => rows && mask ? rows.map((bits, word) => bits & (mask[word] ?? 0)) : rows;
const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
const settle = async (isDone: () => boolean, turns = 2_000) => { for (let turn = 0; turn < turns && !isDone(); turn += 1) await new Promise((resolve) => { setTimeout(resolve, 1); }); };

function createGrid(name: string): BinGrid {
  const scale = name === 'wholes' ? 1e6 : name === 'words' ? 9 : 1;
  const [low, high] = [-20 * scale, 40 * scale];
  const binCount = 1 + Math.floor(random() * 90);
  const size = (high - low) / binCount;
  if (random() < 0.4) return { binCount, firstBin: 0, last: high, max: high, min: low, origin: low, size };
  const firstBin = Math.floor(random() * binCount);
  const shown = 1 + Math.floor(random() * (binCount - firstBin));
  const [min, max] = [low + firstBin * size + random() * size * 0.5, low + (firstBin + shown) * size - random() * size * 0.4];
  return { binCount: shown, firstBin, last: random() < 0.5 ? max : Number.NaN, max, min, origin: low, size };
}

for (const [name, values] of Object.entries(columns)) {
  for (const usesKernels of [true, false]) {
    const means: CountMeans = { usesKernels };
    const { order } = new NumberRows(values, means);
    const create = (grid: BinGrid, own = order) => new BinRows(values, grid, means, undefined, null, undefined, own);
    const count = (grid: BinGrid, mask: Uint32Array | null, own?: ValueOrder) => create(grid, own).count({ colors: null, marks: null, mask }).read();
    count(createGrid(name), null);
    assert.ok(!order.isKnown, `${name}, one count needs no order`);
    count(createGrid(name), null);
    await settle(() => order.isKnown);
    assert.ok(order.isKnown, `${name}, counts of the same rows for other bins`);
    for (const mask of masks) {
      const isReady = () => order.canCount({ colors: null, marks: null, mask });
      assert.equal(isReady(), mask === null, `${name}, a new filter`);
      if (mask !== null) for (let view = 0; view < 2; view += 1) count(createGrid(name), mask);
      await settle(isReady);
      assert.ok(isReady(), `${name}, more views with a filter`);
      for (let round = 0; round < 12; round += 1) {
        const grid = createGrid(name);
        const marked = pick(marks);
        const request = { colors: null, marks: show(marked, mask), mask };
        const label = `${name} ${usesKernels} ${JSON.stringify(grid)} ${masks.indexOf(mask)} ${marks.indexOf(marked)}`;
        const [known, plain] = [create(grid), create(grid, new ValueOrder(values, means))];
        // A few marks need no look at all rows, and other bars none at all.
        assert.equal(known.countOpenRows(request), marked === marks[2] && (mask === null || mask === masks[1] || mask === masks[3]) ? rowCount : 0, label);
        assert.deepEqual(known.count(request).read(), plain.count(request).read(), label);
        assert.deepEqual(known.count({ ...request, marks: show(marks[1]!, mask) }).read(), plain.count({ ...request, marks: show(marks[1]!, mask) }).read(), label);
        const bins = new Set([Math.floor(random() * grid.binCount), Math.floor(random() * grid.binCount)]);
        for (const limit of [3, Infinity]) {
          const expected = plain.read(bins, mask, { isOrdered: true, limit });
          assert.ok(Buffer.from(known.read(bins, mask, { isOrdered: true, limit }).buffer).equals(Buffer.from(expected.slice().buffer)), `${label}, ${limit} rows of ${[...bins]}`);
        }
      }
    }
  }
}

// Lists of all rows, one bar after the other.
for (const mask of masks) {
  const values = columns.doubles!;
  const grid = { binCount: 7, firstBin: 1, last: Number.NaN, max: 33.3, min: -11, origin: -20, size: 8 };
  const findBin = (row: number) => Math.floor((values[row]! + 20) / 8);
  const rows = Array.from(values.keys()).filter((row) => hasRow(mask, row) && values[row]! >= grid.min && values[row]! <= grid.max && findBin(row) < 8);
  rows.sort((left, right) => findBin(left) - findBin(right) || values[left]! - values[right]! || left - right);
  const listed = new BinRows(values, grid, { usesKernels: true }).readAll(mask);
  assert.ok(Buffer.from(listed.buffer).equals(Buffer.from(Uint32Array.from(rows).buffer)), `${rows.length} listed rows`);
}

// More rows than half of a number with 32 bits has room for. Each one has its own number as value.
for (const length of [2 ** 31 + 1, 3e9]) {
  let reads = 0;
  const read = (row: number) => {
    assert.ok((reads += 1) < 6 * 2 * 33, 'the search ends');
    return row;
  };
  const numbers = new Proxy({ length }, { get: (target, key) => key === 'length' ? target.length : read(Number(key)) }) as unknown as Uint32Array;
  const order = Object.assign(new ValueOrder(numbers, { usesKernels: false }), { rows: numbers }) as unknown as { findCells(cells: { starts: Float64Array }): number[] };
  assert.deepEqual(order.findCells({ starts: Float64Array.of(0, 7, 2 ** 30, length - 2, length - 1, length) }), [0, 7, 2 ** 30, length - 2, length - 1, length]);
}

// A chart that has gone, or a column with more rows, needs no order of the last ones.
for (const end of ['dispose', 'extend'] as const) {
  const means = { isDisposed: false, usesKernels: true };
  const values = Float64Array.from({ length: 2 ** 21 }, random);
  const rows = new NumberRows(values, means);
  const grid = { binCount: 4, firstBin: 0, last: 1, max: 1, min: 0, origin: 0, size: 0.25 };
  for (const binCount of [4, 2]) new BinRows(values, { ...grid, binCount, size: 1 / binCount }, means, undefined, null, undefined, rows.order).count({ colors: null, marks: null, mask: null }).read();
  if (end === 'dispose') means.isDisposed = true;
  else assert.ok(!rows.extend(Float64Array.from({ length: 2 ** 21 + 1 }, random)).order.isKnown);
  await settle(() => rows.order.isKnown, 300);
  assert.ok(!rows.order.isKnown, end);
}

console.log('The order of a column by value tells the same bars.');
