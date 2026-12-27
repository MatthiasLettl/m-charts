import assert from 'node:assert/strict';

import { combineRowMasks, createRowMask, rowMaskToIndices, type RowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.js';
import { getRowMaskChange } from '../../packages/m-charts/src/client-data-view/core/rowMaskChange.js';
import { BinRows, createCategoryGrid, type BinRequest } from '../../packages/m-charts/src/m-histogram/core/binRows.js';
import { encodeColors, type RowColors } from '../../packages/m-charts/src/m-histogram/core/colorClasses.js';
import { boundParallelBuffers, KeptLineCounts } from '../../packages/m-charts/src/m-parallel/core/keptLineCounts.js';
import { createLineCounter } from '../../packages/m-charts/src/plot-engine/core/rowKernels.js';
import { countActiveRows, CpuLineCount, type LineCountRequest } from '../../packages/m-charts/src/m-parallel/core/lineCounting.js';
import { createRowGrid, createRowSteps } from '../../packages/m-charts/src/m-parallel/core/lineTables.js';
import { createParallelWebgpuBuffers } from '../../packages/m-charts/src/m-parallel/core/buffers.js';
import { createSelectionBits } from '../../packages/m-charts/src/m-scatter/core/selectionBits.js';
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
  const encode = (count: number): RowColors => encodeColors(rowCount, (start, target) => target.forEach((_, index) => {
    target[index] = (random() < 0.9 ? (start + index) % Math.min(3, count) : Math.floor(random() * count)) * 7 + 1;
  }))!;
  const read = (bins: BinRows, request: BinRequest) => {
    const { stacks, ...counted } = bins.count(request).read();
    return { ...counted, stacks: stacks && stacks.map(({ segments }) => segments) };
  };
  const colorings: (RowColors | null)[] = [null, encode(1), encode(4), encode(60)];
  const categories = Uint16Array.from(createRows(() => random() * 9));
  const createBins: Record<string, (usesKernels: boolean) => BinRows> = {
    categories: (usesKernels) => new BinRows(categories, createCategoryGrid(7), { usesKernels }),
    numbers: (usesKernels) => new BinRows(values, {
      binCount: 23, firstBin: 4, last: 74.3, max: 74.3, min: 12.7, origin: 0, size: 2.7,
    }, { usesKernels }),
  };
  for (const [name, create] of Object.entries(createBins)) {
    for (const colors of colorings) {
      const followed = create(true);
      let before: ReturnType<typeof read> | null = null;
      let copy = '';
      let marks: RowMask | null = null;
      for (const mask of brush(45)) {
        const label = `${name} with ${colors?.palette.length ?? 0} colors`;
        if (marks !== null) marks = combineRowMasks(marks, mask, 'intersect');
        const counted = read(followed, { colors, marks, mask });
        assert.deepEqual(counted, read(create(false), { colors, marks, mask }), label);
        // Results that somebody has already must not change.
        if (before !== null) assert.equal(JSON.stringify(before), copy);
        before = counted;
        copy = JSON.stringify(counted);
        // The marks can also change on their own.
        marks = random() < 0.2 ? null : random() < 0.5 ? mask : marks;
        assert.deepEqual(read(followed, { colors, marks, mask }), read(create(false), { colors, marks, mask }), label);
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
    levels.replaceActive(mask && ((start, end) => mask.subarray(start / 32, Math.ceil(end / 32))));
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

// Lines between two axes, which are kept from a quarter of a million rows on.
{
  const count = 270_011;
  const column = () => Float32Array.from({ length: count }, () => random() < 0.01 ? Number.NaN : random() ** 2 * 100);
  const color = new Uint8Array(count * 4).map((_, index) => index % 28 === 3 ? 0 : random() * 256);
  const source = createParallelWebgpuBuffers({
    axisOrder: ['a', 'b'], color, colorFormat: 'rgba8', ids: { length: count } as unknown as string[], valuesByAxis: { a: column(), b: column() },
  });
  const steps = [createRowGrid(90), createRowGrid(61)].map((grid) => createRowSteps({ max: 80, min: 10 }, grid));
  // All cores rather count all rows again than wait for a long list of changed ones.
  for (const [styled, usesThreads] of [[false, false], [true, false], [true, true]] as const) {
    let followed = 0;
    let most = 0;
    const kept = new KeptLineCounts<Int32Array>(() => usesThreads);
    const take = kept.take.bind(kept);
    kept.take = (request) => {
      const earlier = take(request);
      if (earlier !== null) followed += 1;
      if (earlier !== null && 'change' in earlier) most = Math.max(most, earlier.change!.count);
      return earlier;
    };
    let from = 0.3;
    const lineCounter = createLineCounter();
    for (let step = 0; step < 24; step += 1) {
      from = step % 9 === 8 ? random() * 0.7 : from + (random() - 0.5) * 0.04;
      const activeMask = new Uint32Array(Math.ceil(count / 32));
      for (let row = 0; row < count; row += 1) {
        const share = row / count * 0.5 + (Math.imul(row, 0x9e3779b1) >>> 0) / 2 ** 33;
        if (share > from && share < from + 0.3) activeMask[row >>> 5]! |= 1 << (row & 31);
      }
      const buffers = { ...source, activeMask, styleBuffers: styled ? source.styleBuffers : undefined };
      // Buffers of an app may change in place, so their counts do not stay.
      if (step % 7 !== 6) boundParallelBuffers.add(buffers);
      const request: LineCountRequest = {
        a: steps[step === 20 ? 1 : 0]!, axisA: 'a', axisB: 'b', b: steps[1]!, motion: false,
        layer: { buffers, count: countActiveRows(activeMask, count), styled, version: step },
      };
      const counter = new CpuLineCount(request, lineCounter, kept);
      // A count that is given up halfway must not leave its counts behind.
      if (step === 12) {
        assert.equal(counter.run(0), false);
        continue;
      }
      while (!counter.run(step % 2 === 0 ? 0 : Infinity)) assert.ok(counter.started);
      const expected = new CpuLineCount(request);
      assert.ok(expected.run(Infinity));
      assert.deepEqual(counter.table, expected.table, `step ${step}, with colors: ${styled}`);
      assert.deepEqual(counter.heavy, expected.heavy);
    }
    assert.ok(followed > 8, `${followed} counts have followed the brush`);
    assert.equal(most * 32 > count, !usesThreads, `${most} rows were listed`);
  }
}

// The bits of selected rows, of which some come twice and others arrive later.
{
  const ids = Uint32Array.from([5, 5, 64, 99, 100, 131]);
  const { bitset, count, pending } = createSelectionBits(ids, 100, undefined, undefined, 128);
  assert.deepEqual([rowMaskToIndices(bitset), count, pending], [Uint32Array.of(5, 64, 99, 100), 3, true]);
}
