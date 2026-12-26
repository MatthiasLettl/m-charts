import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const hardware = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';
const views = `/@fs${resolve('tests/browser/streamedViews.browser.ts')}`;

test.beforeEach(async ({ page }) => {
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  await page.exposeFunction('capture', async () => (await page.locator('#host').screenshot()).toString('base64'));
});

for (const renderer of ['webgl2', 'webgpu'] as const) {
  for (const [name, options] of Object.entries({
    'line': { batch: 20_000, chart: 'line', rows: 200_000 },
    'line with calculated positions': { batch: 20_000, chart: 'line', position: 'formula', rows: 200_000 },
    'line with few rows': { batch: 30, chart: 'line', rows: 400 },
    'scatter': { batch: 20_000, chart: 'scatter', rows: 200_000 },
    'scatter with calculated positions': { batch: 20_000, chart: 'scatter', position: 'formula', rows: 200_000 },
    'scatter with differences between rows': { batch: 20_000, chart: 'scatter', position: 'difference', rows: 200_000 },
    'scatter with few rows': { batch: 30, chart: 'scatter', isSorted: true, rows: 400 },
    'scatter with selected rows': { batch: 20_000, chart: 'scatter', rows: 200_000, selected: 400 },
    'heatmap': { batch: 20_000, chart: 'scatter', mode: 'heatmap', rows: 200_000 },
    'bubble': { batch: 20_000, chart: 'scatter', mode: 'bubble', rows: 200_000 },
  })) {
    test(`${renderer} streams a filtered and styled ${name}`, async ({ page }) => {
      test.skip(!hardware);
      const messages: string[] = [];
      page.on('console', (message) => { if (message.type() === 'error' || message.type() === 'warning') messages.push(message.text()); });
      const result = await page.evaluate(async ({ options, renderer, views }) => (await import(views)).streamView({ ...options, renderer }), { options, renderer, views });
      expect(messages).toEqual([]);
      expect(result).toMatchObject({ active: 0, errors: [], rowCount: options.rows });
      expect(result.colorCount).toBeGreaterThan(20);
      expect(result.open).toBeLessThan(1e-4);
      expect(result.finished).toBeLessThan(1e-4);
      expect(result.points).toBeLessThan(1e-4);
    });
  }
}
