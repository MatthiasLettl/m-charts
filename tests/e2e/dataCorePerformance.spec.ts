import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const sizes = process.env.M_CHARTS_DATA_CORE_ROWS?.split(',').map(Number) ?? [];
test.skip(sizes.length === 0 || process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1',
  'Run pnpm benchmark:data-core on a real GPU.');

for (const rows of sizes) for (const renderer of ['webgpu', 'webgl2'] as const) {
  test(`data core: ${rows} rows, ${renderer}`, async ({ page }) => {
    test.setTimeout(300_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    const result = await page.evaluate(
      async ({ fixture, renderer, rows }) => (await import(fixture)).measureDataCore(renderer, rows),
      { fixture: `/@fs${resolve('tests/browser/dataCorePerformance.browser.ts')}`, renderer, rows },
    );
    console.log(JSON.stringify({ renderer, rows, ...result }));
    await test.info().attach('data-core-measurements', { body: JSON.stringify(result), contentType: 'application/json' });
    expect(errors).toEqual([]);
    // Below about a million visible points both modes draw glyphs.
    if (rows > 1_100_000) expect(result.density.overview).toBe('density');
  });
}
