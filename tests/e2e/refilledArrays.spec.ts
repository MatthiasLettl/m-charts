import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const fixture = `/@fs${resolve('tests/browser/refilledArrays.browser.ts')}`;

for (const renderer of ['webgl2', 'webgpu'] as const) {
  for (const [name, options] of Object.entries({
    bubble: { chart: 'scatter', mode: 'bubble' }, heatmap: { chart: 'scatter', mode: 'heatmap' }, histogram: { chart: 'histogram' }, line: { chart: 'line' }, map: { chart: 'map' },
    'map with paths': { chart: 'paths' }, 'parallel plot': { chart: 'parallel' }, scatter: { chart: 'scatter', mode: 'points' }, table: { chart: 'table' },
  })) {
    if (name === 'table' && renderer === 'webgpu') continue;
    for (const rows of [3_000, 100_000]) {
      test(`${name === 'table' ? 'canvas2d' : renderer} shows ${rows} other values in the same arrays in a ${name}`, async ({ page }) => {
        test.skip(renderer === 'webgpu' && process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1');
        test.setTimeout(120_000);
        const messages: string[] = [];
        page.on('console', (message) => { if (message.type() === 'error') messages.push(message.text()); });
        page.on('pageerror', (error) => messages.push(String(error)));
        await page.setViewportSize({ height: 400, width: 800 });
        await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
        await page.exposeFunction('capture', async () => (await page.locator('#host').screenshot()).toString('base64'));
        const results: Record<string, number> = await page.evaluate(async ({ fixture, options }) =>
          (await import(fixture)).compareRefills(options), { fixture, options: { ...options, isShort: rows > 3_000, renderer, rows } });
        for (const [step, other] of Object.entries(results)) {
          if (step.endsWith('for control')) expect(other, step).toBeGreaterThan(1e-3);
          else expect(other, step).toBeLessThan(1e-3);
        }
        expect(messages).toEqual([]);
      });
    }
  }
}
