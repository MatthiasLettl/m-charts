import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { readShaderBounds, watchShaderBounds } from './shaderBounds.js';

test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires an actual WebGPU adapter.');

test.beforeEach(async ({ page }) => { await watchShaderBounds(page); });
test.afterEach(async ({ page }) => {
  const { checked, outside, unused } = await readShaderBounds(page);
  expect(checked).toBeGreaterThan(5);
  expect(outside, 'No shader looks beyond the end of a buffer').toEqual({});
  expect(unused, 'Safari makes no pipeline with a constant that nothing uses').toEqual([]);
});

test('the graphics card counts and selects the cells of a heat map exactly like a plain loop', async ({ page }) => {
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  const result = await page.evaluate(
    async (fixture) => (await import(fixture)).compareHeatmapCounts(1_100_017), `/@fs${resolve('tests/browser/scatterGpuCounts.browser.ts')}`,
  );
  expect(result).toEqual({ checked: 20, errors: [], wrong: [] });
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

test('the graphics card draws rows without a selection', async ({ page }) => {
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  await page.exposeFunction('capture', async () => (await page.locator('#host').screenshot()).toString('base64'));
  const { finished } = await page.evaluate(
    async (fixture) => (await import(fixture)).growStream('webgpu', { rows: 450_000 }), `/@fs${resolve('tests/browser/scatterInteractionImages.browser.ts')}`,
  );
  expect(finished.share).toBeLessThan(2e-5);
});

test('the graphics card counts only the new rows of a stream', async ({ page }) => {
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  const { errors, starts, wrong } = await page.evaluate(
    async (fixture) => (await import(fixture)).compareStreamedCounts(2_700_017), `/@fs${resolve('tests/browser/scatterGpuCounts.browser.ts')}`,
  );
  expect({ errors, wrong }).toEqual({ errors: [], wrong: [] });
  for (const hasSelection of [false, true]) {
    expect(starts[`heatmap ${hasSelection}`]).toEqual([0, 1_500_000]);
    // The first count of a view looks for the bubbles in view and then for all.
    expect(starts[`bubble ${hasSelection}`].slice(-2)).toEqual([1_100_128, 1_500_000]);
  }
});
