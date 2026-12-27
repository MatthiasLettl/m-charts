import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const hardware = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';
const fixture = `/@fs${resolve('tests/browser/rowMaskSelection.browser.ts')}`;

for (const renderer of ['webgl2', 'webgpu'] as const) {
  for (const chart of ['scatter', 'line', 'map', 'histogram', 'parallel', 'table'] as const) {
    test(`${renderer} ${chart}: rows selected as a mask look like a list of them`, async ({ page }) => {
      test.skip(!hardware && renderer === 'webgpu', 'WebGPU needs a GPU.');
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
      await page.setViewportSize({ height: 600, width: 800 });
      await page.exposeFunction('capture', async () => (await page.screenshot()).toString('base64'));
      for (const rows of ['plain', 'filtered', 'other source rows', 'streamed'] as const) {
        for (const rowCount of hardware ? [400, 300_000] : [400]) {
          const result = await page.evaluate(async ({ fixture, options }) => (await import(fixture)).compareSelections(options),
            { fixture, options: { chart, renderer, rowCount, rows } });
          expect(result, `${rows} ${rowCount}`).toEqual({ different: [0, 0, 0, 0, 0, 0], events: 1, lists: 0, marked: 4 });
        }
      }
      expect(errors).toEqual([]);
    });
  }
}
