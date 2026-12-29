import { expect, test, type Page } from '@playwright/test';

for (const route of ['m-scatter', 'm-histogram']) {
  test(`${route} answers while it loads a million rows`, async ({ page }) => {
    await page.addInitScript(() => {
      let last = performance.now();
      const loading = { longestPause: 0 };
      Object.assign(window, { loading });
      setInterval(() => {
        const now = performance.now();
        loading.longestPause = Math.max(loading.longestPause, now - last);
        last = now;
      }, 10);
    });
    await page.goto(`/${route}?renderer=webgl2&points=1000000`);
    await expect(page.locator('[data-record-count="1000000"] canvas').first()).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1_000);
    // Reading every value once for a checksum took over 2 seconds, and 23 with ten million rows.
    expect(await page.evaluate(() => (window as unknown as { loading: { longestPause: number } }).loading.longestPause)).toBeLessThan(1_000);
  });
}

const GIGABYTE = 2 ** 30;
/** A strong computer, whose browser gives columns `bytes` on the graphics card, or offers no adapter. */
const pretend = (page: Page, memory: number, bytes: number | null) => page.addInitScript(([deviceMemory, limit]) => {
  Object.defineProperty(navigator, 'hardwareConcurrency', { value: 12 });
  Object.defineProperty(navigator, 'deviceMemory', { value: deviceMemory });
  const limits = new Proxy({}, { get: () => limit });
  Object.defineProperty(navigator, 'gpu', { value: { requestAdapter: async () => (limit === null ? null : { features: new Set(), info: {}, limits }) } });
}, [memory, bytes] as const);

for (const [name, memory, bytes, sizes] of [
  ['without a graphics card', 32, null, ['1M', '10M', '25M', '100M']],
  ['with a small limit of the graphics card', 32, GIGABYTE / 8, ['1M', '10M', '25M', '100M']],
  ['with 8 GB of memory', 8, 4 * GIGABYTE, ['1M', '10M', '25M', '100M', '250M']],
  ['with much memory', 32, 4 * GIGABYTE, ['1M', '10M', '25M', '100M', '250M', '1B']],
] as const) {
  test(`${name}, tables have up to ${sizes.at(-1)} rows`, async ({ page }) => {
    await pretend(page, memory, bytes);
    await page.goto('/m-table?points=1000');
    await expect(page.locator('[data-record-count="1000"] canvas').first()).toBeVisible({ timeout: 30_000 });
    // The number of the link is a choice like the others.
    await expect(page.getByRole('group', { name: 'Rows' }).getByRole('button')).toHaveText(['1K', ...sizes]);
  });
}

test('a link to a billion rows opens as many as the device has room for', async ({ page }) => {
  await pretend(page, 8, 4 * GIGABYTE);
  // The page only has to ask for them.
  await page.addInitScript(() => {
    const asked: number[] = [];
    Object.assign(window, { asked });
    Worker.prototype.postMessage = (message: { request?: { rows?: number } }) => { if (message.request?.rows !== undefined) asked.push(message.request.rows); };
  });
  await page.goto('/m-table?points=1000000000');
  await expect.poll(() => page.evaluate(() => [...new Set((window as unknown as { asked: number[] }).asked)])).toEqual([250_000_000]);
});
