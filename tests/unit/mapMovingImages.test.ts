import assert from 'node:assert/strict';

import { MapCamera } from '../../packages/m-charts/src/m-map/core/camera.ts';
import { createMovingSteps, getImageMatrix, MovingImages, type MovingImageBackend, type MovingImageStep } from '../../packages/m-charts/src/m-map/core/movingImages.ts';
import { MapScene, type MapFrame, type MapImage, type MapImagePart, type MapPart } from '../../packages/m-charts/src/m-map/core/scene.ts';
import { resolveMapSpec } from '../../packages/m-charts/src/m-map/core/spec.ts';
import type { MapViewport } from '../../packages/m-charts/src/m-map/core/types.ts';

const createCamera = (viewport: Partial<MapViewport>) => new MapCamera({ viewport: { center: { x: 0, y: 50 }, zoom: 6, ...viewport } }, 800, 600);

// The ground of an image is where another view shows it, also when it is tilted, turned or beyond the antimeridian.
for (const [from, to] of [
  [{}, { center: { x: 1, y: 50.5 } }],
  [{ bearing: 30 }, { bearing: -10, zoom: 7.2 }],
  [{ center: { x: 179.9, y: 20 }, pitch: 40 }, { bearing: 60, center: { x: -179.6, y: 20.2 }, pitch: 65, zoom: 6.4 }],
] as const) {
  const [image, view] = [createCamera(from).withRoom(90), createCamera(to)];
  const rows = getImageMatrix(image, view)!;
  let places = 0;
  for (let x = 10; x < 800; x += 97) {
    for (let y = 10; y < 600; y += 73) {
      const units = view.unproject(x, y);
      if (units === null) continue;
      const position = [x / 400 - 1, 1 - y / 300, 1];
      const [clipX, clipY, clipW, front] = [0, 4, 8, 12].map((row) => position.reduce((sum, value, column) => sum + value * rows[row + column]!, 0));
      assert.ok(front! > 0);
      const isInFront = image.project((view.originX + units.x) >>> 0, view.originY + units.y);
      if (!isInFront) continue;
      places += 1;
      assert.ok(Math.abs((clipX! / clipW! + 1) * image.width / 2 - image.x) < 0.05, `${clipX! / clipW!} ${image.x}`);
      assert.ok(Math.abs((1 - clipY! / clipW!) * image.height / 2 - image.y) < 0.05);
    }
  }
  assert.ok(places > 30);
}

// The room around a view keeps everything at its place.
{
  const [view, roomy] = [createCamera({ bearing: 20, pitch: 50 }), createCamera({ bearing: 20, pitch: 50 }).withRoom(64)];
  view.projectPosition({ x: 0.5, y: 50.4 });
  roomy.projectPosition({ x: 0.5, y: 50.4 });
  assert.deepEqual([roomy.width, roomy.height], [928, 728]);
  assert.ok(Math.abs(roomy.x - view.x - 64) < 1e-6 && Math.abs(roomy.y - view.y - 64) < 1e-6);
}

// Steps go from back to front, and never mix points and strokes.
{
  const stroke = { count: 6, kind: 'stroke' } as unknown as MapPart;
  const [back, front] = [[0, 4], [2, 1, 10, 5]].map((runs) => ({ kind: 'point', runs }) as unknown as MapPart);
  const read = (parts: readonly MapPart[], limits: { point: number; stroke: number }) =>
    [...createMovingSteps(parts, (kind) => limits[kind])].map(({ count, draws, kind }) => [kind, count, ...draws.map(({ runs }) => runs)]);
  assert.deepEqual(read([back!, front!, stroke], { point: 5, stroke: 3 }), [
    ['point', 5, [0, 4], [2, 1]], ['point', 5, [10, 5]], ['stroke', 3, [0, 3]], ['stroke', 2, [3, 2]],
  ]);
  assert.deepEqual(read([back!, front!, stroke], { point: Infinity, stroke: Infinity }), [['point', 10, [0, 4], [2, 1, 10, 5]], ['stroke', 5, [0, 5]]]);
  assert.deepEqual(read([{ ...stroke, count: 0 } as MapPart], { point: 1, stroke: 1 }), []);
}

interface FakeImage extends MapImage { isDisposed: boolean; readonly steps: readonly MovingImageStep[] }
class FakeBackend implements MovingImageBackend {
  delayMs = 40;
  readonly images: FakeImage[] = [];
  steps: MovingImageStep[] = [];

  beginMovingImage(): boolean {
    this.steps = [];
    return true;
  }

  drawMovingImageStep(_: MapFrame, step: MovingImageStep): void {
    this.steps.push(step);
  }

  endMovingImage(): FakeImage {
    const image: FakeImage = { dispose: () => { image.isDisposed = true; }, isDisposed: false, steps: this.steps };
    this.images.push(image);
    return image;
  }

  releaseMovingImageWork(): void {}

  waitForGpu(): Promise<unknown> {
    return pause(this.delayMs);
  }
}

/** Only a pause takes time, so that a busy computer does not look like a slow GPU. */
let clock = 0;
const wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });
const pause = async (ms: number) => {
  await wait(ms);
  clock += ms;
};
const frames = globalThis.requestAnimationFrame;
const readClock = performance.now;
performance.now = () => clock;
Object.assign(globalThis, { requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => { callback(performance.now()); }, 1) });
const total = 200_000;
const columns = {
  ids: [], x: Float64Array.from({ length: total }, (_, row) => row % 400 / 100 - 2), y: { lat: Float64Array.from({ length: total }, (_, row) => 48 + row / total * 4) },
};
const createScene = (altitudeKey?: string) => {
  const scene = new MapScene({
    columns: { ...columns, y: { ...columns.y, height: columns.y.lat } }, spec: resolveMapSpec({ layers: [{ altitudeKey, type: 'point', yKey: 'lat' }, { type: 'line', yKey: 'lat' }] }),
  }, { viewport: { center: { x: 0, y: 50 }, zoom: 6 } });
  scene.resize(800, 600, 1);
  scene.finishOrders();
  return scene;
};
const move = (scene: MapScene, x: number) => scene.setCamera({ viewport: { center: { x, y: 50 }, zoom: 6 } });
const imageOf = (frame: MapFrame | null) => (frame?.parts[0] as MapImagePart | undefined)?.image as FakeImage | undefined;

try {
  // Nothing changes while the GPU keeps up.
  const backend = new FakeBackend();
  let isNeeded = false;
  const shares: number[] = [];
  const images = new MovingImages(backend, () => { isNeeded = true; }, (share) => { shares.push(share); });
  const scene = createScene();
  backend.delayMs = 5;
  images.measure(scene, true);
  await pause(30);
  assert.ok(!isNeeded && images.getFrame(scene) === null && backend.images.length === 0);

  // Some slow frames of a gesture tell that it does not. Each of them asks for fewer marks, but only once for all frames on their way.
  backend.delayMs = 25;
  while (!isNeeded) {
    assert.ok(shares.length < 3);
    images.measure(scene, true);
    images.measure(scene, true);
    await pause(60);
  }
  assert.ok(shares.length > 1 && shares.every((share) => share > 0.3 && share < 1), String(shares));
  shares.length = 0;

  // The first image is there at once, with space around the view. The next one follows in steps.
  const first = images.getFrame(scene)!;
  const front = imageOf(first)!;
  assert.deepEqual([first.widthPx, first.heightPx, front.steps.length], [800, 600, 2]);
  assert.ok((first.parts[0] as MapImagePart).parts.length > 1);
  move(scene, 1);
  assert.equal(imageOf(images.getFrame(scene)), front, 'the last image stays until the next one is ready');
  const deadline = Date.now() + 20_000;
  while (backend.images.length < 2 && Date.now() < deadline) await wait(20);
  const [, second] = backend.images;
  assert.ok(second!.steps.length > 3 && front.isDisposed);
  for (const kind of ['point', 'stroke'] as const) {
    const count = (steps: readonly MovingImageStep[]) => steps.reduce((sum, step) => sum + (step.kind === kind ? step.count : 0), 0);
    assert.ok(count(second!.steps) > 1000);
  }
  assert.equal(imageOf(images.getFrame(scene)), second);
  assert.equal(backend.images.length, 2, 'the same view needs no other image');

  // A frame that uses the memory of the strokes stops the work.
  move(scene, 3);
  images.getFrame(scene);
  move(scene, 9);
  scene.getFrame(true);
  await pause(300);
  assert.equal(backend.images.length, 2);

  // Heights and globes have no flat ground.
  const high = createScene('height');
  assert.equal(images.getFrame(high), null);
  // They show fewer rows when the GPU needs longer for a frame.
  assert.equal(shares.length, 0);
  backend.delayMs = 80;
  images.measure(high, true);
  await pause(120);
  assert.ok(shares.length === 1 && shares[0]! > 0.1 && shares[0]! <= 0.25, String(shares));
  // The first frame of a view at rest is a sample as well.
  images.measure(high, false);
  await pause(120);
  assert.equal(shares.length, 2);

  // Also on flat ground. Images are only for gestures, so the frame of a new size draws the marks themselves.
  images.measure(scene, false);
  await pause(120);
  assert.equal(shares.length, 3);

  // A fast image ends it, such as after zooming in.
  backend.delayMs = 0;
  images.getFrame(scene);
  while (backend.images.length < 3 && Date.now() < deadline) await wait(20);
  await wait(20);
  assert.ok(images.getFrame(scene) === null && backend.images.every(({ isDisposed }) => isDisposed));
  images.dispose();
} finally {
  Object.assign(globalThis, { requestAnimationFrame: frames });
  performance.now = readClock;
}

console.log('map moving image tests passed');
