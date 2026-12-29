import assert from 'node:assert/strict';
import { createRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import {
  createPlaceCounter, createPlaceCounts, createRowRunner, KERNEL_ROWS, PLACE_ROWS, type KernelNumbers, type RowKernel,
} from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';

let seed = 23;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};

// Counting rows by a painted number, and the rows of some of these numbers, are the same as a plain loop.
for (const Type of [Float32Array, Float64Array, Uint8Array, Int16Array] as const) {
  for (const [count, share] of [[1, 0.7], [33, 0.7], [KERNEL_ROWS - 1, 0.7], [KERNEL_ROWS * 3 + 1234, 0.7], [KERNEL_ROWS * 3 + 1234, 0.1]] as const) {
    const create = (): KernelNumbers => Type.from({ length: count }, () => random() < 0.05 ? Number.NaN : random() * 100);
    const [x, y] = [create(), create()];
    const shown = createRowMask(Array.from({ length: count }, (_, row) => row).filter(() => random() < share), count);
    const starts = Float64Array.of(10, 20, 30, 55, 90);
    const find = (value: number) => value >= 10 && value < 90 ? starts.findLastIndex((start) => value >= start) + 1 : 0;
    const rows: RowKernel = { mask: shown, op: 'mask' };
    const placeCount = 30;
    const places = {
      base: 0, count: placeCount,
      paints: [
        { cells: { starts, values: y }, factor: 5, first: 0, op: 'cells', rows },
        { cells: { starts, values: x }, first: 0, isAdded: true, op: 'cells', rows },
      ],
    } as const;
    const marks = Uint32Array.of(random() * 2 ** 32);
    const from = Math.floor(count / 64) * 32;
    const found: number[][] = Array.from({ length: placeCount }, () => []);
    const kept = new Uint32Array(shown.length);
    for (let row = 0; row < count; row += 1) {
      if ((shown[row >>> 5]! >>> (row & 31) & 1) === 0) continue;
      const place = find(y[row]!) * 5 + find(x[row]!);
      if (row >= from) found[place]!.push(row);
      if ((marks[0]! >>> place & 1) === 1) kept[row >>> 5]! |= 1 << (row & 31);
    }
    const counter = createPlaceCounter({ places, rows })!;
    const whole = createPlaceCounts(placeCount);
    counter.add(whole, from, count);
    const parts = createPlaceCounts(placeCount);
    // The parts of threads come in any order.
    for (const [start, end] of [[KERNEL_ROWS * 2, count], [from, KERNEL_ROWS], [KERNEL_ROWS, KERNEL_ROWS * 2]] as const) {
      if (Math.min(end, count) > Math.max(start, from)) counter.add(parts, Math.max(start, from), Math.min(end, count));
    }
    for (const { counts, firstRows, lastRows } of [whole, parts]) {
      const name = `${Type.name} ${count}`;
      assert.deepEqual([...counts], found.map(({ length }) => length), name);
      found.forEach((list, place) => {
        const first = list.slice(0, PLACE_ROWS);
        assert.deepEqual([...firstRows.subarray(place * PLACE_ROWS, place * PLACE_ROWS + first.length)], first, name);
        assert.equal(lastRows[place], list.at(-1) ?? 0, name);
      });
    }
    const out = new Uint32Array(shown.length);
    createRowRunner({ arg: rows, marks, op: 'places', places })!.run(0, count, out);
    assert.deepEqual(out, kept);

    // Without threads, exactly the last rows of each place stay, until it has as many as it may.
    const counts = Uint8Array.from({ length: placeCount }, () => random() * 5);
    const left = Array.from(counts, (known) => 4 - known);
    const latest = new Uint32Array(shown.length);
    for (let row = count - 1; row >= 0; row -= 1) {
      if ((shown[row >>> 5]! >>> (row & 31) & 1) === 0 || left[find(y[row]!) * 5 + find(x[row]!)]!-- <= 0) continue;
      latest[row >>> 5]! |= 1 << (row & 31);
    }
    const runner = createRowRunner({ arg: rows, counts, limit: 4, op: 'latest', places })!;
    for (const name of ['first run', 'second run']) {
      const { markedCount } = runner.run(0, count, out);
      assert.ok(out.every((word, index) => word === latest[index]), name);
      assert.equal(markedCount, latest.reduce((sum, word) => sum + word.toString(2).replaceAll('0', '').length, 0), name);
    }
  }
}
