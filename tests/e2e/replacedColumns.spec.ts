import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const fixture = `/@fs${resolve('tests/browser/replacedColumns.browser.ts')}`;

for (const renderer of ['webgl2', 'webgpu'] as const) {
  for (const chart of ['histogram', 'line', 'map', 'parallel', 'scatter', 'table'] as const) {
    test(`${renderer} a ${chart} plot lets go of the rows that others replace`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1');
      await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
      await page.evaluate(async ({ chart, fixture, renderer }) => (await import(fixture)).replaceColumns(chart, renderer), { chart, fixture, renderer });
      await expect.poll(async () => {
        await page.requestGC();
        return page.evaluate(async (fixture) => (await import(fixture)).countKept(), fixture);
      }).toBe(0);
    });
  }
}
