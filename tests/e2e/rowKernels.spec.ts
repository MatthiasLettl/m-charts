import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  // Browsers only share memory between threads on isolated pages.
  await page.route('**/*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      headers: { ...response.headers(), 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-opener-policy': 'same-origin' }, response,
    });
  });
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
});

test('kernels on all cores do the same as on one', async ({ page }) => {
  const result = await page.evaluate(
    async (fixture) => (await import(fixture)).compareThreads(4_000_017, 1), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`,
  );
  expect(Object.values(result).map(({ isSame }) => isSame)).toEqual(Object.values(result).map(() => true));
});

test('a sort on all cores puts every row where it belongs', async ({ page }) => {
  const result = await page.evaluate(
    async (fixture) => (await import(fixture)).compareSorts(1_300_021), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`,
  );
  expect(Object.entries(result).filter(([, { isSame }]) => !isSame)).toEqual([]);
  expect(Object.keys(result)).toHaveLength(60);
});

test('a table sorts on all cores like on one', async ({ page }) => {
  const result = await page.evaluate(
    async (fixture) => (await import(fixture)).compareTableSorts(1_300_021), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`,
  );
  expect(Object.entries(result).filter(([, { isSame }]) => !isSame)).toEqual([]);
  expect(Object.keys(result)).toHaveLength(16);
});

test('differences are the same on all cores as on one', async ({ page }) => {
  const result = await page.evaluate(
    async (fixture) => (await import(fixture)).compareDifferences(1_300_021), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`,
  );
  expect(Object.entries(result).filter(([, { isSame }]) => !isSame)).toEqual([]);
  expect(Object.keys(result)).toHaveLength(13);
});

test('a histogram starts with the counts of other threads, and later sees changed columns', async ({ page }) => {
  const { results, rowCount } = await page.evaluate(
    async (fixture) => (await import(fixture)).startLongHistogram('webgl2'), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`,
  );
  expect(results).toEqual([63, 255].map((max) => ({ counts: [rowCount, rowCount], maxima: [max, max] })));
});
