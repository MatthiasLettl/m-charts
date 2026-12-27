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
  await expect(sizes(page).getByRole('button')).toHaveText(['1M', '10M', '25M', '100M', '250M', '1B']);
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

  await expect(page.getByTestId('formula-limit')).toContainText('100,000,000 rows');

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
    await expect(sizes(page).getByRole('button')).toHaveText(['1M', '10M', '25M', '100M']);
  });
}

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
