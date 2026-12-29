import assert from 'node:assert/strict';

import { LineLevels, NO_POSITION } from '../../packages/m-charts/src/m-line/core/lineLevels.ts';
import {
  appendLineRows, appendLineValues, countSeries, createActiveBits, createLineRows, createLineValues, createStreamedRows, findLineRows,
  findNearPosition, findPosition, findRowPosition, moveLineValues, sampleLineRows, type LineRows, type LineValues,
} from '../../packages/m-charts/src/m-line/core/lineRows.ts';
import { ROWS_PER_STEP } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';
import { isSortedXRange } from '../../packages/m-charts/src/xy-plot/core/xOrder.ts';
import type { LineColumns } from '../../packages/m-charts/src/m-line/core/types.ts';

/** Bits that are there already. */
const toReader = (bits: Uint32Array | null) => bits && ((start: number, end: number) => bits.subarray(start / 32, Math.ceil(end / 32)));

let state = 7;
const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;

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

// All cores read many bits at once, but slow ones not so many that a frame waits for them. Every bit is read once.
{
  const blockRows = 32_768;
  const count = 300 * blockRows;
  const bits = Uint32Array.from({ length: count / 32 }, (_, word) => word % 5 === 0 ? 0 : 0xffff_ffff);
  const { now } = performance;
  let clock = 0;
  performance.now = () => clock;
  for (const [msPerBlock, minBlocks, maxBlocks] of [[1, 1, 32], [0, 100, 512]] as const) {
    const sizes: number[] = [];
    let readEnd = 0;
    const read = (start: number, end: number) => {
      assert.equal(start, readEnd);
      readEnd = end;
      sizes.push((end - start) / blockRows);
      clock += sizes.at(-1)! * msPerBlock;
      return bits.slice(start / 32, end / 32);
    };
    const levels = new LineLevels(new Float32Array(count), count, null, Object.assign(read, { isShared: true }));
    for (let step = 0; !levels.prepare(0, count, 0); step += 1) assert.ok(step < 300);
    assert.equal(readEnd, count);
    const largest = Math.max(...sizes);
    assert.ok(largest >= minBlocks && largest <= maxBlocks, `${largest} blocks at once`);
    assert.ok(msPerBlock === 0 || sizes.at(-1)! <= 16);
    assert.deepEqual([levels.first(0, count), levels.firstMissing(32, count), levels.first(160 * 40_000, count)], [32, 160, 160 * 40_000 + 32]);
  }
  performance.now = now;
}

// The first and the last position of a line are found in steps, and only the bits up to them are read.
{
  const count = 1_000_000;
  const [first, last] = [400_123, 700_456];
  const bits = new Uint32Array(Math.ceil(count / 32));
  for (const position of [first, 500_000, last]) bits[position >>> 5]! |= 1 << (position & 31);
  const reads: (readonly [number, number])[] = [];
  const levels = new LineLevels(new Float32Array(count), count, null, (start, end) => {
    reads.push([start, end]);
    return bits.slice(start / 32, Math.ceil(end / 32));
  });
  let steps = 1;
  for (; !levels.prepareEnds(0, count, -Infinity); steps += 1) assert.ok(reads.length <= steps + 1);
  assert.ok(steps > 10 && reads.every(([start, end]) => end <= 450_000 || start >= 650_000), `${steps}`);
  const readCount = reads.length;
  assert.deepEqual([levels.first(0, count), levels.last(0, count), reads.length], [first, last, readCount]);
  // A line without any of them.
  assert.ok(levels.prepareEnds(first + 1, 500_000, Infinity) && levels.first(first + 1, 500_000) === NO_POSITION);
}

// All cores read many blocks at once, from both ends.
{
  const count = 30_000_000;
  const reads: number[] = [];
  const reader = Object.assign((start: number, end: number) => {
    reads.push(start);
    const bits = new Uint32Array(Math.ceil((end - start) / 32));
    if (start <= 12_000_000 && end > 12_000_000) bits[(12_000_000 - start) >>> 5] = 1;
    return bits;
  }, { isShared: true });
  const values = new Float32Array(count);
  const { now } = performance;
  performance.now = () => 0;
  assert.equal(new LineLevels(values, count, null, reader).last(0, count), 12_000_000);
  assert.ok(reads.length <= 5, `${reads.length} reads`);
  reads.length = 0;
  const levels = new LineLevels(values, count, null, reader);
  assert.ok(levels.prepareEnds(0, count, Infinity));
  assert.ok(reads.length <= 6 && new Set(reads).size === reads.length, `${reads.length} reads`);
  performance.now = now;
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

// The kernel finds the first of the smallest and largest values in every type, with whole, partly and never marked groups.
{
  const count = 100_003;
  const scales = [
    [Int8Array, 255, -128], [Uint8Array, 256, 0], [Int16Array, 60_000, -30_000], [Uint16Array, 65_536, 0], [Int32Array, 4e9, -2e9], [Uint32Array, 4e9, 0],
    [Float32Array, 2, -1], [Float64Array, 2, -1],
  ] as const;
  const words = Math.ceil(count / 32);
  const mask = Uint32Array.from({ length: words }, (_, word) => word < 300 ? 0xffff_ffff : word < 1_200 ? Math.floor(random() * 2 ** 32) : word < 2_300 ? 0 : word % 5 === 0 ? 1 << (word % 32) : 0);
  for (const [Type, span, low] of scales) {
    // Few different values, so that many are equal, and the ends of the type.
    const values = Type.from({ length: count }, (_, row) => row % 331 === 0 ? low + span * Math.round(random()) - (Type.name.startsWith('Float') ? 0 : 1) * Number(random() > 2) : low + Math.floor(random() * 40) / 40 * span);
    for (const active of [null, mask]) {
      const levels = new LineLevels(values, count, active === null ? null : active.slice());
      const plain = new LineLevels(Array.from(values), count, active === null ? null : active.slice());
      for (let round = 0; round < 200; round += 1) {
        const start = Math.floor(random() * count * (round % 2));
        const end = start + Math.floor(random() * (count - start + 1));
        if (round % 3 === 0) levels.prepare(start, end);
        levels.find(start, end);
        plain.find(start, end);
        assert.deepEqual([levels.min, levels.max, levels.getSpan()], [plain.min, plain.max, plain.getSpan()]);
      }
      let [lowest, highest] = [NO_POSITION, NO_POSITION];
      values.forEach((value, row) => {
        if (active !== null && (active[row >>> 5]! >>> (row & 31) & 1) === 0) return;
        if (lowest === NO_POSITION || value < values[lowest]!) lowest = row;
        if (highest === NO_POSITION || value > values[highest]!) highest = row;
      });
      levels.find(0, count);
      assert.deepEqual([levels.min, levels.max], [lowest, highest]);
      // Another filter only reads what it changes.
      const next = active === null ? mask.slice() : null;
      // Nobody has read the bits of the one before.
      levels.replaceActive(() => null);
      levels.replaceActive(toReader(next));
      plain.replaceActive(toReader(next));
      for (const [start, end] of [[0, count], [9_000, 9_700], [40_000, 90_000], [77_777, count]] as const) {
        levels.find(start, end);
        plain.find(start, end);
        assert.deepEqual([levels.min, levels.max], [plain.min, plain.max]);
        assert.deepEqual([levels.first(start, end), levels.last(start, end), levels.firstMissing(start, end)],
          [plain.first(start, end), plain.last(start, end), plain.firstMissing(start, end)]);
      }
    }
  }
}

// Large columns are checked for their order and their gaps by kernels as well.
for (const Type of [Uint8Array, Int16Array, Uint32Array, Float32Array, Float64Array]) {
  const count = 70_001;
  const x = Type.from({ length: count }, (_, row) => Math.floor(row / 600));
  assert.equal(isSortedXRange(x, 0, count), true);
  for (const row of [1, 15, 16, 4_097, 32_767, 32_768, 65_536, count - 1]) {
    const mixed = x.slice();
    mixed[row] = 200;
    mixed[row - 1] = 201;
    assert.equal(isSortedXRange(mixed, 0, count), false);
    assert.equal(isSortedXRange(mixed, row + 1, count), row === count - 1);
  }
}
{
  const count = 70_001;
  const x = Float64Array.from({ length: count }, (_, row) => row);
  for (const [row, value, isSorted] of [[count - 1, Number.NaN, true], [count - 1, Infinity, true], [0, -Infinity, false], [40_000, Number.NaN, false]] as const) {
    const own = x.slice();
    own[row] = value;
    assert.equal(isSortedXRange(own, 0, count), isSorted);
  }
  const mask = Uint32Array.from({ length: Math.ceil(count / 32) }, () => Math.floor(random() * 2 ** 32));
  mask[mask.length - 1]! &= (1 << count % 32) - 1;
  const reversed = Uint32Array.from({ length: count }, (_, position) => count - 1 - position);
  const y = x.map((value) => value % 1_000 === 7 ? Number.NaN : value % 1_000 === 8 ? -Infinity : value);
  for (const [values, isComplete] of [[x, true], [y, false]] as const) {
    for (const order of [null, reversed]) {
      const column = createLineValues(values, { ends: Uint32Array.of(count), order, size: count, starts: Uint32Array.of(0), x });
      assert.deepEqual([column.isComplete, column.min, column.max], [isComplete, 0, count - 1]);
      for (const active of [undefined, mask]) {
        const bits = createActiveBits(column, order, active, 0, count);
        if (active === undefined && isComplete) {
          assert.equal(bits, null);
          continue;
        }
        for (let position = 0; position < count; position += 1) {
          const row = order?.[position] ?? position;
          const isOn = Number.isFinite(values[row]) && (active === undefined || (active[row >>> 5]! >>> (row & 31) & 1) === 1);
          if ((bits![position >>> 5]! >>> (position & 31) & 1) !== Number(isOn)) assert.fail(`position ${position}`);
        }
      }
    }
  }
}

// Filters that change often are only read where somebody looks, and new rows can come in between.
for (const hasOrder of [false, true]) {
  const total = 300_000;
  const order = hasOrder ? Uint32Array.from({ length: total }, (_, position) => position ^ 5).filter((row) => row < total) : null;
  const y = Float64Array.from({ length: total }, (_, row) => row % 40_000 === 77 ? Number.NaN : random());
  const read = (count: number) => createLineValues(y, { ends: Uint32Array.of(count), order, size: count, starts: Uint32Array.of(0), x: y });
  const createReader = (count: number, mask: Uint32Array | undefined) => (start: number, end: number) => createActiveBits(read(count), order, mask, start, end);
  let count = 100_000;
  const levels = new LineLevels(read(count).values, count, null, createReader(count, undefined));
  for (let round = 0; round < 60; round += 1) {
    const mask = round % 9 === 0 ? undefined : Uint32Array.from({ length: Math.ceil(total / 32) }, (_, word) =>
      word % 2_000 < 900 ? 0 : word % 3_000 < 1_500 ? 0xffff_ffff : Math.floor(random() * 2 ** 32));
    levels.replaceActive(createReader(count, mask));
    if (round % 5 === 4 && count < total) {
      const from = count;
      count = Math.min(total, from + 1 + Math.floor(random() * 60_000));
      levels.update(read(count).values, count, from, count, createActiveBits(read(count), order, mask, from, count), createReader(count, mask));
    }
    if (round % 3 === 0) continue;
    const fresh = new LineLevels(read(count).values, count, createActiveBits(read(count), order, mask, 0, count));
    if (round % 4 === 0) while (!levels.prepare(0, count, 0));
    for (let check = 0; check < 20; check += 1) {
      const start = Math.floor(random() * count);
      const end = Math.min(count, start + Math.floor(random() ** 3 * count));
      assert.deepEqual([levels.isActive(start), levels.last(start, end), levels.first(start, end), levels.firstMissing(start, end)],
        [fresh.isActive(start), fresh.last(start, end), fresh.first(start, end), fresh.firstMissing(start, end)]);
      levels.find(start, end);
      fresh.find(start, end);
      assert.deepEqual([levels.min, levels.max], [fresh.min, fresh.max]);
    }
  }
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
// Many rows are put in order in small steps. Until then, some of them from everywhere show all lines.
for (const seriesCount of [1, 40]) {
  const count = 300_000;
  const x = Float64Array.from({ length: count }, (_, row) => row % 50_021 === 3 ? Number.NaN : Math.floor(random() * 1e6));
  const series = seriesCount === 1 ? undefined : Uint16Array.from({ length: count }, (_, row) => row % seriesCount);
  const columns: LineColumns = { ...base, x, ...(series && { series }) };
  const work = findLineRows(columns, countSeries(columns));
  let stepCount = 0;
  while (work.next().done !== true) stepCount += 1;
  assert.ok(stepCount > 5 * count / ROWS_PER_STEP);
  for (const { ends, order, size, starts, x: sorted } of [createLineRows(columns), sampleLineRows(columns, countSeries(columns))]) {
    const isSample = size <= 2 ** 16;
    assert.deepEqual([starts.length, ends[seriesCount - 1]], [seriesCount, isSample ? size : count - 6]);
    if (isSample) assert.ok(size > 65_500);
    else assert.equal(size, count - 6);
    assert.equal(new Set(order).size, order!.length);
    for (let code = 0; code < seriesCount; code += 1) {
      const own = ends[code]! - starts[code]!;
      if (own < 0.8 * size / seriesCount || own > 1.2 * size / seriesCount) assert.fail(`${own} rows of line ${code}`);
      for (let position = starts[code]!; position < ends[code]!; position += 1) {
        const row = order![position]!;
        if ((series?.[row] ?? 0) !== code || sorted[position] !== x[row]) assert.fail(`position ${position}`);
        if (position > starts[code]! && (x[order![position - 1]!]! > x[row]! || x[order![position - 1]!] === x[row] && order![position - 1]! > row)) assert.fail(`order at ${position}`);
      }
    }
  }
}
// Arrays can get other values on the way. The chart reads them again after that, so this only has to come to an end.
for (const step of [1, 5, 10, 14, 17, 20]) {
  const x = Float64Array.from({ length: 300_000 }, random);
  const work = findLineRows({ ...base, series: Uint8Array.from({ length: x.length }, (_, row) => row % 7), x }, 7);
  for (let index = 0; index < step; index += 1) assert.equal(work.next().done, false);
  x.set(Float64Array.from(x, random));
  let result = work.next();
  while (result.done !== true) result = work.next();
  assert.equal(result.value.starts.length, 7);
}
assert.throws(
  () => createLineRows({ ...base, series: Uint32Array.of(4_000_000_000), x: Float64Array.of(1) }),
  /Series codes must be below 65536/u,
);

interface StreamedLines { readonly column: LineValues; readonly levels: LineLevels; readonly rows: LineRows }

/** Adds rows as a line plot does. */
function appendRows({ column, levels, rows }: StreamedLines, columns: LineColumns, from: number): StreamedLines {
  const known = appendLineRows(rows, columns, from);
  const roomy = known === null ? createStreamedRows(rows, columns.x.length) : rows;
  const moved = known === null ? moveLineValues(column, rows, roomy) : column;
  const changes = known ?? appendLineRows(roomy, columns, from)!;
  const next = appendLineValues(moved, columns.y.a!, changes);
  const { order, size } = changes.rows;
  if (known === null) return { column: next, levels: new LineLevels(next.values, size, createActiveBits(next, order, undefined, 0, size)), rows: changes.rows };
  for (let range = 0; range < changes.ranges.length; range += 2) {
    const [start, end] = [changes.ranges[range]!, changes.ranges[range + 1]!];
    levels.update(next.values, size, start, end, createActiveBits(next, order, undefined, start, end));
  }
  return { column: next, levels, rows: changes.rows };
}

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
    ({ column, levels, rows } = appendRows({ column, levels, rows }, columns, from));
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
  // Batches that fill whole blocks, which are read again only when somebody asks for them.
  const total = 400_000;
  const x = Float64Array.from({ length: total }, (_, row) => row - (row % 5_000 === 0 ? 9 : 0));
  const y = Float32Array.from({ length: total }, (_, row) => row % 997 === 0 ? Number.NaN : random());
  const series = Uint8Array.from({ length: total }, (_, row) => row % 3);
  const read = (count: number): LineColumns => ({ ids: [], series: series.subarray(0, count), x: x.subarray(0, count), y: { a: y.subarray(0, count) } });
  let count = 40_000;
  let rows = createLineRows(read(count));
  let column = createLineValues(read(count).y.a!, rows);
  let levels = new LineLevels(column.values, rows.size, createActiveBits(column, rows.order, undefined, 0, rows.size));
  while (count < total) {
    const from = count;
    count = Math.min(total, count + 1 + Math.floor(random() * 90_000));
    ({ column, levels, rows } = appendRows({ column, levels, rows }, read(count), from));
    for (let check = 0; check < 12; check += 1) {
      const code = check % 3;
      const start = rows.starts[code]! + Math.floor(random() * (rows.ends[code]! - rows.starts[code]!));
      const end = Math.min(rows.ends[code]!, start + 1 + Math.floor(random() * 60_000));
      let [low, high] = [Infinity, -Infinity];
      for (let position = start; position < end; position += 1) {
        const value = y[rows.order![position]!]!;
        if (value < low) low = value;
        if (value > high) high = value;
      }
      levels.find(start, end);
      assert.equal(levels.min === NO_POSITION ? Infinity : column.values[levels.min], low);
      assert.equal(levels.max === NO_POSITION ? -Infinity : column.values[levels.max], high);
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

// Positions above 2 ** 31.
{
  const count = 3_000_000_000;
  const x = new Proxy({ length: count }, { get: (target, key) => key === 'length' ? target.length : Number(key) }) as ArrayLike<number>;
  for (const target of [0, 1_234_567_890, 2_147_483_648, 2_900_000_001, count - 1]) {
    assert.deepEqual([findPosition(x, target, 0, count), findNearPosition(x, target, 0, count)], [target, target]);
    // A guess that is far off, as in an order from outside.
    assert.equal(findPosition(x, target, 0, count, count), target);
  }
}

console.log('line level tests passed');
