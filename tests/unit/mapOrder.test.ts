import assert from 'node:assert/strict';

import { ColumnHash } from '../../packages/m-charts/src/m-map/core/columnHash.ts';
import { encodePositions, latToRowUnits, lonToUnits, type MapPositions } from '../../packages/m-charts/src/m-map/core/mercator.ts';
import { createPathRows, PathLevelBuilder, STROKE_START } from '../../packages/m-charts/src/m-map/core/pathRows.ts';
import { PointOrder } from '../../packages/m-charts/src/m-map/core/pointOrder.ts';
import { createBlocks, createSampledOrder, pickInGroup } from '../../packages/m-charts/src/m-map/core/spatialOrder.ts';
import { calculateMapDomain } from '../../packages/m-charts/src/m-map/core/viewport.ts';

let state = 5;
const random = () => (state = (state * 1_103_515_245 + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;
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
  const { valid, x, y } = encodePositions(longitudes, latitudes);
  for (let row = 0; row < latitudes.length; row += 1) {
    const [longitude, latitude] = [longitudes[row]!, latitudes[row]!];
    assert.equal(isValid({ count: 0, valid, x, y }, row), Math.abs(longitude) <= 540 && Math.abs(latitude) <= 90);
    if (!isValid({ count: 0, valid, x, y }, row)) continue;
    assert.equal(x[row], Math.floor(lonToUnits(longitude)) >>> 0);
    assert.equal(y[row], Math.floor(latToRowUnits(latitude)), `${latitude}`);
  }
}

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
for (const [name, [count, place]] of Object.entries(cases)) {
  const places = Array.from({ length: count }, (_, row) => place(row));
  const positions = encodePositions(places.map(([x]) => x), places.map(([, y]) => y));
  const steps = createSampledOrder(positions);
  let result = steps.next();
  while (result.done !== true) result = steps.next();
  const { blocks, length, order, starts } = result.value;
  same(order.subarray(0, length), createReference(positions), name);
  same(blocks, createBlocks(positions, order, length), `${name} blocks`);
  assert.deepEqual(starts, [6, 5, 4, 3, 2, 1, 0].map((step) => Math.ceil(length / 2 ** step)));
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
  const parts = new PointOrder(null, { x, y }, true);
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
    const { flags, isDraft, rows, runs, values, weight } = parts.getDrawn(null, 0, 0, 3_000_000);
    assert.ok(isDraft && flags === null);
    const drawn = rows.subarray(0, values.length);
    assert.deepEqual([...runs], [0, drawn.length]);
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
  same(parts.flags!.data, whole.flags!.data, 'flags');
  parts.order.subarray(0, 100_000).forEach((row, position) => {
    if ((parts.flags!.data[position >>> 5]! >>> (position & 31) & 1) !== Number(isActive(row))) assert.fail(`flag of ${row}`);
  });
  const { isDraft, runs, weight } = parts.getDrawn(null, 0, 0, 200_000);
  assert.deepEqual({ runs, weight }, whole.getVisible(null, 0, 0, 200_000));
  assert.ok(!isDraft);

  // An application can fill its columns again.
  assert.ok(parts.matches({ x: x.slice(), y }));
  x[count - 1] = -x[count - 1]!;
  x[count - 9] = -x[count - 9]!;
  assert.ok(!parts.matches({ x, y }));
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
  assert.ok(order.getDrawn(null, 0, 0, 3_000_000).isDraft);
  order.advance();
  order.append(slice(1_600_000), undefined);
  while (order.positions.count < 1_600_000) order.advance();
  for (let step = 0; step < 20; step += 1) order.advance();
  order.append(slice(1_700_001), undefined);
  assert.ok(!order.isReady);
  order.finish();
  check(1_700_001);
  const { version } = order;
  order.append(slice(total), undefined);
  // The order before stays in use until the next one is ready.
  assert.ok(!order.isSettled && order.version === version && !order.getDrawn(null, 0, 0, 3_000_000).isDraft);
  check(total);
  order.finish();
  assert.ok(order.version > version);
  check(total);
  const { runs, weight } = order.getVisible(null, 0, 0, 800_000);
  assert.deepEqual([weight, [...runs]], [4, [0, total / 4]]);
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
  const source = { altitude: undefined, connectGaps: false, mask: undefined, paths: createPathRows(undefined, 1, count), positions, series: undefined };
  for (const shift of [12, 16, 18, 22, 30]) {
    const kept: number[] = [];
    const getSquare = (row: number) => `${Math.floor(positions.x[row]! / 2 ** shift)} ${Math.floor(positions.y[row]! / 2 ** shift)}`;
    for (let row = 0; row < count; row += 1) if (row === 0 || getSquare(row) !== getSquare(kept.at(-1)!)) kept.push(row);
    same(new PathLevelBuilder(source, shift).run()!.rows.map((row) => row & ~STROKE_START), kept, `shift ${shift}`);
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
