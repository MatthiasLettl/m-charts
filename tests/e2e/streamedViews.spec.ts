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
    'histogram': { batch: 20_000, chart: 'histogram', rows: 200_000 },
    'histogram with calculated positions': { batch: 20_000, chart: 'histogram', hasFewColors: true, position: 'formula', rows: 200_000 },
    'histogram with differences between rows': { batch: 20_000, chart: 'histogram', position: 'difference', rows: 200_000 },
    'histogram with few colors': { batch: 20_000, chart: 'histogram', hasFewColors: true, rows: 200_000 },
    'histogram with few rows': { batch: 30, chart: 'histogram', rows: 400 },
    'histogram with selected rows': { batch: 20_000, chart: 'histogram', hasFewColors: true, rows: 200_000, selected: 400 },
    'line': { batch: 20_000, chart: 'line', rows: 200_000 },
    'line with another filter': { batch: 10_000, chart: 'line', keepsStyles: true, rows: 60_000 },
    'line with calculated positions': { batch: 20_000, chart: 'line', position: 'formula', rows: 200_000 },
    'line with few rows': { batch: 30, chart: 'line', rows: 400 },
    'map': { batch: 20_000, chart: 'map', rows: 200_000 },
    'map with calculated positions': { batch: 20_000, chart: 'map', position: 'formula', rows: 200_000 },
    'map with few rows': { batch: 30, chart: 'map', rows: 400 },
    'map with paths': { batch: 20_000, chart: 'paths', rows: 200_000 },
    'parallel plot': { batch: 20_000, chart: 'parallel', rows: 400_000 },
    'parallel plot with a brush': { batch: 20_000, brush: { max: 40, min: 20 }, chart: 'parallel', rows: 400_000 },
    'parallel plot with calculated positions': { batch: 20_000, chart: 'parallel', position: 'formula', rows: 400_000 },
    'parallel plot with differences between rows': { batch: 20_000, chart: 'parallel', position: 'difference', rows: 200_000 },
    'parallel plot with few colors': { batch: 20_000, chart: 'parallel', hasFewColors: true, rows: 400_000 },
    'parallel plot with few rows': { batch: 30, chart: 'parallel', rows: 400 },
    'parallel plot with times and more and more categories': { batch: 20_000, chart: 'parallel', hasTimes: true, rows: 400_000 },
    'parallel plot with selected rows': { batch: 20_000, chart: 'parallel', hasFewColors: true, rows: 400_000, selected: 400 },
    'scatter': { batch: 20_000, chart: 'scatter', rows: 200_000 },
    'scatter with calculated positions': { batch: 20_000, chart: 'scatter', position: 'formula', rows: 200_000 },
    'scatter with differences between rows': { batch: 20_000, chart: 'scatter', position: 'difference', rows: 200_000 },
    'scatter with few rows': { batch: 30, chart: 'scatter', isSorted: true, rows: 400 },
    'scatter with selected rows': { batch: 20_000, chart: 'scatter', rows: 200_000, selected: 400 },
    'table': { batch: 20_000, chart: 'table', position: 'formula', rows: 200_000 },
    'table by name': { batch: 20_000, chart: 'table', position: 'formula', rows: 200_000, sort: 'name', viewport: { rowHeight: 0 } },
    'table by number': { batch: 20_000, chart: 'table', position: 'formula', rows: 200_000, sort: 'double' },
    // The most frequent names of an overview get their colors when all rows are there.
    'table overview': { batch: 20_000, chart: 'table', comparesOpen: false, hasFewColors: true, position: 'formula', rows: 200_000, selected: 400, viewport: { rowHeight: 0 } },
    'table with differences between rows': { batch: 20_000, chart: 'table', position: 'difference', rows: 200_000, sort: 'place', viewport: { rowHeight: 0 } },
    'table with few rows': { batch: 30, chart: 'table', position: 'formula', rows: 400 },
    'heatmap': { batch: 20_000, chart: 'scatter', mode: 'heatmap', rows: 200_000 },
    'bubble': { batch: 20_000, chart: 'scatter', mode: 'bubble', rows: 200_000 },
  })) {
    const isTable = options.chart === 'table';
    // A table has a renderer of its own.
    if (isTable && renderer === 'webgpu') continue;
    test(`${isTable ? 'canvas2d' : renderer} streams a filtered and styled ${name}`, async ({ page }) => {
      test.skip(!hardware && !isTable);
      const messages: string[] = [];
      page.on('console', (message) => { if (message.type() === 'error' || message.type() === 'warning') messages.push(message.text()); });
      const result = await page.evaluate(async ({ options, renderer, views }) => (await import(views)).streamView({ ...options, renderer }), { options, renderer, views });
      expect(messages).toEqual([]);
      expect(result).toMatchObject({ active: 0, errors: [], rowCount: options.rows });
      expect(result.colorCount).toBeGreaterThan(12);
      expect(result.open).toBeLessThan(result.tolerance);
      expect(result.finished).toBeLessThan(result.tolerance);
      expect(result.points).toBeLessThan(result.tolerance);
    });
  }
}
