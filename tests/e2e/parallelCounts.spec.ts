import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const fixture = `/@fs${resolve('tests/browser/parallelCounts.browser.ts')}`;

// From 2^24 rows on, the parts of a color share a word while a shader counts them.
for (const rows of [3_000_001, 17_000_001]) {
  test(`a shader adds up the colors of ${rows} rows exactly like the CPU`, async ({ page }) => {
    test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1');
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    const { errors, results } = await page.evaluate(async ({ fixture, rows }) => (await import(fixture)).compareCounts({ rows }), { fixture, rows });
    expect(errors).toEqual([]);
    expect(results).toMatchObject([
      { differs: 0, heavyDiffers: 0, isKept: false },
      // Only the changed rows are added and taken away.
      { differs: 0, heavyDiffers: 0, isKept: true },
    ]);
    expect(results[0].lines).toBeGreaterThan(rows);
  });
}
