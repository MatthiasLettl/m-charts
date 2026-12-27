import { expect, test, type Page } from '@playwright/test';

import { serveHalves } from './halfServer.ts';

const count = async (page: Page) =>
  Number((await page.getByTestId('linked-count').innerText()).split(' ')[0]!.replaceAll(',', ''));
const open = async (page: Page, path: string) => {
  await page.goto(path);
  // For a moment, there can be two of them while more rows of a file take the place of the first ones.
  await expect(page.locator('main[data-charts="ready"]').first()).toBeVisible({ timeout: 40_000 });
};

test('a window moves through the time and shows its rows in every chart', async ({ page }) => {
  await open(page, '/explorer?renderer=webgl2&points=50000');
  await page.getByRole('button', { name: 'Play through' }).click();
  const panel = page.getByTestId('explorer-window');
  const range = page.getByTestId('explorer-window-range');

  // It moves by itself.
  await expect(panel.getByRole('button', { name: 'Pause' })).toBeVisible();
  const first = await range.innerText();
  await expect.poll(() => range.innerText()).not.toBe(first);
  await expect.poll(() => count(page)).toBeLessThan(25_000);
  await panel.getByRole('button', { name: 'Pause' }).click();
  const paused = await range.innerText();
  await page.waitForTimeout(200);
  expect(await range.innerText()).toBe(paused);

  // The slider moves it too, and a wider window has more rows.
  const slider = panel.getByRole('slider', { name: 'Place of the window' });
  await slider.fill('500');
  await expect(range).not.toHaveText(paused);
  const narrow = await count(page);
  expect(narrow).toBeGreaterThan(0);
  await panel.getByLabel('Width of the window').selectOption({ label: '25%' });
  await expect.poll(() => count(page)).toBeGreaterThan(narrow);

  // Another column starts at the same place. A range of categories would say nothing.
  await expect(panel.locator('option[value="zone"]')).toHaveCount(0);
  const before = await range.innerText();
  await panel.getByLabel('The window moves through').selectOption('distance');
  await expect(range).not.toHaveText(before);
  await expect(range).toHaveText(/^\d+ – \d+$/u);
  await expect(slider).toHaveValue('500');

  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toBeHidden();
  await expect.poll(() => count(page)).toBe(50_000);
});

test('the window filters together with the other filters', async ({ page }) => {
  await open(page, '/explorer?renderer=webgl2&points=50000');
  await page.getByRole('button', { name: 'Night rides' }).click();
  await expect.poll(() => count(page)).toBeLessThan(50_000);
  const night = await count(page);
  await page.getByRole('button', { name: 'Play through' }).click();
  await page.getByTestId('explorer-window').getByRole('button', { name: 'Pause' }).click();
  await expect.poll(() => count(page)).toBeLessThan(night);
  await page.getByTestId('explorer-window').getByRole('button', { name: 'Close' }).click();
  await expect.poll(() => count(page)).toBe(night);
});

test('100 million rows are only for strong devices with WebGPU', async ({ page }) => {
  test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Needs WebGPU.');
  await page.addInitScript(() => Object.defineProperty(navigator, 'hardwareConcurrency', { value: 12 }));
  const sample = page.getByLabel('Sample', { exact: true });
  await open(page, '/explorer?renderer=webgpu&points=5000');
  await expect(sample.locator('option[value="wind 100000000"]')).toHaveCount(1);
  await open(page, '/explorer?renderer=webgl2&points=5000');
  await expect(sample.locator('option[value="wind 25000000"]')).toHaveCount(1);
  await expect(sample.locator('option[value="wind 100000000"]')).toHaveCount(0);
});

test('more rows of a file keep the zoom, the selection, the filters and the window', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  const { close, host, sendRest } = await serveHalves();
  try {
    await open(page, `/explorer?renderer=webgl2&file=${encodeURIComponent(`http://${host}/my%20rides.csv`)}`);
    await expect(page.getByTestId('linked-count')).toHaveText([/^1\d\d,\d{3} of /u], { timeout: 25_000 });
    await expect(page.getByRole('status')).toContainText('Reading my rides.csv…');
    const drag = async (button: 'left' | 'right', from: number, to: number) => {
      const box = (await page.getByRole('region', { name: 'Distributions' }).locator('canvas').first().boundingBox())!;
      await page.mouse.move(box.x + box.width * from, box.y + box.height * 0.3);
      await page.mouse.down({ button });
      await page.mouse.move(box.x + box.width * to, box.y + box.height * 0.35, { steps: 5 });
      await page.mouse.up({ button });
    };
    const zoomed = page.getByRole('region', { name: 'Distributions' }).getByRole('button', { name: 'Reset zoom' });
    await page.getByLabel('Distribution 1').selectOption({ label: 'tip' });
    await expect(page.locator('main[data-charts="ready"]')).toBeVisible();

    // Only some of the tips, a part of these selected, and a closer look.
    await drag('right', 0.3, 0.8);
    await page.getByRole('button', { name: 'Show only these' }).click();
    await expect.poll(() => count(page)).toBeLessThan(110_000);
    await drag('right', 0.4, 0.6);
    await expect(page.getByTestId('explorer-selection')).toBeVisible();
    await drag('left', 0.35, 0.7);
    await expect(zoomed).toHaveCount(1);
    const [visible, selected] = [await count(page), Number.parseInt((await page.getByTestId('explorer-selection').innerText()).replaceAll(',', ''), 10)];
    const total = Number((await page.getByTestId('linked-count').innerText()).split(' ')[2]!.replaceAll(',', ''));

    sendRest();
    // One entry: the new charts have taken the place of the first ones.
    await expect(page.getByTestId('linked-count')).toHaveText([/ of 400,000 rows$/u], { timeout: 25_000 });
    await expect(page.locator('main[data-charts="ready"]')).toBeVisible();
    await expect(zoomed).toHaveCount(1);
    // The same shares of all rows.
    expect(await count(page) / 400_000).toBeCloseTo(visible / total, 2);
    const later = Number.parseInt((await page.getByTestId('explorer-selection').innerText()).replaceAll(',', ''), 10);
    expect(later / 400_000).toBeCloseTo(selected / total, 2);
    await expect(page.getByTestId('explorer-box-selected')).toHaveCount(1);
    await page.getByRole('button', { name: 'Clear all' }).click();
    await expect.poll(() => count(page)).toBe(400_000);
  } finally {
    close();
  }
});
