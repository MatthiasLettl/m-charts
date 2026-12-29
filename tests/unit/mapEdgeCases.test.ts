import assert from 'node:assert/strict';

import { countRowMask, createRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { STROKE_WORDS, WIDTH_STEPS_PER_PX } from '../../packages/m-charts/src/m-map/core/buffers.ts';
import type { MapCameraState } from '../../packages/m-charts/src/m-map/core/camera.ts';
import { lookupMapRow } from '../../packages/m-charts/src/m-map/core/lookup.ts';
import { cullPoints } from '../../packages/m-charts/src/m-map/core/pointCulling.ts';
import { createPointView } from '../../packages/m-charts/src/m-map/core/pointImages.ts';
import { PointOrder } from '../../packages/m-charts/src/m-map/core/pointOrder.ts';
import { encodePositions } from '../../packages/m-charts/src/m-map/core/positions.ts';
import { DegreeGrid } from '../../packages/m-charts/src/m-map/core/rowScan.ts';
import { MapScene, type MapPointPart, type MapSceneOptions, type MapStrokePart } from '../../packages/m-charts/src/m-map/core/scene.ts';
import { selectMapRows } from '../../packages/m-charts/src/m-map/core/selection.ts';
import { PointPairs, type ShownPoints } from '../../packages/m-charts/src/m-map/core/shownPoints.ts';
import { resolveMapSpec } from '../../packages/m-charts/src/m-map/core/spec.ts';
import type { MapColumns, MapLayerSpec, MapPlotSpec } from '../../packages/m-charts/src/m-map/core/types.ts';

const everywhere: MapCameraState = { viewport: { center: { x: 0, y: 0 }, zoom: 1 } };
const point = { type: 'point', yKey: 'lat' } as const;

function createScene(
  columns: Partial<MapColumns> & { readonly lat: ArrayLike<number>; readonly x: ArrayLike<number> }, layer: Partial<MapLayerSpec> = {}, camera = everywhere,
  { projection, ...options }: Partial<MapSceneOptions> & Pick<MapPlotSpec, 'projection'> = {},
): MapScene {
  const { lat, x, y, ...others } = columns;
  const scene = new MapScene({
    columns: { ids: [], x: x as Float64Array, y: { ...y, lat: lat as Float64Array }, ...others },
    spec: resolveMapSpec({ layers: [{ ...point, ...layer } as MapLayerSpec], ...(projection && { projection }) }), ...options,
  }, camera);
  scene.resize(800, 600, 1);
  return scene;
}

/** The points of the last frame that others do not hide. */
function cull(scene: MapScene, hasKernels: boolean): ShownPoints | null {
  const frame = scene.getFrame(false);
  const part = frame.parts[0] as MapPointPart;
  let calls = 0;
  const view = createPointView(frame, { ...part, runs: part.allRuns ?? part.runs })!;
  const work = cullPoints([{
    ...view, readLooks: (positions, out) => {
      assert.ok((calls += 1) < 100_000, 'does not come to an end');
      view.readLooks(positions, out);
    },
  }], Infinity, hasKernels);
  const { done, value } = work.next();
  assert.ok(done);
  return value[0]!;
}

const create = (count: number, value: (row: number) => number) => Float64Array.from({ length: count }, (_, row) => value(row));

// A sample whose last rows have no position comes to an end.
{
  const count = 262_145;
  const x = create(count, (row) => (row === count - 1 ? Number.NaN : row % 1000 / 10));
  const scene = createScene({ lat: create(count, (row) => row % 777 / 20), x });
  scene.useSoftware();
  for (const hasKernels of [true, false]) assert.ok(cull(scene, hasKernels)!.count > 0);
}

// So does a frame at once with many selected rows of a filter.
{
  const count = 4_300_000;
  const x = new Float32Array(count);
  const lat = new Float32Array(count);
  for (let row = 0; row < count; row += 1) [x[row], lat[row]] = [row % 3600 / 10 - 180, row % 1700 / 10 - 85];
  const activeMask = createRowMask([], count);
  activeMask.fill(0xffff_ffff, 0, 262_176 / 32);
  const scene = createScene({ activeMask, lat, x }, {}, everywhere, { selectedRows: Uint32Array.from({ length: 262_176 }, (_, row) => row) as never });
  let checks = 0;
  const { areOrdersSettled } = scene;
  scene.areOrdersSettled = () => {
    assert.ok((checks += 1) < 1000, 'does not come to an end');
    return areOrdersSettled.call(scene);
  };
  scene.finishOrders();
  assert.ok(scene.getFrame(false).parts.length > 0);
}

// Rows can arrive while the first order is under way.
{
  const count = 262_145;
  const [x, lat] = [create(count + 1, (row) => row % 100), create(count + 1, (row) => row % 80)];
  const order = new PointOrder(null, { x: x.subarray(0, count), y: lat.subarray(0, count) }, { isHashed: true });
  order.start();
  order.advance();
  order.append({ x, y: lat }, undefined);
  order.advance();
  order.finish();
  assert.equal(order.length, count + 1);
}

// A row without a position at the start of a batch says nothing about the ones behind it.
{
  const [longitudes, latitudes] = [create(1200, (row) => (row === 1 ? Number.NaN : row / 10)), create(1200, (row) => row % 80)];
  const previous = encodePositions(longitudes.subarray(0, 1), latitudes.subarray(0, 1));
  const { valid } = encodePositions(longitudes, latitudes, { previous, start: 1 });
  assert.equal(countRowMask(valid!), 1199);
  assert.equal(valid![0]! >>> 0, 0xffff_fffd);
}

// Points close to the edge of a flat map show where they are.
{
  const count = 131_073;
  for (const side of [1, -1]) {
    // About 100 pixels on the screen.
    const lat = create(count, (row) => side * (85.05 + row % 11 * 0.0001));
    const x = create(count, (row) => row % 1009 * 0.000_02);
    const scene = createScene({ lat, x }, { size: 3 }, { viewport: { center: { x: 0.01, y: side * 85.05 }, zoom: 15 } });
    scene.finishOrders();
    const { camera } = scene;
    const clip = new Float64Array(4);
    let visible = 0;
    const { x: px, y: py } = scene.getLayers()[0]!.order.positions;
    for (let row = 0; row < 1009 * 11; row += 1) {
      camera.toClip((px[row]! - camera.originX) | 0, py[row]! - camera.originY, 0, clip);
      if (Math.abs(clip[0]! / clip[2]!) < 1 && Math.abs(clip[1]! / clip[2]!) < 1) visible += 1;
    }
    assert.ok(visible > 1000, `${visible} rows in view`);
    const [shown, plain] = [true, false].map((hasKernels) => cull(scene, hasKernels)!);
    assert.ok(shown!.count > 100, `${side}: ${shown!.count} of ${visible} rows`);
    assert.equal(plain!.count, shown!.count);
  }
}

// The same in a table without an order.
{
  const count = 262_145;
  for (const side of [1, -1]) {
    const lat = create(count, (row) => side * (85.05 + row % 11 * 0.0001));
    const x = create(count, (row) => row % 1009 * 0.000_02);
    const [scene, sorted] = [0, 1].map(() => createScene({ lat, x }, { size: 3 }, { viewport: { center: { x: 0.01, y: side * 85.05 }, zoom: 15 } }));
    scene!.useSoftware();
    sorted!.finishOrders();
    for (const hasKernels of [true, false]) {
      const [table, order] = [cull(scene!, hasKernels)!, cull(sorted!, hasKernels)!];
      const places = ({ count: length, places: { writeFromBack } }: ShownPoints) => {
        const own = new Uint32Array(length * 2);
        writeFromBack(0, length, own);
        return new Set(Array.from({ length }, (_, index) => `${own[index * 2]} ${own[index * 2 + 1]}`));
      };
      assert.ok(order.count > 100);
      // Another row can be in front of the ones in the same pixel.
      assert.ok(Math.abs(places(table).size / places(order).size - 1) < 0.02, `${places(table).size} and ${places(order).size} places`);
    }
  }
}

// Rows close to a pole are found with and without an order.
{
  const count = 262_145;
  const x = create(count, () => 10);
  for (const [latitude, side] of [[86.5, 1], [86.5, -1], [85.05, 1], [85.051, -1], [89.99, 1]] as const) {
    const lat = create(count, () => side * latitude);
    const [scene, sorted] = [0, 1].map(() => createScene({ lat, x }, {}, { projection: 'globe', viewport: { center: { x: 10, y: side * 85 }, zoom: 3 } }, { projection: 'globe' }));
    sorted!.finishOrders();
    const shape = { kind: 'ground', points: [{ x: 9, y: side * (latitude - 0.005) }, { x: 11, y: side * (latitude - 0.005) }, { x: 11, y: side * (latitude + 0.005) }, { x: 9, y: side * (latitude + 0.005) }] } as const;
    assert.deepEqual([scene, sorted].map((own) => countRowMask(selectMapRows(own!, (own as unknown as { options: MapSceneOptions }).options.columns, shape))), [count, count], `${side * latitude}`);
    const flat = createScene({ lat, x }, {}, { viewport: { center: { x: 10, y: side * 84 }, zoom: 6 } });
    for (const own of [scene!, flat]) {
      const at = own.camera.projectPosition({ x: 10, y: side * latitude });
      const hover = lookupMapRow(own, (own as unknown as { options: MapSceneOptions }).options.columns, { source: 'pointer', x: at.x, y: at.y });
      assert.equal(hover?.stackCount, count, `${side * latitude}, ${own === scene ? 'globe' : 'flat'}`);
    }
  }
}

// The order does not depend on the kind of the columns, also at the antimeridian.
{
  const count = 100_001;
  const x = create(count, (row) => (row === 5 ? 180 : -180 + row % 1000 / 100));
  const lat = create(count, (row) => Math.floor(row / 1000) % 100 / 10);
  const positions = encodePositions(x, lat);
  const [raw, encoded, lists] = [new PointOrder(null, { x, y: lat }), new PointOrder(positions), new PointOrder(null, { x: Array.from(x), y: Array.from(lat) })];
  const [first, ...others] = [raw, encoded, lists].map((order) => order.order.slice());
  for (const other of others) assert.deepEqual(other.findIndex((row, at) => row !== first![at]), -1);
}

// A row can be selected before it arrives.
{
  const make = (count: number): MapColumns => ({ ids: [], x: create(count, (row) => row), y: { lat: create(count, (row) => row) } });
  const options = { selectedRows: [1], spec: resolveMapSpec({ layers: [point] }) };
  const [live, fresh] = [new MapScene({ columns: make(1), ...options }, everywhere), new MapScene({ columns: make(2), ...options }, everywhere)];
  for (const scene of [live, fresh]) scene.resize(800, 600, 1);
  live.getFrame(false);
  live.append(make(2));
  const [left, right] = [live, fresh].map((scene) => (scene.getFrame(false).parts as readonly MapPointPart[]).filter((part) => part.isHighlight).map(({ haloPx, runs }) => [haloPx, runs]));
  assert.equal(right!.length, 2);
  assert.deepEqual(left, right);
}

// The distance to a point has all of its digits.
{
  const scene = createScene({ lat: [0], x: [0] }, { size: 4.2 });
  const { options: { columns } } = scene as unknown as { options: MapSceneOptions };
  assert.equal(lookupMapRow(scene, columns, { source: 'pointer', x: 410, y: 300 })?.distancePx, 5.8);
  assert.equal(lookupMapRow(scene, columns, { source: 'pointer', x: 422.2, y: 300 })?.sourcePointIndex, 0);
}

/** Rows of the strokes that a frame shows, and of the images behind it. */
function getStrokeRows(scene: MapScene, test: (color: number, style: number) => boolean): number {
  let count = 0;
  const read = ({ count: length, points: { data } }: MapStrokePart) => {
    for (let at = 0; at < length; at += 1) if (test((data as Uint32Array)[at * STROKE_WORDS + 2]!, (data as Uint32Array)[at * STROKE_WORDS + 3]!)) count += 1;
  };
  for (const part of scene.getFrame(false).parts as readonly MapStrokePart[]) {
    if (part.all === null) read(part);
    else for (const own of part.all(() => 50_000)) read(own);
  }
  return count;
}

// Strokes stay when the ones in front of them are transparent, narrower or dashed.
{
  const spec = { layers: [{ type: 'line', yKey: 'lat' }] } as const;
  for (const [count, isSoftware] of [[100_000, true], [1_000_005, false]] as const) {
    const series = Uint8Array.from({ length: count }, (_, row) => row % 5);
    // The same way again and again, and the first path is behind the others.
    const x = create(count, (row) => Math.floor(row / 5) % 2 * 20 - 10);
    const lat = create(count, () => 0);
    const by = (first: number, others: number) => Float32Array.from(series, (line) => (line === 0 ? first : others));
    const isOpaque = (color: number) => color >>> 24 === 255;
    const looks: readonly (readonly [string, Partial<MapColumns>, Partial<MapPlotSpec>, (color: number, style: number) => boolean])[] = [
      ['opacity', { opacity: by(1, 0) }, {}, isOpaque],
      ['color', { color: Uint32Array.from(series, (line) => (line === 0 ? 0xff00_00ff : 0x00ff_0001)) }, {}, isOpaque],
      ['width', { width: by(9, 1) }, {}, (_, style) => (style & 8191) === 9 * WIDTH_STEPS_PER_PX],
      ['dash', {}, { series: [1, 2, 3, 4].map((id) => ({ dash: 'dashed', id })) } as unknown as Partial<MapPlotSpec>, (_, style) => style !== 0 && (style >>> 13 & 3) === 0],
    ];
    for (const [name, columns, others, test] of looks) {
      const scene = new MapScene({ columns: { ids: [], series, x, y: { lat }, ...columns }, spec: resolveMapSpec({ ...spec, ...others } as MapPlotSpec) }, { viewport: { center: { x: 0, y: 0 }, zoom: 3 } });
      scene.resize(800, 600, 1);
      if (isSoftware) scene.useSoftware();
      scene.finishOrders();
      assert.ok(getStrokeRows(scene, test) > 0, `${name} of ${count} rows${isSoftware ? ' without a GPU' : ''}`);
    }
  }
}

// A sample without a visible stroke still leads to the image with all of them.
{
  const count = 120_000;
  const x = create(count, (row) => row % 400 / 10 - 20);
  const lat = create(count, (row) => Math.floor(row / 400) / 10 - 15);
  const columns = { lat, x, y: { endLat: lat.map((value) => value + 0.05), endX: x.map((value) => value + 0.05) } };
  const layer = { endXKey: 'endX', endYKey: 'endLat', type: 'segment' } as const;
  const plain = createScene(columns, layer);
  plain.finishOrders();
  const { order } = plain.getLayers()[0]!;
  const activeMask = createRowMask([], count);
  for (let at = count / 2; at < count; at += 1) activeMask[order.order[at]! >>> 5]! |= 1 << (order.order[at]! & 31);
  const scene = createScene({ ...columns, activeMask }, layer);
  Reflect.set(scene, 'getStrokeRoom', () => ({ front: 1000, most: 1000 }));
  scene.finishOrders();
  const parts = scene.getFrame(false).parts as readonly MapStrokePart[];
  const total = parts.reduce((sum, part) => sum + (part.all === null ? part.count : [...part.all(() => 50_000)].reduce((own, step) => own + step.count, 0)), 0);
  assert.equal(total, 120_000);
}

// A ray from a pole ends where its way leads, whatever its direction.
for (const pole of [90, -90]) {
  const angles = [0, 10, 90, 200, 300];
  const columns = { lat: create(5, () => pole), x: create(5, (row) => row * 70 - 140), y: { angle: Float32Array.from(angles) } };
  const scene = createScene(columns, { angleKey: 'angle', length: 600_000, type: 'ray' }, { projection: 'globe', viewport: { center: { x: 0, y: Math.sign(pole) * 85 }, zoom: 2 } }, { projection: 'globe' });
  const [{ count, points: { data } }] = scene.getFrame(false).parts as readonly [MapStrokePart];
  let ends = 0;
  for (let at = 1; at < count; at += 1) {
    // Only the last point of a stroke has no width.
    if ((data[at * STROKE_WORDS + 3]! & 0x1fff) !== 0) continue;
    const step = (data[at * STROKE_WORDS]! - data[(at - 1) * STROKE_WORDS]!) | 0;
    assert.ok(Math.abs(step) < 1e6, `${angles[ends]!} degrees from ${pole}: the last piece goes ${step} steps to the side`);
    ends += 1;
  }
  assert.equal(ends, angles.length);
}

// Lines on a larger globe have more pieces, also when only their color changes after it grew.
{
  const places = { lat: create(20, (row) => row * 37 % 50), x: create(20, (row) => row * 53 % 100 - 50) };
  const getCamera = (zoom: number) => ({ projection: 'globe', viewport: { center: { x: 0, y: 20 }, zoom } }) as const;
  const countPoints = (scene: MapScene) => (scene.getFrame(false).parts as readonly MapStrokePart[]).reduce((sum, { count }) => sum + count, 0);
  const line = { color: '#ff0000', id: 'line', type: 'line', yKey: 'lat' } as const;
  const own = createScene(places, line, getCamera(1.1), { projection: 'globe' });
  const small = countPoints(own);
  own.setCamera(getCamera(1.9));
  countPoints(own);
  own.update({ spec: resolveMapSpec({ layers: [{ ...line, color: '#00ff00' }], projection: 'globe' }) });
  const all = countPoints(own);
  assert.equal(all, countPoints(createScene(places, line, getCamera(1.9), { projection: 'globe' })));
  assert.ok(all > small, `${all} and ${small}`);
}

// Points stay the same across the chunks that hold them, with the last one of each group first.
{
  const pairs = new PointPairs();
  const all = Uint32Array.from({ length: 600_000 }, (_, index) => index * 7);
  const expected: number[] = [];
  for (let from = 0, size = 1; from < all.length / 2; size = size * 3 % 40_009) {
    const to = Math.min(all.length / 2, from + size);
    const counts = Uint8Array.from({ length: Math.ceil((to - from) / 64) }, (_, group) => Math.min(64, to - from - group * 64));
    const found = Uint32Array.from({ length: Math.ceil((to - from) / 32) }, (_, word) => Math.imul(from + word + 1, 0x9e3779b1));
    pairs.add(all.subarray(from * 2, to * 2), found, counts);
    for (let start = from; start < to; start += 64) {
      for (let pair = Math.min(to, start + 64) - 1; pair >= start; pair -= 1) if ((found[(pair - from) >>> 5]! >>> (pair - from & 31) & 1) === 1) expected.push(pair);
    }
    from = to;
  }
  const { length: total } = expected;
  assert.ok(total > 140_000);
  assert.equal(pairs.count, total);
  for (const [start, count] of [[0, total], [total - 1, 1], [84_464, 5], [17_231, 70_000]] as const) {
    const out = new Uint32Array(count * 2);
    pairs.writeFromBack(start, count, out);
    assert.ok(out.every((value, index) => value === all[expected[total - 1 - start - (index >> 1)]! * 2 + (index & 1)]), `${count} from ${start}`);
  }
}

// A grid tells its values apart in all cells, also at its edge.
{
  const grid = new DegreeGrid(0, 0, 10, 10);
  let line = 0;
  for (const work = grid.fill((_south, _north, cells) => {
    line += 1;
    cells.forEach((_, index) => { cells[index] = (line * index ^ index >> 3) % 4; });
  }); work.next().done !== true;);
  for (const value of [0, 1, 2, 3]) {
    const { cells } = grid.pick(value);
    assert.ok(cells.every((cell, index) => cell === Number(grid.cells[index] === value)));
  }
}

console.log('map edge cases: OK');
