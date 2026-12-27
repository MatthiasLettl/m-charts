import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const ROWS = 1_000_003;
const fixture = `/@fs${resolve('tests/browser/scatterStyles.browser.ts')}`;

for (const renderer of ['webgl2', 'webgpu'] as const) {
  test(`${renderer} works out styles like the columns that an application reads`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires an actual WebGPU adapter.');
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    const { errors, results } = await page.evaluate(
      async ({ fixture, renderer, rows }) => (await import(fixture)).comparePaintedStyles(renderer, rows),
      { fixture, renderer, rows: ROWS },
    );
    expect(errors).toEqual([]);
    for (const [name, { different, far, hasLargestSize }] of Object.entries<Record<string, number | boolean>>(results)) {
      expect({ far, hasLargestSize }, name).toEqual({ far: 0, hasLargestSize: true });
      // The shaders calculate with 32-bit floats, so a value at the edge of two steps can get the other one.
      expect(different, name).toBeLessThan(ROWS / 1_000);
    }
    // Another ramp needs the rows of its rules at most, and no column again.
    expect(results['rules 1'].bytesPerRow).toBeLessThan(0.5);
  });

  test(`${renderer} shows points with the styles that changed while it showed something else`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires an actual WebGPU adapter.');
    await page.setViewportSize({ height: 400, width: 800 });
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    await page.exposeFunction('takePicture', async () => (await page.screenshot({ scale: 'css' })).toString('base64'));
    const result = await page.evaluate(
      async ({ fixture, renderer }) => (await import(fixture)).compareModeChanges(renderer, 300_000), { fixture, renderer },
    );
    for (const [mode, { colors, different }] of Object.entries<{ colors: number; different: number }>(result)) {
      expect(different, mode).toBe(0);
      expect(colors, mode).toBeGreaterThan(300);
    }
  });
}
