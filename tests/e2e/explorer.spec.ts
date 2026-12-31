import { expect, test, type Page } from '@playwright/test';

import { answerMapTiles } from './basemapTiles.ts';
import { serveHalves } from './halfServer.ts';

const RENDERERS = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1' ? ['webgl2', 'webgpu'] as const : ['webgl2'] as const;
const PARQUET = new URL('../unit/fixtures/table.parquet', import.meta.url).pathname;

const ready = (page: Page) => expect(page.locator('main[data-charts="ready"]')).toBeVisible({ timeout: 25_000 });
const open = async (page: Page, path = '/explorer?renderer=webgl2&points=5000') => {
  await page.goto(path);
  await ready(page);
};
const matches = async (page: Page) =>
  Number((await page.getByTestId('linked-count').innerText()).split(' ')[0]!.replaceAll(',', ''));
const selected = async (page: Page) =>
  Number((await page.getByTestId('explorer-selection').innerText()).split(' ')[0]!.replaceAll(',', ''));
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

test('a selection marks the same rows in all charts, and filters hide them', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  await open(page);
  expect(await matches(page)).toBe(5000);
  await expect(page.getByTestId('explorer-sentence')).toBeVisible();
  await expect(panel(page, 'Distributions').locator('canvas')).toHaveCount(3);

  // Every chart selects, and nothing disappears.
  const boxes = page.getByTestId('explorer-box-selected');
  let before = 0;
  for (const [name, from, to] of [
    ['Fare by Distance', [0.5, 0.1], [0.9, 0.7]],
    ['Distributions', [0.35, 0.25], [0.5, 0.3]],
    ['All values', [0.252, 0.3], [0.252, 0.5]],
  ] as const) {
    await drag(page, name, from, to, 'right');
    await expect.poll(() => selected(page), name).not.toBe(before);
    before = await selected(page);
    expect(before, name).toBeGreaterThan(0);
    expect(before, name).toBeLessThan(5000);
    await expect(panel(page, name).getByTestId('explorer-box-selected'), name).toHaveCount(1);
    expect(await matches(page)).toBe(5000);
  }
  await expect(boxes).toHaveCount(1);

  // Shift adds rows. The box stays visible while it is dragged.
  const canvas = (await panel(page, 'Distributions').locator('canvas').first().boundingBox())!;
  await page.keyboard.down('Shift');
  await page.mouse.move(canvas.x + canvas.width * 0.7, canvas.y + canvas.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width * 0.85, canvas.y + canvas.height * 0.35, { steps: 4 });
  await expect(page.getByTestId('explorer-box-drag')).toHaveAttribute('data-action', 'select');
  // What a drag started as counts, also when the key is up first.
  await page.keyboard.up('Shift');
  await page.mouse.up();
  await expect(page.getByTestId('explorer-box-drag')).toHaveCount(0);
  await expect(boxes).toHaveCount(2);
  await expect.poll(() => selected(page)).toBeGreaterThan(before);

  // Another color keeps the selection, other columns drop their part of it.
  const both = await selected(page);
  await page.getByLabel('Color', { exact: true }).selectOption('tip');
  await ready(page);
  expect(await selected(page)).toBe(both);
  await page.getByLabel('Distribution 1').selectOption('fare');
  await ready(page);
  await expect.poll(() => selected(page)).toBe(before);

  // Only now rows disappear.
  await page.getByRole('button', { name: 'Show only these' }).click();
  await expect(page.getByTestId('explorer-selection')).toHaveCount(0);
  await expect.poll(() => matches(page)).toBe(before);
  const night = page.getByRole('button', { name: 'Night rides' });
  await night.click();
  await expect(night).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => matches(page)).toBeLessThan(before);
  await page.getByRole('button', { name: 'Show all rows again' }).click();
  await expect.poll(() => matches(page)).toBeGreaterThan(before / 10);
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect.poll(() => matches(page)).toBe(5000);
  await expect(page.getByRole('button', { name: 'Clear all' })).toBeDisabled();
});

test('dragging can select instead, Space draws a free shape and Escape clears', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  await open(page);
  const box = (await panel(page, 'Fare by Distance').locator('canvas').first().boundingBox())!;
  const at = (x: number, y: number) => [box.x + box.width * x, box.y + box.height * y] as const;
  const drawShape = async () => {
    await page.keyboard.down('Space');
    await page.mouse.move(...at(0.4, 0.3));
    await page.mouse.down();
    for (const [x, y] of [[0.7, 0.3], [0.7, 0.7], [0.4, 0.31]] as const) await page.mouse.move(...at(x, y), { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up('Space');
  };
  // Also while drags zoom. They do so again afterwards. The key neither scrolls the page nor presses a button.
  const night = page.getByRole('button', { name: 'Night rides' });
  await night.click();
  await page.setViewportSize({ height: 600, width: 1280 });
  await drawShape();
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await expect(night).toHaveAttribute('aria-pressed', 'true');
  // Also when the drag ends outside of the chart while the key repeats.
  await page.keyboard.down('Space');
  await page.mouse.move(...at(0.4, 0.3));
  await page.mouse.down();
  await page.keyboard.down('Space');
  await page.mouse.move(...at(1.2, 0.5), { steps: 4 });
  await page.keyboard.down('Space');
  await page.mouse.up();
  await page.keyboard.up('Space');
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await expect(night).toHaveAttribute('aria-pressed', 'true');
  await page.setViewportSize({ height: 900, width: 1280 });
  await expect.poll(() => selected(page)).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: 'Reset zoom' })).toHaveCount(0);
  await drag(page, 'Fare by Distance', [0.3, 0.2], [0.8, 0.8], 'left');
  await page.getByRole('button', { name: 'Reset zoom' }).click();
  await page.keyboard.press('Escape');

  // Escape also ends a drag that selects.
  await page.getByRole('radio', { name: 'Select' }).click();
  await page.mouse.move(...at(0.4, 0.3));
  await page.mouse.down();
  await page.mouse.move(...at(0.7, 0.7), { steps: 4 });
  await expect.poll(() => selected(page)).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await page.mouse.move(...at(0.8, 0.8), { steps: 4 });
  await page.mouse.up();
  await expect(page.getByTestId('explorer-box-drag')).toHaveCount(0);
  await expect(page.getByTestId('explorer-selection')).toHaveCount(0);

  await drag(page, 'Fare by Distance', [0.5, 0.1], [0.9, 0.7], 'left');
  await expect.poll(() => selected(page)).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: 'Reset zoom' })).toHaveCount(0);
  const rectangle = await selected(page);

  await drawShape();
  await expect.poll(() => selected(page)).not.toBe(rectangle);
  await expect(page.getByTestId('explorer-box-selected').locator('path').first()).toHaveAttribute('d', /L.*L.*L/u);

  // Escape closes the list of controls first.
  await page.getByRole('button', { name: 'Controls', exact: true }).click();
  await expect(page.getByText('A selection marks the same rows in all of them.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('A selection marks the same rows in all of them.')).toBeHidden();
  await expect(page.getByTestId('explorer-selection')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('explorer-selection')).toHaveCount(0);
});

for (const renderer of RENDERERS) {
  test(`${renderer} draws points, bubbles, a heat map and lines in the size that the wheel or a slider picks`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', ({ message }) => errors.push(message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    await page.setViewportSize({ height: 900, width: 1440 });
    await open(page, `/explorer?renderer=${renderer}&points=5000`);
    const canvas = panel(page, 'Fare by Distance').locator('canvas').first();
    const looks = new Set<string>();
    const look = async () => (await canvas.screenshot()).toString('base64');
    const expectNewLook = async (step: string) => {
      await expect.poll(async () => looks.has(await look()), step).toBe(false);
      looks.add(await look());
    };
    await expectNewLook('points');
    for (const [mode, size] of [
      ['Bubbles', 'Bubble size'], ['Heat map', 'Cell size'], ['Lines', 'Line width'], ['Points', 'Point size'],
    ] as const) {
      await page.getByRole('radio', { exact: true, name: mode }).click();
      if (mode !== 'Points') await expectNewLook(mode);
      // Only points and lines have the colors of a column, so the legend moves to the chart that still does.
      await expect(panel(page, mode === 'Points' || mode === 'Lines' ? 'Fare by Distance' : 'All values').getByText('Airport')).toBeVisible();
      await page.getByRole('button', { name: size }).click();
      for (let step = 0; step < 3; step += 1) await page.getByRole('slider', { name: size }).press('ArrowRight');
      await page.keyboard.press('Escape');
      await expectNewLook(size);
    }

    // The page fits, so the wheel is free. One step per notch.
    for (const [name, size, delta, value] of [
      ['Fare by Distance', 'Point size', -100, '4'], ['Distributions', 'Bar width', 100, '1'], ['All values', 'Line opacity', 100, '-1'],
    ] as const) {
      await page.mouse.move(...await center(page, name));
      await page.mouse.wheel(0, delta);
      const button = panel(page, name).getByRole('button', { name: size }).first();
      await button.click();
      await expect(page.getByRole('slider', { name: size }).first(), size).toHaveValue(value);
      await page.keyboard.press('Escape');
    }
    // Bubbles and cells tell how many rows they hold.
    await page.getByRole('radio', { name: 'Heat map' }).click();
    const box = (await canvas.boundingBox())!;
    await page.keyboard.down('Shift');
    await expect(async () => {
      await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.76);
      await page.mouse.move(box.x + box.width * 0.21, box.y + box.height * 0.75, { steps: 3 });
      await expect(page.getByTestId('explorer-details')).toContainText(/One of \d+ simulated rides here/u, { timeout: 500 });
    }).toPass();
    await page.keyboard.up('Shift');
    expect(errors).toEqual([]);
  });
}

test('the second sample starts with lines that select, filter and explain themselves like points', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1440 });
  await open(page);
  await page.getByLabel('Sample', { exact: true }).selectOption('wind 200000');
  await expect(page).toHaveURL(/sample=wind/u);
  await expect(page.getByTestId('linked-count')).toHaveText('200,000 of 200,000 simulated readings');
  await ready(page);
  const name = 'Power by Time';
  await expect(page.getByRole('radio', { exact: true, name: 'Lines' })).toBeChecked();

  await page.keyboard.down('Shift');
  const [x, y] = await center(page, name);
  await expect(async () => {
    await page.mouse.move(x, y);
    await page.mouse.move(x + 12, y, { steps: 3 });
    await expect(page.getByTestId('explorer-details')).toContainText(/Power\s*[\d,.]+ kW.*Time\s*2026-10-.*Turbine [ABC]/su, { timeout: 500 });
  }).toPass();
  await page.keyboard.up('Shift');

  // The zoom and the selection stay when points show the same rows.
  await drag(page, name, [0.3, 0.4], [0.6, 0.42], 'left');
  await drag(page, name, [0.4, 0.1], [0.6, 0.8], 'right');
  await expect.poll(() => selected(page)).toBeGreaterThan(1000);
  const before = await selected(page);
  await page.getByRole('radio', { name: 'Points' }).click();
  await ready(page);
  expect(await selected(page)).toBe(before);
  await expect(panel(page, name).getByRole('button', { name: 'Reset zoom' })).toBeVisible();
  await page.getByRole('radio', { exact: true, name: 'Lines' }).click();
  await ready(page);
  await page.getByRole('button', { name: 'Show only these' }).click();
  await expect.poll(() => matches(page)).toBe(before);
  await page.getByRole('button', { name: 'Clear all' }).click();
  await page.getByRole('button', { name: 'Hot gearbox' }).click();
  await expect.poll(() => matches(page)).toBeLessThan(100_000);
});

test('flights start on a map that zooms, selects and filters with the other charts', async ({ page }) => {
  await answerMapTiles(page);
  await page.setViewportSize({ height: 900, width: 1440 });
  await open(page, '/explorer?renderer=webgl2&sample=flights&points=200000');
  const name = 'Latitude by Longitude';
  await expect(page.getByRole('radio', { exact: true, name: 'Map' })).toBeChecked();
  await expect(panel(page, name).locator('.maplibregl-ctrl-attrib')).toContainText('OpenStreetMap');

  await drag(page, name, [0.4, 0.2], [0.65, 0.5], 'left');
  await expect(panel(page, name).getByRole('button', { name: 'Reset zoom' })).toBeVisible();
  await page.waitForTimeout(600);
  await drag(page, name, [0.3, 0.3], [0.7, 0.7], 'right');
  await expect.poll(() => selected(page)).toBeGreaterThan(1000);
  const before = await selected(page);
  expect(before).toBeLessThan(150_000);

  // Points have the same columns and rows, and other columns have no place on a map.
  await page.getByRole('radio', { name: 'Points' }).click();
  await ready(page);
  expect(await selected(page)).toBe(before);
  await expect(panel(page, name).getByRole('button', { name: 'Reset zoom' })).toBeVisible();
  await page.getByRole('radio', { exact: true, name: 'Map' }).click();
  await ready(page);
  expect(await selected(page)).toBe(before);
  await page.getByRole('button', { name: 'Show only these' }).click();
  await expect.poll(() => matches(page)).toBe(before);
  await page.getByRole('button', { name: 'Clear all' }).click();
  await page.getByRole('button', { name: 'Below 3 km' }).click();
  await expect.poll(() => matches(page)).toBeLessThan(100_000);
  await page.getByLabel('Horizontal axis').selectOption('altitude');
  await ready(page);
  await expect(page.getByRole('radio', { name: 'Points' })).toBeChecked();
  // The map goes back to its columns.
  await page.getByRole('radio', { exact: true, name: 'Map' }).click();
  await ready(page);
  await expect(panel(page, name)).toBeVisible();
});

test('a map selects across the antimeridian, with the box below the pointer', async ({ page }) => {
  await answerMapTiles(page);
  await page.setViewportSize({ height: 900, width: 1440 });
  await open(page, '/explorer?renderer=webgl2&sample=flights&points=200000');
  const name = 'Latitude by Longitude';
  // The page starts with more than one copy of the world, and this drag covers the edge of one.
  await drag(page, name, [0.05, 0.3], [0.35, 0.6], 'right');
  await expect.poll(() => selected(page)).toBeGreaterThan(1000);
  const before = await selected(page);
  const host = (await panel(page, name).locator('canvas').first().boundingBox())!;
  const boxes = await panel(page, name).getByTestId('explorer-box-selected').all();
  const places = await Promise.all(boxes.map((box) => box.boundingBox()));
  expect(places.some((place) => Math.abs(place!.x - host.x - host.width * 0.05) < 4 && Math.abs(place!.width - host.width * 0.3) < 8)).toBe(true);
  await page.keyboard.press('Escape');
  await drag(page, name, [0.35, 0.6], [0.05, 0.3], 'right');
  await expect.poll(() => selected(page)).toBe(before);
});

test('a file with places shows them as points first and on a map when asked', async ({ page }) => {
  const asked = await answerMapTiles(page);
  await page.setViewportSize({ height: 900, width: 1280 });
  await open(page);
  await openFile(page, {
    buffer: Buffer.from(['city,lat,lon', 'Zurich,47.37,8.54', 'Oslo,59.91,10.75', 'Lima,-12.05,-77.04'].join('\n')),
    mimeType: 'text/csv', name: 'cities.csv',
  });
  await expect(page.getByTestId('explorer-file')).toContainText('Choose Map to see the places on a map.');
  await ready(page);
  await expect(page.getByRole('radio', { name: 'Points' })).toBeChecked();
  expect(asked).toEqual([]);
  await page.getByRole('radio', { exact: true, name: 'Map' }).click();
  await ready(page);
  await expect(panel(page, 'lat by lon').locator('.maplibregl-canvas')).toBeVisible();
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  await drag(page, 'lat by lon', [0.02, 0.02], [0.98, 0.98], 'right');
  await expect.poll(() => selected(page)).toBe(3);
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

test('the rows of the last panel also show as a table that selects, sorts and follows the filters', async ({ page }) => {
  await page.setViewportSize({ height: 1300, width: 1280 });
  await open(page);
  const rows = panel(page, 'All values');
  await rows.getByRole('radio', { name: 'Table' }).click();
  const grid = rows.getByRole('grid');
  await expect(grid).toHaveAttribute('aria-rowcount', '5001');
  // The boxes come first.
  await drag(page, 'All values', [0.3, 0.3], [0.3, 0.6], 'right');
  await expect.poll(() => selected(page)).toBeGreaterThan(1);
  const marked = await selected(page);
  expect(await matches(page)).toBe(5000);
  await page.getByRole('button', { name: 'Show only these' }).click();
  await expect(grid).toHaveAttribute('aria-rowcount', String(marked + 1));
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(grid).toHaveAttribute('aria-rowcount', '5001');

  // A double click goes back one zoom step like everywhere, and leaves the selection alone.
  await drag(page, 'All values', [0.3, 0.3], [0.3, 0.6], 'right');
  await expect.poll(() => selected(page)).toBe(marked);
  const topRow = grid.locator('[role=row][aria-rowindex="2"]');
  await expect(topRow).toBeAttached();
  await drag(page, 'All values', [0.3, 0.3], [0.3, 0.6]);
  await expect(topRow).toHaveCount(0);
  await page.mouse.dblclick(...await center(page, 'All values'));
  await expect(topRow).toBeAttached();
  expect(await selected(page)).toBe(marked);
  // So a single click shows details.
  await page.mouse.click(...await center(page, 'All values'));
  await expect(page.getByTestId('explorer-details')).toContainText('Row ');
  expect(await selected(page)).toBe(marked);

  // The other charts mark their rows here too.
  await drag(page, 'Distributions', [0.35, 0.25], [0.5, 0.3], 'right');
  await expect.poll(() => selected(page)).toBeGreaterThan(marked);
  await rows.getByRole('columnheader').nth(2).click();
  await expect(rows.locator('[aria-sort="ascending"]')).toHaveCount(1);
  // The table keeps its order and place while the axes show.
  await page.mouse.move(...await center(page, 'All values'));
  await page.mouse.wheel(0, 2800);
  const firstRow = () => rows.locator('.table-plot-mirror [role=row]').first().getAttribute('aria-rowindex');
  await expect.poll(async () => Number(await firstRow())).toBeGreaterThan(50);
  const first = await firstRow();
  await rows.getByRole('radio', { name: 'Lines between axes' }).click();
  await expect(grid).toHaveCount(0);
  await rows.getByRole('radio', { name: 'Table' }).click();
  await expect(rows.locator('[aria-sort="ascending"]')).toHaveCount(1);
  await expect.poll(firstRow).toBe(first);
});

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
  // Few rides, so that the bars need another height than without a filter.
  await drag(page, 'Fare by Distance', [0.3, 0.2], [0.5, 0.8], 'right');
  await page.getByRole('button', { name: 'Show only these' }).click();
  await expect.poll(() => matches(page)).toBeLessThan(1000);
  expect(await matches(page)).toBeGreaterThan(0);
  await drag(page, 'Distributions', [0.3, 0.3], [0.8, 0.35], 'right');
  await expect(page.getByTestId('explorer-selection')).toBeVisible();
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
  // Same axes, zoom buttons, number of rides and selection.
  await expect.poll(() => main.innerText()).toBe(before);
  for (const [left, name] of [[2, 'Fare by Distance'], [1, 'Distributions'], [0, 'All values']] as const) {
    await page.mouse.dblclick(...await center(page, name));
    await expect(page.getByRole('button', { name: 'Reset zoom' }), name).toHaveCount(left);
  }
});

test('another number of rides starts with its own count', async ({ page }) => {
  await open(page, '/explorer?renderer=webgl2&points=5000');
  await page.getByLabel('Sample', { exact: true }).selectOption('rides 200000');
  await expect(page.getByTestId('linked-count')).toHaveText('200,000 of 200,000 simulated rides');
  // Computers without a GPU start with that many, so their URL names no number.
  await expect(page).not.toHaveURL(/points=5000/u);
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
    // Values that follow each other in time start as lines.
    await expect(page.getByRole('radio', { exact: true, name: 'Lines' })).toBeChecked();

    // The first half of the time. The other charts count its rows.
    await drag(page, 'height by time', [0.15, 0.06], [0.57, 0.83], 'right');
    await expect.poll(() => selected(page)).toBeLessThan(230);
    expect(await selected(page)).toBeGreaterThan(130);

    // Bars of a category.
    await page.getByRole('button', { name: 'Clear the selection' }).click();
    await page.getByLabel('Distribution 1').selectOption({ label: 'place' });
    await ready(page);
    await expect(panel(page, 'Distributions').getByRole('button', { name: 'Bar width' }).first()).toBeDisabled();
    await drag(page, 'Distributions', [0.22, 0.16], [0.5, 0.55], 'right');
    await expect.poll(() => selected(page)).toBe(200);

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
  await expect.poll(() => selected(page)).toBeLessThan(80);
  expect(await selected(page)).toBeGreaterThan(10);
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

test('the panel of the address stays open while a phone makes room for its keyboard', async ({ page }) => {
  await page.setViewportSize({ height: 300, width: 800 });
  await open(page);
  const address = page.getByLabel('Address of a CSV or Parquet file');
  await page.getByRole('button', { name: 'Open from a server' }).click();
  await address.fill('https://example.com/rides.csv');
  // Safari does this when the keyboard would cover the field, even though the panel does not move with the page.
  await page.evaluate(() => scrollTo(0, 80));
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(80);
  await expect(address).toBeInViewport({ ratio: 1 });
  // The page gets lower with a keyboard on the screen.
  await page.setViewportSize({ height: 120, width: 800 });
  await expect(address).toBeInViewport({ ratio: 1 });
  await expect(address).toHaveValue('https://example.com/rides.csv');
  // Without a field, the panel would only stand in the way.
  await page.setViewportSize({ height: 300, width: 800 });
  await address.blur();
  await page.evaluate(() => scrollTo(0, 90));
  await expect(address).toBeHidden();
});

test('a file on a server shows its first rows while the rest is on its way', async ({ page }) => {
  const { close, host, sendRest } = await serveHalves();
  try {
    await page.setViewportSize({ height: 900, width: 1280 });
    await open(page);
    const enter = async (address: string) => {
      await page.getByRole('button', { name: 'Open from a server' }).click();
      await page.getByLabel('Address of a CSV or Parquet file').fill(address);
      await page.getByRole('button', { exact: true, name: 'Open' }).click();
    };
    await enter(`http://${host}/missing.csv`);
    await expect(page.getByRole('alert')).toContainText('There is no file at this address.');
    await enter(`http://${host}/private.csv`);
    await expect(page.getByRole('alert')).toContainText('does not let other websites read its files');
    await expect(page.getByTestId('linked-count')).toHaveText('5,000 of 5,000 simulated rides');

    await enter(`http://${host}/my%20rides.csv`);
    await expect(page.getByRole('alert')).toHaveCount(0);
    const notes = page.getByTestId('explorer-file').first();
    await expect(notes).toContainText(`my rides.csv from ${host}. Shows the first`);
    // Most of the first half, in one layer.
    await expect(page.getByTestId('linked-count')).toHaveText([/^1\d\d,\d{3} of /u], { timeout: 25_000 });
    await ready(page);
    await expect(page.getByRole('status')).toContainText('Reading my rides.csv…');
    // They are charts like all others, and keep how somebody set them.
    await page.getByLabel('Distribution 1').selectOption({ label: 'tip' });
    await page.getByRole('radio', { exact: true, name: 'Heat map' }).check({ force: true });
    const place = (await panel(page, 'Distributions').boundingBox())!;
    sendRest();
    await expect(page.getByTestId('linked-count')).toHaveText(['400,000 of 400,000 rows'], { timeout: 25_000 });
    await ready(page);
    await expect(notes).toHaveText(`my rides.csv from ${host}.`);
    await expect(page.getByLabel('Distribution 1')).toHaveValue('c1');
    await expect(page.getByRole('radio', { exact: true, name: 'Heat map' })).toBeChecked();
    expect(await panel(page, 'Distributions').boundingBox()).toEqual(place);

    // The address of the page names the file. Another one closes it.
    await expect(page).toHaveURL(/file=http/u);
    await page.goBack();
    await expect(page.getByTestId('linked-count')).toHaveText('5,000 of 5,000 simulated rides');
    await expect(page.getByTestId('explorer-file')).toHaveCount(0);
  } finally {
    close();
  }
});

test('going back during a download ends it and shows the sample again', async ({ page }) => {
  const { close, host } = await serveHalves();
  try {
    await page.goto('/explorer?renderer=webgl2&points=5000');
    await ready(page);
    const enter = async (address: string) => {
      await page.getByRole('button', { name: 'Open from a server' }).click();
      await page.getByLabel('Address of a CSV or Parquet file').fill(address);
      await page.getByRole('button', { exact: true, name: 'Open' }).click();
    };
    await enter(`http://${host}/my%20rides.csv`);
    await expect(page.getByTestId('linked-count')).toHaveText([/^1\d\d,\d{3} of /u], { timeout: 25_000 });
    await expect(page.getByRole('status')).toContainText('Reading my rides.csv…');
    await page.goBack();
    await expect(page.getByTestId('linked-count')).toHaveText('5,000 of 5,000 simulated rides');
    await expect(page.getByText('Reading my rides.csv…')).toHaveCount(0);

    // Neither does a problem stay without its file.
    await enter(`http://${host}/missing.csv`);
    await expect(page.getByRole('alert')).toContainText('There is no file at this address.');
    await page.goBack();
    await expect(page.getByRole('alert')).toHaveCount(0);
  } finally {
    close();
  }
});

test('later rows of a file can take a column away and bring another one', async ({ page }) => {
  // In the second half every place is another text, which no chart can show. The weight starts after the 3.9 MB that show first,
  // but within the 4.2 MB that decide what a column holds.
  const { close, host, sendRest } = await serveHalves('id,tip,weight,place,note', (row) =>
    `${1_000_000 + row},${10 + row % 80},${row < 120_500 ? '' : row % 31},${row < 200_000 ? ['a', 'b'][row % 2] : `text ${row}`},the same every time`);
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  try {
    await page.goto(`/explorer?renderer=webgl2&points=5000&file=http://${host}/my%2520rides.csv`);
    await expect(page.getByTestId('linked-count')).toHaveText([/^\d+,\d{3} of \d+,\d{3} rows/u], { timeout: 25_000 });
    await ready(page);
    await expect(page.getByLabel('Color', { exact: true })).toHaveValue('c3');
    await expect(page.getByTestId('explorer-file')).toContainText('repeated values: weight.');
    sendRest();
    await expect(page.getByTestId('linked-count')).toHaveText(['400,000 of 400,000 rows'], { timeout: 25_000 });
    await ready(page);
    await expect(page.getByTestId('explorer-file')).toContainText('repeated values: place.');
    await expect(page.getByLabel('Color', { exact: true })).toHaveValue('');
    await expect(page.getByLabel('Vertical axis')).toHaveValue('c2');
    expect(errors).toEqual([]);
  } finally {
    close();
  }
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { height: 844, width: 390 } });

  test('the explorer starts with fewer rides, fits and has its links in the menu', async ({ page }) => {
    // The emulation does not always have a coarse pointer.
    await page.addInitScript(() => {
      const { matchMedia } = window;
      window.matchMedia = (query) => matchMedia.call(window, query === '(pointer: coarse)' ? 'all' : query);
    });
    await open(page, '/explorer?renderer=webgl2&theme=dark');
    expect(await matches(page)).toBe(200_000);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await expect(page.getByRole('link', { name: 'Overview' })).toBeHidden();

    // Fewer rides, as this also runs without a GPU.
    await open(page, '/explorer?renderer=webgl2&theme=dark&points=20000');

    // Filters wait behind a button, which says how many are on.
    await page.getByRole('button', { name: 'Filters' }).tap();
    await page.getByRole('button', { name: 'Night rides' }).tap();
    await expect(page.getByRole('button', { name: 'Filters (1)' })).toBeVisible();
    await expect.poll(() => matches(page)).toBeLessThan(10_000);
    await page.getByRole('button', { name: 'Clear all' }).tap();
    await page.keyboard.press('Escape');

    // One finger selects sideways, and what to do with the rows stays in reach.
    await page.getByText('Select', { exact: true }).tap();
    const client = await page.context().newCDPSession(page);
    const swipe = async (name: string, from: readonly [number, number], to: readonly [number, number], holdMs = 0) => {
      const canvas = panel(page, name).locator('canvas').first();
      await canvas.scrollIntoViewIfNeeded();
      const box = (await canvas.boundingBox())!;
      const touch = (type: 'touchEnd' | 'touchMove' | 'touchStart', part = 0) => client.send('Input.dispatchTouchEvent', {
        touchPoints: type === 'touchEnd' ? [] : [{
          x: box.x + box.width * (from[0] + (to[0] - from[0]) * part), y: box.y + box.height * (from[1] + (to[1] - from[1]) * part),
        }],
        type,
      });
      await touch('touchStart');
      await page.waitForTimeout(holdMs);
      for (const part of [0.25, 0.5, 0.75, 1]) await touch('touchMove', part);
      await touch('touchEnd');
    };
    await swipe('Distributions', [0.4, 0.5], [0.6, 0.5]);
    await expect.poll(() => selected(page)).toBeGreaterThan(0);
    await expect(page.getByRole('button', { name: 'Show only these' })).toBeInViewport({ ratio: 1 });
    await page.getByRole('button', { name: 'Clear the selection' }).tap();

    // The lines have vertical axes, so there the page asks for a hold first.
    await swipe('All values', [0.5, 0.3], [0.5, 0.6], 700);
    await expect.poll(() => selected(page)).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Clear the selection' }).tap();
    await page.evaluate(() => scrollTo(0, 0));

    // Details stay on the screen, wherever the finger is.
    await page.getByRole('radio', { name: 'Heat map' }).click();
    const cells = (await panel(page, 'Fare by Distance').locator('canvas').first().boundingBox())!;
    const details = page.getByTestId('explorer-details');
    for (const scrolled of [0, Math.round(cells.y + cells.height * 0.52) - 110]) {
      await page.evaluate((y) => scrollTo(0, y), scrolled);
      await expect(async () => {
        await page.touchscreen.tap(195, cells.y + cells.height * 0.52 - scrolled);
        await expect(details).toBeInViewport({ ratio: 1, timeout: 500 });
      }).toPass();
    }
    // A phone on its side has no room above or below.
    await page.setViewportSize({ height: 320, width: 667 });
    const tapCell = () => expect(async () => {
      await page.evaluate(() => scrollTo(0, 0));
      const wide = (await panel(page, 'Fare by Distance').locator('canvas').first().boundingBox())!;
      await page.evaluate((y) => scrollTo(0, y), Math.round(wide.y + wide.height * 0.52) - 204);
      await page.touchscreen.tap(wide.x + wide.width / 2, 204);
      await expect(details).toBeInViewport({ ratio: 1, timeout: 500 });
    }).toPass();
    await tapCell();
    // They close when a finger starts something else, and leave the buttons of a selection free.
    await swipe('Fare by Distance', [0.4, 0.4], [0.7, 0.6]);
    await expect(details).toHaveCount(0);
    await expect.poll(() => selected(page)).toBeGreaterThan(0);
    await tapCell();
    const { height, y } = (await details.boundingBox())!;
    expect(y + height).toBeLessThan((await page.getByTestId('explorer-selection').boundingBox())!.y);
    await page.getByRole('button', { name: 'Clear the selection' }).tap();
    await page.setViewportSize({ height: 844, width: 390 });
    // They tell about rows as they were drawn.
    await page.getByRole('radio', { name: 'Points' }).click();
    await expect(details).toHaveCount(0);
    await page.evaluate(() => scrollTo(0, 0));

    await page.getByRole('button', { name: 'Menu' }).tap();
    // The choices have the room they need.
    const renderers = page.getByRole('radiogroup', { name: 'Renderer' });
    expect((await renderers.boundingBox())!.width).toBeGreaterThan(200);
    await expect(renderers).toBeInViewport({ ratio: 1 });
    await page.getByRole('link', { name: 'Overview' }).tap();
    await expect(page).toHaveURL('/?theme=dark');
    await expect(page.getByRole('heading', { name: 'What m-charts does' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.getByRole('link', { name: 'Open the explorer' }).first().tap();
    await expect(page).toHaveURL('/explorer?theme=dark');
  });
});

for (const renderer of RENDERERS) {
  test(`workers make the colors of many rows on ${renderer}, and the charts before stay until then`, async ({ page }) => {
    await page.setViewportSize({ height: 900, width: 1280 });
    await open(page, `/explorer?renderer=${renderer}&points=1200000`);
    // The plot is another one with every color, but its place stays.
    const clip = (await panel(page, 'Fare by Distance').locator('canvas').first().boundingBox())!;
    const chart = () => page.screenshot({ clip });
    const pictures = [await chart()];
    for (const color of ['Fare', 'Tip', null]) {
      const select = page.getByLabel('Color', { exact: true });
      const index = color === null ? 0 : await select.evaluate((element, name) => [...(element as HTMLSelectElement).options].findIndex(({ text }) => text.startsWith(name)), color);
      await select.selectOption({ index });
      await expect.poll(async () => {
        await ready(page);
        const picture = await chart();
        return pictures.some((before) => before.equals(picture));
      }).toBe(false);
      pictures.push(await chart());
    }
    await expect(page.getByText('This chart could not start')).toHaveCount(0);
  });
}
