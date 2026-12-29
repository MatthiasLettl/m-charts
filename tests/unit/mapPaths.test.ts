import assert from 'node:assert/strict';

import { rowMaskToIndices } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { MapCamera, type MapCameraState } from '../../packages/m-charts/src/m-map/core/camera.ts';
import { SEE_THROUGH } from '../../packages/m-charts/src/m-map/core/hiddenStrokes.ts';
import { lookupMapRow } from '../../packages/m-charts/src/m-map/core/lookup.ts';
import { IS_START, openPathBlock, STROKE_START } from '../../packages/m-charts/src/m-map/core/pathBlock.ts';
import { CullJob, PathLevels, type PathLevel } from '../../packages/m-charts/src/m-map/core/pathLevels.ts';
import { PathTable } from '../../packages/m-charts/src/m-map/core/pathTable.ts';
import { PointOrder } from '../../packages/m-charts/src/m-map/core/pointOrder.ts';
import { MapScene, type MapStrokePart } from '../../packages/m-charts/src/m-map/core/scene.ts';
import { selectMapRows } from '../../packages/m-charts/src/m-map/core/selection.ts';
import { resolveMapSpec } from '../../packages/m-charts/src/m-map/core/spec.ts';
import type { PathView } from '../../packages/m-charts/src/m-map/core/strokeCulling.ts';
import type { MapColumns } from '../../packages/m-charts/src/m-map/core/types.ts';
import { isPointInPolygon } from '../../packages/m-charts/src/xy-plot/core/selection.ts';

let state = 11;
const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;
const isSet = (mask: Uint32Array | null | undefined, row: number) => mask == null || (mask[row >>> 5]! >>> (row & 31) & 1) === 1;

// The kernels find the same as the plain functions, also next to a pole, with heights and with gaps.
{
  const [kernel, plain] = [openPathBlock(true), openPathBlock(false)];
  assert.notEqual(kernel.x.buffer, plain.x.buffer);
  for (const count of [1, 3, 64, 65, 130, 5000, 32_768]) for (const start of [2 ** 31, 2 ** 18 - 40_000, 2 ** 32 - 2 ** 18 - 40_000, 5000]) {
    let [x, y, z] = [2 ** 32 - 90_000, start, 0];
    const gaps = random() * 0.1;
    for (const [index, block] of [kernel, plain].entries()) if (index === 0) {
      block.active.fill(0);
      block.starts.fill(0);
      for (let row = 0; row < count + 1; row += 1) {
        const isFar = random() < 0.001;
        x = (x + (random() - 0.4) * (isFar ? 2 ** 32 : 2 ** 12)) >>> 0;
        y = Math.min(2 ** 32 - 1, Math.max(0, y + (random() - 0.5) * 2 ** 12)) >>> 0;
        z = count === 5000 ? (z + (random() - 0.5) * 2 ** 12) >>> 0 : 0;
        [block.x[row], block.y[row], block.z[row]] = [x, y, z];
        // Long pieces without a gap, and others with many of them.
        if (random() > ((row >>> 9) % 2 === 0 ? 0 : gaps)) block.active[row >>> 5]! |= 1 << (row & 31);
        if (random() < 0.005) block.starts[row >>> 5]! |= 1 << (row & 31);
      }
    } else for (const name of ['x', 'y', 'z', 'active', 'starts'] as const) block[name].set(kernel[name]);
    for (const total of [count, count + 1]) {
      const found = [kernel, plain].map((block) => {
        if (total > 32_768) return null;
        block.bound(count, total);
        return block.bounds.slice(0, Math.ceil(count / 64) * 4);
      });
      assert.deepEqual(found[0], found[1], `bounds of ${count} rows`);
    }
    for (const connectsGaps of [false, true]) for (const shift of [0, 6, 12, 14, 20, 30]) {
      const [left, right] = [kernel, plain].map((block) => {
        block.last.set([0, 0, 0, IS_START]);
        const kept = block.trace(count, 7000, shift, connectsGaps);
        const again = block.trace(count, 7000 + count, shift, connectsGaps);
        return { again, kept, last: block.last.slice(), rows: block.rows.slice(0, again), x: block.outX.slice(0, again), y: block.outY.slice(0, again) };
      });
      assert.deepEqual(left, right, `${count} rows with a shift of ${shift}`);
      assert.ok(shift > 0 || left!.kept > 0 || count < 65);
    }
  }
}

const rowCount = 300_000;
const pathCount = 400;

/** Tracks through a part of the world, with some rows that have no position. */
function createTracks(isMixed: boolean): { readonly columns: MapColumns; readonly table: PathTable; readonly series: Uint16Array } {
  const [x, lat, series] = [new Float64Array(rowCount), new Float64Array(rowCount), new Uint16Array(rowCount)];
  const places = Array.from({ length: pathCount }, () => ({ x: 8 + random() * 4, y: 46 + random() * 4 }));
  for (let row = 0; row < rowCount; row += 1) {
    const path = series[row] = isMixed ? Math.floor(random() * pathCount) : Math.floor(row * pathCount / rowCount);
    const place = places[path]!;
    x[row] = place.x += (random() - 0.5) * 0.004;
    lat[row] = random() < 0.0005 ? Number.NaN : place.y += (random() - 0.5) * 0.004;
  }
  const columns: MapColumns = { ids: [], series, x, y: { lat } };
  const table = new PathTable({ altitude: undefined, points: new PointOrder(null, { x, y: lat }), series, seriesCount: pathCount });
  table.finish();
  return { columns, series, table };
}

const tracks = [createTracks(false), createTracks(true)];
const mask = Uint32Array.from({ length: Math.ceil(rowCount / 32) }, () => (random() < 0.7 ? 0xffff_ffff : Math.floor(random() * 2 ** 32)));

/** Every visible row with the next one of its path, or -1. */
function findWays({ columns: { x, y }, series }: typeof tracks[number], shown: Uint32Array | undefined): Map<number, number> {
  const isShown = (row: number) => !Number.isNaN(y.lat![row]!) && !Number.isNaN(x[row]!) && isSet(shown, row);
  const next = new Int32Array(pathCount).fill(-1);
  const ways = new Map<number, number>();
  for (let row = rowCount - 1; row >= 0; row -= 1) {
    if (isShown(row)) ways.set(row, next[series[row]!]!);
    next[series[row]!] = isShown(row) ? row : -1;
  }
  return ways;
}

const readWays = ({ count, rows }: PathLevel): (readonly [number, number])[] => Array.from({ length: count }, (_, index) => [
  rows[index]! % STROKE_START, index + 1 < count && rows[index + 1]! < STROKE_START ? rows[index + 1]! : -1,
]);

for (const track of tracks) for (const shown of [undefined, mask]) {
  const { columns, series, table } = track;
  const ways = findWays(track, shown);
  const path = new PathLevels(table, shown, false);
  const { valid, x, y } = table.places;

  // Every path is in one piece, in the order of the table.
  for (let place = 1; place < rowCount; place += 1) {
    const [last, row] = [table.getRow(place - 1), table.getRow(place)];
    assert.ok(series[row]! > series[last]! ? table.isStart(place) : row > last && !table.isStart(place));
    if (Number.isNaN(columns.y.lat![row]!)) assert.ok(!isSet(valid, place));
  }
  for (const [row, next] of [...ways].slice(0, 5000)) assert.equal(table.findNext(row, shown, false), next);

  // A small view reads only the rows around it, but every way through it.
  const [originX, originY] = [x[1000]!, y[1000]!];
  const area = { maxX: 3e6, maxY: 2e6, minX: -3e6, minY: -2e6 };
  const view: PathView = {
    area, camera: Object.assign(new MapCamera({ viewport: { center: { x: 10, y: 48 }, zoom: 10 } }, 800, 600), { originX, originY }), copies: [0],
    detail: null, forms: null, isOnScreen: false, isPreview: false, layers: 4, maxPoints: 1_000_000, pixelRatio: 1, shift: 0, visible: area,
  };
  const placeOf = new Uint32Array(rowCount);
  for (let place = 0; place < rowCount; place += 1) placeOf[table.getRow(place)] = place;
  const isNear = (row: number, next: number) => {
    const [from, to] = [placeOf[row]!, placeOf[next < 0 ? row : next]!];
    const [fromX, toX] = [(x[from]! - originX) | 0, (x[to]! - originX) | 0];
    return Math.min(fromX, toX) <= area.maxX && Math.max(fromX, toX) >= area.minX &&
      Math.min(y[from]!, y[to]!) - originY <= area.maxY && Math.max(y[from]!, y[to]!) - originY >= area.minY;
  };
  const { isReady, level } = path.choose(view);
  assert.ok(isReady && level.count < rowCount / 4, `${level.count} rows`);
  const found = new Map(readWays(level));
  let near = 0;
  for (const [row, next] of ways) {
    if (!isNear(row, next)) continue;
    near += 1;
    assert.equal(found.get(row), next, `way from ${row}`);
  }
  assert.ok(near > 100, `${near} ways`);

  // The sample that stands for a table that is not ready has only visible rows.
  const draft = path.getDraft();
  assert.ok(draft.count > rowCount * 0.7);
  for (const [row, next] of readWays(draft).slice(0, 20_000)) {
    assert.ok(ways.has(row));
    if (next >= 0) assert.equal(series[row], series[next]);
  }
  const waiting = new PathLevels(new PathTable(table.columns), shown, false);
  while (!waiting.advance());
  assert.deepEqual(waiting.table.blocks, table.blocks);
}

/** The series on top of every pixel, for pixels that are half a pixel away from the ones of the scene. */
function paint(scene: MapScene, part: MapStrokePart, series: ArrayLike<number>): Int32Array {
  const [width, height] = [scene.camera.width, scene.camera.height];
  const pixels = new Int32Array(width * height).fill(-1);
  const { camera } = scene;
  const { data: words } = part.points;
  const floats = new Float32Array(words.buffer);
  const [{ points: { rows } }] = [...scene.getLayers()[0]!.strokes.values()] as [{ readonly points: { readonly rows: Uint32Array } }];
  const project = (at: number): readonly [number, number, boolean] => {
    const isVisible = camera.project(words[at]!, words[at + 1]!, floats[at + 5]);
    return [camera.x + 0.5, camera.y + 0.5, isVisible];
  };
  for (let index = 0; index + 1 < part.count; index += 1) {
    const at = index * 6;
    if ((words[at + 3]! & 0x1fff) === 0) continue;
    const [fromX, fromY, isVisible] = project(at);
    const [toX, toY, isNextVisible] = project(at + 6);
    if (!isVisible || !isNextVisible) continue;
    const steps = Math.min(5000, Math.ceil(Math.max(Math.abs(toX - fromX), Math.abs(toY - fromY)) * 2));
    for (let step = 0; step <= steps; step += 1) {
      const x = Math.floor(fromX + (toX - fromX) * step / Math.max(1, steps));
      const y = Math.floor(fromY + (toY - fromY) * step / Math.max(1, steps));
      // Later paths are in front.
      if (x >= 0 && x < width && y >= 0 && y < height) pixels[y * width + x] = Math.max(pixels[y * width + x]!, series[rows[index]!]!);
    }
  }
  return pixels;
}

// With too many strokes for a frame, only the ones that others hide are missing, and nothing has the color of a neighbor.
{
  const [flights, positions] = [2500, 200];
  const total = flights * positions;
  const [x, lat, alt, series] = [new Float64Array(total), new Float64Array(total), new Float64Array(total), new Uint16Array(total)];
  const airports = Array.from({ length: 40 }, () => ({ x: random() * 300 - 150, y: random() * 100 - 40 }));
  for (let flight = 0; flight < flights; flight += 1) {
    const [from, to] = [airports[Math.floor(random() * 40)]!, airports[Math.floor(random() ** 3 * 40)]!];
    const bend = (random() - 0.5) * 20;
    for (let position = 0; position < positions; position += 1) {
      const row = flight * positions + position;
      const share = position / (positions - 1);
      x[row] = from.x + (to.x - from.x) * share;
      lat[row] = from.y + (to.y - from.y) * share + Math.sin(share * Math.PI) * bend;
      alt[row] = Math.sin(share * Math.PI) * 11_000;
      series[row] = flight;
    }
  }
  const data: MapColumns = { ids: [], series, x, y: { alt, lat } };
  const views: readonly (readonly [string, MapCameraState, boolean])[] = [
    ['flat', { viewport: { center: { x: 0, y: 10 }, zoom: 3 } }, false],
    ['high', { viewport: { center: { x: 0, y: 10 }, pitch: 40, zoom: 3 } }, true],
    ['horizon', { viewport: { bearing: 30, center: { x: 0, y: 10 }, pitch: 80, zoom: 3 } }, false],
    ['globe', { projection: 'globe', viewport: { center: { x: 0, y: 10 }, zoom: 3 } }, false],
  ];
  for (const [name, camera, isHigh] of views) {
    const scenes = [0, 1].map(() => {
      const scene = new MapScene({
        columns: data, spec: resolveMapSpec({ layers: [{ ...(isHigh && { altitudeKey: 'alt' }), type: 'line', yKey: 'lat' }] }),
      }, camera);
      scene.resize(700, 500, 1);
      return scene;
    }) as [MapScene, MapScene];
    // One has room for some strokes, and the other one for all.
    scenes.forEach((scene, index) => {
      const getPathView = Reflect.get(scene, 'getPathView') as (...parameters: unknown[]) => PathView;
      Reflect.set(scene, 'getPathView', (...parameters: unknown[]) => ({
        ...getPathView.apply(scene, parameters), ...(index === 0 ? { maxPoints: 200_000 } : { detail: null, maxPoints: 1e8 }),
      }));
      Reflect.set(scene, 'getStrokeRoom', () => ({ front: 200_000, most: 1e8 }));
    });
    const [culled, all] = scenes.map((scene) => {
      scene.finishOrders();
      return scene.getFrame(false).parts[0] as MapStrokePart;
    }) as [MapStrokePart, MapStrokePart];
    assert.ok(all.count > 300_000 && culled.count < 300_000, `${name}: ${culled.count} of ${all.count} points`);
    const [left, right] = [paint(scenes[0], culled, series), paint(scenes[1], all, series)];
    let [bare, covered, empty, wrong] = [0, 0, 0, 0];
    for (let pixel = 0; pixel < right.length; pixel += 1) {
      if (right[pixel]! < 0) continue;
      covered += 1;
      wrong += Number(left[pixel] !== right[pixel]);
      if (left[pixel]! >= 0) continue;
      empty += 1;
      bare += Number([-701, -700, -699, -1, 1, 699, 700, 701].every((step) => (left[pixel + step] ?? -1) < 0));
    }
    // A stroke that only touches the corner of a pixel hides others there, so that the pixel next to it has the color.
    assert.ok(bare < covered * 1e-4, `${name}: ${bare} pixels without a color next to them`);
    assert.ok(covered > 100_000 && empty < covered * 0.04 && wrong < covered * 0.06, `${name}: ${empty} empty and ${wrong} wrong of ${covered} pixels`);
  }
}

// A lasso finds every row whose point or whose way to the next one touches it, and hidden rows by their point.
for (const track of tracks) for (const activeMask of [undefined, mask]) {
  const data: MapColumns = { ...track.columns, activeMask };
  const scene = new MapScene(
    { columns: data, spec: resolveMapSpec({ layers: [{ type: 'line', yKey: 'lat' }] }) }, { viewport: { center: { x: 10, y: 48 }, zoom: 6 } },
  );
  scene.resize(800, 600, 1);
  const points = Array.from({ length: 90 }, (_, index) => {
    const [angle, radius] = [index / 45 * Math.PI, 150 + 40 * Math.sin(index / 45 * Math.PI * 5)];
    return { x: 400 + Math.cos(angle) * radius, y: 300 + Math.sin(angle) * radius };
  });
  const selected = selectMapRows(scene, data, { kind: 'screen', points });
  const ways = findWays(track, activeMask);
  const { camera } = scene;
  const { positions } = scene.getLayers()[0]!.order;
  const project = (row: number) => {
    camera.project(positions.x[row]!, positions.y[row]!);
    return { x: camera.x, y: camera.y };
  };
  const crosses = (from: { x: number; y: number }, to: { x: number; y: number }): boolean => points.some((corner, index) => {
    const next = points[(index + 1) % points.length]!;
    const side = (a: typeof from, b: typeof from, c: typeof from) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
    return side(corner, next, from) !== side(corner, next, to) && side(from, to, corner) !== side(from, to, next);
  });
  const found = new Set(rowMaskToIndices(selected));
  let count = 0;
  for (let row = 0; row < rowCount; row += 1) {
    if (Number.isNaN(data.y.lat![row]!)) {
      assert.ok(!found.has(row));
      continue;
    }
    const from = project(row);
    const next = ways.get(row) ?? -1;
    const isExpected = isPointInPolygon(from, points) || (next >= 0 && (isPointInPolygon(project(next), points) || crosses(from, project(next))));
    count += Number(isExpected);
    if (isExpected !== found.has(row)) {
      // Rounding decides about marks right on the outline.
      const nearest = Math.min(...points.map((corner, index) => {
        const end = points[(index + 1) % points.length]!;
        const share = Math.min(1, Math.max(0, ((from.x - corner.x) * (end.x - corner.x) + (from.y - corner.y) * (end.y - corner.y)) /
          ((end.x - corner.x) ** 2 + (end.y - corner.y) ** 2)));
        return Math.hypot(corner.x + (end.x - corner.x) * share - from.x, corner.y + (end.y - corner.y) * share - from.y);
      }));
      assert.ok(nearest < 1e-4, `row ${row} is ${nearest} pixels away from the outline`);
    }
  }
  assert.ok(count > 10_000, `${count} rows`);
}

// A gesture never waits for the strokes of its view. A little work in every frame finds the same ones as a view at rest.
{
  const { table } = tracks[0]!;
  const { x, y } = table.places;
  const [originX, originY] = [x[1000]!, y[1000]!];
  const area = { maxX: 3e8, maxY: 3e8, minX: -3e8, minY: -3e8 };
  const view: PathView = {
    area, camera: Object.assign(new MapCamera({ viewport: { center: { x: 10, y: 48 }, zoom: 6 } }, 800, 600), { originX, originY }), copies: [0],
    detail: null, forms: null, isOnScreen: false, isPreview: true, layers: 4, maxPoints: 20_000, pixelRatio: 1, shift: 0, visible: area,
  };
  const now = performance.now.bind(performance);
  let time = 0;
  // Every look at the clock takes long, so that a frame has time for one step.
  Object.defineProperty(performance, 'now', { configurable: true, value: () => (time += 3), writable: true });
  const moving = new PathLevels(table, undefined, false);
  let chosen = moving.choose(view);
  assert.ok(!chosen.isReady && chosen.level.count > 0);
  let frames = 1;
  for (; !chosen.isReady && frames < 1000; frames += 1) chosen = moving.choose({ ...view, visible: { ...area, maxX: 3e8 - frames } });
  assert.ok(chosen.isReady && frames > 5, `${frames} frames`);
  const resting = new PathLevels(table, undefined, false);
  while (!resting.choose({ ...view, isPreview: false }).isReady) resting.finish();
  const { level } = resting.choose({ ...view, isPreview: false });
  Object.defineProperty(performance, 'now', { configurable: true, value: now, writable: true });
  assert.ok(level.cover !== null && level.count > 1000, `${level.count}`);
  assert.deepEqual([chosen.level.rows, chosen.level.x, chosen.level.y, chosen.level.cover!.ranks], [level.rows, level.x, level.y, level.cover.ranks]);
}

// When strokes do not hide each other and have no room, a view only keeps a sample. It still reads all of them when it needs them.
for (const track of tracks) for (const shown of [undefined, mask]) {
  const { series, table } = track;
  const { x, y } = table.places;
  const path = new PathLevels(table, shown, false);
  const [originX, originY] = [x[1000]!, y[1000]!];
  const camera = Object.assign(new MapCamera({ viewport: { center: { x: 10, y: 48 }, zoom: 6 } }, 800, 600), { originX, originY });
  const createArea = (size: number) => ({ maxX: size, maxY: size, minX: -size, minY: -size });
  const isWay = (level: PathLevel, index: number) => level.rows[index]! >= STROKE_START || (index + 1 < level.count && level.rows[index + 1]! < STROKE_START);
  const getWays = (levels: Iterable<PathLevel>) => [...levels].flatMap((level) => readWays(level).filter((_, index) => isWay(level, index)));
  const createForms = (opacity: number, isSeeThrough: (row: number) => boolean) => ({
    key: {}, opacity, read: (rows: Uint32Array, out: Uint8Array) => { rows.forEach((row, index) => { out[index] = isSeeThrough(row) ? SEE_THROUGH : 0; }); }, scale: 1,
  });
  const truth = findWays(track, shown);
  const ends = new Set(truth.values());
  const placeOf = new Uint32Array(rowCount);
  for (let place = 0; place < rowCount; place += 1) placeOf[table.getRow(place)] = place;
  for (const [size, shift] of [[3e8, 0], [3e8, 16], [3e7, 0]] as const) {
    const area = createArea(size);
    const view: PathView = {
      area, camera, copies: [0], detail: null, forms: createForms(2, () => true), isOnScreen: false, isPreview: false, layers: 4,
      maxPoints: 20_000, pixelRatio: 1, shift, visible: area,
    };
    const cull = (own: PathView, maxRows?: number, source: PathLevel | null = null) => new CullJob(path, own, source, maxRows).finish();
    const kept = cull(view);
    const ways = new Map(getWays([kept]));
    assert.ok(kept.readAll === undefined && ways.size > 5000, `${ways.size} ways`);
    for (const source of [null, path.get(shift)]) {
      const level = cull(view, 1000, source);
      const all = getWays(level.readAll!(view));
      const found = new Map(all);
      assert.equal(found.size, all.length, 'every way is there once');
      // Some of the others are just outside.
      assert.ok(found.size < ways.size * 1.5, `${found.size} instead of ${ways.size} ways`);
      const isInside = (row: number) => Math.abs((x[placeOf[row]!]! - originX) | 0) <= size && Math.abs(y[placeOf[row]!]! - originY) <= size;
      const missing = [...ways].filter(([row, next]) => found.get(row) !== next && (isInside(row) || (next >= 0 && isInside(next))));
      assert.equal(missing.length, 0, `ways that are missing with a shift of ${shift}`);
      // Where a path leaves the view and comes back, no way connects both places.
      const isTrue = ([row, next]: readonly [number, number]) => next < 0 ? !isInside(row) || (truth.get(row) === -1 && !ends.has(row)) : truth.get(row) === next;
      if (shift === 0) assert.equal(all.filter((way) => !isTrue(way)).length, 0, 'ways that do not exist');
      const sample = getWays([level]);
      // Right above the limit, it has every second one.
      assert.ok(sample.length > Math.min(ways.size, 150_000) * 0.45 && level.count <= 300_000, `${sample.length} of ${ways.size} ways`);
      assert.ok(sample.every(([row, next]) => found.get(row) === next));
    }
    // Some hide others, but too few of them.
    const some = cull({ ...view, forms: createForms(1, (row) => series[row]! % 2 === 0) }, 1000);
    assert.equal(getWays(some.readAll!(view)).length, getWays(cull(view, 1000).readAll!(view)).length);
    assert.equal(cull({ ...view, forms: null }, 1000).readAll, undefined);
  }

  // The image has the same strokes, and the pointer finds the same rows.
  const data: MapColumns = { ...track.columns, activeMask: shown };
  const scenes = [undefined, 1000].map((maxRows) => {
    const scene = new MapScene(
      { columns: data, spec: resolveMapSpec({ layers: [{ dash: 'dashed', type: 'line', yKey: 'lat' }] }) }, { viewport: { center: { x: 10, y: 48 }, zoom: 8 } },
    );
    scene.resize(800, 600, 1);
    Reflect.set(scene, 'getStrokeRoom', () => ({ front: 1000, most: 1000 }));
    const own = scene.getLayers()[0]!.path!.parts[0]!;
    own.table.finish();
    let level: PathLevel | undefined;
    Reflect.set(own, 'find', (view: PathView) => ({ isReady: true, level: level ??= new CullJob(own, view, null, maxRows).finish(), view }));
    return scene;
  });
  const [left, right] = scenes.map((scene) => {
    const strokes = new Set<string>();
    const [part] = scene.getFrame(false).parts as readonly MapStrokePart[];
    for (const { count, points: { data: words } } of part!.all!(() => 5000)) {
      for (let at = 0; at + 6 < count * 6; at += 6) if ((words[at + 3]! & 0x1fff) !== 0) strokes.add(`${words.slice(at, at + 5).join(' ')} ${words.slice(at + 6, at + 8).join(' ')}`);
    }
    return strokes;
  }) as [Set<string>, Set<string>];
  assert.ok(left.size > 10_000 && right.size < left.size * 1.5, `${right.size} instead of ${left.size} strokes`);
  assert.equal([...left].filter((stroke) => !right.has(stroke)).length, 0);
  let hits = 0;
  // Few of the rows are in view.
  for (let round = 0; round < 1000 && hits < 30; round += 1) {
    const row = Math.floor(random() * rowCount);
    const place = scenes[0]!.camera.projectPosition({ x: data.x[row]!, y: data.y.lat![row]! });
    if (!(place.x > 0 && place.x < 800 && place.y > 0 && place.y < 600)) continue;
    const at = { source: 'pointer', x: place.x + random() * 20 - 10, y: place.y + random() * 20 - 10 } as const;
    const [first, second] = scenes.map((scene) => lookupMapRow(scene, data, at)?.sourcePointIndex);
    assert.equal(second, first);
    hits += Number(first !== undefined);
  }
  assert.ok(hits > 10, `${hits} hits`);
}

// A filter can hide whole pieces of a long path, also the first ones.
for (const [first, end] of [[0, 20_000], [0, 2500], [2500, 5000], [2048, 2049], [6000, 20_000], [19_990, 20_000]] as const) for (const pathLengths of [[20_000], [5000, 9000, 6000]]) {
  const count = 20_000;
  const series = Uint16Array.from(pathLengths.flatMap((length, path) => Array.from({ length }, () => path)));
  const [x, lat] = [0, 1].map(() => Float64Array.from({ length: count }, (_, row) => 10 + random() * 0.002 + row / count));
  const table = new PathTable({ altitude: undefined, points: new PointOrder(null, { x: x!, y: lat! }), series, seriesCount: pathLengths.length });
  table.finish();
  const shown = Uint32Array.from({ length: Math.ceil(count / 32) }, (_, word) => Array.from({ length: 32 }, (_, bit) => word * 32 + bit)
    .reduce((bits, row) => bits | (Number(row >= first && row < end) << (row & 31)), 0));
  const area = { maxX: 3e8, maxY: 3e8, minX: -3e8, minY: -3e8 };
  const { x: placesX, y: placesY } = table.places;
  const view: PathView = {
    area, camera: Object.assign(new MapCamera({ viewport: { center: { x: 10.5, y: 10.5 }, zoom: 12 } }, 800, 600), { originX: placesX[10_000]!, originY: placesY[10_000]! }),
    copies: [0], detail: null, forms: null, isOnScreen: false, isPreview: false, layers: 100, maxPoints: 20_000, pixelRatio: 1, shift: 0, visible: area,
  };
  const getRows = (level: PathLevel) => new Set(readWays(level).map(([row]) => row));
  const kept = getRows(new CullJob(new PathLevels(table, shown, false), view, null).finish());
  const all = getRows(new CullJob(new PathLevels(table, undefined, false), view, null).finish());
  // The paths do not cross each other here, so that a filter only takes away its own rows.
  for (const row of all) if (row > first && row < end - 1) assert.ok(kept.has(row), `row ${row} of ${first} to ${end} in paths of ${pathLengths}`);
  assert.ok([...kept].every((row) => row >= first && row < end) && kept.size > 0);
}
