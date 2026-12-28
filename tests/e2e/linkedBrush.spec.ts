import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const fixture = `/@fs${resolve('tests/browser/linkedBrush.browser.ts')}`;
const hardware = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';

// Above 262,144 rows charts keep their counts between the steps of a brush. Above a million a scatter plot needs several frames.
const cases = {
  'a few rows': { gestures: 8, rows: 3000, seed: 5 },
  'colored rows with filters of their own': { colored: true, filtered: true, gestures: 8, rows: 300_000, seed: 23 },
  'formulas with filters of their own': { calculated: true, filtered: true, gestures: 6, rows: 300_000, seed: 6 },
  'formulas with filters of their own and a few rows': { calculated: true, filtered: true, gestures: 8, rows: 3000, seed: 36 },
  'many rows': { gestures: 10, rows: 300_000, seed: 11 },
  'more rows than a scatter plot draws at once': { gestures: 6, rows: 1_500_000, seed: 42 },
};

for (const renderer of ['webgl2', 'webgpu'] as const) {
  for (const [name, options] of Object.entries(cases)) {
    test(`${renderer} charts that follow a brush look like new charts: ${name}`, async ({ page }) => {
      test.skip(!hardware && (renderer === 'webgpu' || options.rows > 3000), 'Many rows need a GPU.');
      test.setTimeout(120_000);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error' || /INVALID_OPERATION|INVALID_VALUE|GPUValidationError/u.test(message.text())) errors.push(message.text());
      });
      await page.exposeFunction('takePicture', async () => (await page.screenshot()).toString('base64'));
      await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
      const result = await page.evaluate(async ({ fixture, options }) => (await import(fixture)).compareLinkedBrushes(options),
        { fixture, options: { ...options, renderer } });
      console.log(JSON.stringify(result));
      expect(errors).toEqual([]);
      expect(result).toMatchObject({ bars: 0, inkless: 0, rows: 0 });
      for (const share of Object.values(result.atEnd)) expect(share).toBeLessThan(2e-5);
      // Histograms follow a range on another column in fine steps while a gesture runs.
      const { histogram = 0, ...others } = result.atRest;
      for (const share of Object.values(others)) expect(share).toBeLessThan(2e-5);
      expect(histogram).toBeLessThan(0.005);
    });
  }
}
