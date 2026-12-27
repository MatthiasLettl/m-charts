import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires an actual WebGPU adapter.');

test('the graphics card counts and selects the cells of a heat map exactly like a plain loop', async ({ page }) => {
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  const result = await page.evaluate(
    async (fixture) => (await import(fixture)).compareHeatmapCounts(1_100_017), `/@fs${resolve('tests/browser/scatterGpuCounts.browser.ts')}`,
  );
  expect(result).toEqual({ checked: 18, errors: [], wrong: [] });
});

test('the graphics card leaves out only rows that are alone at their place', async ({ page }) => {
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  const { errors, marked, wrong } = await page.evaluate(
    async (fixture) => (await import(fixture)).compareBubblePlaces(300_017), `/@fs${resolve('tests/browser/scatterGpuCounts.browser.ts')}`,
  );
  expect({ errors, wrong }).toEqual({ errors: [], wrong: [] });
  // Nearly all rows are alone.
  expect(marked.float).toBeLessThan(20_000);
});

test('the graphics card finds the bubbles of a view exactly like a plain loop', async ({ page }) => {
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  const { errors, passes, wrong } = await page.evaluate(
    async (fixture) => (await import(fixture)).compareBubbles(1_100_017), `/@fs${resolve('tests/browser/scatterGpuCounts.browser.ts')}`,
  );
  expect({ errors, wrong }).toEqual({ errors: [], wrong: [] });
  for (const [name, count] of Object.entries(passes)) expect(count, name).toBeGreaterThan(0);
});
