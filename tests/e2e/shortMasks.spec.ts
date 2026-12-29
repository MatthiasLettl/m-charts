import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const fixture = `/@fs${resolve('tests/browser/shortMasks.browser.ts')}`;

for (const renderer of ['webgl2', 'webgpu'] as const) {
  for (const [name, options] of Object.entries({
    bubble: { chart: 'scatter', mode: 'bubble' }, heatmap: { chart: 'scatter', mode: 'heatmap' }, histogram: { chart: 'histogram' }, line: { chart: 'line' }, map: { chart: 'map' },
    'map with paths': { chart: 'paths' }, 'parallel plot': { chart: 'parallel' }, scatter: { chart: 'scatter' }, table: { chart: 'table' },
  })) {
    if (name === 'table' && renderer === 'webgpu') continue;
    test(`${name === 'table' ? 'canvas2d' : renderer} hides the rows behind the end of a mask in a ${name}`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1');
      const messages: string[] = [];
      page.on('console', (message) => { if (message.type() === 'error') messages.push(message.text()); });
      page.on('pageerror', (error) => messages.push(String(error)));
      await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
      await page.exposeFunction('capture', async () => (await page.locator('#host').screenshot()).toString('base64'));
      // From 262,144 rows on, a map shows a sample until its rows are in order.
      for (const [rowCount, words] of [[3_000, 40], [100_000, 1_500], ...name === 'map' ? [[300_000, 4_000] as const] : []] as const) {
        const { colors, first, later } = await page.evaluate(async ({ fixture, options, rowCount, words }) =>
          (await import(fixture)).compareShortMask(options.chart, rowCount, words, options), { fixture, options: { ...options, renderer }, rowCount, words });
        expect({ hasMarks: colors > 2, isFirstSame: first < 1e-3, isLaterSame: later < 1e-3 }, `${rowCount} rows: ${first}, ${later}`)
          .toEqual({ hasMarks: true, isFirstSame: true, isLaterSame: true });
      }
      expect(messages).toEqual([]);
    });
  }
}
