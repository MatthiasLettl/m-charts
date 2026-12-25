import assert from 'node:assert/strict';

import { combineRowMasks, createRowMask, rowMaskToIndices, type RowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.js';
import { getRowMaskChange } from '../../packages/m-charts/src/client-data-view/core/rowMaskChange.js';
import { CategoryBinRows, NumberBinRows, NumberRows } from '../../packages/m-charts/src/m-histogram/core/binRows.js';
import {
  createTypescriptKernel, RowPasses, type NumberColumn, type RowColors,
} from '../../packages/m-charts/src/m-histogram/core/rowPasses.js';
import { LineLevels } from '../../packages/m-charts/src/m-line/core/lineLevels.js';

// While somebody brushes a linked chart, the others only add and remove the rows that changed.
// Every step has to give what a new count gives.

const rowCount = 90_011;
let seed = 5;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const createRows = <T>(create: (row: number) => T) => Array.from({ length: rowCount }, (_, row) => create(row));
const values = Float64Array.from(createRows(() => random() < 0.02 ? Number.NaN : Math.round((random() + random()) * 5000) / 100));
const other = Float32Array.from(createRows((row) => random() * 0.6 + 0.4 * row / rowCount));

/** The rows of a brush over `other` that moves, jumps, closes and opens again. */
function* brush(steps: number): Generator<RowMask> {
  const always = createRowMask(createRows((row) => row).filter(() => random() < 0.9), rowCount);
  let low = 0.3;
  let high = 0.6;
  for (let step = 0; step < steps; step += 1) {
    if (step % 11 === 10) [low, high] = [random(), random()].sort((left, right) => left - right) as [number, number];
    else if (step % 17 === 16) high = low;
    else {
      low += (random() - 0.5) * 0.05;
      high = Math.max(low, high + (random() - 0.5) * 0.05);
    }
    const mask = new Uint32Array(Math.ceil(rowCount / 32));
    for (let row = 0; row < rowCount; row += 1) if (other[row]! >= low && other[row]! <= high) mask[row >>> 5]! |= 1 << (row & 31);
    yield step % 2 === 0 ? mask : combineRowMasks(mask, always, 'intersect');
  }
}

// The change of a mask.
{
  let previous: RowMask | null = null;
  let isFollowed = false;
  for (const mask of brush(60)) {
    const change = previous && getRowMaskChange(previous, mask);
    if (change !== null) {
      isFollowed = true;
      assert.deepEqual(change.added, rowMaskToIndices(combineRowMasks(mask, previous!, 'subtract')));
      assert.deepEqual(change.removed, rowMaskToIndices(combineRowMasks(previous!, mask, 'subtract')));
      assert.equal(getRowMaskChange(previous!, mask), change);
    }
    previous = mask;
  }
  assert.ok(isFollowed);
  const all = new Uint32Array(64).fill(0xffff_ffff);
  assert.equal(getRowMaskChange(all, new Uint32Array(64)), null);
}

// Bars, also with colors, whose order in a bar follows the first row of each.
{
  const passes = new RowPasses(createTypescriptKernel());
  const encode = (count: number): RowColors => ({
    codes: Uint8Array.from(createRows((row) => random() < 0.9 ? row % Math.min(3, count) : random() * count)),
    palette: Uint32Array.from({ length: count }, (_, color) => color * 7 + 1),
  });
  const colorings: (RowColors | null)[] = [null, { codes: null, palette: Uint32Array.of(5) }, encode(4), encode(60)];
  const categories = Uint16Array.from(createRows(() => random() * 9));
  const createBins: Record<string, (column: NumberColumn) => CategoryBinRows | NumberBinRows> = {
    categories: () => new CategoryBinRows(categories, 7, () => passes),
    numbers: (column) => new NumberBinRows(new NumberRows(column, () => passes), {
      binCount: 23, firstBin: 4, last: 74.3, max: 74.3, min: 12.7, origin: 0, size: 2.7,
    }),
  };
  for (const [name, create] of Object.entries(createBins)) {
    for (const colors of colorings) {
      const followed = create(values);
      let before: ReturnType<typeof followed.count> | null = null;
      let copy = '';
      for (const mask of brush(45)) {
        const label = `${name} with ${colors?.palette.length ?? 0} colors`;
        const counted = followed.count(mask, colors);
        const fresh = create(values);
        assert.deepEqual(counted, fresh.count(mask, colors), label);
        assert.deepEqual(followed.countMarked(mask), fresh.countMarked(mask), label);
        // Results that somebody has already must not change.
        if (before !== null) assert.equal(JSON.stringify(before), copy);
        before = counted;
        copy = JSON.stringify(counted);
      }
    }
  }
}

// The smallest and largest value of every part of a line.
{
  const line = Float64Array.from(values, (value) => Number.isNaN(value) ? 1 : value);
  const levels = new LineLevels(line, rowCount);
  const steps: (RowMask | null)[] = [...brush(60)];
  steps.splice(20, 0, null, null);
  steps.push(null);
  for (const mask of steps) {
    levels.replaceActive(mask);
    const fresh = new LineLevels(line, rowCount, mask);
    assert.equal(levels.hasGaps, fresh.hasGaps);
    for (let check = 0; check < 60; check += 1) {
      const start = Math.floor(random() * rowCount);
      const end = Math.min(rowCount, start + Math.floor(random() ** 3 * rowCount));
      levels.find(start, end);
      fresh.find(start, end);
      assert.deepEqual([levels.min, levels.max], [fresh.min, fresh.max]);
      assert.equal(levels.first(start, end), fresh.first(start, end));
      assert.equal(levels.last(start, end), fresh.last(start, end));
      assert.equal(levels.firstMissing(start, end), fresh.firstMissing(start, end));
    }
  }
}
