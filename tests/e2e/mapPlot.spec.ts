import { resolve } from 'node:path';
import { expect, test, type CDPSession, type Page } from '@playwright/test';

import type * as Fixture from '../browser/map.browser.ts';

const fixture = `/@fs${resolve('tests/browser/map.browser.ts')}`;
const hardware = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';
const RENDERERS = hardware ? ['webgl2', 'webgpu'] as const : ['webgl2'] as const;
const NORTH = { center: { x: 4, y: 54 }, zoom: 7 };

test.use({ hasTouch: true, viewport: { height: 700, width: 800 } });
let cdp: CDPSession;
const errors: string[] = [];
test.beforeEach(async ({ context, page }) => {
  errors.length = 0;
  page.on('pageerror', ({ message }) => errors.push(message));
  page.on('console', (message) => {
    if (message.type() === 'error' || /INVALID_|GPUValidationError/.test(message.text())) errors.push(message.text());
  });
  cdp = await context.newCDPSession(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
});
test.afterEach(async ({ page }) => {
  await expect(page.locator('#host > *')).toHaveCount(0);
  expect(errors).toEqual([]);
});

type Api = typeof Fixture;
function call<K extends keyof Api>(page: Page, name: K, ...args: unknown[]): Promise<Awaited<ReturnType<Extract<Api[K], (...args: never[]) => unknown>>>> {
  return page.evaluate(async ({ args, fixture, name }) => (await import(fixture))[name](...args), { args, fixture, name }) as never;
}
const drag = async (page: Page, from: [number, number], to: [number, number], button: 'left' | 'middle' | 'right' = 'left') => {
  await page.mouse.move(...from);
  await page.mouse.down({ button });
  await page.mouse.move(...to, { steps: 4 });
  await page.mouse.up({ button });
};

/** Share of pixels that differ clearly, for the same picture from two renderers. */
const differ = (page: Page, left: Buffer, right: Buffer) => page.evaluate(async (images) => {
  const [a, b] = await Promise.all(images.map(async (data) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height).data;
  }));
  let different = 0;
  let drawn = 0;
  for (let index = 0; index < a!.length; index += 4) {
    const distance = [0, 1, 2].reduce((sum, channel) => sum + Math.abs(a![index + channel]! - b![index + channel]!), 0);
    if (distance > 120) different += 1;
    if (a![index]! + a![index + 1]! + a![index + 2]! < 700) drawn += 1;
  }
  return { different: different / drawn, drawn };
}, [left.toString('base64'), right.toString('base64')]);

async function takeViews(page: Page, renderer: typeof RENDERERS[number]): Promise<Record<string, Buffer>> {
  const images: Record<string, Buffer> = {};
  await call(page, 'open', renderer, { selectedSourceIndices: undefined });
  for (const [name, view, projection] of [
    ['flat', NORTH, 'mercator'],
    ['tilted', { ...NORTH, bearing: 40, pitch: 60 }, 'mercator'],
    ['deep', { center: { x: 4, y: 55 }, zoom: 20 }, 'mercator'],
    ['globe', { center: { x: 10, y: 45 }, pitch: 20, zoom: 4 }, 'globe'],
  ] as const) {
    await call(page, 'view', view, projection);
    images[name] = await page.locator('#host').screenshot();
  }
  await call(page, 'close');
  return images;
}

test('both renderers draw the same flat, tilted and round map', async ({ page }) => {
  test.skip(!hardware, 'Requires a WebGPU adapter.');
  const [webgl, webgpu] = [await takeViews(page, 'webgl2'), await takeViews(page, 'webgpu')];
  for (const [name, image] of Object.entries(webgl)) {
    const { different, drawn } = await differ(page, image, webgpu[name]!);
    expect(drawn, name).toBeGreaterThan(50);
    expect(different, name).toBeLessThan(0.02);
  }
});

test('marks without instances, as for a computer without a GPU, look the same', async ({ page }) => {
  test.skip(!hardware, 'Has no instances to compare with.');
  const expected = await takeViews(page, 'webgl2');
  await page.evaluate(() => {
    const { getParameter } = WebGL2RenderingContext.prototype;
    WebGL2RenderingContext.prototype.getParameter = function (name: number): unknown {
      return name === this.RENDERER ? 'SwiftShader' : getParameter.call(this, name);
    };
    WebGL2RenderingContext.prototype.drawArraysInstanced = () => { throw new Error('There are instances.'); };
  });
  for (const [name, image] of Object.entries(await takeViews(page, 'webgl2'))) {
    expect((await differ(page, expected[name]!, image)).different, name).toBeLessThan(0.001);
  }
});

test('both renderers draw the same picture of many selected points', async ({ page }) => {
  test.skip(!hardware, 'Requires a WebGPU adapter.');
  const pictures: Buffer[] = [];
  for (const renderer of RENDERERS) {
    const { again, atOnce, frames, total } = await call(page, 'openFull', renderer, true);
    for (const { largest } of [again, atOnce]) expect(largest).toBe(0);
    // Every row, and every second one as a mark with an outline.
    expect(frames.at(-1)!.drawnPoints).toBeGreaterThan(total * 1.9);
    pictures.push(await page.locator('#host').screenshot());
    await call(page, 'close');
  }
  expect((await differ(page, pictures[0]!, pictures[1]!)).different).toBeLessThan(0.0001);
});

for (const renderer of RENDERERS) {
  test(`${renderer} selects points and lines, shows rows and measures`, async ({ page }) => {
    await call(page, 'open', renderer);
    // Between two rows of a ship, where only its line runs.
    const [from, to] = [await call(page, 'placeOf', 20), await call(page, 'placeOf', 22)];
    const middle = { x: (from.xCssPx + to.xCssPx) / 2, y: (from.yCssPx + to.yCssPx) / 2 };
    await drag(page, [middle.x - 2, middle.y - 2], [middle.x + 2, middle.y + 2], 'right');
    const { events, selected } = await call(page, 'read');
    expect(events).toEqual([`select ${selected.length} rectangle`]);
    expect(selected.length).toBeGreaterThan(0);
    expect(selected.every((row) => row % 2 === 0)).toBe(true);

    await page.keyboard.down('Shift');
    await page.mouse.move(from.xCssPx + 1, from.yCssPx + 1);
    expect((await call(page, 'read')).hoverSourceIndex).toBe(20);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(from.xCssPx + 200, from.yCssPx, { steps: 3 });
    await expect(page.locator('.map-plot-measurement-label')).toHaveText(/km · \d+°/u);
    await page.mouse.up({ button: 'right' });
    await page.keyboard.up('Shift');
    await expect(page.locator('.map-plot-measurement-label')).toBeHidden();

    // A lasso on the ground finds the same rows with and without waiting.
    const [blocking, later] = await call(page, 'selectBothWays', [{ x: 2, y: 53 }, { x: 3.5, y: 56 }, { x: 4, y: 52 }]);
    expect(blocking!.length).toBeGreaterThan(10);
    expect(later).toEqual(blocking);

    // Selected rows outside of the view show where they are.
    await call(page, 'view', { center: { x: 20, y: 60 }, zoom: 7 });
    await page.locator('.map-plot-out-of-range').first().click();
    const { viewport } = await call(page, 'read');
    expect(viewport.center.x).toBeLessThan(6);
    expect(viewport.zoom).toBe(7);
    await call(page, 'close');
  });

  test(`${renderer} follows a basemap in both directions`, async ({ page }) => {
    const result = await call(page, 'openWithBasemap', renderer);
    expect(result).toEqual({
      detached: true, drawn: true, first: 7, marked: true,
      // The basemap ends at 9.
      moved: [['basemap commit'], 6], own: [['programmatic commit'], 9], updated: true,
    });
  });

  test(`${renderer} keeps a view for a hidden host and shows many arrows again after a gesture`, async ({ page }) => {
    expect(await call(page, 'openHidden', renderer)).toEqual({ after: true, during: false, x: 40 });
  });

  test(`${renderer} shows many points at once and ends with the same picture as without a sample`, async ({ page }) => {
    const { early, first, last, late, total } = await call(page, 'openLarge', renderer, false);
    expect(first.coarse).toBe(true);
    // As many as get their colors in time. Without a GPU a frame has far fewer.
    expect(first.drawnPoints).toBeLessThanOrEqual(total / 2);
    expect(first.drawnPoints).toBeGreaterThan(10_000);
    expect(last).toMatchObject({ coarse: false, drawnPoints: total });
    expect(early).toEqual(late);
    expect(early.hover).toBeGreaterThanOrEqual(0);
    expect(early.rows).toBeGreaterThan(100);
    const picture = await page.locator('#host').screenshot();
    await call(page, 'close');
    await call(page, 'openLarge', renderer, true);
    expect((await differ(page, picture, await page.locator('#host').screenshot())).different).toBe(0);
    await call(page, 'close');
  });

  test(`${renderer} shows every point at rest, with more of them than one frame can draw`, async ({ page }) => {
    const { again, atOnce, coarse, frames, reference, total } = await call(page, 'openFull', renderer, false);
    expect(frames[0]!.coarse).toBe(true);
    for (const kind of ['start', 'rest', 'command']) {
      const last = frames.filter((frame) => frame.kind === kind).at(-1)!;
      expect(last.coarse).toBe(false);
      expect(last.drawnPoints).toBeGreaterThan(total * 0.99);
    }
    for (const frame of frames.filter(({ kind }) => kind === 'gesture')) expect(frame.drawnPoints).toBeLessThan(total / 2);
    expect(coarse).toBe(false);
    expect(reference!.different).toBeLessThan(0.0005);
    for (const { largest } of [again, atOnce]) expect(largest).toBe(0);
    await call(page, 'close');
  });

  test(`${renderer} moves an image while the GPU is too slow for every frame of a gesture`, async ({ page }) => {
    const { coarse, followed, moved, other, rest } = await call(page, 'moveSlowly', renderer);
    expect(coarse).toEqual([true, true, false, false]);
    // Whole pixels, and a tilted view once its own image is there.
    for (const { largest } of [moved, followed]) expect(largest).toBeLessThanOrEqual(3);
    expect(other.different).toBeGreaterThan(0.02);
    expect(rest.largest).toBeLessThanOrEqual(1);
  });

  test(`${renderer} shows live tracks at once, and like all rows after a pause`, async ({ page }) => {
    const { after, covered, during, mostParts, partCount } = await call(page, 'openLive', renderer);
    expect(mostParts).toBeGreaterThan(1);
    // Nothing is missing meanwhile. New tracks are only in front of the others.
    expect(covered.different).toBeLessThan(0.001);
    expect(during.different).toBeGreaterThan(0);
    expect(partCount).toBe(1);
    expect(after.largest).toBe(0);
  });

  test(`${renderer} goes as far away as the application allows`, async ({ page }) => {
    const { heights, zoom } = await call(page, 'openFarAway', renderer);
    expect(zoom).toBeLessThan(0);
    expect(zoom).toBeGreaterThan(-2);
    for (const height of heights) {
      expect(height).toBeGreaterThan(20);
      expect(height).toBeLessThan(280);
    }
  });

  test(`${renderer} filters its rows and links them with a scatter plot`, async ({ page }) => {
    const { area, matches, shown } = await call(page, 'openLinked', renderer);
    expect(matches).toBeGreaterThan(20);
    expect(matches).toBeLessThan(60);
    // Only the ship that sails south.
    expect(area.max).toBe(54);
    // Rows 0 to 19 of the scatter plot are the first ten steps.
    expect(shown.max).toBeCloseTo(2.9, 5);

    // A drag on the map leads the other plot, before and after its end.
    const before = await call(page, 'readLinked');
    await page.mouse.move(60, 60);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(400, 500, { steps: 4 });
    const during = await call(page, 'readLinked');
    await page.mouse.up({ button: 'right' });
    const after = await call(page, 'readLinked');
    expect(before).toEqual({ hasSelection: false, shown: 80 });
    expect(during).toEqual({ hasSelection: false, shown: 21 });
    expect(after).toEqual({ hasSelection: true, shown: 21 });
    await call(page, 'close');
  });

  test(`${renderer} selects the ways of a track that a filter shows meanwhile`, async ({ page }) => {
    const { after, before, during } = await call(page, 'selectWhileFiltering', renderer);
    expect(before).toBe(0);
    expect(after).toBeGreaterThan(900_000);
    expect(during).toBe(after);
  });
}

test('the gestures of other charts and of usual maps', async ({ page }) => {
  await call(page, 'open', 'webgl2');
  await drag(page, [200, 100], [500, 300]);
  let { events, viewport } = await call(page, 'read');
  expect(events).toEqual(['rectangle-zoom commit']);
  // Half of the height.
  expect(viewport.zoom).toBeCloseTo(8, 5);
  await page.mouse.wheel(0, -50);
  expect((await call(page, 'read')).events).toEqual(['size 1']);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -200);
  await page.waitForTimeout(120);
  expect((await call(page, 'read')).events).toEqual(['wheel preview', 'wheel commit']);
  await drag(page, [400, 200], [500, 150]);
  await page.keyboard.up('Control');
  ({ events, viewport } = await call(page, 'read'));
  expect(events).toEqual(['rotate preview', 'rotate commit']);
  expect(viewport.bearing).toBeCloseTo(50, 5);
  expect(viewport.pitch).toBeCloseTo(20, 5);
  await page.mouse.click(300, 200, { button: 'middle' });
  expect((await call(page, 'read')).events).toEqual(['undo']);
  await call(page, 'close');

  await call(page, 'open', 'webgl2', { preset: 'maps' });
  await drag(page, [200, 200], [300, 200]);
  ({ events, viewport } = await call(page, 'read'));
  expect(events).toEqual(['drag preview', 'drag commit']);
  expect(viewport.zoom).toBe(7);
  expect(viewport.center.x).toBeCloseTo(4 - 100 * 360 / (512 * 2 ** 7), 5);
  // Two fingers on a touchpad arrive as a wheel with Ctrl, but nobody holds the key.
  await page.evaluate(() => document.querySelector('canvas')!.dispatchEvent(
    new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 300, clientY: 200, ctrlKey: true, deltaY: -30 }),
  ));
  await page.waitForTimeout(120);
  expect((await call(page, 'read')).events).toEqual(['wheel preview', 'wheel commit']);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 50);
  await page.keyboard.up('Control');
  expect((await call(page, 'read')).events).toEqual(['size -1']);
  await page.mouse.dblclick(300, 200);
  expect((await call(page, 'read')).events).toContain('rectangle-zoom commit');
  await call(page, 'close');
});

test('two fingers move, zoom and turn the map', async ({ page }) => {
  await call(page, 'open', 'webgl2');
  const touch = (type: 'touchEnd' | 'touchMove' | 'touchStart', ...points: [number, number][]) =>
    cdp.send('Input.dispatchTouchEvent', { touchPoints: points.map(([x, y], id) => ({ id, x, y })), type });
  const pinch = async (degrees: number) => {
    await call(page, 'view', NORTH);
    await touch('touchStart', [300, 200]);
    await touch('touchStart', [300, 200], [500, 200]);
    for (let step = 1; step <= 6; step += 1) {
      const angle = degrees * step / 6 * Math.PI / 180;
      await touch('touchMove', [400 - 100 * Math.cos(angle), 200 - 100 * Math.sin(angle)], [400 + 100 * Math.cos(angle), 200 + 100 * Math.sin(angle)]);
    }
    await touch('touchEnd');
    return (await call(page, 'read')).viewport;
  };
  expect((await pinch(8)).bearing).toBe(0);
  const { bearing, center, zoom } = await pinch(42);
  expect(bearing).toBeCloseTo(-30, 0);
  expect(zoom).toBeCloseTo(7, 1);
  expect(center.x).toBeCloseTo(4, 2);
  await call(page, 'close');
});

test('two fingers move a small globe the same way with and without a change of the scale', async ({ page }) => {
  await call(page, 'open', 'webgl2', { minZoom: 0, projection: 'globe' });
  const touch = (type: 'touchEnd' | 'touchMove' | 'touchStart', ...points: [number, number][]) =>
    cdp.send('Input.dispatchTouchEvent', { touchPoints: points.map(([x, y], id) => ({ id, x, y })), type });
  const pinch = async (change: number) => {
    await call(page, 'view', { center: { x: 0, y: 0 }, zoom: 0 }, 'globe');
    await touch('touchStart', [350, 200]);
    await touch('touchStart', [350, 200], [450, 200]);
    for (let step = 1; step <= 5; step += 1) await touch('touchMove', [350 - 10 * step, 200], [450 - 10 * step + change, 200]);
    await touch('touchEnd');
    return (await call(page, 'read')).viewport.center.x;
  };
  const same = await pinch(0);
  expect(same).toBeGreaterThan(20);
  // One pixel moves the middle by half a pixel.
  for (const change of [-1, 1]) expect(Math.abs(await pinch(change) - same)).toBeLessThan(2);
  await call(page, 'close');
});

test('markers move with the pointer and the keyboard', async ({ page }) => {
  await call(page, 'open', 'webgl2');
  await call(page, 'setMarkers', [{ draggable: true, id: 'port', label: 'Port', x: 4, y: 54 }, { id: 'fixed', x: 3.5, y: 54 }]);
  const pin = page.getByRole('button', { name: /^Port/u });
  const box = (await pin.boundingBox())!;
  await drag(page, [box.x + 12, box.y + 12], [box.x + 112, box.y + 12]);
  const { events, viewport } = await call(page, 'read');
  expect(events).toEqual(['marker start pointer false', 'marker preview pointer true', 'marker commit pointer true']);
  expect(viewport).toMatchObject(NORTH);
  expect((await pin.boundingBox())!.x).toBeCloseTo(box.x + 100, 0);
  await pin.press('ArrowLeft');
  expect((await call(page, 'read')).events).toEqual(['marker commit keyboard true']);
  expect((await pin.boundingBox())!.x).toBeCloseTo(box.x + 90, 0);
  // Another marker is only a picture, so the map keeps its gestures.
  const place = (await page.locator('[data-marker="fixed"]').boundingBox())!;
  await page.mouse.click(place.x + 12, place.y + 12, { button: 'middle' });
  expect((await call(page, 'read')).events).toEqual(['undo']);
  await call(page, 'close');
});

test('a longer zoom ends with one commit', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await call(page, 'open', 'webgl2');
  await drag(page, [200, 100], [500, 300]);
  await page.waitForTimeout(450);
  expect((await call(page, 'read')).events).toEqual(['rectangle-zoom preview', 'rectangle-zoom commit']);
  await call(page, 'close');
});
