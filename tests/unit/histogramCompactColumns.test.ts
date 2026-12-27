import assert from 'node:assert/strict';

import { createRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.js';
import type { NumberColumn } from '../../packages/m-charts/src/m-histogram/core/binCounts.js';
import { classifyValue } from '../../packages/m-charts/src/m-histogram/core/binGrid.js';
import { BinRows, type CountMeans } from '../../packages/m-charts/src/m-histogram/core/binRows.js';
import { encodeColors } from '../../packages/m-charts/src/m-histogram/core/colorClasses.js';
import { NumberRows } from '../../packages/m-charts/src/m-histogram/core/histogramRows.js';

// Long columns of 8 or 16 bits are counted once by number. All bins follow from that, and are the same as those of a plain loop.
const rowCount = 2 ** 20 + 77;
let seed = 5;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const noise = Float64Array.from({ length: rowCount }, () => (random() + random()) / 2);
const pickRows = (share: number) => createRowMask(Uint32Array.from({ length: rowCount }, (_, row) => row).filter(() => random() < share), rowCount);
const isIn = (rows: Uint32Array | null, row: number) => rows === null || (rows[row >>> 5]! >>> (row & 31) & 1) === 1;
const mask = pickRows(0.6);
const marks = pickRows(0.2);
const packed = Uint32Array.from({ length: rowCount }, () => Math.floor(random() * 3) * 0x01020304);
const colors = encodeColors(rowCount, (start, target) => target.set(packed.subarray(start, start + target.length)))!;

const columns: Record<string, [NumberColumn, number, number]> = {
  bytes: [Uint8Array.from(noise, (value) => value * 256), 0, 255],
  signedBytes: [Int8Array.from(noise, (value) => value * 256 - 128), -128, 127],
  signedWords: [Int16Array.from(noise, (value) => value * 65_536 - 32_768), -32_768, 32_767],
  words: [Uint16Array.from(noise, (value) => value * 65_536), 0, 65_535],
};
for (const [name, [values, low, high]] of Object.entries(columns)) {
  const width = high - low;
  const [from, to] = [low + width * 0.3, low + width * 0.55];
  const grids = [
    { binCount: 40, firstBin: 0, last: high, max: high, min: low, origin: low, size: width / 40 },
    // Bins that are smaller than the distance of two numbers, and a view that cuts the first and the last one.
    { binCount: 30, firstBin: 0, last: low + 15, max: low + 15, min: low, origin: low, size: 0.5 },
    { binCount: 6, firstBin: 12, last: to, max: to, min: from, origin: low, size: width / 40 },
  ];
  for (const usesKernels of [true, false]) {
    const means: CountMeans = { usesKernels };
    const numbers = new NumberRows(values, means);
    for (const grid of grids) {
      const bins = new BinRows(values, grid, means, undefined, numbers.byNumber);
      for (const request of [
        { colors: null, marks: null, mask: null }, { colors: null, marks, mask: null }, { colors: null, marks: null, mask },
        { colors: null, marks: null, mask: null }, { colors, marks: null, mask }, { colors: null, marks, mask },
      ]) {
        const expected = { counts: new Uint32Array(grid.binCount), marked: new Uint32Array(grid.binCount), stacks: Array.from({ length: grid.binCount }, () => new Map<number, number>()) };
        const firsts = expected.stacks.map(() => new Map<number, number>());
        for (let row = 0; row < rowCount; row += 1) {
          const bin = isIn(request.mask, row) ? classifyValue(grid, values[row]!) : -1;
          if (bin < 0) continue;
          expected.counts[bin]! += 1;
          if (isIn(marks, row)) expected.marked[bin]! += 1;
          if (request.colors === null) continue;
          const color = packed[row]!;
          expected.stacks[bin]!.set(color, (expected.stacks[bin]!.get(color) ?? 0) + 1);
          const first = firsts[bin]!.get(color);
          if (first === undefined || values[row]! < values[first]!) firsts[bin]!.set(color, row);
        }
        const label = `${name} ${usesKernels} ${grid.binCount} ${request.mask !== null} ${request.marks !== null} ${request.colors !== null}`;
        const counted = bins.count(request).read();
        assert.deepEqual(counted.counts, expected.counts, label);
        if (request.marks !== null) assert.deepEqual(counted.marked, expected.marked, label);
        else assert.equal(counted.marked, null, label);
        if (request.colors === null) continue;
        assert.deepEqual(counted.stacks!.map(({ segments }) => segments.map(({ color, count }) => [color, count])), expected.stacks.map((stack, bin) => {
          const rowOf = (color: number) => firsts[bin]!.get(color)!;
          return [...stack].sort(([left], [right]) => values[rowOf(left)]! - values[rowOf(right)]! || rowOf(left) - rowOf(right));
        }), label);
      }
      // Without a filter, nothing has to be counted again.
      assert.ok(bins.count({ colors: null, marks: null, mask: null }).isDone, name);
    }
    assert.ok(numbers.isMeasured({ max: 0, min: 1 }));
    for (const [min, max] of [[-Infinity, Infinity], [from, to]] as const) {
      const inside = values.filter((value) => value >= min && value <= max);
      assert.deepEqual(numbers.measure({ max, min }), {
        invalidCount: 0, max: inside.reduce((largest, value) => Math.max(largest, value), -Infinity),
        min: inside.reduce((smallest, value) => Math.min(smallest, value), Infinity), outsideCount: rowCount - inside.length,
      }, name);
    }
  }
}
