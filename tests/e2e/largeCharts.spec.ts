import { expect, test, type Page } from '@playwright/test';

test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'More than 100 million rows need WebGPU.');

/** Just enough rows for compact columns. */
const ROWS = 101_000_000;
const SMALL = ['1M', '10M', '25M', '100M'];
/** With a billion rows, the coordinates of a map and the order of a table take too much memory. */
const LARGE = (id: string) => (id === 'map' || id === 'table' ? ['250M'] : ['250M', '1B']);
const TOO_LARGE = 'This device does not have the memory for so many rows. Choose a smaller dataset.';

/** Where a drag selects rows, as parts of an area, where the page tells how many, and a filter of the panel. */
const CHARTS = [
  { area: 'canvas', count: '.selection-grid div:nth-child(2) dd', drag: [0.4, 0.7, 0.7, 0.95], filter: 'Accepted only', id: 'histogram' },
  { area: '.parallel-fast-axis-guide:last-child', count: '.selection-grid dd', drag: [0.5, 0.3, 0.5, 0.6], filter: 'Accepted only', id: 'parallel' },
  { area: 'canvas', count: '[data-testid="line-selected-count"]', drag: [0.3, 0.1, 0.7, 0.25], filter: null, id: 'line' },
  { area: 'canvas', count: '[data-testid="map-selected-count"]', drag: [0.4, 0.25, 0.7, 0.55], filter: 'Above 9 km', id: 'map' },
  { area: '[data-testid="table-histogram-distance"]', count: '[data-testid="table-selected-count"]', drag: [0.5, 0.3, 0.7, 0.5], filter: null, id: 'table' },
] as const;

async function open(page: Page, chart: string, search = '', rows = ROWS) {
  // The page offers so many rows only to strong computers.
  await page.addInitScript(() => Object.defineProperty(navigator, 'hardwareConcurrency', { value: 12 }));
  await page.goto(`/m-${chart}?points=${rows}${search}`);
}
const isReady = (page: Page, rows: number) => expect(page.locator(`[data-record-count="${rows}"] canvas`).first()).toBeVisible({ timeout: 30_000 });
const sizes = (page: Page) => page.getByRole('group', { name: /dataset size|^Rows$/u }).getByRole('button');

for (const { area, count, drag, filter, id } of CHARTS) {
  test(`${id} shows, filters and selects a table with compact columns`, async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('pageerror', ({ message }) => errors.push(message));
    await page.setViewportSize({ height: 900, width: 1440 });
    await open(page, id);
    await isReady(page, ROWS);
    await expect(sizes(page)).toHaveText([...SMALL, ...LARGE(id)]);

    const canvas = page.locator(`[data-record-count="${ROWS}"] canvas`).first();
    const box = (await page.locator(area).first().boundingBox())!;
    const [left, top, right, bottom] = drag;
    await page.mouse.move(box.x + box.width * left, box.y + box.height * top);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(box.x + box.width * right, box.y + box.height * bottom, { steps: 5 });
    await page.mouse.up({ button: 'right' });
    await expect(page.locator(count).first()).toHaveText(/^\d{1,2},\d{3},\d{3}$/u);

    if (filter !== null) {
      const button = page.getByTestId(`${id}-large-filters`).getByRole('button', { name: filter });
      const before = await canvas.screenshot();
      await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(async () => (await canvas.screenshot()).equals(before)).toBe(false);
    }

    // Small tables have all their columns again.
    await sizes(page).filter({ hasText: /^1M$/u }).click();
    await isReady(page, 1_000_000);
    await expect(page.getByTestId(`${id}-large-filters`)).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test(`${id} has no compact columns on WebGL2`, async ({ page }) => {
    await open(page, id, '&renderer=webgl2', 1_000);
    await expect(sizes(page)).toHaveText(SMALL);
  });

  test(`${id} tells when the memory is too small, and goes back`, async ({ page }) => {
    await page.addInitScript(() => {
      window.SharedArrayBuffer = new Proxy(SharedArrayBuffer, {
        construct(target, [bytes]: [number]) {
          if (bytes > 1e8) throw new RangeError('Array buffer allocation failed');
          return new target(bytes);
        },
      });
    });
    await open(page, id);
    await expect(page.getByRole('alert')).toContainText(TOO_LARGE);
    await sizes(page).filter({ hasText: /^1M$/u }).click();
    await isReady(page, 1_000_000);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
}
