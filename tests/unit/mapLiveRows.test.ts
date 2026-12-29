import assert from 'node:assert/strict';

import { createRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import type { MapCameraState } from '../../packages/m-charts/src/m-map/core/camera.ts';
import { MapScene, type MapStrokePart } from '../../packages/m-charts/src/m-map/core/scene.ts';
import { selectMapRows, selectMapRowsAsync } from '../../packages/m-charts/src/m-map/core/selection.ts';
import { resolveMapSpec } from '../../packages/m-charts/src/m-map/core/spec.ts';
import type { MapColumns, MapLayerSpec } from '../../packages/m-charts/src/m-map/core/types.ts';
import { markAppended } from '../../packages/m-charts/src/plot-engine/core/appendedRows.ts';

const ROWS = 300_000;
const TRACKS = 60;
const STROKE_WORDS = 6;

let state = 101;
const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;

// Tracks that begin one after the other, with a gap here and there.
const source = {
  altitude: new Float32Array(ROWS), angle: new Float32Array(ROWS), color: new Uint32Array(ROWS), lat: new Float32Array(ROWS),
  mask: createRowMask([], ROWS), series: new Uint16Array(ROWS), x: new Float32Array(ROWS),
};
{
  const places = Array.from({ length: TRACKS }, () => ({ x: 8 + random() * 4, y: 46 + random() * 4 }));
  for (let row = 0; row < ROWS; row += 1) {
    const track = Math.floor(random() * Math.min(TRACKS, 3 + row / 3000));
    const place = places[track]!;
    source.series[row] = track;
    source.x[row] = place.x += (random() - 0.5) * 0.01;
    place.y += (random() - 0.5) * 0.01;
    source.lat[row] = random() < 0.002 ? Number.NaN : place.y;
    source.altitude[row] = random() * 1000;
    source.angle[row] = random() * 360;
    source.color[row] = (random() * 0xff_ffff) << 8 | 255;
    if (track % 3 !== 0) source.mask[row >>> 5]! |= 1 << (row & 31);
  }
}

interface Case {
  readonly camera?: MapCameraState;
  readonly hasColors?: boolean;
  readonly hasFilter?: boolean;
  readonly hasSeries?: boolean;
  readonly layer: MapLayerSpec;
  readonly selectedRows?: readonly number[];
  readonly start?: number;
}

const near: MapCameraState = { viewport: { center: { x: 10, y: 48 }, zoom: 7 } };
const close: MapCameraState = { viewport: { center: { x: 10, y: 48 }, zoom: 11 } };
const globe: MapCameraState = { projection: 'globe', viewport: { center: { x: 10, y: 48 }, zoom: 3 } };
const track = { type: 'line', yKey: 'lat' } as const;
const cases: Record<string, Case> = {
  'colors by row': { hasColors: true, layer: track },
  'directions with selected rows': {
    hasSeries: false, layer: { angleKey: 'angle', length: 400, type: 'ray', yKey: 'lat' }, selectedRows: Array.from({ length: 30_000 }, (_, index) => index * 3),
  },
  directions: { hasSeries: false, layer: { angleKey: 'angle', length: 400, type: 'ray', yKey: 'lat' } },
  'directions on a globe': { camera: globe, hasSeries: false, layer: { angleKey: 'angle', length: 90_000, type: 'ray', yKey: 'lat' } },
  'one track': { hasSeries: false, layer: { ...track, opacity: 0.4 } },
  points: { layer: { type: 'point', yKey: 'lat' }, start: 150_000 },
  tracks: { layer: track },
  'tracks from an empty map': { layer: track, start: 0 },
  'tracks next to each other': { camera: close, layer: { ...track, connectGaps: true, dash: 'dashed' } },
  'tracks of a filter': { hasFilter: true, layer: track },
  'tracks on a globe': { camera: globe, layer: track },
  'tracks over gaps': { hasFilter: true, layer: { ...track, connectGaps: true, dash: 'dotted' } },
  'tracks with a few selected rows': { layer: track, selectedRows: [5, 6, 7, 80_000, 99_999] },
  'tracks with heights': { camera: { ...near, viewport: { ...near.viewport, pitch: 50 } }, layer: { ...track, altitudeKey: 'altitude' } },
  'tracks with many selected rows': { camera: close, layer: track, selectedRows: Array.from({ length: 50_000 }, (_, index) => index * 2) },
};

let columnsBefore: MapColumns | null = null;
function getColumns(count: number, { hasColors, hasFilter, hasSeries = true }: Case): MapColumns {
  let activeMask: Uint32Array | undefined;
  if (hasFilter === true) {
    activeMask = createRowMask([], count);
    activeMask.set(source.mask.subarray(0, activeMask.length));
    if (count % 32 !== 0) activeMask[count >>> 5]! &= 2 ** (count % 32) - 1;
    if (columnsBefore?.activeMask !== undefined) markAppended(activeMask, columnsBefore.activeMask);
  }
  const cut = <T extends Float32Array | Uint16Array | Uint32Array>(values: T) => values.subarray(0, count) as T;
  return columnsBefore = {
    ...(activeMask && { activeMask }), ...(hasColors === true && { color: cut(source.color) }), ids: [], ...(hasSeries && { series: cut(source.series) }),
    x: cut(source.x), y: { altitude: cut(source.altitude), angle: cut(source.angle), lat: cut(source.lat) },
  };
}

function createScene(count: number, own: Case): MapScene {
  columnsBefore = null;
  const scene = new MapScene({ columns: getColumns(count, own), hoverSourceIndex: 4000, ...(own.selectedRows && { selectedRows: own.selectedRows }), spec: resolveMapSpec({ layers: [own.layer] }) }, own.camera ?? near);
  scene.resize(900, 600, 1);
  // How many strokes a frame has room for depends on the computer.
  Reflect.set(scene, 'getStrokeRoom', () => ({ front: 100_000, most: 250_000 }));
  return scene;
}

/** Everything that a frame draws. */
function readFrame(scene: MapScene) {
  return scene.getFrame(false).parts.map((part) => {
    assert.ok(part.kind === 'stroke' || part.kind === 'point');
    if (part.kind === 'point') return { rows: scene.getLayers()[0]!.order.order.slice(0, scene.getLayers()[0]!.order.length), runs: part.runs };
    const read = ({ count, points: { data }, weight }: MapStrokePart) => ({ count, weight, words: (data as Uint32Array).slice(0, count * STROKE_WORDS) });
    return { ...read(part), all: part.all && [...part.all(() => 50_000)].map(read) };
  });
}

/** Rows that a lasso finds, and the next row of some tracks. */
function readRows(scene: MapScene, count: number) {
  const selected = selectMapRows(scene, columnsBefore!, { points: [{ x: 200, y: 100 }, { x: 700, y: 200 }, { x: 400, y: 500 }] });
  const { order: { positions }, path } = scene.getLayers()[0]!;
  assert.equal(positions.count, count);
  const next = path === undefined ? [] : Array.from({ length: 2000 }, (_, index) => path.findNext(Math.floor(index * count / 2000)));
  return { next, selected };
}

// The time only decides about how much a step does.
const now = performance.now;
let clock = 0;
performance.now = () => clock;

for (const [name, own] of Object.entries(cases)) {
  const { start = 100_000 } = own;
  const live = createScene(start, own);
  readFrame(live);
  live.finishOrders();
  readFrame(live);
  let count = start;
  let mostParts = 0;
  for (let batch = 0; count < ROWS; batch += 1) {
    count = Math.min(ROWS, count + [700, 9000, 30_001, 50, 40_000][batch % 5]!);
    live.append(getColumns(count, own));
    readFrame(live);
    mostParts = Math.max(mostParts, live.getLayers()[0]!.strokes.size);
    // Not everything at once, so that rows arrive while others are still sorted.
    const tick = () => (clock += 0.02);
    performance.now = tick;
    live.prepareOrders(1);
    performance.now = () => clock;
    if (batch % 6 !== 3) continue;
    const fresh = createScene(count, own);
    assert.deepEqual(readRows(live, count), readRows(fresh, count), `${name}: ${count} rows`);
  }
  assert.ok(mostParts <= 6 && (mostParts > 1 || own.layer.type === 'point'), `${name}: ${mostParts} parts`);
  let steps = 0;
  for (; live.joinRows(); steps += 1) {
    assert.ok(steps < 10, name);
    while (!live.prepareOrders(1));
    readFrame(live);
  }
  live.finishOrders();
  const fresh = createScene(ROWS, own);
  fresh.finishOrders();
  const [left, right] = [readFrame(live), readFrame(fresh)];
  assert.equal(left.length, right.length, name);
  left.forEach((part, index) => {
    const other = right[index]!;
    for (const key of Object.keys(part) as (keyof typeof part)[]) assert.ok(isSame(part[key], other[key]), `${name}: ${String(key)}`);
  });
}

// A batch leaves the strokes of the rows before alone, however many there are.
for (const name of ['directions', 'tracks', 'tracks over gaps']) {
  const own = cases[name]!;
  const scene = createScene(200_000, own);
  scene.finishOrders();
  const read = () => (scene.getFrame(false).parts as readonly MapStrokePart[]).filter(({ haloColor, points }) => haloColor === null && points.length > 100);
  const [base] = read();
  const { version } = base!.points;
  for (let count = 201_000; count <= 230_000; count += 1000) {
    scene.append(getColumns(count, own));
    const [first, ...others] = read();
    assert.deepEqual([first!.points, first!.points.version, others.length], [base!.points, version, 1], name);
    assert.ok(others[0]!.count <= 2.2 * (count - 200_000), `${name}: ${others[0]!.count} points for ${count - 200_000} rows`);
  }
}

// A selection takes several frames. Meanwhile the rows of a stream find their places between the others, and an application can ask for a frame at once.
const shape = { kind: 'screen', points: [{ x: 200, y: 100 }, { x: 700, y: 200 }, { x: 400, y: 500 }] } as const;
for (const name of ['directions', 'points', 'tracks', 'tracks over gaps']) {
  const own = cases[name]!;
  for (const [joinAt, finishAt] of [[1, Infinity], [3, 3]] as const) {
    const scene = createScene(200_000, own);
    readFrame(scene);
    scene.finishOrders();
    scene.append(getColumns(280_000, own));
    let pauses = 0;
    // Every step takes longer than the selection may block the page.
    performance.now = () => (clock += 10);
    const selected = await selectMapRowsAsync(scene, columnsBefore!, shape, () => {
      pauses += 1;
      if (pauses >= joinAt) {
        scene.joinRows();
        scene.prepareOrders(0);
      }
      if (pauses === finishAt) scene.finishOrders();
      return true;
    });
    performance.now = () => clock;
    assert.ok(pauses > 9, name);
    assert.ok(isSame(selected, selectMapRows(createScene(280_000, own), columnsBefore!, shape)), `${name}: selection`);
    const parts = scene.getLayers()[0]!.path?.parts.map(({ table: { rows } }) => rows) ?? [];
    assert.ok(parts.every(({ start }, index) => start === (parts[index - 1]?.end ?? 0)), `${name}: no row is in two parts`);
  }
}

performance.now = now;

/** Without a list of all differences, which takes long for large columns. */
function isSame(left: unknown, right: unknown): boolean {
  if (ArrayBuffer.isView(left) && ArrayBuffer.isView(right)) return Buffer.compare(toBytes(left), toBytes(right)) === 0;
  if (typeof left !== 'object' || left === null || typeof right !== 'object' || right === null) return left === right;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => isSame(left[key as never], right[key as never]));
}

function toBytes({ buffer, byteLength, byteOffset }: ArrayBufferView): Uint8Array {
  return new Uint8Array(buffer, byteOffset, byteLength);
}

// The hovered row of a batch gets its way as soon as the paths have the row after it.
{
  const own: Case = { layer: { ...track, connectGaps: true } };
  const live = createScene(100_000, own);
  live.finishOrders();
  live.append(getColumns(150_000, own));
  live.update({ hoverSourceIndex: 120_000 });
  const readHover = (scene: MapScene) => scene.getHoverParts().map((part) => (part.kind === 'stroke' ? (part.points.data as Uint32Array).slice(0, part.count * STROKE_WORDS) : null));
  readHover(live);
  live.finishOrders();
  const fresh = createScene(150_000, own);
  fresh.update({ hoverSourceIndex: 120_000 });
  fresh.finishOrders();
  assert.deepEqual(readHover(live), readHover(fresh));
}
