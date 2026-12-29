import assert from 'node:assert/strict';

import { DEFAULT_MAP_RAY_LENGTH_METERS, resolveMapSpec } from '../../packages/m-charts/src/m-map/core/spec.ts';
import { EARTH_RADIUS_METERS, latToRowUnits, movePosition, WORLD_UNITS, wrapLongitude } from '../../packages/m-charts/src/m-map/core/mercator.ts';
import { PointOrder } from '../../packages/m-charts/src/m-map/core/pointOrder.ts';
import { encodePositions } from '../../packages/m-charts/src/m-map/core/positions.ts';
import { BLOCK_ROWS } from '../../packages/m-charts/src/m-map/core/spatialOrder.ts';
import { MapScene } from '../../packages/m-charts/src/m-map/core/scene.ts';
import { createStrokeEnds, findRayEnds } from '../../packages/m-charts/src/m-map/core/strokeTrace.ts';
import type { MapColumns, MapRayLayer } from '../../packages/m-charts/src/m-map/core/types.ts';
import { calculateMapDomain } from '../../packages/m-charts/src/m-map/core/viewport.ts';
import { boundColumns } from '../../packages/m-charts/src/xy-plot/core/columnCache.ts';

let state = 9;
const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;
const count = 150_001;
const pick = (create: () => number, special: readonly number[]) =>
  Float64Array.from({ length: count }, () => (random() < 0.1 ? special[Math.floor(random() * special.length)]! : create()));
const columns = {
  ids: [], x: pick(() => random() * 1080 - 540, [0, 180, -180, 540, -540, Number.NaN]), y: {
    angle: pick(() => random() * 360, [0, -0, 90, 180, -180, 270, 360, -90, 3600, Number.NaN, Infinity]), lat: pick(() => random() * 180 - 90, [0, 10, 90, -90, 89.999_99, 95, Number.NaN]),
    length: pick(() => random() ** 6 * 3e7, [0, -5, 1e-6, 2.001_511_8e7, 80 * Math.PI / 180 * EARTH_RADIUS_METERS, Number.NaN, Infinity]),
  },
};
const layer = { angleKey: 'angle', type: 'ray', yKey: 'lat' } as const;
const isMarked = (mask: Uint32Array | null, row: number) => mask === null || (mask[row >>> 5]! >>> (row & 31) & 1) === 1;

// The kernels do the same as the formula for one ray, with a difference of about a millimeter at most, and of some more only close to a pole.
{
  const own = Uint32Array.from({ length: Math.ceil(count / 32) }, () => random() * 2 ** 32);
  const narrow = { ...columns, x: Float32Array.from(columns.x), y: { ...columns.y, angle: Float32Array.from(columns.y.angle), length: Float32Array.from(columns.y.length) } };
  const cases: readonly (readonly [MapColumns, MapRayLayer, Uint32Array | null])[] = [
    [columns, layer, null], [columns, { ...layer, length: 3e6 }, null], [columns, { ...layer, length: 0 }, null], [narrow, { ...layer, length: 50, lengthKey: 'length' }, null],
    [columns, { ...layer, lengthKey: 'length' }, own], [columns, { ...layer, xKey: 'angle' }, null],
  ];
  for (const [table, ray, rows] of cases) {
    const ends = findRayEnds(ray, table, 32, count, rows);
    const text = JSON.stringify(ray);
    let [decided, drawn] = [0, 0];
    for (let row = 32; row < count; row += 1) {
      const length = ray.lengthKey === undefined || !isMarked(rows, row) || Number.isNaN(table.y.length![row]) ? ray.length ?? DEFAULT_MAP_RAY_LENGTH_METERS : table.y.length![row]!;
      const from = { x: (ray.xKey === undefined ? table.x : table.y[ray.xKey]!)[row]!, y: table.y.lat![row]! };
      const expected = length > 0 ? movePosition(from, table.y.angle![row]!, length) : { x: Number.NaN, y: Number.NaN };
      const [x, y] = [ends.x[row - 32]!, ends.y[row - 32]!];
      if (Number.isNaN(expected.x + expected.y)) {
        if (!Number.isNaN(x + y)) assert.fail(`${text}: row ${row} has no end`);
        continue;
      }
      drawn += 1;
      const side = Math.abs(expected.x) > 540 ? wrapLongitude(expected.x) : expected.x;
      const distance = Math.hypot((x - side) * Math.cos(y * Math.PI / 180), y - expected.y);
      // Also at a pole and on the same side of the world, as the area of a map depends on it.
      if (!(Math.abs(x - side) < 1e-4)) assert.fail(`${text}: row ${row} ends on another side at ${x} instead of ${side}`);
      // Behind a pole, at a pole and where the last rows are, rounding errors would decide that.
      decided += Number(Math.abs(expected.y) > 90 - 1e-9 || Math.abs(Math.abs(expected.x - from.x) - 180) < 1e-9 || Math.abs(Math.abs(expected.x) - 540) < 1e-9);
      // The arcsine of the formula is less exact close to a pole.
      const error = 2e-8 + 2e-14 / Math.cos(expected.y * Math.PI / 180);
      if (!(distance < error && Math.abs(x) <= 540 && Math.abs(y) <= 90)) assert.fail(`${text}: row ${row} ends at ${x}, ${y} instead of ${expected.x}, ${expected.y}`);
    }
    assert.equal(drawn > count / 2, ray.length !== 0, text);
    assert.ok(decided > 250 || ray.length === 0, `${text}: ${decided}`);
  }
}

// Where the map has its edge, a rounding error would put the end on its other side. All rows get there like one row.
{
  const x = Float64Array.of(60, -60, 60, 420, -300, 0);
  const lat = Float64Array.of(-3, 3, 0, -3, -3, 0);
  const angle = Float64Array.of(87, -87, 90, 87, 87, 90);
  // To 180 degrees, one time or several times around the world.
  const findLength = (row: number) => {
    let [low, high] = [0, Math.PI * EARTH_RADIUS_METERS * 0.999];
    const goal = Math.sign(Math.sin(angle[row]! * Math.PI / 180)) * (x[row] === 0 ? 180 : 120);
    for (let step = 0; step < 200; step += 1) {
      const middle = (low + high) / 2;
      if (Math.abs(movePosition({ x: x[row]!, y: lat[row]! }, angle[row]!, middle).x - x[row]!) < Math.abs(goal)) low = middle;
      else high = middle;
    }
    return high;
  };
  const length = x.map((_, row) => findLength(row));
  length[0] = 13_356_499.918_534_331;
  const spec = { layers: [{ ...layer, lengthKey: 'length' }] };
  for (let row = 0; row < x.length; row += 1) {
    // Neighbours in the last digits, on both sides of the edge.
    for (const shift of [-3, -2, -1, 0, 1, 2, 3]) {
      const end = length[row]! * (1 + shift * 2 ** -52);
      const repeat = (value: number, size: number) => new Float64Array(size).fill(value);
      const create = (size: number): MapColumns => ({ ids: [], x: repeat(x[row]!, size), y: { angle: repeat(angle[row]!, size), lat: repeat(lat[row]!, size), length: repeat(end, size) } });
      const expected = movePosition({ x: x[row]!, y: lat[row]! }, angle[row]!, end).x;
      const ends = findRayEnds(spec.layers[0]!, create(32_768), 0, 32_768, null);
      if (!(Math.abs(wrapLongitude(ends.x[5]!) - wrapLongitude(expected)) < 1e-8)) assert.fail(`ray ${row} ends at ${ends.x[5]} instead of ${expected}`);
      const [all, one] = [calculateMapDomain(create(32_768), spec)!, calculateMapDomain(create(1), spec)!];
      for (const side of ['max', 'min'] as const) {
        for (const axis of ['x', 'y'] as const) if (!(Math.abs(all[axis][side] - one[axis][side]) < 1e-8)) assert.fail(`ray ${row}, ${shift}: ${JSON.stringify({ all, one })}`);
      }
    }
  }
}

// Rows that follow get the same ends.
{
  const cut = (end: number): MapColumns => ({ ids: [], x: columns.x.subarray(0, end), y: Object.fromEntries(Object.entries(columns.y).map(([key, values]) => [key, values.subarray(0, end)])) });
  const ray = { ...layer, lengthKey: 'length' };
  const whole = createStrokeEnds(ray, columns);
  let grown = createStrokeEnds(ray, cut(5_001));
  for (const end of [5_001, 70_123, 70_130, count]) grown = createStrokeEnds(ray, cut(end), grown);
  assert.equal(grown.count, count);
  assert.equal(grown.isCurved, true);
  let missing = 0;
  for (let row = 0; row < count; row += 1) {
    const isValid = isMarked(whole.valid, row);
    if (!isValid) missing += 1;
    // The kernels do not take a few rows, whose ends can be in the step next to it.
    const near = (left: number, right: number) => Math.min(Math.abs(left - right), WORLD_UNITS - Math.abs(left - right)) <= 1;
    if (isMarked(grown.valid, row) !== isValid || isValid && !(near(grown.x[row]!, whole.x[row]!) && near(grown.y[row]!, whole.y[row]!))) assert.fail(`row ${row}`);
  }
  assert.ok(missing > 1000);
}

// Blocks of rays with the same length are around all of them, and not much larger than that.
for (const length of [40, 3000, 50_000, 50_001]) {
  const order = new PointOrder(encodePositions(columns.x, columns.y.lat));
  const ends = createStrokeEnds({ ...layer, length }, columns);
  assert.equal(ends.reach, length <= 50_000 ? length : undefined);
  order.setEnds([ends]);
  const blocks = order.getBlocks(ends);
  const { places } = order;
  let [wide, exact] = [0, 0];
  for (let start = 0; start < order.length; start += BLOCK_ROWS) {
    const [minX, maxX, minY, maxY] = blocks.subarray(start / BLOCK_ROWS * 4, start / BLOCK_ROWS * 4 + 4) as unknown as [number, number, number, number];
    let [low, high] = [Infinity, -Infinity];
    for (let position = start; position < Math.min(order.length, start + BLOCK_ROWS); position += 1) {
      const row = order.order[position]!;
      const rowPlaces = [[places[position * 2]!, places[position * 2 + 1]!], ...isMarked(ends.valid, row) ? [[ends.x[row]!, ends.y[row]!]] : []] as [number, number][];
      for (const [x, y] of rowPlaces) {
        if (x < minX || x > maxX || y < minY || y > maxY) assert.fail(`${length} m: row ${row} at ${x}, ${y} is outside of ${minX} to ${maxX}, ${minY} to ${maxY}`);
        [low, high] = [Math.min(low, y), Math.max(high, y)];
      }
    }
    if (minY < latToRowUnits(80) || maxY > latToRowUnits(-80)) continue;
    [wide, exact] = [wide + maxY - minY, exact + high - low];
  }
  // Curves get more room.
  assert.ok(ends.isCurved === true || wide < exact * 1.3, `${length} m: ${wide / exact}`);
}

// Changing between two lengths needs no new ends, and trying many of them keeps few in memory.
{
  const bound = { ids: [], x: columns.x.subarray(0, 5_000), y: { angle: columns.y.angle.subarray(0, 5_000), lat: columns.y.lat.subarray(0, 5_000) } } as MapColumns;
  boundColumns.add(bound as never);
  const createSpec = (length: number) => resolveMapSpec({ layers: [{ ...layer, length }] });
  const scene = new MapScene({ columns: bound, spec: createSpec(10) }, { projection: 'mercator', viewport: { center: { x: 0, y: 0 }, zoom: 3 } });
  const show = (length: number) => {
    scene.update({ spec: createSpec(length) });
    return scene.getLayers()[0]!.ends;
  };
  const [first, second] = [show(10), show(20)];
  assert.notEqual(first, second);
  assert.deepEqual([show(10) === first, show(20) === second, show(10) === first], [true, true, true]);
  for (const length of [30, 40, 50]) show(length);
  assert.notEqual(show(10), first);
}
