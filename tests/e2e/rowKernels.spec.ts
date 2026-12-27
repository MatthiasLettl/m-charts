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

test('texts sort on all cores like the language of the table wants', async ({ page }) => {
  const result = await page.evaluate(
    async (fixture) => (await import(fixture)).checkTextSorts(1_100_021), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`,
  );
  expect(Object.entries(result).filter(([, { isSorted }]) => !isSorted)).toEqual([]);
  expect(Object.entries(result).filter(([, { hasRanks }]) => hasRanks).map(([name]) => name)).toEqual(['different', 'different descending', 'repeated', 'repeated descending']);
});

test('texts are found on all cores like row by row', async ({ page }) => {
  const result: Record<string, { count: number; hasTexts: boolean; isSame: boolean }> = await page.evaluate(
    async (fixture) => (await import(fixture)).compareTextFilters(1_050_021), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`,
  );
  const entries = Object.entries(result);
  expect(entries.filter(([, { isSame }]) => !isSame)).toEqual([]);
  // Only the page knows the codes of broken characters.
  expect(entries.filter(([name, { hasTexts }]) => hasTexts === /ud83d|\ufffd/u.test(name))).toEqual([]);
  expect(entries.filter(([, { count }]) => count > 0).length).toBeGreaterThan(80);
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
