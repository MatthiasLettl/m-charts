import { resolve } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { answerMapTiles } from './basemapTiles.ts';

const RENDERERS = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1' ? ['webgl2', 'webgpu'] as const : ['webgl2'] as const;

test.use({ actionTimeout: 10_000 });
const errors = new WeakMap<Page, string[]>();
const tiles = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }) => {
  const messages: string[] = [];
  errors.set(page, messages);
  page.on('pageerror', ({ message }) => messages.push(message));
  page.on('console', (message) => { if (message.type() === 'error') messages.push(message.text()); });
  tiles.set(page, await answerMapTiles(page));
});
test.afterEach(({ page }) => { expect(errors.get(page)).toEqual([]); });

const map = (page: Page) => page.getByTestId('map-route-host');
const open = async (page: Page, query: string) => {
  await page.goto(`/m-map?${query}`);
  await expect(map(page)).toHaveAttribute('data-render-state', 'ready', { timeout: 40_000 });
};
const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);
const selected = async (page: Page) => Number(await map(page).getAttribute('data-selected-count'));
/** Longitude, latitude, zoom, direction and tilt. Null while the whole world shows. */
const view = (page: Page) => param(page, 'map')?.split(',').map(Number) ?? null;

async function at(page: Page, x: number, y: number): Promise<[number, number]> {
  const box = (await map(page).boundingBox())!;
  return [box.x + box.width * x, box.y + box.height * y];
}
async function drag(page: Page, from: readonly [number, number], to: readonly [number, number], button: 'left' | 'right' = 'left') {
  await page.mouse.move(...await at(page, ...from));
  await page.mouse.down({ button });
  await page.mouse.move(...await at(page, ...to), { steps: 5 });
  await page.mouse.up({ button });
}
const choose = (page: Page, testId: string, name: string) => page.getByTestId(testId).getByRole('button', { exact: true, name }).click();

for (const renderer of RENDERERS) {
  test(`${renderer} zooms, selects, filters and inspects flights with both sets of gestures`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ height: 900, width: 1440 });
    await open(page, `renderer=${renderer}`);
    await expect(map(page)).toHaveAttribute('data-renderer', `${renderer}-map`);
    await expect(map(page)).toHaveAttribute('data-record-count', '1000000');
    await expect(page.locator('.maplibregl-ctrl-attrib')).toContainText('VersaTiles © OpenStreetMap contributors');

    // As in the other charts, a drag zooms into an area, and a click with the middle button goes back.
    await drag(page, [0.45, 0.2], [0.6, 0.45]);
    await expect.poll(() => view(page)?.[2]).toBeGreaterThan(3);
    await page.mouse.click(...await at(page, 0.5, 0.5), { button: 'middle' });
    await expect.poll(() => view(page)).toBeNull();

    await drag(page, [0.45, 0.2], [0.6, 0.45], 'right');
    await expect.poll(() => selected(page)).toBeGreaterThan(10_000);
    const rows = await selected(page);
    expect(rows).toBeLessThan(700_000);
    await page.getByRole('button', { name: 'Select the whole flights' }).click();
    await expect.poll(() => selected(page)).toBeGreaterThan(rows);

    // As on usual maps, a drag moves the map and the wheel zooms. The selection stays.
    await page.getByTestId('map-gestures').getByRole('radio', { name: 'Like usual maps' }).click();
    const whole = await selected(page);
    await page.mouse.move(...await at(page, 0.5, 0.4));
    await page.mouse.wheel(0, -400);
    await expect.poll(() => view(page)?.[2]).toBeGreaterThan(1.6);
    const [longitude, , zoom] = view(page)!;
    await drag(page, [0.4, 0.5], [0.6, 0.5]);
    await expect.poll(() => view(page)?.[0]).toBeLessThan(longitude!);
    expect(view(page)![2]).toBe(zoom);
    expect(await selected(page)).toBe(whole);
    expect(param(page, 'gestures')).toBe('maps');

    // The nearest row under the pointer tells its flight.
    await expect(async () => {
      await page.mouse.move(...await at(page, 0.3 + Math.random() * 0.4, 0.3 + Math.random() * 0.4), { steps: 3 });
      await expect(page.getByTestId('map-tooltip')).toContainText(/Altitude/u, { timeout: 300 });
    }).toPass({ timeout: 15_000 });

    // The address keeps the view and the look.
    const link = new URL(page.url()).search.slice(1);
    const place = view(page);
    await page.goto('about:blank');
    await open(page, link);
    await expect(page.getByTestId('map-gestures').getByRole('radio', { name: 'Like usual maps' })).toBeChecked();
    expect(view(page)).toEqual(place);
    await page.getByTestId('map-reset-viewport').click();
    await expect.poll(() => view(page)).toBeNull();
  });

  test(`${renderer} keeps the plot while maps, projections and terrain change`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ height: 900, width: 1440 });
    await open(page, `renderer=${renderer}`);
    await map(page).locator('canvas').last().evaluate((canvas) => { canvas.dataset.kept = 'yes'; });
    const kept = page.locator('[data-kept="yes"]');
    const zoomToMiddle = async () => {
      // The last step can still be moving.
      await page.waitForTimeout(600);
      await drag(page, [0.4, 0.4], [0.6, 0.6], 'left');
      await expect.poll(() => view(page)).not.toBeNull();
      await page.waitForTimeout(600);
      return view(page);
    };
    const flat = await zoomToMiddle();
    await page.getByTestId('map-reset-viewport').click();

    await page.getByTestId('map-approach').click();
    await expect.poll(() => view(page)).toEqual([8.6, 47.3, 10, 168, 76]);
    await expect.poll(() => tiles.get(page)!.some((url) => url.includes('satellite-raster'))).toBe(true);
    await expect.poll(() => tiles.get(page)!.some((url) => url.includes('elevation-raster'))).toBe(true);
    for (const credit of ['Copernicus', 'Mapterhorn', 'OpenStreetMap']) await expect(page.locator('.maplibregl-ctrl-attrib')).toContainText(credit);
    // At every width the credits stay readable next to the legend.
    for (const width of [320, 360, 390, 640, 768, 1024, 1440]) {
      await page.setViewportSize({ height: 900, width });
      await expect.poll(async () => {
        const legend = (await page.getByTestId('map-legend').boundingBox())!;
        const credits = (await page.locator('.maplibregl-ctrl-attrib').boundingBox())!;
        return legend.y + legend.height <= credits.y;
      }).toBe(true);
    }
    for (const [key, value] of [['basemap', 'satellite'], ['heights', 'real'], ['terrain', 'true']] as const) {
      await expect.poll(() => param(page, key)).toBe(value);
    }

    await choose(page, 'map-basemap', 'OpenFreeMap');
    await expect.poll(() => tiles.get(page)!.some((url) => url.includes('openfreemap'))).toBe(true);
    await page.getByTestId('map-reset-viewport').click();
    await choose(page, 'map-projection', 'Globe');
    await expect.poll(() => param(page, 'projection')).toBe('globe');
    // The approach shows a flat map, and so does the world after it. A globe has another zoom.
    await page.getByTestId('map-approach').click();
    await expect.poll(() => view(page)).toEqual([8.6, 47.3, 10, 168, 76]);
    await page.getByTestId('map-reset-viewport').click();
    await expect.poll(() => view(page)).toBeNull();
    expect(await zoomToMiddle()).toEqual(flat);
    await page.getByTestId('map-reset-viewport').click();
    await choose(page, 'map-projection', 'Globe');
    await expect.poll(() => param(page, 'projection')).toBe('globe');
    await expect(kept).toHaveCount(1);
    await drag(page, [0.45, 0.35], [0.55, 0.55], 'right');
    await expect.poll(() => selected(page)).toBeGreaterThan(1000);

    // Without a map the same rows show, and nothing asks for tiles.
    const rows = await selected(page);
    await choose(page, 'map-basemap', 'None');
    await expect(kept).toHaveCount(0);
    await expect(map(page)).toHaveAttribute('data-render-state', 'ready');
    await expect(page.locator('.maplibregl-canvas')).toHaveCount(0);
    expect(await selected(page)).toBe(rows);
    const asked = tiles.get(page)!.length;
    await drag(page, [0.45, 0.35], [0.55, 0.55]);
    await expect.poll(() => view(page)?.[2]).toBeGreaterThan(2);
    expect(tiles.get(page)!.length).toBe(asked);
  });

  test(`${renderer} streams flights and keeps the view`, async ({ page }) => {
    test.setTimeout(90_000);
    await open(page, `renderer=${renderer}&basemap=none&webgpuData=stream-local`);
    await expect(map(page)).toHaveAttribute('data-record-count', '1000000', { timeout: 60_000 });
    await expect(page.getByTestId('map-row-count')).toHaveText('1,000,000');
    expect(tiles.get(page)).toEqual([]);
    expect(view(page)).toBeNull();
    await drag(page, [0.45, 0.2], [0.6, 0.45], 'right');
    await expect.poll(() => selected(page)).toBeGreaterThan(10_000);
  });
}

test('a browser that hides the GPU still shows the flights at once, also without one', async ({ page }) => {
  await page.addInitScript(() => {
    const { prototype } = WebGL2RenderingContext;
    const { getExtension, getParameter } = prototype;
    prototype.getParameter = function (name: number) { return name === this.RENDERER ? 'Mozilla' : getParameter.call(this, name) as unknown; };
    prototype.getExtension = function (this: WebGL2RenderingContext, name: string) {
      return name === 'WEBGL_debug_renderer_info' ? null : getExtension.call(this, name) as unknown;
    } as typeof getExtension;
  });
  await open(page, 'renderer=webgl2');
  const info = await page.evaluate(async (path) => {
    const { readWebglGpuInfo } = await import(path) as typeof import('../../packages/m-charts/src/plot-engine/core/gpuInfo.ts');
    return readWebglGpuInfo(document.createElement('canvas').getContext('webgl2')!);
  }, `/@fs${resolve('packages/m-charts/src/plot-engine/core/gpuInfo.ts')}`);
  expect(info).toEqual({ software: process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1' });
});

test('the data shows without the map when its service does not answer', async ({ page }) => {
  await page.route(/^https:\/\/tiles\.versatiles\.org\//u, (route) => route.abort());
  await open(page, 'renderer=webgl2');
  await expect(page.getByText('The map did not load. The data shows without it.')).toBeVisible();
  await drag(page, [0.45, 0.2], [0.6, 0.45], 'right');
  await expect.poll(() => selected(page)).toBeGreaterThan(10_000);
  // The browser reports the failed request, and MapLibre has nothing else to say.
  expect(errors.get(page)!.every((message) => message.includes('net::ERR_FAILED'))).toBe(true);
  errors.get(page)!.length = 0;
});

test('selected rows can be copied and cleared, and pins mark places', async ({ context, page }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ height: 900, width: 1440 });
  await open(page, 'renderer=webgl2&basemap=none');
  await drag(page, [0.3, 0.3], [0.7, 0.7], 'right');
  await expect.poll(() => selected(page)).toBeGreaterThan(10_000);
  await page.getByRole('button', { name: 'Copy selected rows' }).click();
  await expect(page.getByText('Copied the first 5,000 rows as CSV.')).toBeVisible();
  expect((await page.evaluate(() => navigator.clipboard.readText())).trim().split('\n')).toHaveLength(5001);
  await page.getByRole('button', { name: 'Clear selection' }).click();
  await expect.poll(() => selected(page)).toBe(0);
  await expect(page.getByTestId('map-selected-count')).toHaveText('none');
  await page.getByRole('button', { name: 'Add a pin' }).click();
  await expect(map(page).getByText('24.000° N, 12.000° E')).toBeVisible();
  await page.getByRole('button', { name: 'Remove all pins' }).click();
  await expect(map(page).getByText('24.000° N, 12.000° E')).toHaveCount(0);
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { height: 844, width: 390 } });

  test('the page fits, a tap inspects and the buttons zoom', async ({ page }) => {
    await open(page, 'renderer=webgl2&theme=dark');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await expect(async () => {
      await page.touchscreen.tap(...await at(page, 0.3 + Math.random() * 0.4, 0.4 + Math.random() * 0.2));
      await expect(page.getByTestId('map-tooltip')).toBeVisible({ timeout: 300 });
    }).toPass({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Zoom in' }).tap();
    await expect.poll(() => view(page)?.[2]).toBeGreaterThan(0.5);
    await expect(page.locator('.maplibregl-ctrl-attrib')).toContainText('OpenStreetMap');
    await page.getByRole('button', { name: 'Switch to 3D' }).tap();
    await expect.poll(() => view(page)?.slice(2)).toEqual([3, 0, 50]);
  });
});
