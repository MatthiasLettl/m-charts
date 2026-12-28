import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { isolatePage } from './isolatePage.ts';

test.beforeEach(async ({ page }) => {
  await isolatePage(page);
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
  expect(Object.keys(result)).toHaveLength(18);
});

test('a sort by several columns keeps the rows of the last one', async ({ page }) => {
  expect(await page.evaluate(
    async (fixture) => (await import(fixture)).countLostRows(1_300_021), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`,
  )).toBe(0);
});

test('the rows of many lines are put in order on all cores like on one', async ({ page }) => {
  const result: Record<string, { hasOrder: boolean; isSame: boolean; isShared: boolean }> = await page.evaluate(
    async (fixture) => (await import(fixture)).compareLineOrders(1_200_021), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`,
  );
  const entries = Object.entries(result);
  expect(entries.filter(([, { isSame, isShared }]) => !isSame || !isShared)).toEqual([]);
  expect(entries.filter(([, { hasOrder }]) => !hasOrder).map(([name]) => name)).toEqual(['one after the other']);
  expect(entries).toHaveLength(8);
});

test('marks of selected rows are the same from counts on all cores as from a list', async ({ page }) => {
  const result = await page.evaluate(
    async (fixture) => (await import(fixture)).compareSelectionMarks(4_000_021), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`,
  );
  expect(Object.entries(result).filter(([, { hasThreads, isSame }]) => !hasThreads || !isSame)).toEqual([]);
  expect(Object.keys(result)).toHaveLength(36);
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

test('rows with the same place are found on all cores like on one', async ({ page }) => {
  const result: Record<string, { hasThreads: boolean; isSame: boolean; ms: number[]; places: number }> = await page.evaluate(
    async (fixture) => (await import(fixture)).comparePlaces(2_100_021), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`,
  );
  expect(Object.entries(result).filter(([, { hasThreads, isSame }]) => !hasThreads || !isSame)).toEqual([]);
  expect(result['all different']!.places).toBe(0);
  expect(result['one place']!.places).toBe(1);
  expect(result['mostly different']!.places).toBeGreaterThan(1_000);
});

test('bubbles are the same on all cores as on one', async ({ page }) => {
  const result: Record<string, { count: number; hasThreads: boolean; isSame: boolean }> = await page.evaluate(
    async (fixture) => (await import(fixture)).compareBubbles(5_000_021), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`,
  );
  const entries = Object.entries(result);
  expect(entries.filter(([, { count, hasThreads, isSame }]) => !hasThreads || !isSame || count < 50_000)).toEqual([]);
  expect(entries).toHaveLength(4);
});

test('the points of a map that show are the same on all cores as without WebAssembly', async ({ page }) => {
  const result: Record<string, { count: number; isSame: boolean; workers: number }> = await page.evaluate(
    async (fixture) => (await import(fixture)).compareHiddenPoints(2_000_021), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`,
  );
  const entries = Object.entries(result);
  expect(entries.filter(([, { count, isSame, workers }]) => !isSame || workers === 0 || count < 10_000)).toEqual([]);
  expect(entries).toHaveLength(6);
});

test('the points of a map get the same order from all cores as from one, also after others that were given up', async ({ page }) => {
  const { givenUp, orders, replaced }: {
    givenUp: { memoryCount: number; sameCount: number }; orders: Record<string, { isSame: boolean; isShared: boolean; length: number }>;
    replaced: { isSame: boolean; isShared: boolean }[];
  } = await page.evaluate(async (fixture) => (await import(fixture)).compareMapOrders(3_000_021), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`);
  expect(Object.entries(orders).filter(([, { isSame, isShared }]) => !isSame || !isShared)).toEqual([]);
  expect(Object.values(orders).map(({ length }) => length > 1000)).toEqual([true, true, true, true, true, true, true, false]);
  expect(givenUp.sameCount).toBe(40);
  // Without that, every order would need memory of its own.
  expect(givenUp.memoryCount).toBeLessThan(10);
  expect(replaced).toEqual([{ isSame: true, isShared: true }, { isSame: true, isShared: false }, { isSame: true, isShared: false }]);
});

test('a few of many rows count the same on all cores as on one', async ({ page }) => {
  const result: Record<string, { hasThreads: boolean; isSame: boolean; length: number }> = await page.evaluate(
    async (fixture) => (await import(fixture)).compareFewRows(3_000_021), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`,
  );
  expect(Object.entries(result).filter(([, { hasThreads, isSame, length }]) => !hasThreads || !isSame || length < 400)).toEqual([]);
  expect(Object.keys(result)).toEqual(['cells', 'colors', 'lines']);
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
  // One column has a domain of its own, which leaves out some rows.
  const inside = Array.from({ length: rowCount }, (_, row) => Math.imul(row, 0x9e3779b1) >>> 26).filter((value) => value <= 31).length;
  expect(results).toEqual([63, 255].map((max) => ({ counts: [rowCount, rowCount, max === 63 ? inside : inside - 1], maxima: [max, max, 31] })));
});

test('linked charts get the same steps from all cores as from a loop', async ({ page }) => {
  const result: Record<string, { found: number; threads: boolean; wrong: number }> = await page.evaluate(
    async (fixture) => (await import(fixture)).compareLinkSteps(1_100_021), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`,
  );
  const entries = Object.entries(result);
  expect(entries.filter(([, { threads, wrong }]) => !threads || wrong > 0)).toEqual([]);
  expect(entries.filter(([, { found }]) => found > 0).length).toBeGreaterThan(25);
  expect(entries).toHaveLength(35);
});

test('a computer that stops the workers gets the same results and new workers, but not for ever', async ({ page }) => {
  const { hasThreadsAtLast, steps } = await page.evaluate(
    async (fixture) => (await import(fixture)).loseWorkers(1_300_021, 3), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`,
  );
  const count = steps[0].startedCount;
  expect(count).toBeGreaterThan(0);
  const lost = { hadThreads: true, isQuick: true, isSame: true, isSorted: null, later: null };
  expect(steps).toEqual([
    { ...lost, startedCount: count }, { ...lost, startedCount: count * 2 }, { ...lost, startedCount: count * 3 },
    { ...lost, hadThreads: false, startedCount: count * 3 },
  ]);
  expect(hasThreadsAtLast).toBe(false);
});

test('new workers do what the lost ones did', async ({ page }) => {
  const { hasThreadsAtLast, steps } = await page.evaluate(
    async (fixture) => (await import(fixture)).loseWorkers(1_300_021, 1), `/@fs${resolve('tests/browser/rowKernels.browser.ts')}`,
  );
  expect(steps[1]).toMatchObject({ hadThreads: true, isSame: true, isSorted: true, later: true });
  expect(hasThreadsAtLast).toBe(true);
});
