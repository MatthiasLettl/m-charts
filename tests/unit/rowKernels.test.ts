import assert from 'node:assert/strict';

import {
  createAllTest, createAnyTest, createBlockReader, createColumnZones, createNotTest, createRangeTest, createShapeSearch, hasDifferentBlocks,
  measureColumn, measureColumnInSteps, runBlocks, type BlockTest,
} from '../../packages/m-charts/src/client-data-view/core/columnScan.ts';
import { createOutlineTest, createPolygonGrid, createPolygonOutline, NARROW_REACH } from '../../packages/m-charts/src/client-data-view/core/polygonGrid.ts';
import { countRowMask, createRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';
import {
  createKernelZones, createNumberCounter, createRowCounter, createRowPacker, createRowPainter, createRowRunner, hasRowKernels, KERNEL_ROWS, type KernelNumbers, type NumberKernel, type RowKernel,
} from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';

let seed = 11;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;

assert.ok(hasRowKernels(), 'Node has WebAssembly with SIMD');

// The kernels mark the same rows as a plain loop, for every type and for rows that end anywhere in a block.
const special = [NaN, Infinity, -Infinity, 0, -0, 1, -1, 0.1, 1e-40, 3e38, 1e300, 127, 128, 255, 256, 65535, -32768, 2 ** 31, 2 ** 32 - 1];
const types = [
  Uint8Array, Uint8ClampedArray, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array,
];
const mark = (count: number, matches: (row: number) => boolean) => {
  const rows = new Uint32Array(Math.ceil(count / 32));
  for (let row = 0; row < count; row += 1) if (matches(row)) rows[row >>> 5]! |= 1 << (row & 31);
  return rows;
};
const run = (kernel: RowKernel, count: number) => {
  const rows = new Uint32Array(Math.ceil(count / 32));
  const result = createRowRunner(kernel)!.run(0, count, rows);
  assert.equal(result.markedCount, countRowMask(rows));
  return { ...result, rows };
};
const isFinite = (value: number) => value - value === 0;

for (const Type of types) {
  for (const count of [1, 31, 33, 4097, KERNEL_ROWS, KERNEL_ROWS * 2 + 77]) {
    const values: KernelNumbers = Type.from({ length: count }, () => random() < 0.1 ? pick(special) : (random() - 0.4) * pick([3, 300, 70_000]));
    for (let round = 0; round < 6; round += 1) {
      const bounds = [pick([random() * 200 - 100, pick([...special.filter(isFinite), -Number.MAX_VALUE])]), pick([random() * 200, Number.MAX_VALUE, -0.5, 255.5])];
      const [min, max] = [Math.min(...bounds), Math.max(...bounds)] as [number, number];
      const range: RowKernel = { max, min, op: 'range', values };
      const expected = mark(count, (row) => values[row]! >= min && values[row]! <= max);
      assert.deepEqual(run(range, count).rows, expected, `${Type.name} ${count}: ${min} to ${max}`);
      assert.deepEqual(run({ ...range, zones: createKernelZones(values)! }, count).rows, expected);
      const measured = run({ arg: range, op: 'measure', values }, count).ranges[0]!;
      const inside = Array.from(values).filter((value) => value >= min && value <= max);
      // Zeros may come with either sign.
      assert.equal(measured.min + 0, inside.reduce((low, value) => Math.min(low, value), Infinity) + 0);
      assert.equal(measured.max + 0, inside.reduce((high, value) => Math.max(high, value), -Infinity) + 0);
      assert.equal(measured.finiteCount, inside.length);
    }
    if (values.BYTES_PER_ELEMENT < 4 && !(values instanceof Uint8ClampedArray)) {
      const shown = mark(count, () => random() < pick([0.1, 1]));
      for (const rows of [{ op: 'all' }, { mask: shown, op: 'mask' }] as const) {
        const first = values instanceof Int8Array || values instanceof Int16Array ? -(2 ** (8 * values.BYTES_PER_ELEMENT - 1)) : 0;
        const expected = new Int32Array(256 ** values.BYTES_PER_ELEMENT);
        values.forEach((value, row) => { expected[value - first]! += rows.op === 'all' ? 1 : shown[row >>> 5]! >>> (row & 31) & 1; });
        assert.deepEqual(createNumberCounter({ counted: values, rows })!.count(0, count), expected);
      }
    }
    const steps = { offset: pick([0.5, 100, -3]), origin: pick([0, 1e9, -0.25]), scale: pick([1, 0, 1e-3, 3e4]), values };
    const position = (row: number) => (values[row]! - steps.origin) * steps.scale + steps.offset;
    const packed = new Uint32Array(Math.ceil(count / 2));
    const isMoved = createRowPacker(steps)!.pack(0, count, packed);
    const all = Array.from({ length: count }, (_, row) => position(row));
    assert.deepEqual([...new Uint16Array(packed.buffer, 0, count)],
      all.map((at) => !isFinite(at) ? 65_535 : at < 0 ? 0 : at < 65_535 ? Math.trunc(at) : 65_534), `${Type.name} packed`);
    assert.equal(isMoved, all.some((at) => isFinite(at) && !(at >= 0 && at < 65_535)));
    const members = Uint32Array.from({ length: 9 }, () => random() * 2 ** 32);
    assert.deepEqual(run({ members, op: 'members', values }, count).rows, mark(count, (row) => {
      const value = values[row]!;
      return Number.isInteger(value) && value >= 0 && value < 288 && (members[value >>> 5]! >>> (value & 31) & 1) === 1;
    }), `${Type.name} members`);
  }
}

// Rows behind the end of a mask are not marked, and rows behind the end of a column have no value, whatever the kernels read before.
for (const count of [KERNEL_ROWS, KERNEL_ROWS + 1, KERNEL_ROWS * 2 + 77]) {
  const values = Float32Array.from({ length: count }, () => random());
  const whole = new Uint32Array(Math.ceil(count / 32)).fill(0xffff_ffff);
  for (const end of [0, 1, 700, KERNEL_ROWS / 32, Math.ceil(count / 32) - 1]) {
    const mask = whole.slice(0, end);
    const short = values.slice(0, end * 32);
    const expected = mark(count, (row) => row < end * 32 && values[row]! >= 0.25);
    const range: RowKernel = { max: 1, min: 0.25, op: 'range', values };
    for (const kernel of [
      { args: [{ mask, op: 'mask' }, range], op: 'and' }, { args: [range, { mask, op: 'mask' }], op: 'and' }, { ...range, values: short },
    ] as const) {
      run({ args: [{ mask: whole, op: 'mask' }, range], op: 'and' }, count);
      assert.deepEqual(run(kernel, count).rows, expected, `${count} rows, ${end} words`);
    }
    const marks = new Uint8Array(256).fill(1);
    const codes = new Uint8Array(end * 32).fill(7);
    run({ marks, op: 'codes', values: new Uint8Array(count).fill(9) }, count);
    const found = run({ marks: marks.map((_, code) => Number(code === 7)), op: 'codes', values: codes }, count);
    assert.equal(found.markedCount, Math.min(count, end * 32));
  }
}

// Values are counted in the same cells as in a plain loop, with equal and other steps between the cells, and next to their starts.
for (const Type of types) {
  const round = Type === Float32Array ? Math.fround : Number;
  const count = KERNEL_ROWS + 4099;
  const scale = Type === Float32Array || Type === Float64Array ? 1 : 100;
  for (const [low, step, cellCount] of [
    [0, 0.1, 64], [0, 1, 7], [-0.3, 1 / 3, 300], [-1e6, 0.5, 40], [5, 3, 1], [-20, 7.7, 900], [1e5 + 0.1, 1 / 64, 200], [0, 0.1, 2],
  ] as const) {
    for (const isRegular of [true, false]) {
      const starts = Float64Array.from([...new Set(Array.from({ length: cellCount + 1 }, (_, index) =>
        round((low + (isRegular ? index : index + random() * 0.9 * (index % 3)) * step) * scale)))].sort((a, b) => a - b));
      if (starts.length < 2) continue;
      const near = (row: number) => {
        const start = starts[Math.floor(random() * starts.length)]!;
        return row % 4 === 0 ? start : row % 4 === 1 ? start + (random() - 0.5) * 2 ** -22 * Math.abs(start) : start + (random() - 0.5) * step * scale * 3;
      };
      const values: KernelNumbers = Type.from({ length: count }, (_, row) => random() < 0.05 ? pick(special) : near(row));
      const codes = Uint8Array.from({ length: count }, () => random() * 5);
      const [shown, marks] = [0.7, 0.2].map((share) => createRowMask(Array.from({ length: count }, (_, row) => row).filter((row) => row > 500 && random() < share), count));
      const hasRow = (mask: Uint32Array, row: number) => (mask[row >>> 5]! >>> (row & 31) & 1) === 1;
      const findCell = (value: number) => {
        const next = starts.findIndex((start) => !(value >= start));
        return next < 0 || Number.isNaN(value) ? 0 : next;
      };
      const cells = Array.from(values, findCell);
      const from = 32 * 3;
      const expected = {
        classCounts: new Uint32Array(starts.length * 5), counts: new Uint32Array(starts.length),
        firstRows: new Uint32Array(starts.length * 5), firstValues: new Float64Array(starts.length * 5).fill(Infinity), marked: new Uint32Array(starts.length),
      };
      const painted = Uint32Array.from({ length: count }, () => 77);
      for (let row = from; row < count; row += 1) {
        const cell = cells[row]!;
        const place = cell * 5 + codes[row]!;
        if (hasRow(shown, row)) painted[row] = cell + 1000;
        if (cell === 0 || !hasRow(shown, row)) continue;
        expected.counts[cell]! += 1;
        expected.classCounts[place]! += 1;
        if (hasRow(marks, row)) expected.marked[cell]! += 1;
        if (values[row]! < expected.firstValues[place]!) {
          expected.firstValues[place] = values[row]!;
          expected.firstRows[place] = row;
        }
      }
      const name = `${Type.name} from ${low} by ${step}, ${isRegular}`;
      const input = { cells: { starts, values }, marked: { mask: marks, op: 'mask' }, rows: { mask: shown, op: 'mask' } } as const;
      const counter = createRowCounter(input);
      assert.ok(counter, name);
      // Two runs start from zero each.
      counter.count(0, count);
      const result = counter.count(from, count);
      assert.deepEqual([result.counts, result.marked, result.firstRows.length], [expected.counts, expected.marked, 0], name);
      const palette = Uint32Array.from({ length: 256 }, (_, code) => code);
      const classes = { base: 0, count: 5, paints: [{ op: 'codes', palette, rows: { op: 'all' }, values: codes }] } as const;
      const colored = createRowCounter({ ...input, classes })!.count(from, count);
      assert.deepEqual([colored.counts, colored.marked], [expected.classCounts, expected.marked], name);
      assert.deepEqual(colored.firstValues.subarray(5), expected.firstValues.subarray(5), name);
      colored.counts.forEach((classCount, place) => { if (classCount > 0) assert.equal(colored.firstRows[place], expected.firstRows[place], name); });
      const out = new Uint32Array(count).fill(77);
      createRowPainter({ base: 77, paints: [{ cells: input.cells, first: 1000, op: 'cells', rows: input.rows }] })!.paint(from, count, out);
      assert.deepEqual(out, painted, name);
    }
  }
}
// Colors of the last work do not count for the rows after the last one.
{
  createRowPainter({ base: 0xffff_fff0, paints: [] })!.paint(0, KERNEL_ROWS, new Uint32Array(KERNEL_ROWS));
  const paints = [{ op: 'codes', palette: Uint32Array.of(0, 1), rows: { op: 'all' }, values: Uint8Array.of(0, 1, 1) }] as const;
  const cells = { starts: Float64Array.of(0, 1, 2), values: Float32Array.of(0.5, 0.25, 1) };
  assert.deepEqual(createRowCounter({ cells, classes: { base: 0, count: 2, paints }, rows: { op: 'all' } })!.count(0, 3).counts, Uint32Array.of(0, 0, 1, 1, 0, 1));
}
// A number of the rows is calculated again for the colors, which only see the few rows that are left.
{
  const count = KERNEL_ROWS + 99;
  const values = Float64Array.from({ length: count }, (_, row) => row % 5 === 0 ? 3 + row % 2 : 1);
  const number: NumberKernel = { number: { number: { op: 'column', values }, op: 'exp' }, op: 'log' };
  const rows: RowKernel = { max: 9, min: 2.5, number, op: 'between' };
  const paints = [3, 4].map((value, color) => ({ op: 'constant', rows: { max: value + 0.1, min: value - 0.1, number, op: 'between' }, value: color }) as const);
  const { counts } = createRowCounter({ cells: { starts: Float64Array.of(0, 10), values: new Uint8Array(count) }, classes: { base: 0, count: 2, paints }, rows })!.count(0, count);
  const even = Math.ceil(count / 10);
  assert.deepEqual(counts, Uint32Array.of(0, 0, even, Math.ceil(count / 5) - even));
}
// Far too many starts next to each other need the slower way.
assert.equal(createRowCounter({
  cells: { starts: Float64Array.from({ length: 100 }, (_, index) => index < 99 ? index * 1e-9 : 1e9), values: new Float64Array(1) }, rows: { op: 'all' },
}) === null, false);
assert.equal(createRowCounter({
  cells: { starts: Float64Array.of(-1e9, ...Array.from({ length: 99 }, (_, index) => index * 1e-9), 1e9, 2e9), values: new Float64Array(1) }, rows: { op: 'all' },
}), null);

// Codes, 64-bit times, masks and every combination of them.
{
  const count = KERNEL_ROWS * 3 + 1234;
  const bytes = Uint8Array.from({ length: count }, () => random() * 256);
  const shorts = Uint16Array.from({ length: count }, () => random() * 65_536);
  const epochs = BigInt64Array.from({ length: count }, () => BigInt(Math.floor((random() - 0.5) * 2 ** 52)) * 1000n);
  const mask = createRowMask(Array.from({ length: count }, (_, row) => row).filter(() => random() < 0.3), count);
  const byteMarks = Uint8Array.from({ length: 256 }, () => random() * 2);
  const shortMarks = Uint8Array.from({ length: 60_000 }, () => random() * 2);
  const [min, max] = [-(2n ** 60n), 2n ** 58n + 1n];
  const leaves: readonly (readonly [RowKernel, (row: number) => boolean])[] = [
    [{ marks: byteMarks, op: 'codes', values: bytes }, (row) => byteMarks[bytes[row]!] === 1],
    [{ marks: shortMarks, op: 'codes', values: shorts }, (row) => shortMarks[shorts[row]!] === 1],
    [{ max, min, op: 'epochs', values: epochs }, (row) => epochs[row]! >= min && epochs[row]! <= max],
    [{ mask, op: 'mask' }, (row) => (mask[row >>> 5]! >>> (row & 31) & 1) === 1],
    [{ op: 'all' }, () => true],
    [{ op: 'none' }, () => false],
    [{ max: 90, min: 20, op: 'range', values: bytes }, (row) => bytes[row]! >= 20 && bytes[row]! <= 90],
  ];
  const create = (depth: number): readonly [RowKernel, (row: number) => boolean] => {
    if (depth === 0 || random() < 0.2) return pick(leaves);
    if (random() < 0.25) {
      const [arg, matches] = create(depth - 1);
      return [{ arg, op: 'not' }, (row) => !matches(row)];
    }
    const op = pick(['and', 'or'] as const);
    const args = Array.from({ length: Math.floor(random() * 4) }, () => create(depth - 1));
    const tests = args.map(([, matches]) => matches);
    return [{ args: args.map(([kernel]) => kernel), op }, (row) => op === 'and'
      ? tests.every((matches) => matches(row)) : tests.some((matches) => matches(row))];
  };
  for (const [kernel, matches] of leaves) assert.deepEqual(run(kernel, count).rows, mark(count, matches), kernel.op);
  for (let round = 0; round < 60; round += 1) {
    const [kernel, matches] = create(3);
    assert.deepEqual(run(kernel, count).rows, mark(count, matches), JSON.stringify(kernel, (key, value: unknown) => ArrayBuffer.isView(value) ? key : typeof value === 'bigint' ? String(value) : value));
  }
  // Two runs from one runner, the second one after another program has used the same memory.
  const runner = createRowRunner(leaves[0]![0])!;
  const rows = new Uint32Array(Math.ceil(count / 32));
  runner.run(0, KERNEL_ROWS + 2048, rows);
  run(leaves[1]![0], count);
  runner.run(KERNEL_ROWS + 2048, count, rows);
  assert.deepEqual(rows, mark(count, leaves[0]![1]));
  for (const [low, high] of [[0n, 1n << 63n], [-(1n << 63n) - 1n, 0n]] as const) assert.equal(createRowRunner({ max: high, min: low, op: 'epochs', values: epochs }), null, 'more than 64 bits');
  assert.equal(createRowRunner({ args: Array.from({ length: 17 }, () => ({ max: 1, min: 0, op: 'range', values: new Uint8Array(9) })), op: 'and' }), null);
}

// Shapes match the exact test for each row, also next to the outline and far away from zero.
for (const Type of [Float32Array, Float64Array, Int16Array]) {
  // The first ones fit into 32-bit floats with room to spare, just so, and not at all.
  for (const { gridSize, offset, size } of [
    { gridSize: 64, offset: 0, size: 1 }, { gridSize: 512, offset: 0, size: 1 }, { gridSize: 512, offset: 1000, size: 1 },
    { gridSize: 64, offset: 1e5, size: 10 }, { gridSize: 256, offset: 1e5, size: 10 }, { gridSize: 64, offset: -4e6, size: 3 },
  ]) {
    const scale = Type === Int16Array ? 9000 : size;
    const start = Type === Int16Array ? 0 : offset;
    const count = KERNEL_ROWS + 999;
    const points = Array.from({ length: 40 }, (_, index) => {
      const angle = index / 40 * Math.PI * 2;
      const radius = 0.2 + 0.25 * random();
      return { x: start + scale * (0.5 + radius * Math.cos(angle)), y: scale * (0.5 + radius * Math.sin(angle)) };
    });
    const place = (from: number, coordinate: 'x' | 'y') => Type.from({ length: count }, (_, row) =>
      row < 400 ? points[row % 40]![coordinate] : random() < 0.01 ? NaN : from + scale * (random() * 1.2 - 0.1));
    const x = place(start, 'x');
    const y = place(0, 'y');
    const bounds = (coordinate: 'x' | 'y') => {
      const all = points.map((point) => point[coordinate]);
      return { max: Math.max(...all), min: Math.min(...all) };
    };
    for (const startsAtLast of [true, false]) {
      const grid = createPolygonGrid(points, gridSize, undefined, NARROW_REACH);
      const outline = createPolygonOutline(points, startsAtLast);
      assert.ok(grid && outline);
      const isInside = createOutlineTest(outline);
      const [inX, inY] = [bounds('x'), bounds('y')];
      const hasX = (row: number) => x[row]! >= inX.min && x[row]! <= inX.max;
      const search = createShapeSearch(
        { ...inX, read: createBlockReader(x) }, { ...inY, read: createBlockReader(y) }, { grid, isInside, outline },
      );
      const rows = new Uint32Array(Math.ceil(count / 32));
      search.run(0, count, rows);
      assert.deepEqual(rows, mark(count, (row) => hasX(row) && y[row]! >= inY.min && y[row]! <= inY.max && isInside(x[row]!, y[row]!)));
      assert.equal(search.candidateCount, countRowMask(mark(count, hasX)));
    }
  }
}

// Zones only pay off where the blocks of a column differ.
{
  const count = 200_000;
  const create = (find: (row: number) => number) => createBlockReader(Float64Array.from({ length: count }, (_, row) => find(row)));
  const mixed = Array.from({ length: count }, random);
  const columns: [boolean, (row: number) => number][] = [
    [false, (row) => mixed[row]!], [false, (row) => mixed[row]! + mixed[count - 1 - row]! + mixed[row ^ 1]!], [true, (row) => row], [true, () => 5], [true, () => Number.NaN],
    [true, (row) => mixed[row]! + Math.floor(row / 20_000)], [true, (row) => row < count / 2 ? mixed[row]! : Number.NaN],
  ];
  for (const [isUseful, find] of columns) assert.equal(hasDifferentBlocks(count, create(find)), isUseful, String(find));
}

// Tests with a kernel and the loops behind them agree, with and without zones.
{
  const count = 70_001;
  const values = Float32Array.from({ length: count }, (_, row) => row % 1000 === 7 ? NaN : row / 9 + random());
  const read = createBlockReader(values);
  const loop = (test: BlockTest): BlockTest => (start, size, out, at) => test(start, size, out, at);
  const zones = createColumnZones(count, read);
  const loopZones = createColumnZones(count, (start, size, out) => read(start, size, out));
  assert.equal(zones.rows, KERNEL_ROWS);
  assert.equal(loopZones.rows, 2048);
  for (const known of [undefined, zones, loopZones]) {
    const test = createAllTest([
      createAnyTest([createRangeTest(read, 100, 300, known), createRangeTest(read, 5000, 1e9, known)]),
      createNotTest(createRangeTest(read, 200, 210, known)),
    ]);
    const [fast, slow] = [new Uint32Array(Math.ceil(count / 32)), new Uint32Array(Math.ceil(count / 32))];
    runBlocks(test, 0, count, fast);
    runBlocks(loop(test), 0, count, slow);
    assert.ok(test.kernel);
    assert.deepEqual(fast, slow);
    const other = createBlockReader(Float64Array.from({ length: count }, (_, row) => row % 3 === 0 ? NaN : row));
    assert.deepEqual(measureColumn(count, read, fast, other), measureColumn(count, (start, size, out) => read(start, size, out), fast, other));
  }
}

// The smallest and largest value are the same in steps, also of values that no kernel reads.
{
  const count = 2 ** 22 + 77;
  const values = Float32Array.from({ length: count }, (_, row) => row % 7 === 0 ? NaN : row % 11 === 0 ? Infinity : random() - 0.5);
  [values[count - 1], values[1]] = [-3, 4];
  const plain = Array.from(values.subarray(0, 40_000));
  for (const column of [values, Uint16Array.from({ length: count }, (_, row) => 9 + row % 50_000), plain, [NaN, Infinity], []]) {
    for (const mask of [null, Uint32Array.from({ length: Math.ceil(column.length / 32) }, (_, word) => word % 3 === 0 ? -1 : word % 3 === 1 ? 0 : 0x0f0f_0f0d)]) {
      let [max, min] = [-Infinity, Infinity];
      column.forEach((value: number, row: number) => {
        if (Number.isFinite(value) && (mask === null || mask[row >>> 5]! >>> (row & 31) & 1)) [max, min] = [Math.max(max, value), Math.min(min, value)];
      });
      assert.deepEqual(runNow(measureColumnInSteps(column, mask)), min <= max ? { max, min } : undefined);
    }
  }
}

console.log('Row kernel tests passed');
