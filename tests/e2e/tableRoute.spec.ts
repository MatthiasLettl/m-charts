import { expect, test, type Page } from '@playwright/test';

const HEADER = 36;
const ROW = 28;
const errors = new WeakMap<Page, string[]>();

test.use({ actionTimeout: 10_000, permissions: ['clipboard-read', 'clipboard-write'], viewport: { height: 900, width: 1440 } });
test.beforeEach(({ page }) => {
  const messages: string[] = [];
  errors.set(page, messages);
  page.on('pageerror', ({ message }) => messages.push(message));
  page.on('console', (message) => { if (message.type() === 'error') messages.push(message.text()); });
});
test.afterEach(({ page }) => { expect(errors.get(page)).toEqual([]); });

const table = (page: Page) => page.getByTestId('table-route-host');
const open = async (page: Page, query: string) => {
  await page.goto(`/m-table?renderer=webgl2&${query}`);
  await expect(table(page)).toHaveAttribute('data-render-state', 'ready', { timeout: 40_000 });
};
const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);
const visible = async (page: Page) => Number((await page.getByTestId('table-visible-count').innerText()).split(' of ')[0]!.replaceAll(',', ''));
const selected = async (page: Page) => Number(await table(page).getAttribute('data-selected-count'));

/** The middle of a cell. Rows count from the first one that shows. */
async function cell(page: Page, columnId: string, row: number): Promise<[number, number]> {
  const host = (await table(page).boundingBox())!;
  const column = (await page.locator(`[data-column-id="${columnId}"]`).boundingBox())!;
  return [column.x + column.width / 2, host.y + HEADER + ROW * (row + 0.5)];
}
/** Without a sort or a filter. The header is the first row. */
const rowOf = (page: Page, ride: number) => page.locator(`[role=row][aria-rowindex="${ride + 1}"]`);
const firstRide = async (page: Page) => Number(await page.locator('[role=row][aria-rowindex]').nth(1).getAttribute('aria-rowindex')) - 1;
async function drag(page: Page, from: readonly [number, number], to: readonly [number, number], button: 'left' | 'right' = 'left') {
  await page.mouse.move(...from);
  await page.mouse.down({ button });
  await page.mouse.move(...to, { steps: 5 });
  await page.mouse.up({ button });
}
/** Over the bars, between two shares of their width. */
async function dragBars(page: Page, key: string, from: number, to: number, button: 'left' | 'right') {
  const box = (await page.getByTestId(`table-histogram-${key}`).locator('canvas').first().boundingBox())!;
  const y = box.y + box.height * 0.5;
  await drag(page, [box.x + box.width * from, y], [box.x + box.width * to, y], button);
}

for (const lang of ['en', 'de']) {
  test(`the ${lang} gesture guide shows the active left drag for each preset with or without cell selection`, async ({ page }) => {
    await open(page, `lang=${lang}`);
    const de = lang === 'de';
    const cells = page.getByTestId('table-cell-gestures');
    const guide = page.locator('.interaction-guide');
    await guide.locator('summary').click();
    const keys = (action: string) => guide.getByText(action, { exact: true }).locator('..').locator('kbd');
    const left = de ? 'Links ziehen' : 'Left drag';
    const shift = de ? 'Umschalt' : 'Shift';
    const zoom = keys(de ? 'In Zeilen zoomen' : 'Zoom into rows');
    const select = keys(de ? 'Zellen auswählen' : 'Select cells');
    const hint = guide.locator('li').filter({ hasText: de ? 'Genauer hinsehen' : 'Look closer' });
    await expect(zoom).toHaveText([left]);
    await expect(hint).not.toContainText(shift);
    await cells.check();
    await expect(zoom).toHaveCount(0);
    await expect(hint).toHaveCount(0);
    await expect(select).toHaveText([left]);
    await page.getByTestId('table-gestures').getByText(de ? 'Wie übliche Tabellen' : 'Like usual tables').click();
    await expect(zoom).toHaveText([shift, left]);
    await expect(hint).toContainText(shift);
    await expect(select).toHaveText([left]);
    await cells.uncheck();
    await expect(zoom).toHaveText([shift, left]);
    await expect(hint).toContainText(shift);
    await expect(keys(de ? 'Zeilen auswählen' : 'Select rows')).toHaveText([left]);
  });
}

test('cell gestures work with either preset and copy independently of selected rides', async ({ page }) => {
  await open(page, 'cells=on');
  const cells = page.getByTestId('table-cell-gestures');
  await expect(cells).toBeChecked();
  await drag(page, await cell(page, 'driver', 5), await cell(page, 'driver', 7), 'right');
  await drag(page, await cell(page, 'driver', 1), await cell(page, 'driver', 2));
  await expect(page.getByTestId('table-block-count')).toHaveText('1');
  await expect.poll(() => selected(page)).toBe(3);
  await page.getByRole('button', { exact: true, name: 'Copy selected cells' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/^[^\n\t]+\n[^\n\t]+$/u);
  await page.getByTestId('table-gestures').getByText('Like usual tables').click();
  await page.keyboard.down('Control');
  await drag(page, await cell(page, 'zone', 2), await cell(page, 'zone', 3));
  await page.keyboard.up('Control');
  await expect(page.getByTestId('table-block-count')).toHaveText('2');
  await page.getByRole('button', { exact: true, name: 'Copy selected rows' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/^Ride\t[^\n]+(\n[^\n]+){3}$/u);
  await cells.uncheck();
  await expect.poll(() => param(page, 'cells')).toBeNull();
  await expect(page.locator('[role=gridcell][aria-selected=true]')).toHaveCount(0);
  expect(await selected(page)).toBe(3);
});

test('a million rides zoom, select and copy, and the bars above filter and select them', async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, '');
  await expect(table(page)).toHaveAttribute('data-record-count', '1000000');
  await expect(page.getByTestId('table-visible-count')).toHaveText('1,000,000 of 1,000,000 rides');
  // The table has no choice of a renderer. The switch belongs to the histograms.
  const topBar = page.locator('.app-topbar');
  await expect(topBar.getByText('Canvas 2D')).toBeVisible();
  await expect(topBar.getByTestId('renderer-switch')).toHaveCount(0);
  await expect(page.getByTestId('renderer-switch')).toHaveAttribute('data-resolved-renderer', 'webgl2');

  // As in the charts, a left drag looks closer and a middle click goes back.
  await expect(rowOf(page, 1)).toBeAttached();
  await drag(page, await cell(page, 'driver', 2), await cell(page, 'driver', 6));
  await expect(rowOf(page, 1)).toHaveCount(0);
  await expect(rowOf(page, 3)).toBeAttached();
  expect(await visible(page)).toBe(1_000_000);
  await page.mouse.click(...await cell(page, 'driver', 1), { button: 'middle' });
  await expect(rowOf(page, 1)).toBeAttached();

  await drag(page, await cell(page, 'driver', 1), await cell(page, 'driver', 3), 'right');
  await expect.poll(() => selected(page)).toBe(3);
  await page.keyboard.press('Control+c');
  await expect(page.getByText('Copied 3 rows.')).toBeVisible();
  const lines = (await page.evaluate(() => navigator.clipboard.readText())).trim().split('\n');
  expect(lines.length).toBeGreaterThanOrEqual(3);

  // A left drag over the bars filters, a right drag selects.
  await dragBars(page, 'fare', 0.5, 0.7, 'left');
  await expect.poll(() => visible(page)).toBeLessThan(500_000);
  const filtered = await visible(page);
  expect(filtered).toBeGreaterThan(0);
  await dragBars(page, 'distance', 0.3, 0.6, 'right');
  await expect.poll(() => selected(page)).toBeGreaterThan(3);
  expect(await selected(page)).toBeLessThanOrEqual(filtered);
  expect(await visible(page)).toBe(filtered);
  await page.getByRole('button', { name: 'Clear all filters' }).click();
  await expect.poll(() => visible(page)).toBe(1_000_000);

  await page.getByLabel('Go to ride').fill('500000');
  await page.getByRole('button', { exact: true, name: 'Go' }).click();
  await expect(rowOf(page, 500_000)).toBeAttached();
  // Going back from a zoom returns to the ride.
  const first = await firstRide(page);
  await drag(page, await cell(page, 'driver', 2), await cell(page, 'driver', 6));
  await expect.poll(() => firstRide(page)).toBeGreaterThan(first);
  await page.mouse.click(...await cell(page, 'driver', 1), { button: 'middle' });
  await expect.poll(() => firstRide(page)).toBe(first);
  await expect(rowOf(page, 500_000)).toBeAttached();
  await page.getByLabel('Go to ride').fill('1000001');
  await page.getByRole('button', { exact: true, name: 'Go' }).click();
  await expect(page.getByText('This ride is hidden')).toBeVisible();
});

test('the header sorts and filters, a cell has a menu, and the link keeps the view', async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, '');
  await page.locator('[data-column-id="fare"]').click();
  await page.locator('[data-column-id="fare"]').click();
  await expect.poll(() => param(page, 'sort')).toBe('fare.desc');
  await expect(page.locator('[data-column-id="fare"]')).toHaveAttribute('aria-sort', 'descending');

  await page.getByRole('button', { name: 'Filter zones' }).click();
  await page.getByRole('checkbox', { name: 'City' }).uncheck();
  await page.keyboard.press('Escape');
  await expect.poll(() => visible(page)).toBeLessThan(1_000_000);
  const withoutCity = await visible(page);
  // The page draws this menu. The table only says where the cell is.
  await page.mouse.click(...await cell(page, 'zone', 0), { button: 'right' });
  await page.getByTestId('table-cell-menu').getByRole('button', { name: /^Only /u }).click();
  await expect.poll(() => visible(page)).toBeLessThan(withoutCity);
  expect(await selected(page)).toBe(0);

  await page.getByRole('checkbox', { name: 'Select all rows' }).click();
  await expect.poll(() => selected(page)).toBe(await visible(page));
  await page.getByRole('button', { name: 'Clear selection' }).click();

  // HTML of the page inside a cell.
  await page.getByRole('button', { name: /^Details of ride/u }).first().hover();
  await expect(page.getByTestId('table-ride-info')).toContainText('Average speed');

  await page.getByTestId('table-row-color').getByRole('button', { exact: true, name: 'Stripe' }).click();
  const edge = (await page.locator('[data-column-id="zone"]').boundingBox())!;
  await drag(page, [edge.x + edge.width - 1, edge.y + 18], [edge.x + edge.width + 39, edge.y + 18]);
  await expect.poll(() => param(page, 'columns')).toContain('zone:160');
  await page.getByRole('button', { name: 'All rows at a glance' }).click();
  await expect.poll(() => param(page, 'view')).toBe('overview');
  const link = new URL(page.url()).searchParams.toString();
  await open(page, link);
  await expect(page.getByRole('button', { name: 'Rows with text' })).toHaveAttribute('aria-pressed', 'true');
  expect(new URL(page.url()).searchParams.toString()).toContain('sort=fare.desc');
  expect(param(page, 'rowColor')).toBe('mark');
  expect((await page.locator('[data-column-id="zone"]').boundingBox())!.width).toBe(160);
  await page.getByTestId('table-reset-viewport').click();
  await expect(page.getByRole('button', { name: 'All rows at a glance' })).toBeVisible();
  expect(param(page, 'view')).toBeNull();
});

test('rules of the panel reach the bars, and clearing the filters keeps the other rules', async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, '');
  const panel = page.getByTestId('client-view-panel');
  const colors = page.getByTestId('table-row-color');
  const isPressed = (name: string) => expect(colors.getByRole('button', { exact: true, name })).toHaveAttribute('aria-pressed', 'true');
  /** Rows that the bars of the fares count. */
  const inBars = async () => Number(await page.getByTestId('table-histogram-fare').getAttribute('data-row-count'));
  await panel.getByText('Client data pipeline').click();
  await panel.getByTestId('client-filter-category').click();
  await expect.poll(() => visible(page)).toBeLessThan(200_000);
  const airport = await visible(page);
  await expect.poll(inBars).toBe(airport);
  // Filters of the page and of the panel combine.
  await dragBars(page, 'distance', 0.5, 0.6, 'left');
  await expect.poll(() => visible(page)).toBeLessThan(airport);
  await panel.getByText('Transformations', { exact: true }).click();
  await panel.getByTestId('client-transform-affine').click();
  await expect(panel).toContainText('linear-distance');
  await page.getByRole('button', { name: 'Clear all filters' }).click();
  await expect.poll(() => visible(page)).toBe(1_000_000);
  await expect.poll(inBars).toBe(1_000_000);
  await expect(panel).toContainText('linear-distance');
  await expect(panel).toContainText('0 filters');

  // A style of the panel is not the colors of the zones.
  await panel.getByText('Styles', { exact: true }).click();
  await panel.getByTestId('client-style-preset').click();
  await expect(panel).toContainText('1 style');
  await isPressed('Off');
  await colors.getByRole('button', { exact: true, name: 'Background' }).click();
  await expect(panel).toContainText('2 styles');
  await colors.getByRole('button', { exact: true, name: 'Off' }).click();
  await expect(panel).toContainText('1 style');
  await colors.getByRole('button', { exact: true, name: 'Background' }).click();
  // With the filter for a zone too, in either order. Switched off and on, the colors look the same again.
  await panel.getByTestId('client-filter-category').click();
  await expect.poll(() => visible(page)).toBe(airport);
  const rule = panel.getByRole('listitem').filter({ hasText: /^zone/u }).getByRole('checkbox');
  await rule.uncheck();
  await isPressed('Off');
  await rule.check();
  await isPressed('Background');
  await colors.getByRole('button', { exact: true, name: 'Off' }).click();
  await expect(panel).toContainText('1 style');
  await colors.getByRole('button', { exact: true, name: 'Text' }).click();
  await expect(panel).toContainText('2 styles');
  await panel.getByTestId('client-view-reset').click();
  await expect(panel).toContainText('0 styles');
  await isPressed('Off');
  await panel.getByText('Pipeline diagnostics and state').click();
  const state = JSON.parse(await page.evaluate(() => document.querySelector('[data-testid=client-view-state-json]')!.textContent!)) as Record<string, unknown>;
  const importRules = async (rules: Record<string, unknown>) => {
    await panel.getByLabel('Import client state JSON').fill(JSON.stringify({ ...state, ...rules }));
    await panel.getByRole('button', { name: 'Import state' }).click();
  };
  await importRules({ styles: [{ channels: { color: { op: 'constant', value: '#ff0000' } }, id: 'zone' }] });
  await isPressed('Text');
  await colors.getByRole('button', { exact: true, name: 'Background' }).click();
  await isPressed('Background');
  const json = panel.getByTestId('client-view-state-json');
  await expect(json).toContainText('#ff0000');
  // A filter with the id of the colors, and then conditions and channels that other colors must keep.
  await importRules({ filters: [{ id: 'zone', predicate: { field: 'fare', op: 'gt', value: 50 } }] });
  await isPressed('Off');
  await colors.getByRole('button', { exact: true, name: 'Background' }).click();
  await expect(json).toContainText('zone-1');
  const readStyles = async () => (JSON.parse((await json.textContent())!) as { styles: { channels: { color?: { values: object } }; id: string }[] }).styles;
  const [style] = await readStyles();
  await importRules({ styles: [{ ...style, channels: { ...style!.channels, opacity: { op: 'constant', value: 0.123 } }, when: { field: 'fare', op: 'gt', value: 77 } }] });
  await colors.getByRole('button', { exact: true, name: 'Text' }).click();
  await isPressed('Text');
  await expect.poll(async () => (await readStyles())[0]!.channels.color!.values).not.toEqual(style!.channels.color!.values);
  await expect(json).toContainText('0.123');
  await expect(json).toContainText('77');
  // Rules that only share an id with a button here neither block it nor belong to it.
  const other = (id: string) => ({ channels: { opacity: { op: 'constant', value: 0.5 } }, id });
  await importRules({ styles: [other('airport'), other('zone'), other('zone-1')] });
  await isPressed('Off');
  await panel.getByTestId('client-filter-category').click();
  await expect.poll(() => visible(page)).toBe(airport);
  await panel.getByTestId('client-filter-category').click();
  await expect(panel).toContainText('1 filter');
  await colors.getByRole('button', { exact: true, name: 'Stripe' }).click();
  await expect.poll(async () => (await readStyles()).map(({ id }) => id)).toEqual(['airport', 'zone', 'zone-1', 'zone-2']);
  await colors.getByRole('button', { exact: true, name: 'Off' }).click();
  await expect.poll(async () => (await readStyles()).map(({ id }) => id)).toEqual(['airport', 'zone', 'zone-1']);
  // The next import owns its rules, whatever the buttons used before.
  await importRules({ filters: ['airport', 'airport-1'].map((id) => ({ id, predicate: { field: 'fare', op: 'gt', value: 50 } })) });
  await expect(panel).toContainText('0 styles');
  await panel.getByTestId('client-filter-category').click();
  await expect(panel).toContainText('3 filters');
  await importRules({ filters: [{ id: 'tip', predicate: { field: 'tip', op: 'gt', value: 5 } }] });
  await expect(panel).toContainText('1 filter');
  await panel.getByTestId('client-filter-boolean').click();
  await expect(panel).toContainText('2 filters');
  await panel.getByTestId('client-filter-boolean').click();
  await expect(json).toContainText('tip-1');
  await expect(json).not.toContainText('tip-2');
  // A range changes its own filter.
  await panel.getByTestId('client-filter-range').click();
  await expect(panel).toContainText('3 filters');
  await panel.getByLabel('Client filter maximum').fill('99');
  await panel.getByTestId('client-filter-range').click();
  await expect(json).toContainText('"max": 99');
  await expect(panel).toContainText('3 filters');
  await importRules({});
  // Colors of the other choice, such as those of the other theme, become the ones that fit here.
  await colors.getByRole('button', { exact: true, name: 'Text' }).click();
  await expect(panel).toContainText('1 style');
  const [own] = await readStyles();
  const reversed = Object.fromEntries(Object.entries(style!.channels.color!.values).reverse());
  await importRules({ styles: [{ ...style, channels: { color: { ...style!.channels.color, values: reversed } } }] });
  await isPressed('Text');
  await expect.poll(async () => (await readStyles())[0]!.channels.color!.values).toEqual(own!.channels.color!.values);
});

test('only the selected rows stay, also in the bars', async ({ page }) => {
  await open(page, '');
  const keep = page.getByRole('button', { name: 'Only selected rows' });
  await expect(keep).toBeDisabled();
  await drag(page, await cell(page, 'driver', 1), await cell(page, 'driver', 3), 'right');
  await expect.poll(() => selected(page)).toBe(3);
  await keep.click();
  await expect.poll(() => visible(page)).toBe(3);
  await expect(page.getByTestId('table-histogram-fare')).toHaveAttribute('data-row-count', '3');
  await expect.poll(() => selected(page)).toBe(0);
  await page.getByRole('button', { name: 'Rows you picked' }).click();
  await expect.poll(() => visible(page)).toBe(1_000_000);
  await drag(page, await cell(page, 'driver', 1), await cell(page, 'driver', 3), 'right');
  await keep.click();
  await expect.poll(() => visible(page)).toBe(3);
  await page.getByRole('button', { name: 'Clear all filters' }).click();
  await expect.poll(() => visible(page)).toBe(1_000_000);
  await expect(page.getByRole('button', { name: 'Rows you picked' })).toHaveCount(0);
});

test('live rides arrive at the end, and scrolling away stops following them', async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, 'webgpuData=stream-local');
  await expect.poll(async () => Number(await table(page).getAttribute('data-record-count')), { timeout: 40_000 }).toBeGreaterThan(1_000_000);
  const count = async () => Number(await table(page).getAttribute('data-record-count'));
  const newest = async () => {
    const texts = await page.locator('[role=row] [role=gridcell]').allInnerTexts();
    return Math.max(...texts.map((text) => Number(text.replaceAll(',', ''))).filter(Number.isFinite));
  };
  await expect.poll(async () => await count() - await newest(), { timeout: 20_000 }).toBeLessThan(200);
  await page.mouse.move(...await cell(page, 'driver', 3));
  await page.mouse.wheel(0, -4000);
  const before = await count();
  await expect.poll(count, { timeout: 20_000 }).toBeGreaterThan(before);
  await page.getByTestId('table-reset-viewport').click();
  await expect.poll(async () => await count() - await newest(), { timeout: 20_000 }).toBeLessThan(200);
  // The same button also ends a zoom, and still follows the rows that come next.
  await drag(page, await cell(page, 'driver', 1), await cell(page, 'driver', 3));
  // The page lists the rows of the picture a moment after it is drawn.
  await expect(async () => {
    const zoomed = await newest();
    const arrived = await count();
    await expect.poll(count).toBeGreaterThan(arrived + 5);
    expect(await newest()).toBe(zoomed);
  }).toPass({ timeout: 20_000 });
  await page.getByTestId('table-reset-viewport').click();
  const resumed = await count();
  await expect.poll(count, { timeout: 20_000 }).toBeGreaterThan(resumed);
  await expect.poll(async () => await count() - await newest(), { timeout: 20_000 }).toBeLessThan(200);
});

test('a phone scrolls with a finger and keeps the page in its width', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { height: 844, width: 390 } });
  const page = await context.newPage();
  await open(page, '');
  const cdp = await context.newCDPSession(page);
  const box = (await table(page).boundingBox())!;
  const firstRow = () => page.locator('[role=row][aria-rowindex]').nth(1).getAttribute('aria-rowindex');
  await page.locator('[role=row][aria-rowindex]').nth(1).waitFor({ state: 'attached' });
  const before = Number(await firstRow());
  const touch = (type: 'touchEnd' | 'touchMove' | 'touchStart', y?: number, x = box.x + 150) =>
    cdp.send('Input.dispatchTouchEvent', { touchPoints: y === undefined ? [] : [{ x, y }], type });
  await touch('touchStart', box.y + 250);
  for (let step = 1; step <= 8; step += 1) await touch('touchMove', box.y + 250 - step * 20);
  await touch('touchEnd');
  await expect.poll(async () => Number(await firstRow())).toBeGreaterThan(before);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  // The wide handle for fingers leaves the button beside it alone.
  const button = page.getByRole('button', { name: /^Filter /u }).first();
  await touch('touchStart', box.y + 250, box.x + 340);
  for (let step = 1; step <= 8; step += 1) await touch('touchMove', box.y + 250, box.x + 340 - step * 25);
  await expect.poll(async () => (await button.boundingBox())!.x).toBeLessThan(330);
  // A finger that rests before it lifts leaves the table where it is, instead of the button gliding below the fixed column.
  await page.waitForTimeout(300);
  await touch('touchEnd');
  const isOwn = await button.evaluate((element) => {
    const { height, right, top } = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(right - 1, top + height / 2));
  });
  expect(isOwn).toBe(true);
  await context.close();
});
