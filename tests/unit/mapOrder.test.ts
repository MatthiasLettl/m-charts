import assert from 'node:assert/strict';

import { ColumnHash } from '../../packages/m-charts/src/m-map/core/columnHash.ts';
import { createKernelOrder } from '../../packages/m-charts/src/m-map/core/kernelOrder.ts';
import { canUseKernels, type PositionSource } from '../../packages/m-charts/src/m-map/core/mapKernels.ts';

import { latToRowUnits, lonToUnits, type MapPositions } from '../../packages/m-charts/src/m-map/core/mercator.ts';
import type { MapRowValues } from '../../packages/m-charts/src/m-map/core/buffers.ts';
import { encodePositions } from '../../packages/m-charts/src/m-map/core/positions.ts';
import { PathLevels, STROKE_START } from '../../packages/m-charts/src/m-map/core/pathLevels.ts';
import { PathTable } from '../../packages/m-charts/src/m-map/core/pathTable.ts';
import { PointOrder } from '../../packages/m-charts/src/m-map/core/pointOrder.ts';
import type { RowFlags } from '../../packages/m-charts/src/m-map/core/rowFlags.ts';
import { BLOCK_ROWS, createBlockTest, createPlaceBlocks, createSampledOrder, findBlocks, getSampleSteps, pickInGroup } from '../../packages/m-charts/src/m-map/core/spatialOrder.ts';
import { calculateMapDomain } from '../../packages/m-charts/src/m-map/core/viewport.ts';
import { markAppended } from '../../packages/m-charts/src/plot-engine/core/appendedRows.ts';

let state = 5;
const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;
const createBlocks = ({ x, y }: MapPositions, order: Uint32Array, count: number) =>
  createPlaceBlocks(Uint32Array.from({ length: count * 2 }, (_, index) => (index % 2 === 0 ? x : y)[order[index >>> 1]!]!), count);
const isValid = ({ valid }: MapPositions, row: number) => valid === null || (valid[row >>> 5]! >>> (row & 31) & 1) === 1;
// To compare the arrays would describe every difference.
const same = (left: ArrayLike<unknown>, right: ArrayLike<unknown>, message: string) => {
  assert.equal(left.length, right.length, message);
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) assert.fail(`${message} at ${index}`);
};

// Latitudes on a curve give the same step as the exact formula, also close to a whole one.
{
  const latitudes = Float64Array.from({ length: 400_000 }, (_, row) => (row % 4 === 0 ? (random() - 0.5) * 180 : (random() - 0.5) * 160));
  for (let row = 0; row < 100_000; row += 1) {
    // The latitude where a step begins, and the numbers next to it.
    const step = Math.floor(random() * 2 ** 32);
    const exact = Math.atan(Math.sinh((0.5 - step / 2 ** 32) * 2 * Math.PI)) * 180 / Math.PI;
    latitudes[row] = exact + (row % 3 - 1) * 1e-13;
  }
  latitudes.set([0, 80, -80, 79.999_999_99, -79.999_999_99, 85.06, 90, -90, 90.1, Number.NaN, Infinity]);
  const longitudes = Float64Array.from(latitudes, () => (random() - 0.5) * 1200);
  // Kernels only read typed arrays.
  for (const read of [(values: Float64Array) => values, (values: Float64Array) => Array.from(values)]) {
    const { valid, x, y } = encodePositions(read(longitudes), read(latitudes));
    for (let row = 0; row < latitudes.length; row += 1) {
      const [longitude, latitude] = [longitudes[row]!, latitudes[row]!];
      assert.equal(isValid({ count: 0, valid, x, y }, row), Math.abs(longitude) <= 540 && Math.abs(latitude) <= 90);
      if (!isValid({ count: 0, valid, x, y }, row)) continue;
      assert.equal(x[row], Math.floor(lonToUnits(longitude)) >>> 0);
      assert.equal(y[row], Math.floor(latToRowUnits(latitude)), `${latitude}`);
    }
  }
  // Rows that follow, in the middle of a word of the mask.
  let grown = encodePositions(longitudes.subarray(0, 12_345), latitudes.subarray(0, 12_345), { capacity: 400_000 });
  for (const end of [12_346, 12_399, 200_001, 400_000]) grown = encodePositions(longitudes, latitudes, { end, previous: grown, start: grown.count });
  const whole = encodePositions(longitudes, latitudes);
  same(grown.valid!, whole.valid!, 'mask of rows that follow');
  for (let row = 0; row < latitudes.length; row += 1) if (isValid(whole, row) && (grown.x[row] !== whole.x[row] || grown.y[row] !== whole.y[row])) assert.fail(`row ${row}`);
}

const getFlag = (flags: RowFlags, position: number) => flags.readBlock(Math.floor(position / 64))[position >>> 5 & 1]! >>> (position & 31) & 1;

/** What the order has to be, without any thought about speed. */
function createReference(positions: MapPositions) {
  const rows = Array.from({ length: positions.count }, (_, row) => row).filter((row) => isValid(positions, row));
  const range = (values: Uint32Array) => rows.reduce(([min, max], row) => [Math.min(min!, values[row]!), Math.max(max!, values[row]!)], [2 ** 32, 0]);
  const getSquare = (values: Uint32Array) => {
    const [min, max] = range(values) as [number, number];
    let size = 1;
    while (Math.floor((max - min) / size) >= 65_536) size *= 2;
    return (row: number) => Math.floor((values[row]! - min) / size);
  };
  const [column, line] = [getSquare(positions.x), getSquare(positions.y)];
  const key = new Map(rows.map((row) => {
    let bits = 0;
    for (let bit = 0; bit < 16; bit += 1) bits += ((column(row) >>> bit & 1) + (line(row) >>> bit & 1) * 2) * 4 ** bit;
    return [row, bits];
  }));
  let sample = rows.sort((left, right) => key.get(left)! - key.get(right)! || left - right);
  const levels: number[][] = [];
  for (let steps = 0; steps < 6; steps += 1) {
    const next: number[] = [];
    const rest: number[] = [];
    sample.forEach((row, index) => {
      const isAlone = index % 2 === 0 && index + 1 === sample.length;
      (isAlone || index % 2 === pickInGroup(index >>> 1, 2) ? next : rest).push(row);
    });
    levels.unshift(rest);
    sample = next;
  }
  return [sample, ...levels].flat();
}

const cases: Record<string, readonly [number, (row: number) => readonly [number, number]]> = {
  clusters: [70_000, (row) => [row % 7 * 20 + random() * 0.01, row % 5 * 10 + random() * 0.01]],
  few: [130, () => [random() * 10, random() * 10]],
  gaps: [50_001, (row) => [row % 3 === 0 ? Number.NaN : random() * 360 - 180, random() * 170 - 85]],
  line: [40_000, () => [random() * 360 - 180, 48]],
  none: [100, () => [Number.NaN, 0]],
  one: [1, () => [8, 48]],
  // Two digits of the sort do not tell these rows apart.
  spot: [180_000, () => [8, 48]],
  world: [100_063, () => [random() * 360 - 180, random() * 180 - 90]],
};
const run = <Result>(steps: Generator<unknown, Result>): Result => {
  let result = steps.next();
  while (result.done !== true) result = steps.next();
  return result.value;
};
const checkPlaces = ({ x, y }: MapPositions, { length, order, places }: { readonly length: number; readonly order: Uint32Array; readonly places: Uint32Array }) => {
  for (let position = 0; position < length; position += 1) {
    if (places[position * 2] !== x[order[position]!] || places[position * 2 + 1] !== y[order[position]!]) assert.fail(`place of position ${position}`);
  }
};
assert.ok(canUseKernels({ x: new Float32Array(1), y: new Float64Array(1) }) && !canUseKernels({ x: [1], y: [1] }));
for (const [name, [count, place]] of Object.entries(cases)) {
  const places = Array.from({ length: count }, (_, row) => place(row));
  const [x, y] = [Float64Array.from(places, ([value]) => value), Float64Array.from(places, ([, value]) => value)];
  const positions = encodePositions(x, y);
  const reference = createReference(positions);
  const source: PositionSource = { count, isEncoded: true, mask: positions.valid, x: positions.x, y: positions.y };
  for (const [kind, sorted] of Object.entries({
    degrees: run(createKernelOrder({ count, isEncoded: false, x, y })),
    encoded: run(createKernelOrder(source)),
    script: run(createSampledOrder(positions)),
  })) {
    const { blocks, length, order, starts } = sorted;
    same(order.subarray(0, length), reference, `${name} ${kind}`);
    same(blocks, createBlocks(positions, order, length), `${name} ${kind} blocks`);
    assert.deepEqual(starts, [6, 5, 4, 3, 2, 1, 0].map((step) => Math.ceil(length / 2 ** step)));
    checkPlaces(positions, sorted);
  }
}
// More rows than the kernels sort at once, also with all of them in the same square.
for (const [name, place] of Object.entries({
  clusters: (row: number) => [row % 7 * 20 + random() * 0.01, row % 5 * 10 + random() * 0.01],
  gaps: cases.gaps![1],
  spot: (row: number) => (row < 9 ? [0, 0] : [8, 48]),
} satisfies Record<string, (row: number) => readonly [number, number]>)) {
  const count = 700_001;
  const [x, y] = [new Float32Array(count), new Float64Array(count)];
  for (let row = 0; row < count; row += 1) [x[row], y[row]] = place(row) as [number, number];
  const positions = encodePositions(x, y);
  const [kernel, script] = [run(createKernelOrder({ count, isEncoded: false, x, y })), run(createSampledOrder(positions))];
  assert.equal(kernel.length, script.length);
  same(kernel.order, script.order, `${name} order`);
  same(kernel.blocks, script.blocks, `${name} blocks`);
  assert.deepEqual(kernel.starts, script.starts);
  checkPlaces(positions, kernel);
}

// A large table shows an even sample until its order is ready, and finds the same rows meanwhile.
{
  const count = 2_500_000;
  const x = Float32Array.from({ length: count }, (_, row) => (row % 97 === 0 ? Number.NaN : random() * 300 - 150));
  const y = Float32Array.from({ length: count }, () => random() * 160 - 80);
  const mask = Uint32Array.from({ length: Math.ceil(count / 32) }, (_, word) => (word % 3 === 0 ? 0 : Math.floor(random() * 2 ** 32)));
  const isActive = (row: number) => (mask[row >>> 5]! >>> (row & 31) & 1) === 1;
  const positions = encodePositions(x, y);
  const whole = new PointOrder(positions);
  const parts = new PointOrder(null, { x, y }, { isHashed: true });
  const area = { maxX: 2e7, maxY: 3e7, minX: -5e7, minY: -2e7 };
  const find = (order: PointOrder, originX: number) => {
    const found: number[] = [];
    order.visitRows(area, originX, 2 ** 31, (row) => {
      const dx = positions.x[row]! - originX | 0;
      const dy = positions.y[row]! - 2 ** 31;
      if (dx >= area.minX && dx <= area.maxX && dy >= area.minY && dy <= area.maxY) found.push(row);
    });
    return found.sort((left, right) => left - right);
  };
  const check = (bits: Uint32Array | undefined) => {
    parts.setMask(bits);
    const { flags, isDraft, rows, runs: [runs], values, weight } = parts.getDrawn([null], 0, 0, 3_000_000);
    assert.ok(isDraft && flags === null);
    const drawn = rows.subarray(0, values.length);
    assert.deepEqual(runs, [0, drawn.length]);
    const words = new Uint32Array(drawn.length * 2);
    values.write(0, drawn.length, words);
    const quarters = new Uint32Array(4);
    drawn.forEach((row, index) => {
      if ((bits !== undefined && !isActive(row)) || !isValid(positions, row) || (index > 0 && row <= drawn[index - 1]!)) assert.fail(`${row}`);
      if (words[index * 2] !== positions.x[row] || words[index * 2 + 1] !== positions.y[row]) assert.fail(`position of ${row}`);
      quarters[Math.floor(row / count * 4)]! += 1;
    });
    let visible = 0;
    for (let row = 0; row < count; row += 1) if (isValid(positions, row) && (bits === undefined || isActive(row))) visible += 1;
    assert.ok(drawn.length <= 1_000_000 && Math.abs(drawn.length * weight / visible - 1) < 0.02, `${drawn.length} ${weight} ${visible}`);
    assert.ok(Math.max(...quarters) < Math.min(...quarters) * 1.02);
  };
  check(undefined);
  check(mask);
  const { version } = parts;
  // Around the antimeridian as well.
  for (const originX of [2 ** 31, 100]) same(find(parts, originX), find(whole, originX), `rows around ${originX}`);
  assert.ok(!parts.isReady && parts.positions.count === count);
  const few = Uint32Array.of(97, 5, count - 1);
  const read = parts.readPositions(few);
  few.forEach((row, index) => {
    assert.equal(isValid(read, index), isValid(positions, row));
    if (isValid(read, index)) assert.deepEqual([read.x[index], read.y[index]], [positions.x[row], positions.y[row]]);
  });
  while (!parts.advance());
  whole.setMask(mask);
  assert.ok(parts.isReady && parts.version > version);
  same(parts.order, whole.order, 'order');
  same(parts.getBlocks(), whole.getBlocks(), 'blocks');
  for (const { flags, length, order } of [parts, whole]) {
    // From the end, since the parts do not depend on each other.
    for (let position = length - 1; position >= 0; position -= 1) if (getFlag(flags!, position) !== Number(isActive(order[position]!))) assert.fail(`flag of ${position}`);
  }
  const { isDraft, runs: [runs], weight } = parts.getDrawn([null], 0, 0, 200_000);
  const expected = whole.getDrawn([null], 0, 0, 200_000);
  assert.deepEqual({ runs, weight }, { runs: expected.runs[0], weight: expected.weight });
  assert.ok(!isDraft);

  // An application can fill its columns again.
  assert.ok(parts.matches({ x: x.slice(), y }));
  x[count - 1] = -x[count - 1]!;
  x[count - 9] = -x[count - 9]!;
  assert.ok(!parts.matches({ x, y }));
}
// The same bits are other positions in another type.
{
  const x = Int32Array.of(-(2 ** 31), 4);
  const y = Float32Array.of(1, 2);
  const order = new PointOrder(null, { x, y }, { isHashed: true });
  order.finish();
  assert.ok(order.matches({ x: x.slice(), y }));
  assert.ok(!order.matches({ x: new Float32Array(x.buffer), y }));
}

// Rows that follow while the order is under way, and a tail that needs a new order.
{
  const total = 3_200_000;
  const x = Float64Array.from({ length: total }, () => random() * 300 - 150);
  const y = Float64Array.from({ length: total }, () => random() * 100 - 50);
  const slice = (end: number) => ({ x: x.subarray(0, end), y: y.subarray(0, end) });
  const order = new PointOrder(null, slice(1_500_000));
  const check = (count: number) => {
    const rows = order.order.slice(0, order.length).sort();
    assert.equal(rows.length, count);
    for (let row = 0; row < count; row += 1) if (rows[row] !== row) assert.fail(`row ${row} of ${count}`);
    const reference = createBlocks(encodePositions(slice(count).x, slice(count).y), order.order, count);
    same(order.getBlocks(), reference, `blocks of ${count} rows`);
  };
  assert.ok(order.getDrawn([null], 0, 0, 3_000_000).isDraft);
  for (let step = 0; step < 2; step += 1) order.advance();
  order.append(slice(1_600_000), undefined);
  for (let step = 0; step < 4; step += 1) order.advance();
  order.append(slice(1_700_001), undefined);
  assert.ok(!order.isReady);
  order.finish();
  check(1_700_001);
  const { version } = order;
  order.append(slice(total), undefined);
  // The order before stays in use until the next one is ready.
  assert.ok(!order.isSettled && order.version === version && !order.getDrawn([null], 0, 0, 3_000_000).isDraft);
  check(total);
  order.finish();
  assert.ok(order.version > version);
  check(total);
  const { runs: [found], weight } = order.getDrawn([null], 0, 0, 800_000);
  const runs = found!;
  // Every finer sample is as large as all coarser ones together, and behind them.
  const sizes = Array.from({ length: runs.length / 2 }, (_, index) => runs[index * 2 + 1]!);
  assert.deepEqual([weight, sizes.reduce((sum, size) => sum + size, 0)], [4, total / 4]);
  assert.ok(runs.every((value, index) => index % 2 === 1 || value === sizes.slice(index / 2 + 1).reduce((sum, size) => sum + size, 0)));
}

// Rows that arrive faster than they are sorted. Previews show a sample of them, and every row stays in its place until the next order.
{
  const total = 2_000_000;
  const x = Float64Array.from({ length: total }, (_, row) => (row % 1_009 === 0 ? Number.NaN : row / total * 300 - 150));
  const y = Float64Array.from({ length: total }, () => random() * 100 - 50);
  const slice = (end: number) => ({ x: x.subarray(0, end), y: y.subarray(0, end) });
  const order = new PointOrder(null, slice(200_000));
  order.finish();
  const mask = new Uint32Array(Math.ceil(total / 32)).map((_, word) => (word % 40 === 0 ? 0xff : 0));
  let steps = 0;
  for (const end of [200_100, 500_000, 500_300, 500_600, 1_100_000, 1_170_000, 1_800_000, total]) {
    order.append(slice(end), undefined);
    const positions = encodePositions(slice(end).x, slice(end).y);
    const expected = Array.from({ length: end }, (_, row) => row).filter((row) => isValid(positions, row));
    // Some of them come while an order is under way.
    for (let step = 0; step < 25 && !order.advance(); step += 1) steps += 1;
    const check = (label: string) => {
      same(order.order.slice(0, order.length).sort(), expected, `rows of ${end} ${label}`);
      same(order.getBlocks(), createBlocks(positions, order.order, order.length), `blocks of ${end} ${label}`);
      for (const budget of [150_000, Infinity]) {
        const { runs: [runs], weight } = order.getDrawn([null], 0, 0, budget);
        const drawn = new Set<number>();
        for (let index = 0; index < runs!.length; index += 2) for (let at = 0; at < runs![index + 1]!; at += 1) drawn.add(order.order[runs![index]! + at]!);
        const slots = new Uint32Array(10);
        for (const row of drawn) slots[Math.floor(row / end * 10)]! += 1;
        assert.equal(weight, 2 ** Math.max(0, Math.ceil(Math.log2(order.length / budget))));
        // New rows from everywhere in the table, and not many more than the budget.
        assert.ok(drawn.size <= Math.max(budget * 1.5, 150_000) && slots.every((size) => size > drawn.size / 40), `${end} ${label} ${budget}: ${slots}`);
        if (budget === Infinity) assert.equal(drawn.size, order.length);
      }
      if (end < 300_000) return;
      const { rows, runs: [few] } = order.getDrawn([null], 0, 0, Infinity, { mask });
      assert.equal(few!.reduce((sum, value, index) => sum + (index & 1) * value, 0), expected.filter((row) => (mask[row >>> 5]! >>> (row & 31) & 1) === 1).length);
      const { runs: [fewer], weight } = order.getDrawn([null], 0, 0, rows.length / 4, { mask });
      assert.ok(weight > 1 && fewer!.at(-1) === few!.at(-1), 'new rows of a small selection all show');
    };
    check('before');
    if (end === 1_170_000) {
      order.finish();
      check('after');
    }
  }
  assert.ok(steps > 20);
}

// More rows than one frame can draw: a sample in front, and the other rows behind it.
{
  const total = 700_000;
  const positions = encodePositions(Float64Array.from({ length: total }, () => random() * 300 - 150), Float64Array.from({ length: total }, () => random() * 150 - 75));
  const order = new PointOrder(positions);
  order.finish();
  const list = (runs: readonly number[]) => {
    const found: number[] = [];
    for (let index = 0; index < runs.length; index += 2) for (let at = 0; at < runs[index + 1]!; at += 1) found.push(runs[index]! + at);
    return found;
  };
  const area = { maxX: 6e8, maxY: 5e8, minX: -4e8, minY: -3e8 };
  // Around the antimeridian and for a second copy of the world, too.
  for (const [originX, areas] of [[2 ** 31, [null]], [2 ** 31, [area]], [1e8, [area, { ...area, maxX: 9e8, minX: 5e8 }]]] as const) {
    const all = order.getDrawn(areas, originX, 2 ** 31, 10_000, { isAtRest: true, limit: 15_000 });
    const preview = order.getDrawn(areas, originX, 2 ** 31, 10_000, { limit: 15_000 });
    const whole = order.getDrawn(areas, originX, 2 ** 31, 10_000, { isAtRest: true, limit: total * 2 });
    assert.ok(all.weight > 1 && whole.weight === 1, `${all.weight} ${whole.weight}`);
    assert.deepEqual([preview.weight, preview.allRuns, whole.allRuns], [all.weight, null, null]);
    areas.forEach((view, index) => {
      const [complete, sample] = [list(all.allRuns![index]!), list(all.runs[index]!)];
      assert.deepEqual(preview.runs[index], all.runs[index]);
      const known = new Set(complete);
      assert.equal(known.size, complete.length);
      // The search can join runs, so there can be rows around the view as well.
      const isInside = (row: number) => {
        if (view === null) return true;
        const [dx, dy] = [positions.x[row]! - originX | 0, positions.y[row]! - 2 ** 31];
        return dx >= view.minX && dx <= view.maxX && dy >= view.minY && dy <= view.maxY;
      };
      const inside = Array.from({ length: total }, (_, position) => position).filter((position) => isInside(order.order[position]!));
      assert.ok(inside.length > 0 && inside.every((position) => known.has(position)));
      assert.ok(complete.length < inside.length * 3, `${complete.length} for ${inside.length}`);
      const front = sample.filter((position) => isInside(order.order[position]!));
      same(front, complete.filter((position) => isInside(order.order[position]!)).slice(-front.length), 'the sample is in front');
    });
  }

  // A few rows of a mask get an order of their own, and many of them use the bits.
  for (const share of [0.01, 0.4]) {
    const mask = new Uint32Array(Math.ceil(total / 32));
    for (let row = 0; row < total; row += 1) if (random() < share) mask[row >>> 5]! |= 1 << (row & 31);
    for (const drawn of [order.getDrawn([null], 0, 0, 1e6, { limit: 1e6, mask }), (order.setMask(mask), order.getDrawn([null], 0, 0, 1e6, { limit: 1e6 }))]) {
      const { flags, kept, rows, runs: [runs], values } = drawn;
      assert.equal(kept === null, share > 0.1);
      const visible = list(runs!).filter((position) => flags === null || getFlag(flags, position) === 1);
      const words = new Uint32Array(values.length * 2);
      values.write(0, values.length, words);
      assert.ok(visible.every((position) => words[position * 2] === positions.x[rows[position]!] && words[position * 2 + 1] === positions.y[rows[position]!]));
      const found = Uint32Array.from(visible, (position) => rows[position]!).sort();
      same(found, Uint32Array.from({ length: total }, (_, row) => row).filter((row) => (mask[row >>> 5]! >>> (row & 31) & 1) === 1), 'rows of a mask');
    }
    order.setMask(undefined);
  }

  // Many hidden rows between the visible ones cost time as well.
  const mask = new Uint32Array(Math.ceil(total / 32)).fill(0x0100_0101);
  const { allRuns, flags, runs, weight } = order.getDrawn([null], 0, 0, 40_000, { isAtRest: true, limit: 70_000, mask });
  const countVisible = (positions: readonly number[]) =>
    list(positions).filter((position) => getFlag(flags!, position) === 1).length;
  // They alone would need every second row.
  assert.ok(weight === 4 && countVisible(allRuns![0]!) === total / 32 * 3 && countVisible(runs[0]!) < total / 32, `${weight}`);

  // The groups of blocks find the same blocks as a look at every block.
  const blocks = order.getBlocks();
  for (let round = 0; round < 200; round += 1) {
    const [originX, originY] = [Math.floor(random() * 2 ** 32), Math.floor(random() * 2 ** 32)];
    const size = 2 ** (18 + random() * 15);
    const view = { maxX: size, maxY: size * random(), minX: -size * random(), minY: -size * random() };
    const isVisible = createBlockTest(blocks, view, originX, originY);
    const found = findBlocks(blocks, view, originX, originY);
    const flags = new Uint8Array(blocks.length / 4);
    for (let index = 0; index < found.length; index += 2) flags.fill(1, found[index], found[index + 1]);
    for (let block = 0; block < flags.length; block += 1) if (isVisible(block) !== (flags[block] === 1)) assert.fail(`block ${block} in round ${round}`);
  }
  assert.equal(blocks.length / 4, Math.ceil(total / BLOCK_ROWS));
  assert.deepEqual([1, 3e6, 25e6, 100e6].map(getSampleSteps), [6, 6, 6, 8]);
}

// The rows of a mask get an order of their own in steps when it takes long, and the flags show the same rows meanwhile.
{
  const total = 4_800_000;
  const [x, y] = [new Float32Array(total), new Float32Array(total)];
  for (let row = 0; row < total; row += 1) [x[row], y[row]] = [row % 1000 === 0 ? Number.NaN : random() * 300 - 150, random() * 100 - 50];
  const order = new PointOrder(null, { x, y });
  order.finish();
  const mask = new Uint32Array(total / 32);
  for (let row = 0; row < total; row += 17) mask[row >>> 5]! |= 1 << (row & 31);
  order.setMask(mask);
  const options = { isAtRest: true, limit: 3_000_000 };
  const first = order.getDrawn([null], 0, 0, 3_000_000, options);
  assert.ok(first.flags !== null && first.kept === null && !order.isSettled && order.isReady);
  assert.ok(Math.abs(first.weight - 1) < 1e-9);
  while (!order.advance());
  const { flags, kept, rows, runs: [runs], values } = order.getDrawn([null], 0, 0, 3_000_000, options);
  assert.ok(flags === null && kept === first.values && runs!.reduce((sum, size, index) => sum + (index & 1) * size, 0) === values.length);
  const expected = Uint32Array.from({ length: Math.ceil(total / 17) }, (_, index) => index * 17).filter((row) => row % 1000 !== 0);
  same(rows.slice(0, values.length).sort(), expected, 'rows of a mask');
  const words = new Uint32Array(values.length * 2);
  values.write(0, values.length, words);
  const positions = encodePositions(x, y);
  for (let at = 0; at < values.length; at += 1) if (words[at * 2] !== positions.x[rows[at]!] || words[at * 2 + 1] !== positions.y[rows[at]!]) assert.fail(`position ${at}`);
  // More visible rows than an exact count looks at.
  const half = new Uint32Array(total / 32).fill(0x5555_5555);
  const [all, some] = [order.getDrawn([null], 0, 0, 1_000_000, { mask: half }), order.getDrawn([{ maxX: 0, maxY: 2 ** 31, minX: -(2 ** 31), minY: -(2 ** 31) }], 2 ** 31, 2 ** 31, 500_000, { mask: half })];
  assert.deepEqual([all.weight, some.weight], [4, 4]);
}

// The hash sees changes that others miss.
{
  const hash = (values: ArrayLike<number>) => {
    const own = new ColumnHash();
    own.add(values, 0, values.length);
    return own;
  };
  const values = Float64Array.from({ length: 1003 }, () => random() - 0.5);
  for (const type of [Float32Array, Float64Array, Array]) {
    const from = (own: ArrayLike<number>) => type.from(own as ArrayLike<number> & Iterable<number>) as ArrayLike<number>;
    assert.ok(hash(from(values)).equals(hash(from(values))));
    assert.ok(!hash(from(values)).equals(hash(from(values.map((value) => -value)))));
    assert.ok(!hash(from(values)).equals(hash(from(values.toReversed()))));
    assert.ok(!hash(from(values)).equals(hash(from(values.subarray(0, 1002)))));
    assert.ok(!hash(from(values)).equals(hash(from(values.with(1002, 3)))));
  }
}

// A path keeps the rows that enter another square, and the area of a map contains all rows.
{
  const count = 60_000;
  let [longitude, latitude] = [8, 48];
  const places = Array.from({ length: count }, () => [longitude += random() * 0.02 - 0.01, latitude += random() * 0.02 - 0.01] as const);
  const [x, lat] = [Float64Array.from(places, ([value]) => value), Float64Array.from(places, ([, value]) => value)];
  const positions = encodePositions(x, lat);
  const table = new PathTable({ altitude: undefined, points: new PointOrder(positions), series: undefined, seriesCount: 1 });
  for (const shift of [12, 16, 18, 22, 30]) {
    const kept: number[] = [];
    const getSquare = (row: number) => `${Math.floor(positions.x[row]! / 2 ** shift)} ${Math.floor(positions.y[row]! / 2 ** shift)}`;
    for (let row = 0; row < count; row += 1) if (row === 0 || getSquare(row) !== getSquare(kept.at(-1)!)) kept.push(row);
    same(new PathLevels(table, undefined, false).get(shift).rows.map((row) => row & ~STROKE_START), kept, `shift ${shift}`);
  }

  const range = (values: Float64Array, isShown: (row: number) => boolean) => {
    const shown = values.filter((value, row) => isShown(row) && !Number.isNaN(value));
    return { max: shown.reduce((left, right) => Math.max(left, right)), min: shown.reduce((left, right) => Math.min(left, right)) };
  };
  const activeMask = Uint32Array.from({ length: Math.ceil(count / 32) }, (_, word) => (word < 900 ? 0 : 0x0f0f_0f0f));
  x[count - 32] = Number.NaN;
  for (const mask of [undefined, activeMask]) {
    const isShown = (row: number) => row !== count - 32 && (mask === undefined || (mask[row >>> 5]! >>> (row & 31) & 1) === 1);
    assert.deepEqual(
      calculateMapDomain({ activeMask: mask, ids: [], x, y: { lat } }, { layers: [{ type: 'point', yKey: 'lat' }] }),
      { x: range(x, isShown), y: range(lat, isShown) },
    );
  }
}

// Masks that get longer with a stream. Only the flags of new rows are read, and a few visible rows keep their own order.
for (const share of [0.5, 0.02]) {
  const total = 1_500_000;
  const x = Float64Array.from({ length: total }, (_, row) => (row % 1_009 === 0 ? Number.NaN : random() * 300 - 150));
  const y = Float64Array.from({ length: total }, () => random() * 100 - 50);
  const bits = new Uint32Array(Math.ceil(total / 32));
  for (let row = 0; row < total; row += 1) if (random() < share) bits[row >>> 5]! |= 1 << (row & 31);
  let renewed = 0;
  const createMask = (count: number, last?: Uint32Array) => {
    const words = bits.slice(0, Math.ceil(count / 32));
    if (count % 32 > 0) words[words.length - 1]! &= 2 ** (count % 32) - 1;
    if (last !== undefined) markAppended(words, last);
    return words;
  };
  const slice = (end: number) => ({ x: x.subarray(0, end), y: y.subarray(0, end) });
  const start = 900_000;
  const order = new PointOrder(null, slice(start));
  let mask = createMask(start);
  order.setMask(mask);
  order.finish();
  let first: MapRowValues | undefined;
  let flags: RowFlags | null = null;
  for (const end of [900_001, 900_100, 917_000, 917_001, 1_000_000, 1_000_050, 1_250_000, total]) {
    mask = createMask(end, mask);
    order.append(slice(end), mask);
    const drawn = order.getDrawn([null], 0, 0, Infinity);
    const { values: { length, version }, rows } = drawn;
    const shown: number[] = [];
    const [runs] = drawn.runs;
    for (let index = 0; index < runs!.length; index += 2) {
      for (let at = runs![index]!; at < runs![index]! + runs![index + 1]!; at += 1) if (drawn.flags === null || getFlag(drawn.flags, at) === 1) shown.push(rows[at]!);
    }
    const expected = Array.from({ length: end }, (_, row) => row).filter((row) => (bits[row >>> 5]! >>> (row & 31) & 1) === 1 && row % 1_009 !== 0);
    same(shown.sort((left, right) => left - right), expected, `rows of ${end} with a share of ${share}`);
    assert.ok(length >= shown.length && version > 0);
    if (share === 0.5) {
      assert.ok(flags === null || drawn.flags === flags, 'the flags stay');
      ({ flags } = drawn);
    } else {
      assert.equal(drawn.flags, null);
      assert.ok(first === undefined || drawn.values === first, 'the order of a few rows stays');
      first = drawn.values;
    }
    if (!order.isSettled) {
      renewed += 1;
      order.finish();
      [first, flags] = [undefined, null];
    }
  }
  assert.ok(renewed > 0);
}
