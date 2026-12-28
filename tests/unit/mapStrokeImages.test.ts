import assert from 'node:assert/strict';

import type { MovingImageBackend, MovingImageStep } from '../../packages/m-charts/src/m-map/core/movingImages.ts';
import { MapScene, type MapFrame, type MapImage, type MapStrokePart } from '../../packages/m-charts/src/m-map/core/scene.ts';
import { resolveMapSpec } from '../../packages/m-charts/src/m-map/core/spec.ts';
import { NO_WAY } from '../../packages/m-charts/src/m-map/core/hiddenStrokes.ts';
import { STROKE_START } from '../../packages/m-charts/src/m-map/core/pathBlock.ts';
import { StrokeImages } from '../../packages/m-charts/src/m-map/core/strokeImages.ts';

const PATHS = 3_000;
const PATH_ROWS = 500;
const rowCount = PATHS * PATH_ROWS;
const [x, y, series] = [new Float64Array(rowCount), new Float64Array(rowCount), new Uint16Array(rowCount)];
let seed = 1;
const random = () => (seed = seed * 16_807 % 2_147_483_647) / 2_147_483_647;
for (let path = 0, row = 0; path < PATHS; path += 1) {
  let [atX, atY] = [random() * 10, 45 + random() * 5];
  for (let index = 0; index < PATH_ROWS; index += 1, row += 1) {
    [x[row], y[row], series[row]] = [atX, atY, path];
    atX = Math.min(10, Math.max(0, atX + (random() - 0.5) * 0.1));
    atY = Math.min(50, Math.max(45, atY + (random() - 0.5) * 0.06));
  }
}
const createCamera = (center: number) => ({ viewport: { center: { x: center, y: 47.5 }, zoom: 6 } });
const createScene = (isSoftware = false) => {
  const scene = new MapScene({
    columns: { ids: [], series, x, y: { lat: y } },
    spec: resolveMapSpec({
      layers: [{ connect: 'series', type: 'line', yKey: 'lat' }],
      series: Array.from({ length: PATHS }, (_, path) => ({ color: [51, 102, 255, 255], id: `${path}`, opacity: 0.2 })),
    }),
  }, createCamera(5));
  if (isSoftware) scene.useSoftware();
  scene.resize(800, 600, 1);
  scene.finishOrders();
  return scene;
};
const isStroke = (part: MapFrame['parts'][number]): part is MapStrokePart => part.kind === 'stroke';
/** Path and place of every stroke. */
const readWays = ({ count, points: { data } }: MapStrokePart): string[] => {
  const ways: string[] = [];
  for (let index = 0; index + 1 < count; index += 1) {
    const at = index * 6;
    if (data[at + 3] !== 0) ways.push(`${data[at + 3]! >>> 16} ${data.subarray(at, at + 2).join()} ${data.subarray(at + 6, at + 8).join()}`);
  }
  return ways;
};
const scene = createScene();
const frame = scene.getFrame(false);
const strokes = frame.parts.filter(isStroke);

// All parts together are every visible stroke once, from back to front.
{
  const { cover } = scene.getDrawnLevels(scene.getLayers()[0]!)[0]!;
  const own = readWays(strokes[0]!);
  const sizes: number[] = [];
  const all: string[] = [];
  // The next part uses the same memory.
  for (const part of strokes[0]!.all!(() => 50_000)) {
    sizes.push(part.count);
    for (const way of readWays(part)) all.push(way);
  }
  assert.ok(sizes.length > 20 && Math.max(...sizes) < 51_000, `${Math.max(...sizes)}`);
  assert.equal(all.length, cover!.ranks.reduce((sum, rank) => sum + (rank === NO_WAY ? 0 : 1), 0));
  assert.equal(new Set(all).size, all.length);
  assert.ok(own.length < all.length);
  const paths = all.map((way) => Number.parseInt(way, 10));
  assert.ok(paths.every((path, index) => index === 0 || path >= paths[index - 1]!));
}

// While the view moves, some of the strokes in front stand for all of them. They come from every path.
{
  const { count, cover, rows, x: placesX, y: placesY } = scene.getDrawnLevels(scene.getLayers()[0]!)[0]!;
  const { counts, ranks, sample } = cover!;
  const describe = (level: { readonly rows: Uint32Array; readonly x: Uint32Array; readonly y: Uint32Array }, at: number, isEnd: boolean) =>
    `${level.rows[at]! % STROKE_START} ${level.x[at]} ${level.y[at]} ${isEnd ? '' : 'to'}`;
  const front = new Map<number, string>();
  for (let at = 0; at + 1 < count; at += 1) {
    if (ranks[at] !== 0 || rows[at + 1]! >= STROKE_START) continue;
    front.set(rows[at]! % STROKE_START, describe({ rows, x: placesX, y: placesY }, at, false) + describe({ rows, x: placesX, y: placesY }, at + 1, true) + counts[at]);
  }
  const paths = new Set<number>();
  let ways = 0;
  for (let at = 0; at < sample!.count; at += 1) {
    if (sample!.cover!.ranks[at] !== 0) continue;
    const row = sample!.rows[at]! % STROKE_START;
    assert.equal(describe(sample!, at, false) + describe(sample!, at + 1, true) + sample!.cover!.counts[at], front.get(row));
    ways += 1;
    paths.add(series[row]!);
  }
  assert.equal(sample!.cover!.sizes[0], ways);
  assert.ok(ways > Math.min(front.size / 2, 70_000) && ways <= 150_000 && count > 300_000, `${ways} of ${front.size}`);
  assert.ok(paths.size > new Set(Array.from(front.keys(), (row) => series[row])).size * 0.9, `${paths.size} paths`);
}

// A gesture that rests gets the other strokes as well, also when it goes on with the ones of the view before.
{
  const moved = createScene();
  assert.deepEqual([moved.getFrame(false).parts.filter(isStroke)[0]!.all !== null, moved.isCoarse], [true, false]);
  moved.setCamera(createCamera(5.01));
  assert.deepEqual([moved.getFrame(true).parts.filter(isStroke)[0]!.all !== null, moved.isCoarse], [true, true]);
  moved.getFrame(false);
  assert.equal(moved.isCoarse, false);
}

// Without a GPU a frame has few strokes, also of a selection. The images have all of them.
{
  const software = createScene(true);
  software.update({ selectedRows: Uint32Array.from({ length: 200 * PATH_ROWS }, (_, row) => row) });
  software.finishOrders();
  const [layer, halo, marks, ...others] = software.getFrame(false).parts.filter(isStroke);
  assert.equal(others.length, 0);
  assert.ok(layer!.count < 20_000 && marks!.count < 20_000 && marks!.count === halo!.count, `${layer!.count} ${marks!.count}`);
  assert.ok(halo!.haloColor !== null && halo!.points === marks!.points);
  const readAll = (part: MapStrokePart): string[] => {
    const ways: string[] = [];
    // The next step uses the same memory.
    for (const step of part.all!(() => 5_000)) ways.push(...readWays(step));
    return ways;
  };
  const expected = readAll(layer!).filter((way) => Number.parseInt(way, 10) < 200);
  assert.ok(expected.length > marks!.count);
  assert.deepEqual(readAll(marks!), expected);
}

// Directions and direct routes as well, on every kind of map.
{
  const total = 60_000;
  const columns = {
    ids: [], x: x.subarray(0, total),
    y: { bearing: Float32Array.from({ length: total }, (_, row) => row * 7 % 360), endLat: y.subarray(total, 2 * total), endLng: x.subarray(total, 2 * total), lat: y.subarray(0, total) },
  };
  for (const layer of [{ angleKey: 'bearing', length: 9_000, type: 'ray', yKey: 'lat' }, { endXKey: 'endLng', endYKey: 'endLat', type: 'segment', yKey: 'lat' }] as const) {
    for (const projection of ['mercator', 'globe'] as const) {
      const software = new MapScene({ columns, spec: resolveMapSpec({ layers: [layer] }) }, { projection, ...createCamera(5) });
      software.useSoftware();
      software.resize(800, 600, 1);
      software.finishOrders();
      for (const isPreview of [true, false]) {
        const [part, ...others] = software.getFrame(isPreview).parts.filter(isStroke);
        assert.equal(others.length, 0);
        assert.ok(part!.count > 1_000 && part!.count < 40_000 && part!.weight > 1, `${layer.type}, ${projection}: ${part!.count}`);
        if (isPreview) continue;
        let strokeCount = 0;
        for (const { count, points: { data } } of part!.all!(() => 5_000)) {
          assert.ok(count < 5_200, `${layer.type}, ${projection}: ${count} in one step`);
          for (let point = 0; point < count; point += 1) if ((data as Uint32Array)[point * 6 + 3] === 0) strokeCount += 1;
        }
        assert.equal(strokeCount, total);
      }
    }
  }
}

interface FakeImage extends MapImage { isDisposed: boolean; readonly count: number }
class FakeBackend implements MovingImageBackend {
  count = 0;
  readonly images: FakeImage[] = [];

  beginMovingImage(): boolean {
    this.count = 0;
    return true;
  }

  drawMovingImageStep({ parts }: MapFrame, { count, draws }: MovingImageStep): void {
    // Renderers look up the depth of a part there.
    assert.deepEqual(draws.map(({ part }) => parts.indexOf(part)), draws.map((_, index) => index));
    this.count += count;
  }

  endMovingImage(): FakeImage {
    const image: FakeImage = { count: this.count, dispose: () => { image.isDisposed = true; }, isDisposed: false };
    this.images.push(image);
    return image;
  }

  releaseMovingImageWork(): void {}

  waitForGpu(): Promise<unknown> {
    return Promise.resolve();
  }
}

// The strokes in front come first, and an image of all of them takes their place.
{
  const backend = new FakeBackend();
  let onReady = () => {};
  const nextImage = () => new Promise<void>((resolve) => { onReady = resolve; });
  const images = new StrokeImages(backend, () => { onReady(); });
  const isReady = nextImage();
  const first = images.apply(frame, { isComplete: false, isPreview: false });
  assert.deepEqual([first.hasSamples, first.frame.parts], [true, frame.parts]);
  await isReady;
  const next = images.apply(scene.getFrame(false), { isComplete: false, isPreview: false });
  assert.equal(next.hasSamples, false);
  assert.deepEqual(next.frame.parts.map(({ kind }) => kind), ['image']);
  assert.equal(backend.images.length, 1);
  assert.ok(backend.images[0]!.count > strokes[0]!.count);
  // A gesture shows the strokes.
  assert.deepEqual(images.apply(frame, { isComplete: false, isPreview: true }).frame.parts, frame.parts);
  assert.ok(backend.images[0]!.isDisposed);

  // A picture of the map has no time to wait.
  assert.deepEqual(images.apply(frame, { isComplete: true, isPreview: false }).frame.parts.map(({ kind }) => kind), ['image']);
  // The steps have other sizes, and share a point.
  assert.ok(Math.abs(backend.images[1]!.count - backend.images[0]!.count) < 20);

  // Another view stops the work for the one before.
  scene.setCamera(createCamera(5.1));
  const isMoved = nextImage();
  images.apply(scene.getFrame(false), { isComplete: false, isPreview: false });
  assert.ok(backend.images[1]!.isDisposed);
  scene.setCamera(createCamera(5.2));
  images.apply(scene.getFrame(false), { isComplete: false, isPreview: false });
  await isMoved;
  assert.equal(backend.images.length, 3);
  images.dispose();
  assert.ok(backend.images.every(({ isDisposed }) => isDisposed));
}

// Work for a view that is gone ends without an image.
{
  const backend = new FakeBackend();
  const images = new StrokeImages(backend, () => {});
  images.apply(scene.getFrame(false), { isComplete: false, isPreview: false });
  images.stop();
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  assert.equal(backend.images.length, 0);
}
