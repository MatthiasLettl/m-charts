import assert from 'node:assert/strict';

import { countRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { PointImages, type PointImageBackend, type PointImageStep } from '../../packages/m-charts/src/m-map/core/pointImages.ts';
import { MapScene, type MapFrame, type MapImage, type MapImagePart, type MapPointPart } from '../../packages/m-charts/src/m-map/core/scene.ts';
import { resolveMapSpec } from '../../packages/m-charts/src/m-map/core/spec.ts';
import type { MapColumns, MapPlotSpec } from '../../packages/m-charts/src/m-map/core/types.ts';

let state = 3;
const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;

type Drawn = { readonly layerId: string; readonly halo: boolean; readonly from: number; readonly to: number };
interface FakeImage extends MapImage {
  isDisposed: boolean;
  /** Ranges of rows from front to back. */
  readonly drawn: readonly Drawn[];
}

/** Writes down what a GPU would draw. */
class FakeBackend implements PointImageBackend {
  images: FakeImage[] = [];
  stepRows: number[] = [];
  uploads = new Set<string>();
  delayMs = 0;
  /** Rows of every layer of the last image. */
  layerRows: number[] = [];
  private drawn: Drawn[] = [];
  private layer: Drawn[] = [];

  beginImage(): void {
    this.drawn = [];
    this.layer = [];
    this.layerRows = [];
  }

  drawImageStep(_: MapFrame, { draws, isLast, isNext, isRefreshed, rows }: PointImageStep): void {
    assert.equal(isRefreshed, this.drawn.length > 0 && !isNext, 'once for each layer with something above it');
    assert.equal(isNext, this.layer.length > 0);
    this.stepRows.push(rows);
    const own: Drawn[] = [];
    let count = 0;
    for (const { part, runs } of [...draws].reverse()) {
      for (let index = runs.length - 2; index >= 0; index -= 2) {
        const from = runs[index]!;
        const to = from + runs[index + 1]!;
        count += to - from;
        own.push({ from, halo: part.haloColor !== null, layerId: part.layerId, to });
      }
    }
    assert.equal(count, rows);
    this.layer.unshift(...own);
    if (!isLast) return;
    this.layerRows.push(this.layer.reduce((sum, { from, to }) => sum + to - from, 0));
    for (const next of this.layer) {
      const last = this.drawn.at(-1);
      // Two steps can share a run.
      if (last?.from === next.to && last.layerId === next.layerId && last.halo === next.halo) this.drawn[this.drawn.length - 1] = { ...next, to: last.to };
      else this.drawn.push(next);
    }
    this.layer = [];
  }

  endImage(): FakeImage {
    const image: FakeImage = { dispose: () => { image.isDisposed = true; }, drawn: this.drawn, isDisposed: false };
    this.images.push(image);
    return image;
  }

  releaseImageWork(): void {}

  uploadRows({ positions }: MapPointPart, part: number): void {
    this.uploads.add(`${positions.version} ${part}`);
  }

  async waitForGpu(): Promise<void> {
    await new Promise((resolve) => { setTimeout(resolve, this.delayMs); });
  }
}

const total = 3_400_000;
const places = {
  x: Float64Array.from({ length: total + 50_000 }, () => random() * 20 - 10),
  // Points with a height are all drawn.
  y: { few: new Float64Array(total + 50_000).fill(Number.NaN), ground: new Float32Array(total + 50_000), lat: Float64Array.from({ length: total + 50_000 }, () => random() * 20 - 10) },
};
places.y.few.set([1, 2, 3]);
const slice = (count: number): MapColumns => ({
  ids: [], x: places.x.subarray(0, count), y: { few: places.y.few.subarray(0, count), ground: places.y.ground.subarray(0, count), lat: places.y.lat.subarray(0, count) },
});
const createScene = (layers: MapPlotSpec['layers']) => {
  const scene = new MapScene({ columns: slice(total), spec: resolveMapSpec({ layers }) }, { viewport: { center: { x: 0, y: 0 }, zoom: 3 } });
  scene.resize(800, 600, 1);
  scene.finishOrders();
  return scene;
};
const read = ({ allRuns, haloColor, layerId, runs }: MapPointPart): Drawn[] => {
  const found: Drawn[] = [];
  for (let index = 0, all = allRuns ?? runs; index < all.length; index += 2) {
    found.unshift({ from: all[index]!, halo: haloColor !== null, layerId, to: all[index]! + all[index + 1]! });
  }
  return found;
};
const atRest = { isComplete: false, isPreview: false };
const readImage = (part: MapFrame['parts'][number] | undefined) => ((part as MapImagePart).image as FakeImage).drawn;
const start = () => {
  const backend = new FakeBackend();
  let onReady = () => {};
  const images = new PointImages(backend, () => { onReady(); });
  return { backend, images, ready: () => new Promise<void>((resolve) => { onReady = resolve; }) };
};

// An image has every row once and in the same order, however large its steps are.
{
  const scene = createScene([{ altitudeKey: 'ground', id: 'all', type: 'point', yKey: 'lat' }]);
  const frame = scene.getFrame(false);
  const [part] = frame.parts as readonly MapPointPart[];
  const expected = read(part!);
  assert.equal(expected.reduce((sum, { from, to }) => sum + to - from, 0), total);
  assert.equal(new Set(expected.map(({ from }) => from)).size, expected.length);
  assert.equal(part!.runs.at(-1)! + part!.runs.at(-2)!, expected[0]!.to);

  const { backend, images, ready } = start();
  const complete = images.apply(frame, { isComplete: true, isPreview: false });
  assert.ok(!complete.hasSamples);
  assert.deepEqual(readImage(complete.frame.parts[0]), expected);
  const { layerRows } = backend;
  // Nothing changed, so the image stays.
  assert.deepEqual(readImage(images.apply(scene.getFrame(false), atRest).frame.parts[0]), expected);
  assert.equal(backend.images.length, 1);

  // A gesture shows a sample, and a slow GPU gets smaller steps.
  assert.deepEqual(images.apply(scene.getFrame(true), { isComplete: false, isPreview: true }).hasSamples, false);
  assert.ok(backend.images[0]!.isDisposed);
  backend.delayMs = 30;
  backend.stepRows = [];
  const done = ready();
  const first = images.apply(scene.getFrame(false), atRest);
  assert.ok(first.hasSamples && first.frame.parts[0]!.kind === 'point');
  // Frames with the same view do not start again.
  assert.ok(images.apply(scene.getFrame(false), atRest).hasSamples);
  await done;
  const last = images.apply(scene.getFrame(false), atRest);
  assert.ok(!last.hasSamples && backend.images.length === 2 && Math.min(...backend.stepRows.slice(0, -1)) < 600_000, backend.stepRows.join());
  assert.deepEqual(readImage(last.frame.parts[0]), expected);
  // The layers are the same at any speed, and so is what they round and leave out.
  assert.ok(layerRows.length > 2 && backend.stepRows.length > layerRows.length);
  assert.deepEqual(backend.layerRows, layerRows);
  assert.equal(backend.uploads.size, Math.ceil(total / 131_072));

  // The next gesture stops the work.
  scene.setCamera({ viewport: { center: { x: 1, y: 0 }, zoom: 3 } });
  images.apply(scene.getFrame(false), atRest);
  assert.ok(backend.images[1]!.isDisposed);
  await new Promise((resolve) => { setTimeout(resolve, 90); });
  images.apply(scene.getFrame(true), { isComplete: false, isPreview: true });
  const { length } = backend.stepRows;
  await new Promise((resolve) => { setTimeout(resolve, 120); });
  assert.deepEqual([backend.stepRows.length, backend.images.length], [length, 2]);
  images.dispose();
}

// New rows of a stream are in front of an image until there are many of them.
{
  const scene = createScene([{ altitudeKey: 'ground', id: 'all', type: 'point', yKey: 'lat' }]);
  const { backend, images } = start();
  images.apply(scene.getFrame(false), { isComplete: true, isPreview: false });
  for (const count of [total + 7, total + 50_000]) {
    scene.append(slice(count));
    const { frame, hasSamples } = images.apply(scene.getFrame(false), atRest);
    const [image, added] = frame.parts as readonly [MapImagePart, MapPointPart];
    assert.ok(!hasSamples && frame.parts.length === 2 && backend.images.length === 1);
    const { order } = scene.getLayers()[0]!;
    assert.deepEqual(added.runs, [total, order.length - total]);
    const known = readImage(image).reduce((sum, { from, to }) => sum + to - from, 0);
    assert.equal(known + added.runs[1]!, count);
  }
  images.dispose();
}

// At rest an image follows as well when a frame of a gesture could have all rows, since a slow GPU needs long for so many.
{
  const scene = new MapScene({ columns: slice(400_000), spec: resolveMapSpec({ layers: [{ id: 'all', type: 'point', yKey: 'lat' }] }) }, { viewport: { center: { x: 0, y: 0 }, zoom: 3 } });
  scene.resize(800, 600, 1);
  scene.finishOrders();
  const { backend, images, ready } = start();
  const done = ready();
  const { frame, hasSamples } = images.apply(scene.getFrame(false), atRest);
  assert.deepEqual([hasSamples, frame.parts[0]!.kind], [false, 'point']);
  await done;
  assert.equal(images.apply(scene.getFrame(false), atRest).frame.parts[0]!.kind, 'image');
  assert.ok(Math.max(...backend.stepRows) <= 262_144, 'nobody knows yet how fast the GPU is');
  scene.reducePreview(0.2);
  assert.ok(images.apply(scene.getFrame(true), { isComplete: false, isPreview: true }).frame.parts[0]!.kind === 'point');
  assert.ok(images.apply(scene.getFrame(false), atRest).hasSamples);
  images.dispose();
}

// A frame that was too slow counts for gestures and for views at rest. Only gestures get more points again soon, since they can use images.
for (const isPreview of [true, false]) {
  const scene = new MapScene({ columns: slice(total), spec: resolveMapSpec({ layers: [{ id: 'all', type: 'point', yKey: 'lat' }] }) }, { viewport: { center: { x: 0, y: 0 }, zoom: 3 } });
  scene.resize(800, 600, 1);
  scene.finishOrders();
  const countDrawn = (own: boolean) => (scene.getFrame(own).parts as readonly MapPointPart[]).flatMap(({ runs }) => runs.filter((_, index) => index % 2 === 1)).reduce((sum, count) => sum + count, 0);
  const all = countDrawn(false);
  countDrawn(isPreview);
  scene.reducePreview(0.2);
  const reduced = countDrawn(false);
  assert.ok(reduced < all / 2 && countDrawn(true) < all / 2);
  let frames = 0;
  while (countDrawn(true) < all) assert.ok((frames += 1) < 5_000);
  assert.ok(countDrawn(false) < reduced * 2);
}

// New rows of a stream are in front of the others until they get their places. The image with them stays until one with the right order is ready.
for (const isComplete of [true, false]) {
  const scene = new MapScene({ columns: slice(400_000), spec: resolveMapSpec({ layers: [{ altitudeKey: 'ground', id: 'all', type: 'point', yKey: 'lat' }] }) }, { viewport: { center: { x: 0, y: 0 }, zoom: 3 } });
  scene.resize(800, 600, 1);
  scene.finishOrders();
  scene.append(slice(total));
  const { backend, images, ready } = start();
  const apply = (options = atRest) => images.apply(scene.getFrame(false), options);
  apply({ isComplete: true, isPreview: false });
  const { order } = scene.getLayers()[0]!;
  const { version } = order;
  scene.finishOrders();
  assert.ok(order.version > version);
  if (!isComplete) {
    const done = ready();
    const { frame, hasSamples } = apply();
    assert.deepEqual([hasSamples, frame.parts.length, backend.images.length, backend.images[0]!.isDisposed], [false, 1, 1, false]);
    await done;
  }
  const { frame, hasSamples } = apply({ isComplete, isPreview: false });
  assert.deepEqual([hasSamples, frame.parts.length, backend.images.length, backend.images[0]!.isDisposed], [false, 1, 2, true]);
  assert.deepEqual(readImage(frame.parts[0]), read(scene.getFrame(false).parts[0] as MapPointPart));
  // The image stays now, and goes as soon as there are other rows.
  assert.ok(!apply().hasSamples && !images.isWorking);
  scene.append(slice(total + 1));
  assert.ok(!apply().hasSamples && !backend.images[1]!.isDisposed);
  scene.finishOrders();
  images.dispose();
}

// Work that began with another order says nothing about the looks in the one that follows.
{
  const color = Uint32Array.from({ length: total }, (_, row) => row);
  const take = (count: number): MapColumns => ({ ...slice(count), color: color.subarray(0, count) });
  const scene = new MapScene({ columns: take(300_000), spec: resolveMapSpec({ layers: [{ id: 'all', type: 'point', yKey: 'lat' }] }) }, { viewport: { center: { x: 0, y: 0 }, zoom: 3 } });
  scene.resize(800, 600, 1);
  scene.finishOrders();
  const readPart = () => scene.getFrame(false).parts[0] as MapPointPart;
  const { source } = readPart();
  scene.append(take(320_000));
  assert.ok(scene.joinRows());
  scene.finishOrders();
  const [first, second, expected] = [new Uint32Array(4096), new Uint32Array(4096), new Uint32Array(4096)];
  source!.readLooks(Uint32Array.from({ length: 2048 }, (_, position) => position), first);
  const { looks } = readPart();
  assert.ok('write' in looks);
  looks.write(0, 2048, second);
  const state = scene.getLayers()[0]!;
  state.looks.writePoints(state.order.order.subarray(0, 2048), expected);
  assert.deepEqual(second, expected);
  assert.notDeepEqual(first, expected);
}

// A filtered table gets its image before it has an order, and keeps it afterwards.
{
  const activeMask = new Uint32Array(Math.ceil(total / 32)).fill(0x7fff_ffff);
  const scene = new MapScene(
    { columns: { ...slice(total), activeMask }, spec: resolveMapSpec({ layers: [{ id: 'all', type: 'point', yKey: 'lat' }] }) },
    { viewport: { center: { x: 0, y: 0 }, zoom: 3 } },
  );
  scene.resize(800, 600, 1);
  const { backend, images, ready } = start();
  const done = ready();
  assert.ok(images.apply(scene.getFrame(false), atRest).hasSamples);
  await done;
  assert.ok(!images.apply(scene.getFrame(false), atRest).hasSamples && !scene.areOrdersSettled());
  scene.finishOrders();
  const frame = scene.getFrame(false);
  assert.ok((frame.parts[0] as MapPointPart).flags !== null && !images.apply(frame, atRest).hasSamples);
  assert.deepEqual([backend.images.length, backend.images[0]!.isDisposed], [1, false]);
  images.dispose();
}

// Lines stay between the points of the layers around them, and a hovered row or a selection keeps the image of the layers.
{
  const layer = { altitudeKey: 'ground', type: 'point', yKey: 'lat' } as const;
  const scene = createScene([{ ...layer, id: 'a' }, { ...layer, id: 'b', size: 2 }, { id: 'line', type: 'line', yKey: 'few' }, { ...layer, id: 'c' }]);
  const { backend, images } = start();
  const apply = () => images.apply(scene.getFrame(false), { isComplete: true, isPreview: false }).frame.parts;
  const kinds = (parts: MapFrame['parts']) => parts.map(({ kind }) => kind).join(' ');
  const parts = apply();
  assert.equal(kinds(parts), 'image stroke image');
  assert.deepEqual([...new Set(readImage(parts[0]).map(({ layerId }) => layerId))], ['b', 'a']);
  scene.update({ hoverSourceIndex: 5 });
  assert.ok(kinds(apply()).startsWith('image stroke image point point'));
  assert.equal(backend.images.length, 2);
  scene.update({ hoverSourceIndex: null, selectedRows: Uint32Array.from({ length: total / 2 }, (_, index) => index * 2) });
  const selected = apply();
  assert.equal(kinds(selected), 'image stroke image image stroke stroke image');
  assert.deepEqual(readImage(selected[3]).map(({ halo, layerId }) => `${layerId} ${halo}`).filter((name, index, all) => name !== all[index - 1]), ['b false', 'b true', 'a false', 'a true']);
  assert.ok(selected[0] !== undefined && (selected[0] as MapImagePart).image === (parts[0] as MapImagePart).image);
  // Only the selected rows, whatever their number is.
  for (const part of (selected[3] as MapImagePart).parts) {
    const { flags } = part as MapPointPart;
    assert.equal(countRowMask(flags!.readRange(0, flags!.length)), total / 2);
  }
  images.dispose();
  assert.ok(backend.images.every(({ isDisposed }) => isDisposed));
}

// Nothing stays of a table that a smaller one replaces, and nothing of the last one after the end.
{
  const { images } = start();
  const hasTable = () => (Reflect.get(images, 'found') as { readonly views: readonly unknown[] }).views.length > 0;
  const apply = (scene: MapScene) => images.apply(scene.getFrame(false), { isComplete: true, isPreview: false });
  const scene = createScene([{ id: 'all', type: 'point', yKey: 'lat' }]);
  apply(scene);
  assert.ok(hasTable());
  scene.update({ columns: slice(10) });
  apply(scene);
  assert.ok(!hasTable());
  apply(createScene([{ id: 'all', type: 'point', yKey: 'lat' }]));
  images.dispose();
  assert.ok(!hasTable());
}
