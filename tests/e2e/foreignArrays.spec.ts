import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const fixture = `/@fs${resolve('tests/browser/foreignArrays.browser.ts')}`;
const types = ['Float64Array', 'window Float32Array', 'window Float64Array', 'Float16Array'];

for (const renderer of ['webgl2', 'webgpu'] as const) {
  for (const [name, options] of Object.entries({
    bubble: { chart: 'scatter', mode: 'bubble' }, heatmap: { chart: 'scatter', mode: 'heatmap' }, histogram: { chart: 'histogram' }, line: { chart: 'line' }, map: { chart: 'map' },
    'map with paths': { chart: 'paths' }, 'parallel plot': { chart: 'parallel' }, scatter: { chart: 'scatter' }, table: { chart: 'table' },
  })) {
    if (name === 'table' && renderer === 'webgpu') continue;
    test(`${name === 'table' ? 'canvas2d' : renderer} shows arrays that no kernel reads in a ${name}`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1');
      const messages: string[] = [];
      page.on('console', (message) => { if (message.type() === 'error') messages.push(message.text()); });
      page.on('pageerror', (error) => messages.push(String(error)));
      await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
      await page.exposeFunction('capture', async () => (await page.locator('#host').screenshot()).toString('base64'));
      for (const hasView of [false, true]) {
        const results = await page.evaluate(async ({ fixture, options, types }) =>
          (await import(fixture)).compareArrays(options.chart, types.filter((type: string) => type.includes(' ') || type in globalThis), options), { fixture, options: { ...options, hasView, renderer }, types });
        for (const { colors, name, other, rows } of results) {
          expect({ colors: colors > 1, isSame: other < 1e-3, name, rows }, `${name} differs by ${other}`).toEqual({ colors: true, isSame: true, name, rows: true });
        }
      }
      expect(messages).toEqual([]);
    });
  }
}
