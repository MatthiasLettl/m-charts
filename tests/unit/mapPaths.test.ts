import assert from 'node:assert/strict';

import { rowMaskToIndices } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { IS_START, openPathBlock, STROKE_START } from '../../packages/m-charts/src/m-map/core/pathBlock.ts';
import { PathLevels, type PathLevel, type PathView } from '../../packages/m-charts/src/m-map/core/pathLevels.ts';
import { PathTable } from '../../packages/m-charts/src/m-map/core/pathTable.ts';
import { PointOrder } from '../../packages/m-charts/src/m-map/core/pointOrder.ts';
import { MapScene } from '../../packages/m-charts/src/m-map/core/scene.ts';
import { selectMapRows } from '../../packages/m-charts/src/m-map/core/selection.ts';
import { resolveMapSpec } from '../../packages/m-charts/src/m-map/core/spec.ts';
import type { MapColumns } from '../../packages/m-charts/src/m-map/core/types.ts';
import { isPointInPolygon } from '../../packages/m-charts/src/xy-plot/core/selection.ts';

let state = 11;
const random = () => (state = (state * 1_103_515_245 + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;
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
  const view: PathView = { area, isPreview: false, maxPoints: 1_000_000, originX, originY, shift: 0 };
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

// Without squares that leave out rows, a view shows some of the ways.
{
  const count = 5_000_000;
  const [x, y] = [new Uint32Array(count), new Uint32Array(count)];
  for (let row = 0; row < count; row += 1) [x[row], y[row]] = [random() * 2 ** 32, random() * 2 ** 32];
  const table = new PathTable({ altitude: undefined, points: new PointOrder({ count, valid: null, x, y }), series: undefined, seriesCount: 1 });
  const path = new PathLevels(table, undefined, false);
  const view: PathView = { area: null, isPreview: false, maxPoints: 1_000_000, originX: 0, originY: 0, shift: 20 };
  assert.ok(!path.choose(view).isReady);
  while (!path.advance());
  const { isReady, level } = path.choose(view);
  assert.ok(isReady && level.count > 3_000_000 && level.count < 4_000_000, `${level.count} rows`);
  const starts = readWays(level).filter(([, next]) => next >= 0);
  assert.ok(starts.length > 1_500_000 && starts.every(([row, next]) => next === row + 1));
  const { level: part } = path.choose({ ...view, area: { maxX: 2 ** 28, maxY: 2 ** 28, minX: 0, minY: 0 } });
  assert.ok(part.count > 300_000 && part.count < 4_000_000, `${part.count} rows`);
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
