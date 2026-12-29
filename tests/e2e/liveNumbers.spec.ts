import { expect, test } from '@playwright/test';

const PAGES = ['/m-scatter', '/m-histogram', '/m-parallel', '/m-line', '/m-map', '/explorer'];

test('live numbers stay off until somebody wants them, and then on the next page as well', async ({ page }) => {
  await page.goto('/m-table?points=100000');
  const numbers = page.getByTestId('live-numbers');
  await expect(page.getByTestId('live-numbers-switch')).toHaveAttribute('aria-pressed', 'false');
  await expect(numbers).toBeHidden();
  await page.getByTestId('live-numbers-switch').click();
  await expect(numbers).toContainText('Rows100,000');
  await expect(numbers).toContainText(/Cores\d+, shared memory/u);
  await page.mouse.move(600, 500);
  await page.mouse.wheel(0, 400);
  await expect(numbers).toContainText(/Last step(under )?\d+ ms/u);
  await page.goto('/m-line?renderer=webgl2');
  await expect(numbers).toContainText('Drawn withWebGL2');
  await page.getByTestId('live-numbers-switch').click();
  await expect(numbers).toBeHidden();
});

for (const path of PAGES) {
  test(`${path} tells how long a step takes`, async ({ page }) => {
    await page.addInitScript(() => sessionStorage.setItem('m-charts-live-numbers', '1'));
    // Without a graphics card, a picture of a million points can take longer than the numbers wait for it.
    await page.goto(`${path}?renderer=webgl2&points=100000`);
    const numbers = page.getByTestId('live-numbers');
    await expect(numbers).toContainText('Drawn withWebGL2', { timeout: 30_000 });
    const plot = page.locator('canvas').first();
    await expect(plot).toBeVisible();
    await page.waitForTimeout(1_000);
    const { height, width, x, y } = (await plot.boundingBox())!;
    await page.mouse.move(x + width * 0.6, y + height * 0.15);
    await page.mouse.down();
    await page.mouse.move(x + width * 0.8, y + height * 0.25, { steps: 8 });
    await page.mouse.up();
    // The number comes with the last part of the picture, on a busy processor after some seconds.
    await expect(numbers).toContainText(/Last step(under )?\d+ ms/u, { timeout: 25_000 });
    await expect(numbers).toContainText(/Page blocked(under )?\d+ ms/u);
  });
}
