import assert from 'node:assert/strict';

import type { MapCameraState } from '../../packages/m-charts/src/m-map/core/camera.ts';
import { cullPoints, type PointView } from '../../packages/m-charts/src/m-map/core/pointCulling.ts';
import { createPointView } from '../../packages/m-charts/src/m-map/core/pointImages.ts';
import { MapScene, type MapFrame, type MapPointPart } from '../../packages/m-charts/src/m-map/core/scene.ts';
import type { PointPairs, ShownPoints } from '../../packages/m-charts/src/m-map/core/shownPoints.ts';
import { resolveMapSpec } from '../../packages/m-charts/src/m-map/core/spec.ts';
import type { MapColumns, MapPlotSpec } from '../../packages/m-charts/src/m-map/core/types.ts';

let state = 5;
/** Without the gaps that simpler generators leave between pairs of numbers. */
function random(): number {
  let value = state = (state + 0x6d2b_79f5) | 0;
  value = Math.imul(value ^ value >>> 15, value | 1);
  value ^= value + Math.imul(value ^ value >>> 7, value | 61);
  return ((value ^ value >>> 14) >>> 0) / 2 ** 32;
}

/** From the back to the front, like the views. */
function readFromBack({ count, writeFromBack }: PointPairs): Uint32Array {
  const out = new Uint32Array(count * 2);
  writeFromBack(0, count, out);
  return out;
}

function cull(views: readonly PointView[], hasKernels = true): readonly (ShownPoints | null)[] {
  const work = cullPoints(views, Infinity, hasKernels);
  const { done, value } = work.next();
  assert.ok(done);
  return value;
}

const count = 140_000;
const create = (value: () => number) => Float32Array.from({ length: count }, value);
const places = { x: create(() => (random() + random() - 1) * 11), y: { lat: create(() => (random() + random() - 1) * 7) } };
const colors = Uint32Array.from({ length: count }, () => (Math.floor(random() * 0x1_00_00_00) * 256 + (random() < 0.5 ? 255 : Math.floor(random() * 256))) >>> 0);
const styled = {
  color: colors, colorFormat: 'rgba32', opacity: create(random), rotation: create(() => random() * 7), shape: Uint8Array.from({ length: count }, () => Math.floor(random() * 5)),
  size: create(() => 0.2 + random() * 6),
} as const;
const [width, height] = [260, 170];

/** Distance from the edge of a shape with the size 1, like in the shaders. */
function getDistance(shape: number, x: number, y: number): number {
  const side = Math.abs(x);
  if (shape === 1) return Math.max(side, Math.abs(y)) - 1;
  if (shape === 2) return Math.max(-1 - y, (side * 2 + y - 1) / 2.236);
  if (shape === 3) return Math.min(Math.hypot(x, y - 0.22) - 0.62, Math.max(-1 - y, y + 0.18, (side - (y + 1) * 0.39) / 1.073));
  if (shape === 4) return Math.min(Math.max(-1 - y, y - 0.2, side - 0.28), Math.max(-y, (side - (1 - y) * 0.82) / 1.293));
  return Math.hypot(x, y) - 1;
}

/** Draws marks from the front to the back, as one image with premultiplied colors. */
class Painter {
  readonly image = new Float64Array(width * height * 4);
  private readonly clip = new Float64Array(4);

  constructor(private readonly frame: MapFrame, private readonly part: MapPointPart) {}

  add(x: number, y: number, color: number, style: number): void {
    const { clip, frame: { camera, pixelRatio, sizeScale }, image, part: { copy, haloColor, haloPx, opacity } } = this;
    camera.toClip(((x - camera.originX) | 0) + copy * 2 ** 32, y - camera.originY, 0, clip);
    if (clip[2]! < camera.near) return;
    const radius = Math.max((style & 4095) / 16 * sizeScale * pixelRatio, 1) + haloPx * pixelRatio;
    const shape = style >>> 12 & 7;
    const angle = (style >>> 16) / 65_536 * 2 * Math.PI;
    const [upX, upY] = [-Math.sin(angle), Math.cos(angle)];
    const raise = shape === 3 ? radius - haloPx * pixelRatio : 0;
    const centerX = (clip[0]! / clip[2]! * 0.5 + 0.5) * width + upX * raise;
    const centerY = (clip[1]! / clip[2]! * 0.5 + 0.5) * height + upY * raise;
    const size = (radius + 1) * 1.5;
    const channels = haloColor ?? [0, 8, 16, 24].map((shift) => (color >>> shift & 255) / 255);
    for (let line = Math.max(0, Math.floor(centerY - size)); line < Math.min(height, centerY + size); line += 1) {
      for (let column = Math.max(0, Math.floor(centerX - size)); column < Math.min(width, centerX + size); column += 1) {
        const [dx, dy] = [(column + 0.5 - centerX) / radius, (line + 0.5 - centerY) / radius];
        const alpha = channels[3]! * opacity * Math.min(1, Math.max(0, 0.5 - getDistance(shape, dx * upY - dy * upX, dx * upX + dy * upY) * radius));
        if (alpha === 0) continue;
        const at = (line * width + column) * 4;
        const left = 1 - image[at + 3]!;
        for (let channel = 0; channel < 3; channel += 1) image[at + channel]! += left * alpha * channels[channel]!;
        image[at + 3]! += left * alpha;
      }
    }
  }
}

function check(
  name: string, layer: Partial<MapPlotSpec['layers'][number]>, columns: Partial<MapColumns>, camera: MapCameraState,
  { change = (part) => part, mostShown, opacityScale = 1, pixelRatio = 1 }: {
    readonly change?: (part: MapPointPart) => MapPointPart; readonly mostShown: number; readonly opacityScale?: number; readonly pixelRatio?: number;
  },
): void {
  const scene = new MapScene({
    columns: { ids: [], ...places, ...columns }, opacityScale, spec: resolveMapSpec({ layers: [{ id: 'a', type: 'point', yKey: 'lat', ...layer } as MapPlotSpec['layers'][number]] }),
  }, camera);
  scene.resize(width / pixelRatio, height / pixelRatio, pixelRatio);
  scene.finishOrders();
  const frame = scene.getFrame(false);
  assert.ok(frame.parts.length > 0, name);
  for (const drawn of frame.parts as readonly MapPointPart[]) {
    const part = change({ ...drawn, runs: drawn.allRuns ?? drawn.runs });
    const view = createPointView(frame, part)!;
    const [shown, plain] = [true, false].map((hasKernels) => cull([view], hasKernels)[0]);
    assert.equal(plain!.count, shown!.count, name);
    const [foundPlaces, foundLooks] = [readFromBack(shown!.places), readFromBack(shown!.looks)];
    assert.deepEqual([readFromBack(plain!.places), readFromBack(plain!.looks)], [foundPlaces, foundLooks], name);

    const [all, found] = [new Painter(frame, part), new Painter(frame, part)];
    let total = 0;
    for (let run = part.runs.length - 2; run >= 0; run -= 2) {
      const [start, size] = [part.runs[run]!, part.runs[run + 1]!];
      const [words, looks] = [new Uint32Array(size * 2), new Uint32Array(size * 2)];
      part.positions.write(start, size, words);
      if ('data' in part.looks) for (let index = 0; index < size; index += 1) looks.set(part.looks.data, index * 2);
      else for (let from = 0; from < size; from += 65_536) part.looks.write(start + from, Math.min(65_536, size - from), looks.subarray(from * 2));
      for (let index = size - 1; index >= 0; index -= 1) {
        if (part.flags !== null && (part.flags.readBlock((start + index) >>> 6)[(start + index) >>> 5 & 1]! >>> (start + index & 31) & 1) === 0) continue;
        all.add(words[index * 2]!, words[index * 2 + 1]!, looks[index * 2]!, looks[index * 2 + 1]!);
        total += 1;
      }
    }
    for (let at = foundPlaces.length - 2; at >= 0; at -= 2) found.add(foundPlaces[at]!, foundPlaces[at + 1]!, foundLooks[at]!, foundLooks[at + 1]!);
    // Less than half a step of a color.
    const most = all.image.reduce((max, value, index) => Math.max(max, Math.abs(value - found.image[index]!)), 0);
    assert.ok(most <= 0.5 / 255, `${name}: ${most * 255}`);
    assert.ok(shown!.count > 0 && shown!.count < total * mostShown, `${name}: ${shown!.count} of ${total}`);
  }
}

const camera = { viewport: { center: { x: 0, y: 0 }, zoom: 3 } };
check('circles', {}, {}, camera, { mostShown: 0.05 });
check('transparent squares', { opacity: 0.4, shape: 'square', size: 3 }, {}, camera, { mostShown: 0.35 });
check('triangles', { shape: 'triangle', size: 5 }, {}, camera, { mostShown: 0.2 });
check('arrows', { shape: 'arrow', size: 6 }, {}, camera, { mostShown: 0.35 });
check('own styles', {}, styled, camera, { mostShown: 0.4 });
check('own styles on a dense screen', {}, styled, camera, { mostShown: 0.25, opacityScale: 0.8, pixelRatio: 2 });
check('own styles from the side', {}, styled, { viewport: { ...camera.viewport, bearing: 35, pitch: 60 } }, { mostShown: 0.3 });
check('outlines', {}, styled, camera, { change: (part) => ({ ...part, haloColor: [1, 0.5, 0, 0.7], haloPx: 2 }), mostShown: 0.15 });
const activeMask = Uint32Array.from({ length: Math.ceil(count / 32) }, () => Math.floor(random() * 2 ** 32));
check('a filter', {}, { ...styled, activeMask }, camera, { mostShown: 0.65 });
check('two copies of the world', {}, { ...styled, x: places.x.map((x) => (x < 0 ? x + 180 : x - 180)) }, { viewport: { center: { x: 180, y: 0 }, zoom: 3 } }, { mostShown: 0.4 });

// Large marks are too few to hide each other, and pins cover nothing around their position.
{
  const scene = new MapScene({ columns: { ids: [], ...places }, spec: resolveMapSpec({ layers: [{ id: 'a', size: 200, type: 'point', yKey: 'lat' }] }) }, camera);
  scene.resize(width, height, 1);
  scene.finishOrders();
  const frame = scene.getFrame(false);
  assert.deepEqual(cull([createPointView(frame, frame.parts[0] as MapPointPart)!]), [null]);
}

// Without an order the columns tell which rows show. The longitudes go around the world three times.
{
  const total = 2_300_000;
  const x = new Float32Array(total);
  const lat = new Float64Array(total);
  for (let row = 0; row < total; row += 1) {
    const cluster = row & 7;
    const spread = row % 1000 === 0 ? 40 : 3;
    x[row] = (cluster - 3) * 150 + (random() + random() - 1) * spread * 3;
    lat[row] = row % 5000 === 0 ? (random() < 0.5 ? 90 : -90) : row % 4999 === 0 ? Number.NaN : Math.sin(cluster) * 60 + (random() + random() - 1) * spread;
  }
  const activeMask = Uint32Array.from({ length: Math.ceil(total / 32) }, () => Math.floor(random() * 2 ** 32));
  const checkTable = (name: string, camera: MapCameraState, columns: Partial<MapColumns> = {}, opacity = 0.8): void => {
    const scene = new MapScene({
      columns: { ids: [], x, y: { lat }, ...columns }, spec: resolveMapSpec({ layers: [{ id: 'a', opacity, size: 2, type: 'point', yKey: 'lat' }] }),
    }, camera);
    scene.resize(width, height, 1);
    const frame = scene.getFrame(false);
    const parts = (frame.parts as readonly MapPointPart[]).map((part) => ({ ...part, runs: part.allRuns! }));
    const views = parts.map((part) => createPointView(frame, part));
    const all = new Painter(frame, parts[0]!);
    const { x: placesX, y: placesY } = scene.getLayers()[0]!.order.positions;
    const look = (parts[0]!.looks as { readonly data: Uint32Array }).data;
    for (const { copy } of parts) {
      const painter = Object.assign(new Painter(frame, { ...parts[0]!, copy }), { image: all.image });
      for (let row = 0; row < total; row += 1) {
        if (columns.activeMask !== undefined && (columns.activeMask[row >>> 5]! >>> (row & 31) & 1) === 0) continue;
        if (Math.abs(lat[row]!) <= 90) painter.add(placesX[row]!, placesY[row]!, look[0]!, look[1]!);
      }
    }
    for (const hasKernels of [true, false]) {
      const shown = cull(views, hasKernels);
      const found = new Float64Array(width * height * 4);
      shown.forEach((points, index) => {
        assert.ok(points !== null && points.count < 60_000, `${name}: ${points?.count}`);
        const painter = Object.assign(new Painter(frame, parts[index]!), { image: found });
        const [places, looks] = [readFromBack(points.places), readFromBack(points.looks)];
        for (let at = places.length - 2; at >= 0; at -= 2) painter.add(places[at]!, places[at + 1]!, looks[at]!, looks[at + 1]!);
      });
      const most = all.image.reduce((max, value, index) => Math.max(max, Math.abs(value - found[index]!)), 0);
      assert.ok(most <= 0.5 / 255, `${name}: ${most * 255}`);
    }
  };
  checkTable('a table on the world', { viewport: { center: { x: 170, y: 10 }, zoom: 0.2 } });
  checkTable('a table from the side', { viewport: { bearing: 35, center: { x: 0, y: 5 }, pitch: 60, zoom: 2 } }, { activeMask });
  checkTable('a cluster of a table', { viewport: { bearing: 80, center: { x: 150, y: 50 }, zoom: 5 } }, {}, 0.3);
}
