import assert from 'node:assert/strict';

import { addBrushedRows, BrushSelection, getMarkedRows, selectParallelRecordIdsByBrushes } from '../../packages/m-charts/src/m-parallel/core/brushSelection.ts';
import { createParallelWebgpuBuffers, type ParallelBuffers } from '../../packages/m-charts/src/m-parallel/core/buffers.ts';
import { readColumnRange } from '../../packages/m-charts/src/m-parallel/core/columnRange.ts';
import { boundParallelBuffers } from '../../packages/m-charts/src/m-parallel/core/keptLineCounts.ts';
import { MarkedRows } from '../../packages/m-charts/src/m-parallel/core/markedRows.ts';
import { CpuLineCount, countActiveRows, createMarkedLayer, gatherLines, lineRowTotal, normalizeLineRows, sampleLineRows, type LineRows } from '../../packages/m-charts/src/m-parallel/core/lineCounting.ts';
import {
  countLines, createMotionSteps, createRowGrid, createRowPlacer, createRowSteps, lineColorShift, lineDisplayValue, lineTableSize, heavyCellLimit, resolveLineRange, stepsCover, stepsMatch,
  writeEntryRows, writeRowEdges,
  type AxisSteps, type LineRange, type RowGrid,
} from '../../packages/m-charts/src/m-parallel/core/lineTables.ts';
import { getRowMaskCount, rowMaskToIndices, type RowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { createLineCounter } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';
import { markAppended } from '../../packages/m-charts/src/plot-engine/core/appendedRows.ts';
import { mixBits } from '../../packages/m-charts/src/plot-engine/core/mixBits.ts';
import { createColumnPacker, packValues } from '../../packages/m-charts/src/m-parallel-webgpu/core/gpuPages.ts';

let seed = 11;
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const count = 70_000;
const special = [Number.NaN, 0, 100, 25, 75, 50];
const column = () => Float32Array.from(
  { length: count }, () => random() < 0.02 ? special[Math.floor(random() * special.length)]! : random() * 100);
const a = column();
const b = column();
const color = new Uint8Array(count * 4).map((_, index) => index % 4 === 3 ? (index % 28 === 3 ? 0 : Math.floor(random() * 256)) : Math.floor(random() * 256));
const activeMask = new Uint32Array(Math.ceil(count / 32)).map((_, word) => word % 9 < 3 ? 0xffff_ffff : Math.floor(random() * 2 ** 32));
const buffers = createParallelWebgpuBuffers({
  axisOrder: ['a', 'b'], color, colorFormat: 'rgba8', ids: { length: count } as unknown as string[], valuesByAxis: { a, b },
});
const visible = (row: number) => ((activeMask[row >>> 5]! >>> (row & 31)) & 1) === 1;

/** The row of pixels that a value lies in, straight from its position. */
function pixelRow(value: number, range: LineRange, grid: RowGrid): number {
  const display = lineDisplayValue(value, range);
  return value >= range.min && value <= range.max ? Math.min(
    Math.floor(display / grid.size + 1 / 32), Math.floor(lineDisplayValue(range.max, range) / grid.size + 1 / 32)) : Math.floor(display / grid.size);
}

function countRows(layer: LineRows, axisA: AxisSteps, axisB: AxisSteps, rangeA: LineRange, rangeB: LineRange, grid: RowGrid, deadline = Infinity, motion = false) {
  const counter = new CpuLineCount({ a: axisA, axisA: 'a', axisB: 'b', b: axisB, layer, motion });
  while (!counter.run(deadline)) assert.ok(counter.started);
  const { channels, heavy, table } = counter;
  const width = lineTableSize(axisA);
  const edges = [new Uint32Array(grid.count + 1), new Uint32Array(grid.count + 1)];
  writeRowEdges(axisA, rangeA, grid, edges[0]!);
  writeRowEdges(axisB, rangeB, grid, edges[1]!);
  assert.equal(edges[0]!.at(-1), lineTableSize(axisA) - 1, 'the last edge includes the values above the range');
  const rowsA = new Uint32Array(width);
  const rowsB = new Uint32Array(lineTableSize(axisB));
  writeEntryRows(edges[0]!, grid.count, rowsA);
  writeEntryRows(edges[1]!, grid.count, rowsB);
  assert.ok(heavy.cells.length / (channels + 1) <= heavyCellLimit(motion));
  // Few cells are all drawn as lines. The largest count holds all rows that are not.
  assert.equal(heavy.threshold === 1, table.at(-1) === 0);
  const heavySums = new Float64Array(grid.count * grid.count * channels);
  for (let index = 0; index < heavy.cells.length; index += channels + 1) {
    const cell = heavy.cells[index]!;
    assert.ok(heavy.cells[index + channels]! >= heavy.threshold);
    for (let channel = 0; channel < channels; channel++) {
      heavySums[(rowsB[Math.floor(cell / width)]! * grid.count + rowsA[cell % width]!) * channels + channel]! += heavy.cells[index + 1 + channel]!;
    }
  }
  const at = (x: number, y: number, channel: number) => table[(y * width + x) * channels + channel]!;
  return (left: number, right: number, channel = 0) => heavySums[(right * grid.count + left) * channels + channel]! + ((
    at(edges[0]![left + 1]!, edges[1]![right + 1]!, channel) - at(edges[0]![left]!, edges[1]![right + 1]!, channel) -
    at(edges[0]![left + 1]!, edges[1]![right]!, channel) + at(edges[0]![left]!, edges[1]![right]!, channel)) >>> 0);
}

function reference(rows: Iterable<number>, rangeA: LineRange, rangeB: LineRange, grid: RowGrid): Uint32Array {
  const cells = new Uint32Array(grid.count * grid.count);
  for (const row of rows) cells[pixelRow(b[row]!, rangeB, grid) * grid.count + pixelRow(a[row]!, rangeA, grid)]!++;
  return cells;
}

const all = Array.from({ length: count }, (_, row) => row);
const layers: [string, LineRows, number[]][] = [
  ['all rows', { buffers, count, styled: false, version: 1 }, all],
  ['visible rows', { buffers: { ...buffers, activeMask }, count: countActiveRows(activeMask, count), styled: false, version: 2 }, all.filter(visible)],
  ['listed rows', { buffers, count: 3, rows: Uint32Array.of(5, 900, 69_999), styled: false, version: 3 }, [5, 900, 69_999]],
];
const views: [LineRange, LineRange][] = [
  [{ max: 100, min: 0 }, { max: 100, min: 0 }],
  [{ max: 75, min: 25 }, { max: 100, min: 0 }],
  [{ max: 61.5, min: 60.25 }, { max: 75, min: -20 }],
];
for (const height of [37, 100]) {
  const grid = createRowGrid(height);
  for (const [rangeA, rangeB] of views) {
    for (const [name, layer, rows] of layers) {
      const expected = reference(rows, rangeA, rangeB, grid);
      // In motion fewer cells are drawn as lines, so that some stay in the table.
      for (const motion of [false, true]) {
        const deadline = name === 'all rows' ? -Infinity : Infinity;
        const lines = countRows(layer, createRowSteps(rangeA, grid), createRowSteps(rangeB, grid), rangeA, rangeB, grid, deadline, motion);
        let total = 0;
        for (let right = 0; right < height; right++) for (let left = 0; left < height; left++) {
          assert.equal(lines(left, right), expected[right * height + left], `${name}, ${height} rows, cell ${left}, ${right}`);
          total += lines(left, right);
        }
        assert.equal(total, layer.count, 'no line is lost');
      }
    }
  }
}

// Color sums hold what each visible row adds, and fully transparent rows add nothing.
for (const height of [37, 100]) {
  const grid = createRowGrid(height);
  const range = { max: 100, min: 0 };
  const steps = createRowSteps(range, grid);
  const lines = countRows({ buffers: { ...buffers, activeMask }, count, styled: true, version: 4 }, steps, steps, range, range, grid, Infinity, height > 64);
  const expected = new Float64Array(height * height * 4);
  const rowsOf = new Uint32Array(height * height);
  for (const row of all.filter(visible)) {
    const alpha = color[row * 4 + 3]!;
    if (alpha === 0) continue;
    const cell = pixelRow(b[row]!, range, grid) * height + pixelRow(a[row]!, range, grid);
    rowsOf[cell]!++;
    for (let channel = 0; channel < 3; channel++) expected[cell * 4 + channel]! += color[row * 4 + channel]! * alpha / 255;
    expected[cell * 4 + 3]! += alpha;
  }
  for (let right = 0; right < height; right++) for (let left = 0; left < height; left++) for (let channel = 0; channel < 4; channel++) {
    const cell = right * height + left;
    assert.ok(Math.abs(lines(left, right, channel) - expected[cell * 4 + channel]!) <= 1.01 * rowsOf[cell]!, 'each row rounds by one unit at most');
  }
}

// Many faint rows keep their color, also where the sums have no room for all bits. Taking rows away gives the counts from before.
{
  const steps = createRowSteps({ max: 1, min: 0 }, createRowGrid(4));
  const rows = 40_000;
  const values = new Float32Array(rows);
  const listed = Uint32Array.from({ length: rows / 5 }, (_, index) => index * 5 + 2);
  for (const colorShift of [0, 1, 2, 5]) for (const opacity of [1, 2, 3, 7, 40, 128, 254, 255]) for (const rgb of [[255, 128, 0], [100, 20, 3]] as const) {
    const input = {
      a: steps, b: steps, colors: new Uint32Array(rows).fill((opacity << 24 | rgb[2] << 16 | rgb[1] << 8 | rgb[0]) >>> 0), colorShift,
      shiftA: 0, shiftB: 0, table: new Int32Array(lineTableSize(steps) ** 2 * 4), valuesA: values, valuesB: values,
    };
    const name = `rgb(${rgb}) with opacity ${opacity} and ${colorShift} bits less`;
    const check = (count: number) => {
      const cell = input.table.findLastIndex((sum) => sum !== 0) >> 2;
      const sums = input.table.subarray(cell * 4, cell * 4 + 4);
      [...rgb, 255].forEach((value, channel) => {
        const expected = count * value * opacity / 255 / 2 ** colorShift;
        assert.ok(Math.abs(sums[channel]! - expected) <= 4 + count * 0.004 / 2 ** colorShift, `${name}: ${sums[channel]} instead of ${expected}`);
        assert.ok(sums[channel]! <= sums[3]!, 'no color is brighter than its opacity allows');
      });
    };
    countLines(input, 0, rows);
    check(rows);
    const before = input.table.slice();
    countLines(input, 0, listed.length, listed);
    countLines({ ...input, sign: -1 }, 0, listed.length, listed);
    assert.deepEqual(input.table, before);
    countLines({ ...input, sign: -1 }, 0, rows, Uint32Array.from({ length: rows }, (_, row) => row).filter((row) => row % 5 !== 2));
    check(listed.length);
  }
  for (const rowCount of [1, 2 ** 24, 2 ** 24 + 1, 25_000_000, 2 ** 25, 2 ** 25 + 1, 500_000_000]) {
    const shift = lineColorShift(rowCount);
    assert.ok(rowCount * (255 / 2 ** shift) <= 2 ** 32 && (shift === 0 || rowCount * 256 / 2 ** (shift - 1) > 2 ** 32), `${rowCount} rows`);
  }
}

// A table for a gesture answers for every range inside of it, off by one row at most.
{
  const grid = createRowGrid(100);
  const domain = { max: 100, min: 0 };
  const start = { max: 60, min: 40 };
  const motion = createMotionSteps(start, domain, grid, 4096);
  const fixed = createRowSteps(domain, grid);
  assert.ok(stepsCover(motion, start, domain, 0.1));
  assert.ok(!stepsCover(motion, { max: 95, min: 80 }, domain));
  assert.ok(!stepsMatch(motion, start, grid) && stepsMatch(createRowSteps(start, grid), start, grid));
  const range = { max: 66, min: 35.5 };
  const lines = countRows(layers[0]![1], motion, fixed, range, domain, grid);
  const expected = reference(all, range, domain, grid);
  const total = (cells: (left: number, right: number) => number, to: number) => {
    let sum = 0;
    for (let right = 0; right < 100; right++) for (let left = 0; left < to; left++) sum += cells(left, right);
    return sum;
  };
  for (let row = 8; row < 96; row++) {
    const lower = total((left, right) => expected[right * 100 + left]!, row);
    const upper = total((left, right) => expected[right * 100 + left]!, Math.min(100, row + 2));
    const found = total(lines, Math.min(100, row + 1));
    assert.ok(found >= lower && found <= upper, `row ${row} of a picture in motion`);
  }
  assert.equal(total(lines, 100), count);
}

// Lines that are drawn one by one end in the middle of the rows of pixels where the tables have them.
for (const grid of [createRowGrid(100), createRowGrid(100, 1, 20)]) {
  const [rangeA, rangeB] = views[1]!;
  const middle = (value: number, range: LineRange) => {
    const { bins } = grid;
    const inside = value >= range.min && value <= range.max;
    const size = (range.max - range.min) / (bins ?? 1);
    const bin = Math.min((bins ?? 1) - 1, Math.floor((value - range.min) / size + (bins ?? 1) / 2 ** 16));
    return (pixelRow(bins === undefined || !inside ? value : range.min + (bin + 0.5) * size, range, grid) + 0.5) / 100;
  };
  const { count: drawn, next, positions } = gatherLines(layers[1]![1], 'a', 'b', rangeA, rangeB, grid, 0, 1_000);
  assert.equal(drawn, 1_000);
  const rows = all.filter(visible).slice(0, 1_000);
  assert.equal(next, rows.at(-1)! + 1);
  rows.forEach((row, index) => {
    assert.equal(positions[index * 2], Math.fround(middle(a[row]!, rangeA)));
    assert.equal(positions[index * 2 + 1], Math.fround(middle(b[row]!, rangeB)));
  });
}

// Listed rows of compact columns are read on their own, not with all rows between them.
{
  let reads = 0;
  const read = <T extends ArrayLike<number>>(values: T) => (row: number) => {
    reads++;
    return values[row]!;
  };
  const packed = new Uint32Array(color.buffer);
  const compact = {
    ...buffers,
    rawValuesByAxis: {
      a: { __parallelCompactGetValue: read(a), __parallelCompactNumericView: true, length: count },
      b: { __parallelCompactGetValue: read(b), __parallelCompactNumericView: true, length: count },
    },
    styleBuffers: { ...buffers.styleBuffers!, color: { __parallelCompactGetPackedRgba: read(packed), __parallelCompactRgbaView: true, length: count * 4 } },
  } as unknown as ParallelBuffers;
  const steps = createRowSteps({ max: 100, min: 0 }, createRowGrid(100));
  const listed = Uint32Array.from({ length: count / 100 }, (_, index) => index * 100 + index % 7);
  for (const styled of [false, true]) {
    const run = (source: ParallelBuffers) => {
      const layer = { buffers: source, count: listed.length, rows: listed, styled, version: 1 };
      const counter = new CpuLineCount({ a: steps, axisA: 'a', axisB: 'b', b: steps, layer, motion: false });
      assert.ok(counter.run(Infinity));
      return counter;
    };
    reads = 0;
    const counter = run(compact);
    assert.equal(reads, listed.length * (styled ? 3 : 2));
    const expected = run(buffers);
    assert.deepEqual(counter.table, expected.table);
    assert.deepEqual(counter.heavy, expected.heavy);
  }
}

// Values far from zero lie in the same rows of pixels as the same values next to it. Times in microseconds need all of their digits.
{
  const grid = createRowGrid(720);
  const read = (origin: number) => {
    const shift = (values: Float32Array) => Float64Array.from(values, (value) => origin + Math.floor(value * 40));
    const valuesByAxis = { a: shift(a), b: shift(b) };
    const far = createParallelWebgpuBuffers({
      axisOrder: ['a', 'b'], color, colorFormat: 'rgba8', ids: { length: count } as unknown as string[], valuesByAxis,
    });
    const rows = Uint32Array.from({ length: 5_000 }, (_, index) => index * 13);
    const range = { max: origin + 4_000, min: origin };
    const zoomed = { max: origin + 2_500, min: origin + 1_500 };
    const steps = createRowSteps(range, grid);
    const pages = new Uint16Array(2_000);
    packValues(far, 0, 1_000, pages);
    return [
      ...[{ count, styled: false }, { count, styled: true }, { count: rows.length, rows, styled: false }, { count: rows.length, rows, styled: true }]
        .map((layer) => {
          const counter = new CpuLineCount({ a: steps, axisA: 'a', axisB: 'b', b: steps, layer: { ...layer, buffers: far, version: 9 }, motion: false });
          while (!counter.run(Infinity));
          return counter.table;
        }),
      ...[range, zoomed].flatMap((view) => {
        const edges = new Uint32Array(grid.count + 1);
        writeRowEdges(createMotionSteps(view, range, grid, 4096), view, grid, edges);
        return [edges, gatherLines({ buffers: far, count, styled: false, version: 9 }, 'a', 'b', view, view, grid, 0, 1_000).positions];
      }),
      pages,
    ];
  };
  const near = read(0);
  read(1_700_000_000_000_000).forEach((values, part) =>
    assert.equal(values.findIndex((value, index) => !Object.is(value, near[part]![index])), -1, `part ${part}`));

  const place = createRowPlacer({ max: 1_700_000_000_000_002, min: 1_700_000_000_000_000 }, grid);
  assert.deepEqual([0, 1, 2].map((value) => Math.floor(place(1_700_000_000_000_000 + value) * 720)), [0, 1, 2].map((value) =>
    Math.floor(createRowPlacer({ max: 2, min: 0 }, grid)(value) * 720)));
}

// Lists lose hidden, unknown and repeated rows; masks count their set bits.
assert.deepEqual([...normalizeLineRows({ ...buffers, activeMask: undefined }, Uint32Array.of(9, 3, 3, count, 4))], [3, 4, 9]);
// A sample has as many visible rows as asked for, also of rows that come in turn.
{
  const all = Uint32Array.from({ length: count }, (_, row) => row);
  const everySecond = new Uint32Array(Math.ceil(count / 32)).fill(0xaaaa_aaaa);
  const layer = (mask?: Uint32Array, rows?: Uint32Array): LineRows => ({
    buffers: { ...buffers, activeMask: mask }, count: rows?.length ?? countActiveRows(mask, count), rows, styled: false, version: 1,
  });
  for (const [rows, allowed] of [
    [layer(), all], [layer(activeMask), all.filter(visible)], [layer(everySecond), all.filter((row) => row % 2 === 1)],
    [layer(undefined, all.filter((row) => row % 3 === 0)), all.filter((row) => row % 3 === 0)],
  ] as const) {
    const sample = sampleLineRows(rows, 5_000);
    const known = new Set(allowed);
    assert.equal(sample.count, 5_000);
    assert.equal(sample.rows!.length, 5_000);
    assert.ok(sample.rows!.every((row, index) => known.has(row) && (index === 0 || row > sample.rows![index - 1]!)));
    const half = sample.rows!.filter((row) => row < count / 2).length;
    assert.ok(Math.abs(half - 2_500) < 60, `${half} rows of the first half`);
  }
  // Only some rows have a line from the first axis. Drawing in parts finds those of the sample, no matter how the parts end.
  const masks = new Map([['a', everySecond], ['b', new Uint32Array(everySecond.length).fill(-1)]]);
  const partial = sampleLineRows({ ...layer(), masks }, 5_000);
  for (const [axis, listed] of [['a', partial.rows!.filter((row) => row % 2 === 1)], ['b', partial.rows!]] as const) {
    let drawn = 0;
    for (let next = 0; next < lineRowTotal(partial);) {
      const lines = gatherLines(partial, axis, 'b', { max: 100, min: 0 }, { max: 100, min: 0 }, createRowGrid(720), next, 700);
      drawn += lines.count;
      next = lines.next;
    }
    assert.equal(drawn, listed.length, axis);
  }
  const odd = sampleLineRows(layer(), 5_000).rows!.filter((row) => row % 2 === 1).length;
  assert.ok(Math.abs(odd - 2_500) < 250, `${odd} odd rows`);
}
{
  const rows = Uint32Array.from({ length: 200 }, (_, index) => index);
  assert.deepEqual([...normalizeLineRows({ ...buffers, activeMask }, rows)], [...rows].filter(visible));
  assert.equal(countActiveRows(activeMask, count), all.filter(visible).length);
  assert.equal(countActiveRows(activeMask, 131), all.slice(0, 131).filter(visible).length);
}

// Brushes find the same rows as a check of each row, in one go or in steps, and list them once somebody reads the list.
{
  const brushes = { a: [{ max: 25, min: 10 }, { max: 50, min: 75 }], b: { max: 100, min: 50 } };
  const inside = (row: number) => ((a[row]! >= 10 && a[row]! <= 25) || (a[row]! >= 50 && a[row]! <= 75)) && b[row]! >= 50 && b[row]! <= 100;
  assert.deepEqual([...selectParallelRecordIdsByBrushes(buffers, brushes).sourceIndices], all.filter(inside));
  assert.equal(selectParallelRecordIdsByBrushes(buffers, {}).selectedCount, count);

  const others = Uint32Array.from({ length: activeMask.length }, (_, word) => mixBits(word));
  others[others.length - 1]! &= 0xffff_ffff >>> (32 - count % 32);
  const views = [activeMask, others].map((mask) => ({ ...buffers, activeMask: mask }));
  for (const isBound of [false, true]) {
    if (isBound) for (const view of views) boundParallelBuffers.add(view);
    // The second view has other visible rows of the same values.
    for (const view of views) {
      const isVisible = (row: number) => (view.activeMask[row >>> 5]! >>> (row & 31) & 1) === 1;
      const result = selectParallelRecordIdsByBrushes(view, brushes);
      const expected = all.filter((row) => isVisible(row) && inside(row));
      assert.equal(result.selectedCount, expected.length);
      const marked = getMarkedRows(result);
      const layer = createMarkedLayer(view, marked)!;
      assert.equal(layer.count, expected.length);
      assert.deepEqual([...layer.rows!], expected);
      assert.deepEqual([...result.sourceIndices], expected);
      assert.equal(result.sourceIndices, result.sourceIndices);
      // The rows of a brush in the other view.
      const [next] = views.filter((other) => other !== view);
      assert.deepEqual([...createMarkedLayer(next!, marked)!.rows!], expected.filter((row) => (next!.activeMask[row >>> 5]! >>> (row & 31) & 1) === 1));
      assert.equal(selectParallelRecordIdsByBrushes(view, brushes) === result, isBound);
    }
  }
  assert.equal(createMarkedLayer(buffers, getMarkedRows(selectParallelRecordIdsByBrushes(buffers, { a: { max: -5, min: -6 } }))), null);
}

// Many marked rows stay a mask, which more rows of a stream leave as it is.
{
  const recordCount = 2 ** 22 + 1_000;
  const values = Float32Array.from({ length: recordCount }, (_, row) => mixBits(row) / 2 ** 32);
  const large = { ...buffers, activeMask: undefined, recordCount, rawValuesByAxis: { a: values, b: values } };
  const first = { ...large, recordCount: recordCount - 500 };
  markAppended(large, first);
  const selection = new BrushSelection(first, { a: { max: 0.75, min: 0.25 } });
  assert.equal(selection.run(-Infinity), false);
  assert.equal(selection.run(-Infinity), true);
  const { selectedCount } = selection.result;
  const marked = getMarkedRows(selection.result);
  const expected = Array.from(values.keys()).filter((row) => row < recordCount - 500 && values[row]! >= 0.25 && values[row]! <= 0.75);
  assert.equal(selectedCount, expected.length);
  for (const rows of [marked, MarkedRows.list(Uint32Array.from(expected))]) {
    const more = addBrushedRows(large, { a: { max: 0.75, min: 0.25 } }, first, rows)!;
    assert.deepEqual([...more.sourceIndices], Array.from(values.keys()).filter((row) => values[row]! >= 0.25 && values[row]! <= 0.75));
    const layer = createMarkedLayer(large, rows)!;
    assert.equal(layer.rows, undefined);
    assert.equal(layer.count, expected.length);
    assert.deepEqual(rowMaskToIndices(layer.buffers.activeMask!), Uint32Array.from(expected));
  }
}

// A brush only looks at the new rows of a stream, and what it has found before stays the same.
for (const [most, share] of [[40, 0.3], [300_000, 0.3], [300_000, 0.9], [40, 0.001]] as const) {
  const total = most === 40 ? 6_000 : 1_500_000;
  const values = Float32Array.from({ length: total }, (_, row) => mixBits(row + 7) / 2 ** 32);
  const brush = { a: { max: share, min: 0 } };
  for (const isFiltered of [false, true]) {
    let activeMask: RowMask | undefined;
    const until = (recordCount: number) => {
      if (isFiltered) {
        const next = new Uint32Array(Math.ceil(recordCount / 32)).fill(0x7bdf_7bdf);
        if (recordCount % 32 !== 0) next[next.length - 1]! &= 2 ** (recordCount % 32) - 1;
        if (activeMask !== undefined) markAppended(next, activeMask);
        activeMask = next;
      }
      const looked = { from: Infinity };
      const read = values.subarray(0, recordCount);
      const watched = { __parallelCompactGetValue: (row: number) => { looked.from = Math.min(looked.from, row); return read[row]!; }, length: recordCount };
      return { buffers: { ...buffers, activeMask, rawValuesByAxis: { a: most === 40 ? watched as unknown as Float32Array : read, b: read }, recordCount } as ParallelBuffers, looked };
    };
    let rowCount = 100;
    const { buffers: start } = until(rowCount);
    let known = { buffers: start, rows: getMarkedRows(selectParallelRecordIdsByBrushes(start, brush)) };
    const earlier: { count: number; rows: MarkedRows }[] = [];
    for (let step = 0; rowCount < total; step++) {
      rowCount = Math.min(total, rowCount + 1 + mixBits(step) % (step % 3 === 0 ? 3 : most));
      const { buffers: next, looked } = until(rowCount);
      markAppended(next, known.buffers);
      const result = addBrushedRows(next, brush, known.buffers, known.rows);
      if (most === 40) assert.ok(looked.from >= (known.buffers.recordCount & ~31), `${looked.from} of ${known.buffers.recordCount}`);
      const expected = Array.from(values.subarray(0, rowCount).keys()).filter((row) => values[row]! <= Math.fround(share) && (!isFiltered || (0x7bdf_7bdf >>> (row & 31) & 1) === 1));
      assert.equal(result?.selectedCount ?? known.rows.count, expected.length);
      known = { buffers: next, rows: result === null ? known.rows : getMarkedRows(result) };
      if (result === null) continue;
      assert.equal(getRowMaskCount(known.rows.mask!), expected.length);
      if (step % 4 === 0) assert.deepEqual(known.rows.rows, Uint32Array.from(expected));
      else earlier.push({ count: expected.length, rows: known.rows });
      if (step % 7 === 0) assert.deepEqual(rowMaskToIndices(known.rows.mask!), Uint32Array.from(expected));
      const layer = createMarkedLayer(next, known.rows)!;
      assert.equal(layer.count, expected.length);
      if (layer.rows !== undefined) assert.deepEqual(layer.rows, Uint32Array.from(expected));
    }
    const all = known.rows.rows;
    for (const { count, rows } of earlier) assert.deepEqual(rows.rows, all.subarray(0, count));
    // Another filter also changes earlier rows.
    const { buffers: next } = until(total);
    const other = { ...next, activeMask: new Uint32Array(Math.ceil(total / 32)).fill(3) };
    const expected = Array.from(values.keys()).filter((row) => values[row]! <= Math.fround(share) && (row & 31) < 2);
    if (isFiltered) assert.deepEqual([...addBrushedRows(other, brush, known.buffers, known.rows)!.sourceIndices], expected);
  }
}

// The difference to the next row is another one once there is a next row, also when the brush has as many rows as before.
{
  const after = (...change: number[]) => ({ ...buffers, activeMask: undefined, rawValuesByAxis: { a: Float64Array.from(change), b: new Float64Array(change.length) }, recordCount: change.length });
  const brush = { a: { max: 0, min: 0 } };
  const [first, next] = [after(2, 0), after(2, 3, 0)];
  const rows = getMarkedRows(selectParallelRecordIdsByBrushes(first, brush));
  assert.deepEqual([...rows.rows], [1]);
  assert.deepEqual([...addBrushedRows(next, brush, first, rows)!.sourceIndices], [2]);
  assert.deepEqual([...addBrushedRows(after(2, 0, 0), brush, first, rows)!.sourceIndices], [1, 2]);
  assert.equal(addBrushedRows(after(2, 0, 3), brush, first, rows), null);
}

// Pages hold shares of the domain in 16 bits. Missing values and values outside of it stand out.
{
  const source: Pick<ParallelBuffers, 'axisCount' | 'axisOrder' | 'domainsByAxis' | 'rawValuesByAxis'> = {
    axisCount: 3, axisOrder: ['x', 'y', 'constant'],
    domainsByAxis: { constant: { max: 7, min: 7, span: 0 }, x: { max: 10, min: 0, span: 10 }, y: { max: 1, min: -1, span: 2 } },
    rawValuesByAxis: {
      constant: Float64Array.of(7, 7, Number.NaN, 7), x: Float64Array.of(0, 5, 10, Number.NaN), y: Float32Array.of(-1, 0, 1, Number.NaN),
    },
  };
  const values = new Uint16Array(9);
  assert.equal(packValues(source, 1, 3, values), false);
  assert.deepEqual([...values], [32_767, 32_767, 32_767, 65_534, 65_534, 65_535, 65_535, 65_535, 32_767]);
  source.domainsByAxis.x = { max: 9, min: 0, span: 9 };
  assert.equal(packValues(source, 1, 3, values), true);
  assert.equal(values[3], 65_534);
  // Columns for the graphics card have the same values as rows, for views, for typed columns and for constant ones.
  const long = 40_005;
  const mixed = Float64Array.from({ length: long }, (_, row) => [Number.NaN, Infinity, -Infinity, -1, 0, 9, 9.00007, 9.00008][row % 97] ?? random() * 9);
  const wide = {
    axisCount: 4, axisOrder: ['a', 'b', 'c', 'd'],
    domainsByAxis: { a: { max: 9, min: 0, span: 9 }, b: { max: 9, min: 0, span: 9 }, c: { max: 4, min: 4, span: 0 }, d: { max: 255, min: 0, span: 255 } },
    rawValuesByAxis: {
      a: mixed, b: { __parallelCompactGetValue: (row: number) => mixed[row]!, length: long } as unknown as Float64Array, c: Float32Array.from(mixed),
      d: Uint8Array.from({ length: long }, () => random() * 256) as unknown as Float32Array,
    },
  };
  for (const [from, to] of [[0, long], [32, 33], [7, 20_000]] as const) {
    const rowByRow = new Uint16Array((to - from) * 4);
    const clamped = packValues(wide, from, to - from, rowByRow);
    const packed = wide.axisOrder.map((axis) => {
      const words = new Uint32Array(Math.ceil((to - from) / 2));
      return { clamped: createColumnPacker(wide.rawValuesByAxis[axis], wide.domainsByAxis[axis]!)(from, to, words), values: new Uint16Array(words.buffer, 0, to - from) };
    });
    assert.equal(packed.some((column) => column.clamped), clamped);
    packed.forEach(({ values }, axis) => assert.deepEqual(values, rowByRow.filter((_, index) => index % 4 === axis), `axis ${axis}`));
  }
}

// The kernel counts the same lines as the loops, for all types of columns and steps, also when it stops in between.
{
  const count = 100_003;
  const far = 1.7e15;
  const values = {
    a: Float32Array.from({ length: count }, () => random() < 0.05 ? special[Math.floor(random() * special.length)]! : random() * 100),
    b: Float64Array.from({ length: count }, () => random() < 0.05 ? NaN : far + Math.floor(random() * 100)),
    c: Uint8Array.from({ length: count }, () => random() * 100),
    d: Int16Array.from({ length: count }, () => random() * 200 - 100),
    e: Uint32Array.from({ length: count }, () => random() * 100),
  };
  const styles = createParallelWebgpuBuffers({
    axisOrder: ['a', 'b', 'c', 'd', 'e'], color: new Uint8Array(count * 4).map((_, index) => index % 28 === 3 ? 0 : random() * 256),
    colorFormat: 'rgba8', ids: { length: count } as unknown as string[], valuesByAxis: values,
  });
  const mask = new Uint32Array(Math.ceil(count / 32)).map((_, word) => word % 9 < 3 ? 0xffff_ffff : word % 9 < 5 ? 0 : random() * 2 ** 32);
  const lineCounter = createLineCounter()!;
  const domains = { a: [0, 100], b: [far, far + 100], c: [0, 100], d: [-100, 100], e: [0, 100] } as const;
  const pairs = [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'e'], ['e', 'a']] as const;
  for (const [axisA, axisB] of pairs) {
    for (const motion of [false, true]) {
      const [stepsA, stepsB] = ([axisA, axisB] as const).map((axis, index) => {
        const [min, max] = domains[axis];
        const [grid, range] = [createRowGrid(120 + index * 70), { max: max - (max - min) * 0.2, min: min + (max - min) * 0.3 }];
        return motion ? createMotionSteps(range, { max, min }, grid, 700) : createRowSteps(range, grid);
      }) as [AxisSteps, AxisSteps];
      for (const styled of [false, true]) {
        for (const activeMask of [undefined, mask]) {
          const layer = { buffers: { ...styles, activeMask }, count: countActiveRows(activeMask, count), styled, version: 1 };
          const request = { a: stepsA, axisA, axisB, b: stepsB, layer, motion };
          const [kernel, loop] = [new CpuLineCount(request, lineCounter), new CpuLineCount(request)];
          while (!kernel.run(0)) assert.ok(kernel.started);
          assert.ok(loop.run(Infinity));
          const name = `${axisA} to ${axisB}, colors ${styled}, some rows ${activeMask !== undefined}`;
          assert.ok(kernel.table.length === loop.table.length && kernel.table.every((sum, cell) => sum === loop.table[cell]), name);
          assert.deepEqual(kernel.heavy, loop.heavy, name);
        }
      }
    }
  }
  // So many opaque rows in each cell that their sums need more than 16 bits, also when they come in parts.
  const many = 700_000;
  const crowd = createParallelWebgpuBuffers({
    axisOrder: ['a', 'b'], color: new Uint8Array(many * 4).fill(255).map((part, index) => index % 4 === 3 && random() < 0.1 ? random() * 256 : part - index % 3),
    colorFormat: 'rgba8', ids: { length: many } as unknown as string[],
    valuesByAxis: { a: Float32Array.from({ length: many }, random), b: Float32Array.from({ length: many }, random) },
  });
  const steps = createRowSteps({ max: 1, min: 0 }, createRowGrid(46));
  const request = { a: steps, axisA: 'a', axisB: 'b', b: steps, layer: { buffers: crowd, count: many, styled: true, version: 1 }, motion: false };
  const [kernel, loop] = [new CpuLineCount(request, lineCounter), new CpuLineCount(request)];
  while (!kernel.run(0));
  assert.ok(loop.run(Infinity));
  assert.ok(loop.heavy.cells.some((sum) => sum > 65_535));
  assert.deepEqual(kernel.heavy, loop.heavy);
}

// A sample has runs of rows from everywhere, and each of its lines stands for as many as the unit says.
{
  const count = 3_000_017;
  const values = {
    a: Float32Array.from({ length: count }, (_, row) => row / count), b: Float32Array.from({ length: count }, () => random()),
  };
  const all = createParallelWebgpuBuffers({ axisOrder: ['a', 'b'], ids: { length: count } as unknown as string[], valuesByAxis: values });
  const steps = createRowSteps({ max: 1, min: 0 }, createRowGrid(20));
  const lineCounter = createLineCounter();
  for (const activeMask of [undefined, new Uint32Array(Math.ceil(count / 32)).fill(0x1111_1111)]) {
    const layer = { buffers: { ...all, activeMask }, count: countActiveRows(activeMask, count), styled: false, version: 1 };
    const tables = [undefined, lineCounter].map((memory) => {
      const counter = new CpuLineCount({ a: steps, axisA: 'a', axisB: 'b', b: steps, layer, motion: false, share: 0.1 }, memory);
      assert.ok(counter.run(Infinity));
      assert.ok(counter.unit > 0.09 && counter.unit <= 0.1);
      const lines = counter.heavy.cells.reduce((sum, value, index) => index % 2 === 1 ? sum + value : sum, counter.table.at(-1)!);
      assert.ok(Math.abs(lines / counter.unit / layer.count - 1) < 1e-3, 'the lines of the sample stand for all rows');
      return counter;
    });
    assert.deepEqual(tables[0]!.table, tables[1]!.table);
    const rowSums = new Float64Array(lineTableSize(steps));
    const { cells } = tables[0]!.heavy;
    for (let index = 0; index < cells.length; index += 2) rowSums[cells[index]! % rowSums.length]! += cells[index + 1]!;
    const used = rowSums.slice(4, -2);
    assert.ok(Math.min(...used) > Math.max(...used) * 0.5, 'no part of the data is left out');
  }
}

// The range of a typed column skips missing values and leaves infinite ones to the slow path with its error.
assert.deepEqual(readColumnRange(Float32Array.of(3, Number.NaN, -2, 8, 1)), { max: 8, min: -2, missing: 1 });
assert.deepEqual(readColumnRange(Uint8Array.of(3, 1)), { max: 3, min: 1, missing: 0 });
assert.equal(readColumnRange(Float64Array.of(3, Number.POSITIVE_INFINITY)), null);
// Long columns of small whole numbers are read in parts, until there is nothing smaller or larger to find.
for (const values of [new Uint16Array(9_000_000).fill(500), new Int8Array(9_000_000).fill(5)]) {
  assert.deepEqual(readColumnRange(values), { max: values[0], min: values[0], missing: 0 });
  values[8_999_999] = 100;
  values[4_500_000] = 1;
  assert.deepEqual(readColumnRange(values), { max: Math.max(100, values[0]!), min: 1, missing: 0 });
  values[7] = values instanceof Int8Array ? -128 : 0;
  values[5_000_000] = values instanceof Int8Array ? 127 : 65_535;
  assert.deepEqual(readColumnRange(values), { max: values[5_000_000], min: values[7], missing: 0 });
}
assert.throws(() => createParallelWebgpuBuffers({
  axisOrder: ['a'], ids: ['x'], valuesByAxis: { a: Float32Array.of(Number.NEGATIVE_INFINITY) },
}), /finite number or missing/);
assert.deepEqual(resolveLineRange({ axisOrder: ['a'], domainsByAxis: { a: { max: 7, min: 7, span: 0 } } }, 'a', {}).range, { max: 7.5, min: 6.5 });
assert.deepEqual(
  resolveLineRange({ axisOrder: ['a'], domainsByAxis: { a: { max: -Infinity, min: Infinity, span: -Infinity } } }, 'a', {}).range,
  { max: 0.5, min: -0.5 }, 'an axis without values has a range that can be drawn',
);
assert.deepEqual(
  resolveLineRange({ axisOrder: ['a'], domainsByAxis: { a: { max: -5, min: -Infinity, span: Infinity } } }, 'a', {}).range, { max: -4.5, min: -5.5 },
);
for (const viewport of [{ max: Infinity, min: 0 }, { max: 3, min: Number.NaN }, { max: 1, min: 2 }]) {
  assert.deepEqual(
    resolveLineRange({ axisOrder: ['a'], domainsByAxis: { a: { max: 9, min: 1, span: 8 } } }, 'a', { a: viewport }).range, { max: 9, min: 1 },
  );
}

console.log('parallel line table tests passed');
