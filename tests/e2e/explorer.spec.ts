import { expect, test, type Page } from '@playwright/test';

const RENDERERS = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1' ? ['webgl2', 'webgpu'] as const : ['webgl2'] as const;
const PARQUET = new URL('../unit/fixtures/table.parquet', import.meta.url).pathname;

const ready = (page: Page) => expect(page.locator('main[data-charts="ready"]')).toBeVisible({ timeout: 25_000 });
const open = async (page: Page, path = '/explorer?renderer=webgl2&points=5000') => {
  await page.goto(path);
  await ready(page);
};
const matches = async (page: Page) =>
  Number((await page.getByTestId('linked-count').innerText()).split(' ')[0]!.replaceAll(',', ''));
const panel = (page: Page, name: string) => page.getByRole('region', { name });

/** Drags over parts of a plot, given as shares of its width and height. */
async function drag(page: Page, name: string, from: readonly [number, number], to: readonly [number, number], button: 'left' | 'right', index = 0) {
  const box = (await panel(page, name).locator('canvas').nth(index).boundingBox())!;
  await page.mouse.move(box.x + box.width * from[0], box.y + box.height * from[1]);
  await page.mouse.down({ button });
  await page.mouse.move(box.x + box.width * to[0], box.y + box.height * to[1], { steps: 5 });
  await page.mouse.up({ button });
}

/** 400 measurements with a time, a category, a number with gaps and a column of texts. */
function createCsv(): string {
  const lines = ['time;place;height;note'];
  for (let row = 0; row < 400; row += 1) {
    const time = new Date(Date.UTC(2026, 0, 1, row)).toISOString();
    lines.push(`${time};${['North', 'South'][row % 2]};${row % 10 === 9 ? '' : `${row / 4}`.replace('.', ',')};text ${row}`);
  }
  return lines.join('\n');
}
const csvFile = () => ({ buffer: Buffer.from(createCsv()), mimeType: 'text/csv', name: 'heights.csv' });
const openFile = (page: Page, file: Parameters<ReturnType<Page['locator']>['setInputFiles']>[0]) =>
  page.locator('input[type="file"]').setInputFiles(file);

test('charts, quick filters and selections follow each other', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  await open(page);
  expect(await matches(page)).toBe(5000);
  await expect(page.getByTestId('explorer-sentence')).toBeVisible();
  const night = page.getByRole('button', { name: 'Night rides' });
  await night.click();
  await expect(night).toHaveAttribute('aria-pressed', 'true');
  const nightRides = await matches(page);
  expect(nightRides).toBeGreaterThan(100);
  expect(nightRides).toBeLessThan(2500);

  await drag(page, 'Fare by Distance', [0.45, 0.1], [0.9, 0.7], 'right');
  await expect.poll(() => matches(page)).toBeLessThan(nightRides);

  // The histograms filter each other, too.
  await expect(panel(page, 'Distributions').locator('canvas')).toHaveCount(3);
  const beforeHour = await matches(page);
  await drag(page, 'Distributions', [0.25, 0.25], [0.4, 0.6], 'right');
  await expect.poll(() => matches(page)).toBeLessThan(beforeHour);

  // A selection belongs to the columns it was made on. Another color keeps it.
  const selected = await matches(page);
  await page.getByLabel('Color', { exact: true }).selectOption('tip');
  await ready(page);
  await expect.poll(() => matches(page)).toBe(selected);
  await expect(page.getByRole('button', { name: 'Reset zoom' })).toHaveCount(0);
  await page.getByLabel('Distribution 1').selectOption('fare');
  await ready(page);
  await expect.poll(() => matches(page)).toBe(beforeHour);

  await night.click();
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect.poll(() => matches(page)).toBe(5000);
  await expect(page.getByRole('button', { name: 'Clear all' })).toBeDisabled();
});

test('every chart shows the chosen columns, zooms back and tells details', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  await open(page);
  await page.getByLabel('Vertical axis').selectOption('tip');
  await expect(panel(page, 'Tip by Distance')).toBeVisible();
  await ready(page);

  await page.getByRole('button', { name: 'Columns' }).click();
  await page.getByRole('checkbox', { name: 'Zone' }).check();
  await page.keyboard.press('Escape');
  await ready(page);
  await expect(panel(page, 'All values').locator('.parallel-fast-axis-label')).toHaveText(['Hour', 'Distance', 'Duration', 'Fare', 'Tip', 'Zone']);

  for (const [name, from, to] of [
    ['Tip by Distance', [0.3, 0.3], [0.6, 0.32]],
    ['Distributions', [0.3, 0.4], [0.6, 0.42]],
    ['All values', [0.2, 0.3], [0.2, 0.6]],
  ] as const) {
    const reset = panel(page, name).getByRole('button', { name: 'Reset zoom' });
    await expect(reset).toHaveCount(0);
    await drag(page, name, from, to, 'left');
    await expect(reset, name).toBeVisible();
    // A double click goes back one step, the button all the way.
    await page.mouse.dblclick(...await center(page, name));
    await expect(reset, name).toHaveCount(0);
    await drag(page, name, from, to, 'left');
    await reset.click();
    await expect(reset, name).toHaveCount(0);
  }

  const details = page.getByTestId('explorer-details');
  const bars = (await panel(page, 'Distributions').locator('canvas').first().boundingBox())!;
  await page.keyboard.down('Shift');
  await page.mouse.move(bars.x + bars.width * 0.45, bars.y + bars.height * 0.45, { steps: 3 });
  await expect(details).toContainText(/ h\s*\d+ simulated rides/u);
  await page.keyboard.up('Shift');
  await page.mouse.move(5, 5);
  await expect(details).toHaveCount(0);
});

async function center(page: Page, name: string): Promise<[number, number]> {
  const box = (await panel(page, name).locator('canvas').first().boundingBox())!;
  return [box.x + box.width * 0.45, box.y + box.height * 0.45];
}

test('charts survive many changes of the color', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { lostContexts: 0 });
    // Only charts that are still on the page reach the window.
    window.addEventListener('webglcontextlost', () => { (window as unknown as { lostContexts: number }).lostContexts += 1; }, true);
  });
  await open(page);
  for (let index = 0; index < 18; index += 1) {
    await page.getByLabel('Color', { exact: true }).selectOption(['tip', 'fare', 'zone'][index % 3]!);
    await ready(page);
  }
  expect(await page.evaluate(() => (window as unknown as { lostContexts: number }).lostContexts)).toBe(0);
});

test('charts start again as they were when the browser drops their contexts', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  await open(page);
  await drag(page, 'Fare by Distance', [0.3, 0.3], [0.6, 0.32], 'left');
  await drag(page, 'Distributions', [0.3, 0.4], [0.6, 0.42], 'left');
  await drag(page, 'All values', [0.2, 0.3], [0.2, 0.6], 'left');
  await expect(page.getByRole('button', { name: 'Reset zoom' })).toHaveCount(3);
  // Few rides, so that the bars need another height than without a selection.
  await drag(page, 'Fare by Distance', [0.3, 0.2], [0.5, 0.8], 'right');
  await expect.poll(() => matches(page)).toBeLessThan(1000);
  expect(await matches(page)).toBeGreaterThan(0);
  const main = page.locator('main');
  const before = await main.innerText();

  expect(await main.locator('canvas').evaluateAll((canvases) => canvases.filter((canvas) => {
    const gl = (canvas as HTMLCanvasElement).getContext('webgl2');
    if (gl === null) return false;
    (canvas as HTMLCanvasElement).dataset.dropped = 'true';
    gl.getExtension('WEBGL_lose_context')!.loseContext();
    return true;
  }).length)).toBeGreaterThanOrEqual(5);
  await expect(page.locator('canvas[data-dropped]')).toHaveCount(0);
  await ready(page);
  // Same axes, zoom buttons and number of rides.
  await expect.poll(() => main.innerText()).toBe(before);
  for (const [left, name] of [[2, 'Fare by Distance'], [1, 'Distributions'], [0, 'All values']] as const) {
    await page.mouse.dblclick(...await center(page, name));
    await expect(page.getByRole('button', { name: 'Reset zoom' }), name).toHaveCount(left);
  }
});

test('another number of rides starts with its own count', async ({ page }) => {
  await open(page, '/explorer?renderer=webgl2&points=5000');
  await page.evaluate(() => {
    history.pushState(null, '', '/explorer?renderer=webgl2&points=2000');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByTestId('linked-count')).toHaveText('2,000 of 2,000 simulated rides');
  await ready(page);
});

for (const renderer of RENDERERS) {
  test(`${renderer} draws times, categories and gaps of a CSV file`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', ({ message }) => errors.push(message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    await page.setViewportSize({ height: 900, width: 1280 });
    await open(page, `/explorer?renderer=${renderer}&points=5000`);
    await openFile(page, csvFile());
    await expect(page.getByTestId('explorer-file')).toHaveText(
      'heights.csv (18 KB) stays in this browser. Left out, because the charts need numbers, dates or a few repeated values: note.',
    );
    await ready(page);
    await expect(page.getByTestId('explorer-sentence')).toHaveCount(0);
    await expect(page.getByTestId('linked-count')).toHaveText('400 of 400 rows');
    await expect(panel(page, 'height by time')).toBeVisible();
    await expect(page.getByLabel('Color', { exact: true })).toHaveValue('c1');

    // The first half of the time. The other charts count its rows.
    await drag(page, 'height by time', [0.15, 0.06], [0.57, 0.83], 'right');
    await expect.poll(() => matches(page)).toBeLessThan(230);
    expect(await matches(page)).toBeGreaterThan(130);

    // Bars of a category.
    await page.getByRole('button', { name: 'Clear all' }).click();
    await page.getByLabel('Distribution 1').selectOption({ label: 'place' });
    await ready(page);
    await drag(page, 'Distributions', [0.22, 0.16], [0.5, 0.55], 'right');
    await expect.poll(() => matches(page)).toBe(200);

    await page.getByRole('button', { name: 'Back to the sample' }).click();
    await expect(page.getByTestId('linked-count')).toHaveText('5,000 of 5,000 simulated rides');
    await expect(page.getByTestId('explorer-sentence')).toBeVisible();
    await ready(page);
    expect(errors).toEqual([]);
  });
}

test('whole numbers get round axes, large ones stay apart, and the columns fit on the screen', async ({ page }) => {
  await page.setViewportSize({ height: 1180, width: 820 });
  await open(page);
  const lines = Array.from({ length: 480 }, (_, row) => `${1_700_000_000 + row},${row % 24},${1 + row % 5}`);
  await openFile(page, { buffer: Buffer.from(['time,hour,stars', ...lines].join('\n')), mimeType: 'text/csv', name: 'numbers.csv' });
  await expect(page.getByTestId('explorer-file')).toContainText('numbers.csv');
  await page.getByLabel('Distribution 1').selectOption({ label: 'hour' });
  await page.getByLabel('Distribution 2').selectOption({ label: 'stars' });
  await page.getByLabel('Distribution 3').selectOption({ label: 'time' });
  await ready(page);
  const ticks = (index: number) => panel(page, 'Distributions').locator('svg.histogram-fast-overlay').nth(index).locator('.histogram-fast-overlay-x-label');
  await expect(ticks(0)).toHaveText(['0', '6', '12', '18', '24']);
  await expect(ticks(1)).toHaveText(['1', '2', '3', '4', '5']);
  await expect(ticks(2)).toHaveText(['1700000000', '1700000500']);

  // The bar before the last one holds one hour, too.
  const hours = (await panel(page, 'Distributions').locator('canvas').first().boundingBox())!;
  const frame = (await panel(page, 'Distributions').locator('.histogram-fast-overlay-plot-frame').first().boundingBox())!;
  await page.keyboard.down('Shift');
  await page.mouse.move(frame.x + frame.width * 22.5 / 24, hours.y + hours.height * 0.4, { steps: 3 });
  await expect(page.getByTestId('explorer-details')).toHaveText('2220 rows');
  await page.keyboard.up('Shift');

  await page.getByRole('button', { name: 'Columns' }).click();
  await expect(page.getByRole('checkbox', { name: 'Row number' })).toBeInViewport({ ratio: 1 });
  await page.mouse.wheel(0, 200);
  await expect(page.getByRole('checkbox', { name: 'Row number' })).toBeHidden();

  // Some of the seconds. With single precision 128 of them would be one place.
  const axis = panel(page, 'All values').locator('.parallel-fast-axis-label', { hasText: 'time' });
  await axis.scrollIntoViewIfNeeded();
  const [label, plot] = [(await axis.boundingBox())!, (await panel(page, 'All values').locator('canvas').first().boundingBox())!];
  const x = label.x + 2;
  await page.mouse.move(x, plot.y + plot.height * 0.5);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(x, plot.y + plot.height * 0.56, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  await expect.poll(() => matches(page)).toBeLessThan(80);
  expect(await matches(page)).toBeGreaterThan(10);
});

test('a dropped Parquet file opens, and other files explain the problem', async ({ page }) => {
  await open(page);
  await openFile(page, { buffer: Buffer.from('PK\u0003\u0004 zip'), mimeType: '', name: 'sheet.xlsx' });
  await expect(page.getByRole('alert')).toContainText('Save the spreadsheet as CSV first.');
  await expect(page.getByTestId('linked-count')).toHaveText('5,000 of 5,000 simulated rides');

  await openFile(page, PARQUET);
  await expect(page.getByTestId('explorer-file')).toContainText('table.parquet');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByTestId('linked-count')).toHaveText('4 of 4 rows');
  await ready(page);

  const dropped = await page.evaluateHandle((text) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([text], 'dropped.csv'));
    return transfer;
  }, createCsv());
  await page.dispatchEvent('body', 'dragover', { dataTransfer: dropped });
  await expect(page.getByText('Drop a CSV or Parquet file')).toBeVisible();
  await page.dispatchEvent('body', 'drop', { dataTransfer: dropped });
  await expect(page.getByText('Drop a CSV or Parquet file')).toHaveCount(0);
  await expect(page.getByTestId('explorer-file')).toContainText('dropped.csv');
  await expect(page.getByTestId('linked-count')).toHaveText('400 of 400 rows');
  await ready(page);
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { height: 844, width: 390 } });

  test('the explorer starts with fewer rides, fits and has its links in the menu', async ({ page }) => {
    await open(page, '/explorer?renderer=webgl2&theme=dark');
    expect(await matches(page)).toBe(200_000);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await expect(page.getByRole('link', { name: 'Overview' })).toBeHidden();
    await page.getByRole('button', { name: 'Menu' }).tap();
    await expect(page.getByRole('radiogroup', { name: 'Renderer' })).toBeVisible();
    await page.getByRole('link', { name: 'Overview' }).tap();
    await expect(page).toHaveURL('/?theme=dark');
    await expect(page.getByRole('heading', { name: 'What m-charts does' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.getByRole('link', { name: 'Open the explorer' }).tap();
    await expect(page).toHaveURL('/explorer?theme=dark');
  });
});
