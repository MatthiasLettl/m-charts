import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { isolatePage } from './isolatePage.ts';

test('kernels on all cores do the same as on one', async ({ page }) => {
  await isolatePage(page);
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  const result = await page.evaluate(
    async (fixture) => (await import(fixture)).compareThreads(4_000_017, 1), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`,
  );
  expect(Object.values(result).map(({ isSame }) => isSame)).toEqual(Object.values(result).map(() => true));
});
