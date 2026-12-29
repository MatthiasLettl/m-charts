import { expect, test, type Page } from '@playwright/test';

const hardware = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';
const RENDERERS = hardware ? ['webgl2', 'webgpu'] as const : ['webgl2'] as const;

test.use({ actionTimeout: 10_000 });
const errors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const messages: string[] = [];
  errors.set(page, messages);
  page.on('pageerror', ({ message }) => messages.push(message));
  page.on('console', (message) => { if (message.type() === 'error') messages.push(message.text()); });
});
test.afterEach(({ page }) => { expect(errors.get(page)).toEqual([]); });

const chart = (page: Page) => page.getByTestId('line-route-host');
const open = async (page: Page, query: string) => {
  await page.goto(`/m-line?${query}`);
  await expect(chart(page)).toHaveAttribute('data-render-state', 'ready', { timeout: 40_000 });
};
const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);
const selected = async (page: Page) => Number(await chart(page).getAttribute('data-selected-count'));

/** A place in one of the three charts, as shares of the room between its axes. */
async function at(page: Page, plot: 0 | 1 | 2, x: number, y: number): Promise<[number, number]> {
  const box = (await page.locator('.line-plot-overlay-plot-frame').nth(plot).boundingBox())!;
  return [box.x + box.width * x, box.y + box.height * y];
}
async function drag(page: Page, plot: 0 | 1 | 2, from: readonly [number, number], to: readonly [number, number], button: 'left' | 'right') {
  await page.mouse.move(...await at(page, plot, ...from));
  await page.mouse.down({ button });
  await page.mouse.move(...await at(page, plot, ...to), { steps: 5 });
  await page.mouse.up({ button });
}
const look = async (page: Page) => (await chart(page).locator('canvas').first().screenshot()).toString('base64');

for (const renderer of RENDERERS) {
  test(`${renderer} combines wind and power with independent ticks, selections and saved views`, async ({ page }) => {
    test.setTimeout(75_000);
    await page.setViewportSize({ height: 900, width: 1440 });
    await open(page, `renderer=${renderer}`);
    const buttons = page.getByTestId('line-axes');
    await buttons.getByRole('button', { name: 'Two Y axes' }).click();
    const frame = page.locator('.line-plot-overlay-plot-frame');
    await expect(frame).toHaveCount(2);
    const title = (id: string) => chart(page).locator(`text[data-y-axis-id="${id}"]`);
    await expect(title('power')).toHaveText('Power (kW)');
    await expect(title('wind')).toHaveText('Wind (m/s)');
    const box = (await frame.first().boundingBox())!;
    expect((await title('power').boundingBox())!.x).toBeLessThan(box.x);
    expect((await title('wind').boundingBox())!.x).toBeGreaterThan(box.x + box.width);
    const ticks = (id: string) => chart(page).locator(`g[data-y-axis-id="${id}"] text`).allTextContents();
    const [power, wind] = await Promise.all(['power', 'wind'].map(ticks));
    expect(wind).not.toEqual(power);
    await page.keyboard.down('Shift');
    await page.mouse.move(...await at(page, 0, 0.3, 0.5));
    await page.mouse.move(...await at(page, 0, 0.31, 0.5), { steps: 3 });
    await expect(page.getByTestId('line-tooltip')).toContainText(/Power.*kW.*Wind speed.*m\/s/u);
    await page.keyboard.up('Shift');
    await page.mouse.move(2, 2);
    await drag(page, 0, [0.2, 0.05], [0.4, 0.95], 'right');
    await expect.poll(() => selected(page)).toBeGreaterThan(100_000);
    const count = await selected(page);
    expect(count).toBeLessThan(210_000);
    await drag(page, 0, [0.5, 0.2], [0.51, 0.8], 'left');
    await expect.poll(() => param(page, 'y.wind')).not.toBeNull();
    const [zoomPower, zoomWind] = await Promise.all(['power', 'wind'].map(ticks));
    expect(zoomPower).not.toEqual(power);
    expect(zoomWind).not.toEqual(wind);
    await buttons.getByRole('button', { name: 'Two charts' }).click();
    await expect(frame).toHaveCount(3);
    await expect(title('wind')).toHaveCount(0);
    expect(await selected(page)).toBe(count);
    await buttons.getByRole('button', { name: 'Two Y axes' }).click();
    await expect.poll(() => ticks('wind')).toEqual(zoomWind);
    await expect.poll(() => param(page, 'axes')).toBe('dual');
    await page.reload();
    await expect.poll(() => ticks('wind'), { timeout: 30_000 }).toEqual(zoomWind);
    expect(await ticks('power')).toEqual(zoomPower);
    await page.getByTestId('line-reset-viewport').click();
    await expect.poll(() => ticks('wind')).toEqual(wind);
    expect(await ticks('power')).toEqual(power);
  });

  test(`${renderer} zooms, selects, hides and restyles the lines of a million rows`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ height: 900, width: 1440 });
    await open(page, `renderer=${renderer}`);
    await expect(chart(page)).toHaveAttribute('data-renderer', `${renderer}-line`);
    await expect(chart(page)).toHaveAttribute('data-record-count', '1000000');

    // Drags select, and all charts mark the rows of the same time.
    await drag(page, 0, [0.4, 0.05], [0.6, 0.95], 'right');
    await expect.poll(() => selected(page)).toBeGreaterThan(100_000);
    const rows = await selected(page);
    expect(rows).toBeLessThan(300_000);

    // Zooming in time moves all charts, and the link of the page keeps the view.
    const all = await look(page);
    await drag(page, 1, [0.4, 0.5], [0.6, 0.52], 'left');
    await expect.poll(() => param(page, 'x')).not.toBeNull();
    expect(await look(page)).not.toBe(all);
    const [min, max] = param(page, 'x')!.split(',').map(Number) as [number, number];
    expect((max - min) / 86_400_000).toBeGreaterThan(5);
    expect((max - min) / 86_400_000).toBeLessThan(7);

    // All values of one moment.
    await page.keyboard.down('Shift');
    await page.mouse.move(...await at(page, 2, 0.5, 0.55));
    await page.mouse.move(...await at(page, 2, 0.51, 0.55), { steps: 3 });
    await expect(page.getByTestId('line-tooltip')).toContainText(/2026-10-1\d.*Gearbox.*°C.*Outside.*°C/u);
    await page.keyboard.up('Shift');
    await page.mouse.move(2, 2);
    await expect(page.getByTestId('line-tooltip')).toHaveCount(0);

    // The legend lies above the chart, which must not take its clicks.
    const legend = page.getByTestId('line-legend-power');
    const before = await look(page);
    await legend.getByRole('button', { name: 'Power' }).click();
    await expect(legend.getByRole('button', { name: 'Power' })).toHaveAttribute('aria-pressed', 'false');
    await expect(legend.getByRole('button')).toHaveCount(1);
    await expect.poll(() => look(page)).not.toBe(before);
    await legend.getByRole('button', { name: 'Power' }).click();
    await expect(legend.getByRole('button')).toHaveCount(2);

    // The wheel changes the width of the lines.
    await page.mouse.move(...await at(page, 0, 0.5, 0.5));
    await page.mouse.wheel(0, -100);
    await expect.poll(() => Number(param(page, 'lineWidth'))).toBeGreaterThan(1);
    await page.getByTestId('line-mode').getByRole('button', { name: 'Areas' }).click();
    await expect.poll(() => param(page, 'viz')).toBe('area');

    // A page that opens with this address looks the same.
    await page.mouse.move(2, 2);
    const link = page.url();
    await page.goto('about:blank');
    await open(page, link.slice(link.indexOf('?') + 1));
    await expect(page.getByTestId('line-mode').getByRole('button', { name: 'Areas' })).toHaveAttribute('aria-pressed', 'true');
    expect(param(page, 'x')).toBe(new URL(link).searchParams.get('x'));
    await page.getByTestId('line-reset-viewport').click();
    await expect.poll(() => param(page, 'x')).toBeNull();
    await expect(page.getByTestId('line-reset-viewport')).toBeDisabled();
  });
}

test('another renderer keeps the rows, the zoom, the filter and the selection', async ({ page }) => {
  test.skip(!hardware, 'Requires a WebGPU adapter.');
  await page.setViewportSize({ height: 900, width: 1440 });
  await open(page, 'renderer=webgl2');
  await drag(page, 1, [0.4, 0.5], [0.6, 0.52], 'left');
  await expect.poll(() => param(page, 'x')).not.toBeNull();
  await drag(page, 0, [0.2, 0.05], [0.4, 0.95], 'right');
  await expect.poll(() => selected(page)).toBeGreaterThan(1000);
  const [rows, x] = [await selected(page), param(page, 'x')];
  for (const renderer of ['WebGPU', 'WebGL2']) {
    await page.getByTestId('renderer-switch').getByRole('radio', { exact: true, name: renderer }).click();
    await expect(chart(page)).toHaveAttribute('data-renderer', `${renderer.toLowerCase()}-line`, { timeout: 30_000 });
    await expect(chart(page)).toHaveAttribute('data-render-state', 'ready');
    expect(await selected(page)).toBe(rows);
    expect(param(page, 'x')).toBe(x);
  }
});

/** Pixels that differ visibly. The page itself rounds a few of them differently each time. */
const countDifferent = (page: Page, left: string, right: string) => page.evaluate(async (pictures) => {
  const [a, b] = await Promise.all(pictures.map(async (picture) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${picture}`)).blob());
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height).data;
  }));
  return a!.reduce((count, value, index) => count + Number(Math.abs(value - b![index]!) > 16), 0);
}, [left, right]);

/** For `rest`, before the page opens. */
const watchDraws = (page: Page) => page.addInitScript(() => {
  const watch = (prototype: object, name: string) => {
    const draw = Reflect.get(prototype, name) as (...values: unknown[]) => void;
    Reflect.set(prototype, name, function (this: unknown, ...values: unknown[]) {
      document.documentElement.dataset.drawnAt = String(performance.now());
      draw.apply(this, values);
    });
  };
  for (const name of ['drawArrays', 'drawArraysInstanced', 'drawElements']) watch(WebGL2RenderingContext.prototype, name);
  if ('GPUQueue' in window) watch(GPUQueue.prototype, 'submit');
});

/** Waits until nothing was drawn for half a second. */
const rest = (page: Page) => page.waitForFunction(() => performance.now() - Number(document.documentElement.dataset.drawnAt) > 500);

test('lines without instances, as for a computer without a GPU, look the same', async ({ page }) => {
  test.skip(!hardware, 'Has no instances to compare with.');
  test.slow();
  await page.setViewportSize({ height: 900, width: 1440 });
  await watchDraws(page);
  const takeLooks = async (query: string) => {
    await open(page, query);
    await rest(page);
    const all = await look(page);
    // The lines stay as they are for a moving pointer.
    await page.keyboard.down('Shift');
    await page.mouse.move(...await at(page, 1, 0.5, 0.5));
    await page.mouse.move(...await at(page, 1, 0.52, 0.5), { steps: 3 });
    await expect.poll(async () => await look(page) === all, query).toBe(false);
    await page.mouse.move(2, 2);
    await page.keyboard.up('Shift');
    await rest(page);
    const looks = [all, await look(page)];
    if (!query.includes('turbines')) return looks;
    // Zooming moves an older image until the exact one is there. The wheel alone changes the width of the lines.
    for (const [isZoom, delta] of [[true, -120], [false, -120], [true, -120], [true, 120]] as const) {
      await page.mouse.move(...await at(page, 1, 0.4, 0.5));
      if (isZoom) await page.keyboard.down('Control');
      for (let step = 0; step < 4; step += 1) {
        await page.mouse.wheel(0, delta);
        // Two steps in one frame would become one.
        await page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => { requestAnimationFrame(done); }); }));
      }
      if (isZoom) await page.keyboard.up('Control');
      await page.mouse.move(2, 2);
      await rest(page);
      looks.push(await look(page));
    }
    return looks;
  };
  const queries = ['renderer=webgl2', 'renderer=webgl2&turbines=50'];
  const expected: string[][] = [];
  for (const query of queries) expected.push(await takeLooks(query));
  for (const step of [2, 3, 4, 5]) expect(await countDifferent(page, expected[1]![step - 1]!, expected[1]![step]!)).toBeGreaterThan(50_000);
  // A slow processor draws, and `readPixels` waits for it.
  await page.addInitScript(() => {
    const prototype = WebGL2RenderingContext.prototype;
    const { drawElements, getParameter, readPixels } = prototype;
    let waitMs = 0;
    prototype.getParameter = function (name: number): unknown {
      return name === this.RENDERER ? 'SwiftShader' : getParameter.call(this, name);
    };
    prototype.drawArraysInstanced = () => { throw new Error('There are instances.'); };
    prototype.drawElements = function (mode, count, type, offset) {
      waitMs += count * 0.0003;
      drawElements.call(this, mode, count, type, offset);
    };
    prototype.readPixels = function (...values: unknown[]) {
      const end = performance.now() + waitMs;
      while (performance.now() < end);
      waitMs = 0;
      (readPixels as (...values: unknown[]) => void).apply(this, values);
    };
  });
  for (const [index, query] of queries.entries()) {
    for (const [step, own] of (await takeLooks(query)).entries()) {
      expect(await countDifferent(page, own, expected[index]![step]!), `${query}, step ${step}`).toBe(0);
    }
  }
});

for (const renderer of RENDERERS) {
  test(`${renderer} draws 50 turbines and names their lines`, async ({ page }) => {
    // A browser without a GPU needs seconds for each image.
    test.slow();
    await page.setViewportSize({ height: 900, width: 1440 });
    await open(page, `renderer=${renderer}&turbines=50`);
    await expect(page.getByTestId('line-legend-wind')).toContainText('47 other turbines');
    await page.keyboard.down('Shift');
    await page.mouse.move(...await at(page, 1, 0.5, 0.5));
    await page.mouse.move(...await at(page, 1, 0.52, 0.5), { steps: 3 });
    await expect(page.getByTestId('line-tooltip')).toContainText(/Turbine \d+.*Power.*kW/u);
    await page.keyboard.up('Shift');
  });

  test(`${renderer} keeps the lines behind a moving pointer`, async ({ page }) => {
    test.slow();
    await page.setViewportSize({ height: 900, width: 1440 });
    await watchDraws(page);
    await open(page, `renderer=${renderer}&turbines=50`);
    // The image of many lines follows.
    await rest(page);
    const all = await look(page);
    await page.keyboard.down('Shift');
    // The first move draws the lines again, and the next ones only a picture of them.
    for (const x of [0.5, 0.52, 0.54]) {
      const before = await look(page);
      await page.mouse.move(...await at(page, 1, x, 0.5));
      await expect.poll(async () => await look(page) === before).toBe(false);
    }
    // Only the guides, the dots and the tooltip are new.
    const count = await countDifferent(page, await look(page), all);
    expect(count).toBeGreaterThan(500);
    expect(count).toBeLessThan(100_000);
    await page.mouse.move(2, 2);
    await page.keyboard.up('Shift');
    await expect.poll(async () => await countDifferent(page, await look(page), all)).toBe(0);
  });

  test(`${renderer} streams lines from this browser and from a server`, async ({ page }) => {
    test.setTimeout(90_000);
    await open(page, `renderer=${renderer}&webgpuData=stream-local`);
    await expect(chart(page)).toHaveAttribute('data-record-count', '1000000', { timeout: 60_000 });
    await expect(chart(page)).toHaveAttribute('data-render-state', 'ready');
    // A stream keeps its lines, so its legend has nothing to turn off.
    await expect(page.getByTestId('line-legend-row')).toContainText('Power');
    await expect(page.getByTestId('line-legend-row').getByRole('button')).toHaveCount(0);
    // Undo goes back to the whole month and not to the first rows.
    const labels = () => page.locator('.line-plot-overlay').first().locator('text').allTextContents();
    const month = await labels();
    expect(month.join()).toContain('2026-11-01');
    await drag(page, 1, [0.4, 0.5], [0.6, 0.52], 'left');
    await expect.poll(labels).not.toEqual(month);
    await page.mouse.click(...await at(page, 1, 0.5, 0.5), { button: 'middle' });
    await expect.poll(labels).toEqual(month);
    await open(page, `renderer=${renderer}&webgpuData=stream-function`);
    await expect(chart(page)).toHaveAttribute('data-record-count', '5000', { timeout: 40_000 });
  });
}

test.describe('on a phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { height: 844, width: 390 } });

  test('two scales leave the touch target free and the legend interactive', async ({ page }) => {
    await open(page, 'renderer=webgl2&axes=dual&theme=dark');
    await expect(page.getByTestId('line-legend-row')).toBeVisible();
    const button = page.getByTestId('line-legend-row').getByRole('button', { name: 'Power' });
    await button.tap();
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await page.touchscreen.tap(...await at(page, 0, 0.6, 0.6));
    await expect(page.getByTestId('line-tooltip')).toContainText('m/s');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  });

  test('the page fits and a tap shows the values', async ({ page }) => {
    await open(page, 'renderer=webgl2&theme=dark');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await expect(async () => {
      await page.touchscreen.tap(...await at(page, 1, 0.55, 0.5));
      await expect(page.getByTestId('line-tooltip')).toContainText('kW', { timeout: 500 });
    }).toPass();
    // The values of a hidden line do not stay.
    await page.getByTestId('line-legend-power').getByRole('button', { name: 'Power' }).tap();
    await expect(page.getByTestId('line-tooltip')).toHaveCount(0);
  });

  test('the names of 50 turbines leave the chart free', async ({ page }) => {
    test.slow();
    await open(page, 'renderer=webgl2&turbines=50');
    await expect(page.getByTestId('line-legend-row')).toContainText('47 other turbines');
    await expect(page.getByTestId('line-legend-wind')).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  });
});
