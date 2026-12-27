import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires an actual WebGPU adapter.');

test('the graphics card counts bars exactly like a plain loop', async ({ page }) => {
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  const result = await page.evaluate(
    async (fixture) => (await import(fixture)).compareGpuCounts(4_200_017), `/@fs${resolve('tests/browser/gpuCounter.browser.ts')}`,
  );
  expect(result).toEqual({ checked: 108, errors: [], wrong: [] });
});
