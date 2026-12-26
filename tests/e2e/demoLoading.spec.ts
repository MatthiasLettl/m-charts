import { expect, test } from '@playwright/test';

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
    await page.goto(`/${route}?renderer=webgl2&points=1000000&generate=auto`);
    await expect(page.locator('[data-record-count="1000000"] canvas').first()).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1_000);
    // Reading every value once for a checksum took over 2 seconds, and 23 with ten million rows.
    expect(await page.evaluate(() => (window as unknown as { loading: { longestPause: number } }).loading.longestPause)).toBeLessThan(1_000);
  });
}
