import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

test('kernels on all cores mark, paint, count and calculate the same as on one', async ({ page }) => {
  // Browsers only share memory between threads on isolated pages.
  await page.route('**/*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      headers: { ...response.headers(), 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-opener-policy': 'same-origin' }, response,
    });
  });
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  const result = await page.evaluate(
    async (fixture) => (await import(fixture)).compareThreads(3_000_017, 1), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`,
  );
  expect(Object.values(result).map(({ isSame }) => isSame)).toEqual([true, true, true, true, true]);
});
