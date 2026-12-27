import { expect, test, type Page } from '@playwright/test';

const CHARTS = [
  { chart: 'scatter', channels: ['color', 'size', 'shape', 'rotation', 'opacity'] },
  { chart: 'line', channels: ['color', 'size', 'opacity'] },
  { chart: 'histogram', channels: ['color', 'opacity'] },
  { chart: 'parallel', channels: ['color', 'opacity'] },
  { chart: 'map', channels: ['color', 'opacity'] },
  { chart: 'table', channels: ['color', 'opacity'] },
] as const;
const ROWS = 200_000;
const open = async (page: Page, chart: string, query = '') => {
  await page.goto(`/m-${chart}?points=${ROWS}${query}`);
  await expect(page.getByTestId('formula-panel')).toBeVisible({ timeout: 30_000 });
};
const getShownRows = async (page: Page) => Number((await page.getByTestId('formula-rows').innerText()).split(' of ')[0]!.replaceAll(',', ''));

for (const { chart, channels } of CHARTS) {
  test(`${chart}: formulas give every row its look, and a slider changes them`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', ({ message }) => errors.push(message));
    await open(page, chart, '&formulas=1');
    for (const channel of channels) await expect(page.getByTestId(`formula-${channel}`)).not.toHaveValue('');
    await expect(page.getByTestId('formula-panel').getByRole('alert')).toHaveCount(0);
    await expect.poll(() => getShownRows(page)).toBeLessThan(ROWS);

    await page.getByTestId('formula-filter-1').fill('b > 0.5');
    await expect.poll(() => getShownRows(page)).toBe(0);
    await page.getByTestId('formula-slider-b').fill('0.9');
    await expect.poll(() => getShownRows(page)).toBeGreaterThan(ROWS / 4);

    await page.getByTestId('formula-panel').getByRole('button', { name: 'Remove all' }).click();
    await expect(page.getByTestId('formula-everything')).toBeVisible();
    expect(new URL(page.url()).searchParams.has('formulas')).toBe(false);
    expect(errors).toEqual([]);
  });
}

test('an unfinished formula says what is missing and leaves the chart as it is', async ({ page }) => {
  await open(page, 'scatter');
  await page.getByRole('button', { name: 'Write my own' }).click();
  await expect(page.getByTestId('formula-rows')).toHaveText('200,000 of 200,000 rows');
  await page.getByRole('button', { name: 'Add: Show only rows where' }).click();
  await page.getByTestId('formula-filter-1').fill('signal > 60');
  await expect.poll(() => getShownRows(page)).toBeLessThan(ROWS);
  const shown = await getShownRows(page);
  await page.getByTestId('formula-filter-1').fill('signal > ');
  await expect(page.getByTestId('formula-panel').getByRole('alert')).toHaveText('The formula is not finished.');
  expect(await getShownRows(page)).toBe(shown);
  await page.getByTestId('formula-filter-1').fill('signl > 60');
  await expect(page.getByTestId('formula-panel').getByRole('alert')).toHaveText('There is no column or function called signl.');
  await page.getByTestId('formula-filter-1').fill('signal > 1 / 0');
  await expect(page.getByTestId('formula-panel').getByRole('alert')).toHaveText('A calculation without columns has no result, such as 1 / 0.');
  await page.getByTestId('formula-filter-1').fill(`${'wave('.repeat(40)}signal${')'.repeat(40)} > 0`);
  await expect(page.getByTestId('formula-panel').getByRole('alert')).toHaveText('The formula is too long.');
  expect(await getShownRows(page)).toBe(shown);
});

test('formulas that a chart cannot follow are explained, and the next ones work again', async ({ page }) => {
  await page.addInitScript(() => {
    // Without memory for the results.
    window.SharedArrayBuffer = new Proxy(SharedArrayBuffer, {
      construct(target, values, newTarget) {
        if ((window as unknown as { isFull?: boolean }).isFull) throw new RangeError('Array buffer allocation failed');
        return Reflect.construct(target, values, newTarget) as object;
      },
    });
  });
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  await open(page, 'scatter');
  await page.getByRole('button', { name: 'Write my own' }).click();
  await page.getByRole('button', { name: 'Add: Show only rows where' }).click();
  await page.evaluate(() => { Object.assign(window, { isFull: true }); });
  await page.getByTestId('formula-filter-1').fill('signal > 60');
  await expect(page.getByTestId('formula-failed')).toHaveText('The chart could not follow the formulas, so it stays as it was.');
  await expect(page.getByTestId('formula-rows')).toHaveText('200,000 of 200,000 rows');
  await page.evaluate(() => { Object.assign(window, { isFull: false }); });
  await page.getByTestId('formula-filter-1').fill('signal > 61');
  await expect.poll(() => getShownRows(page)).toBeLessThan(ROWS);
  await expect(page.getByTestId('formula-failed')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a slider plays until somebody stops it', async ({ page }) => {
  await open(page, 'line', '&formulas=1');
  const slider = page.getByTestId('formula-slider-a');
  await page.getByRole('button', { name: 'Play a' }).click();
  await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(0.03);
  await page.getByRole('button', { name: 'Stop a' }).click();
  const value = await slider.inputValue();
  await page.waitForTimeout(300);
  expect(await slider.inputValue()).toBe(value);
});

test('the legend of the map hides while formulas color the flights', async ({ page }) => {
  await open(page, 'map', '&basemap=none');
  await expect(page.getByTestId('map-legend')).toBeVisible();
  await page.getByRole('button', { name: 'Write my own' }).click();
  await expect(page.getByTestId('map-legend')).toBeHidden();
  await page.getByTestId('formula-color').fill('');
  await expect(page.getByTestId('map-legend')).toBeVisible();
  await page.getByTestId('formula-color').fill('speed / 900');
  await expect(page.getByTestId('map-legend')).toBeHidden();
  await page.getByTestId('formula-panel').getByRole('button', { name: 'Remove all' }).click();
  await expect(page.getByTestId('map-legend')).toBeVisible();
});

for (const cores of [4, 12]) {
  test(`with ${cores} cores the preset ${cores < 8 ? 'keeps the rows' : 'starts with 10 million rows'}`, async ({ page }) => {
    test.skip(cores > 4 && process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Computers without a GPU keep their rows too.');
    await page.addInitScript((count) => Object.defineProperty(navigator, 'hardwareConcurrency', { value: count }), cores);
    await open(page, 'table');
    await page.getByTestId('formula-everything').click();
    await expect(page.getByTestId('formula-rows')).toHaveText(cores < 8 ? /of 200,000 rows$/u : /of 10,000,000 rows$/u, { timeout: 25_000 });
  });
}
