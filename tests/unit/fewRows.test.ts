import assert from 'node:assert/strict';
import { createRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { COLOR_WORD, COUNT_WORD, createRowGrouper, GROUP_WORDS, ROW_WORD } from '../../packages/m-charts/src/plot-engine/core/rowGroups.ts';
import {
  createLineCounter, createRowCounter, createRowPainter, KERNEL_ROWS, type KernelNumbers, type LineCounting, type RowKernel, type RowPaint,
} from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';

let seed = 31;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};

// Blocks that have only a few rows left look up the values of these rows. The results are the same as from loops over the colors of all rows.
const count = KERNEL_ROWS * 4 + 1_237;
const starts = Float64Array.of(10, 20, 30, 55, 90);
const find = (value: number) => value >= 10 && value < 90 ? starts.findLastIndex((start) => value >= start) + 1 : 0;
const [marks, base] = [0.4, 0.5].map((share) => createRowMask(Array.from({ length: count }, (_, row) => row).filter(() => random() < share), count)) as [Uint32Array, Uint32Array];
const hasRow = (mask: Uint32Array, row: number) => (mask[row >>> 5]! >>> (row & 31) & 1) === 1;
for (const Type of [Float32Array, Float64Array, Uint8Array, Int16Array] as const) {
  const create = (): KernelNumbers => Type.from({ length: count }, () => random() < 0.05 ? Number.NaN : random() * 100);
  const [x, y, z] = [create(), create(), create()];
  const codes = Uint8Array.from({ length: count }, () => random() * 8);
  const colors = Uint32Array.from({ length: count }, () => random() < 0.5 ? 0xff123456 : random() * 2 ** 32);
  // Colors from a column, another column and a rule for some rows.
  const paints: RowPaint[] = [
    { op: 'ramp', ramp: { isClamped: true, span: 80, start: 10, to: { colors: [0x102030ff, 0xffee00ff] } }, rows: { mask: base, op: 'mask' }, values: z },
    { op: 'codes', palette: Uint32Array.from({ length: 256 }, (_, code) => code * 0x01010101), rows: { max: 25, min: 5, op: 'range', values: x }, values: codes },
  ];
  const painted = new Uint32Array(count);
  createRowPainter({ base: colors, paints })!.paint(0, count, painted);
  // Below, at and above the share from which on a block is read as a whole, with all rows in one block, and without any.
  for (const share of [0, 0.0005, 0.1, 0.32, 0.35, 0.6, 'one block'] as const) {
    const isShown = (row: number) => typeof share === 'number' ? random() < share : row >= KERNEL_ROWS && row < KERNEL_ROWS * 2 && random() < 0.2;
    const mask = createRowMask(Array.from({ length: count }, (_, row) => row).filter(isShown), count);
    const rows: RowKernel = { mask, op: 'mask' };
    for (const from of [0, 64]) {
      const name = `${Type.name}, ${share} from ${from}`;
      const shown = Array.from({ length: count }, (_, row) => row).filter((row) => row >= from && hasRow(mask, row));

      // Counts for each class of each cell, with the first row of its smallest value.
      const classes = { base: 0, count: 8, paints: [{ op: 'codes', palette: Uint32Array.from({ length: 256 }, (_, code) => code & 7), rows: { op: 'all' }, values: codes }] } as const;
      const counted = createRowCounter({ cells: { starts, values: y }, classes, marked: { mask: marks, op: 'mask' }, rows })!.count(from, count);
      const expected = { counts: new Uint32Array(5 * 8), firstRows: new Uint32Array(5 * 8), firstValues: new Float64Array(5 * 8).fill(Infinity), marked: new Uint32Array(5) };
      for (const row of shown) {
        const cell = find(y[row]!);
        const place = cell * 8 + codes[row]!;
        expected.counts[place]! += 1;
        if (hasRow(marks, row)) expected.marked[cell]! += 1;
        if (!(y[row]! < expected.firstValues[place]!)) continue;
        expected.firstValues[place] = y[row]!;
        expected.firstRows[place] = row;
      }
      // Cell zero has the rows without a cell, whose first value nobody needs.
      for (const key of ['counts', 'firstRows', 'firstValues'] as const) assert.deepEqual(counted[key].subarray(8), expected[key].subarray(8), `${name}: ${key}`);
      assert.deepEqual(counted.marked.subarray(1), expected.marked.subarray(1), `${name}: marked`);

      // Any number of colors.
      const lists = [[1, 2], [3], [4]];
      const [{ lists: found }] = runNow(createRowGrouper({ colors: { base: colors, paints }, rows }, [{ cells: { starts, values: y }, lists }])!.group([[from, count]])) as [{ lists: readonly Uint32Array[] }];
      lists.forEach((cells, list) => {
        const groups = new Map<number, { count: number; row: number }>();
        for (const row of shown) {
          if (!cells.includes(find(y[row]!))) continue;
          const group = groups.get(painted[row]!);
          if (group === undefined) groups.set(painted[row]!, { count: 1, row });
          else Object.assign(group, { count: group.count + 1, row: y[row]! < y[group.row]! ? row : group.row });
        }
        const result = new Map(Array.from({ length: found[list]!.length / GROUP_WORDS }, (_, index) => {
          const words = found[list]!.subarray(index * GROUP_WORDS, (index + 1) * GROUP_WORDS);
          return [words[COLOR_WORD]!, { count: words[COUNT_WORD]!, row: words[ROW_WORD]! }];
        }));
        assert.equal(result.size, groups.size, name);
        for (const [color, group] of groups) assert.deepEqual(result.get(color), group, name);
      });

      // Lines between two axes round each row in another way, by its number.
      const side = 24;
      const steps = { above: side - 1, high: side - 2, low: 3, offset: 3, origin: 0, scale: 0.2 };
      const countLines = (values: LineCounting['colors']) => {
        const counter = createLineCounter()!;
        const table = counter.clear(side * side, 4);
        counter.prepare({ a: { ...steps, values: x }, b: { ...steps, values: y }, colors: values, rows, width: side })!(from, count);
        counter.finish();
        return table.slice();
      };
      assert.deepEqual(countLines({ shift: 0, values: { base: colors, paints } }), countLines({ shift: 0, values: painted }), name);
    }
  }
}
