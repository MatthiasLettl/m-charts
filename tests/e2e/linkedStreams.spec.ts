import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const fixture = `/@fs${resolve('tests/browser/linkedStreams.browser.ts')}`;
const hardware = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';

for (const renderer of ['webgl2', 'webgpu'] as const) {
  for (const [name, options] of Object.entries({ 'few rows': { batch: 50, rows: 3_000 }, 'many rows': { batch: 20_000, rows: 1_000_000 } })) {
    test(`${renderer} charts of six streams share their selections: ${name}`, async ({ page }) => {
      test.skip(!hardware && (renderer === 'webgpu' || options.rows > 3_000), 'Many rows need a GPU.');
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      // Chromium says so about every WebGL2 canvas without a graphics card, also about an empty page with one triangle.
      page.on('console', (message) => {
        if (['error', 'warning'].includes(message.type()) && !message.text().includes('GPU stall due to ReadPixels')) errors.push(message.text());
      });
      await page.exposeFunction('takePicture', async () => (await page.screenshot()).toString('base64'));
      await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
      const result = await page.evaluate(async ({ fixture, options }) => (await import(fixture)).streamLinked(options), { fixture, options: { ...options, renderer } });
      expect(errors).toEqual([]);
      expect(result).toMatchObject({ aheadCount: 0, isLevel: true, wrong: { histogram: 0, parallel: 0, scatter: 0 } });
      expect(result.listed).toBeGreaterThan(0);
      // The line and the map show all rows, the others have filters of their own.
      expect([result.visible[1], result.visible[2]]).toEqual([result.shown[1], result.shown[2]]);
      for (const share of Object.values(result.different)) expect(share).toBeLessThan(1e-3);
    });
  }
}
