import { expect, test, type Page } from '@playwright/test';

test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'More than 100 million rows need WebGPU.');

/** Just enough rows for compact columns. */
const ROWS = 101_000_000;
const TOO_LARGE = 'This device does not have the memory for so many rows. Choose a smaller dataset.';
const open = async (page: Page, search = '', rows = ROWS) => {
  // The page offers so many rows only to strong computers.
  await page.addInitScript(() => Object.defineProperty(navigator, 'hardwareConcurrency', { value: 12 }));
  await page.goto(`/m-scatter?points=${rows}${search}`);
};
const isReady = (page: Page, rows: number) => expect(page.locator(`[data-record-count="${rows}"] canvas`).first()).toBeVisible({ timeout: 30_000 });
const sizes = (page: Page) => page.getByTestId('scatter-webgpu-dataset-size');

test('a table with compact columns shows, filters and selects its rows', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', ({ message }) => errors.push(message));
  await open(page, '&xMode=index');
  await isReady(page, ROWS);
  await expect(sizes(page).getByRole('button')).toHaveText(['1M', '10M', '25M', '100M', '101M', '250M', '1B']);
  // The time is the only order that the table has.
  await expect(page.getByTestId('scatter-fast-x-axis')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'X index' })).toBeDisabled();

  const canvas = page.getByTestId('scatter-fast-webgpu-canvas');
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  const selected = page.locator('.selection-grid dd').first();
  await expect(selected).toHaveText(/^\d{1,2},\d{3},\d{3}$/u);
  // A list of the rows would take as long as it is.
  await expect(page.getByRole('button', { name: 'Copy selected IDs' })).toHaveCount(0);

  const accepted = page.getByTestId('scatter-large-filters').getByRole('button', { name: 'Accepted only' });
  const before = await canvas.screenshot();
  await accepted.click();
  await expect(accepted).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await canvas.screenshot()).equals(before)).toBe(false);
  await page.getByRole('button', { name: 'Clear selection' }).click();
  await expect(selected).toHaveText('0');
  await accepted.click();
  await expect(accepted).toHaveAttribute('aria-pressed', 'false');

  await page.getByTestId('formula-everything').click();
  const shown = page.getByTestId('formula-rows');
  await expect(shown).toHaveText(/^\d{1,2},\d{3},\d{3} of 101,000,000 rows$/u, { timeout: 20_000 });
  const mixed = await canvas.screenshot();
  await page.getByTestId('formula-slider-b').fill('0.9');
  await expect.poll(async () => (await canvas.screenshot()).equals(mixed)).toBe(false);
  await expect(page.getByRole('alert')).toHaveCount(0);

  // Small tables have all their columns and their panels again.
  await sizes(page).getByRole('button', { exact: true, name: '1M' }).click();
  await isReady(page, 1_000_000);
  await expect(page.getByTestId('scatter-large-filters')).toHaveCount(0);
  await expect(page.getByTestId('scatter-client-view-panel')).toBeVisible();
  await expect(page.getByTestId('formula-panel')).toBeVisible();
  expect(errors).toEqual([]);
});

for (const search of ['&renderer=webgl2', '&tables=multi', '&webgpuData=stream-local']) {
  test(`compact columns are not for ${search.slice(1)}`, async ({ page }) => {
    await open(page, search, 1_000);
    await expect(sizes(page).getByRole('button')).toHaveText(['1K', '1M', '10M', '25M', '100M']);
  });
}

test('formulas are only there with memory for the look of every row', async ({ page }) => {
  await page.addInitScript(() => {
    const { createBuffer, popErrorScope } = GPUDevice.prototype;
    const full = new WeakSet<GPUDevice>();
    GPUDevice.prototype.createBuffer = function (descriptor) {
      // Four bytes for each of 250 million rows.
      if (descriptor.size >= 1e9) full.add(this);
      return createBuffer.call(this, descriptor);
    };
    GPUDevice.prototype.popErrorScope = async function () {
      const error = await popErrorScope.call(this);
      return full.has(this) ? new GPUOutOfMemoryError('No memory left.') : error;
    };
  });
  await open(page, '&formulas=1');
  await isReady(page, ROWS);
  await expect(page.getByTestId('formula-limit')).toContainText('Formulas work with up to 100,000,000 rows.');
  await expect(page.getByTestId('formula-panel')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a look that needs too much memory leaves the last picture with a message', async ({ page }) => {
  await page.addInitScript(() => {
    const { createBuffer, popErrorScope } = GPUDevice.prototype;
    let label: string | undefined;
    GPUDevice.prototype.createBuffer = function (descriptor) {
      ({ label } = descriptor);
      return createBuffer.call(this, descriptor);
    };
    GPUDevice.prototype.popErrorScope = async function () {
      const isFull = 'isFull' in window && label === 'm-scatter-webgpu/colors';
      const error = await popErrorScope.call(this);
      return isFull ? new GPUOutOfMemoryError('No memory left.') : error;
    };
  });
  await open(page, '&formulas=1');
  await expect(page.getByTestId('formula-rows')).toHaveText(/^\d{1,2},\d{3},\d{3} of/u, { timeout: 30_000 });
  await expect(page.locator('[data-render-state="ready"]')).toHaveCount(1);
  const slider = page.getByTestId('formula-slider-b');
  const message = page.getByTestId('scatter-fast-render-error');
  await page.evaluate(() => { Object.assign(window, { isFull: true }); });
  await slider.fill('0.9');
  await expect(message).toHaveText('The memory of the graphics card is not enough for this chart.');
  // Nothing covers it.
  await message.click({ trial: true });
  await page.evaluate(() => { delete (window as { isFull?: boolean }).isFull; });
  await slider.fill('0.5');
  await expect(message).toHaveCount(0);
});

for (const [place, breakMemory] of [
  ['graphics card', () => {
    const { createBuffer, popErrorScope } = GPUDevice.prototype;
    const full = new WeakSet<GPUDevice>();
    GPUDevice.prototype.createBuffer = function (descriptor) {
      if (descriptor.size > 1e8) full.add(this);
      return createBuffer.call(this, descriptor);
    };
    GPUDevice.prototype.popErrorScope = async function () {
      const error = await popErrorScope.call(this);
      return full.has(this) ? new GPUOutOfMemoryError('No memory left.') : error;
    };
  }],
  ['page', () => {
    window.SharedArrayBuffer = new Proxy(SharedArrayBuffer, {
      construct(target, [bytes]: [number]) {
        if (bytes > 1e8) throw new RangeError('Array buffer allocation failed');
        return new target(bytes);
      },
    });
  }],
] as const) {
  test(`too little memory of the ${place} ends with a message and a way back`, async ({ page }) => {
    await page.addInitScript(breakMemory);
    await open(page);
    await expect(page.getByRole('alert')).toContainText(TOO_LARGE);
    await sizes(page).getByRole('button', { exact: true, name: '1M' }).click();
    await isReady(page, 1_000_000);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
}
