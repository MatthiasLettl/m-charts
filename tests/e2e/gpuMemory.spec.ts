import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires an actual WebGPU adapter.');

const fixture = `/@fs${resolve('tests/browser/gpuMemory.browser.ts')}`;

test.beforeEach(async ({ page }) => { await page.goto(`/@fs${resolve('tests/browser/plots.html')}`); });

test('no calculation on the graphics card has a wrong result when a buffer gets no memory', async ({ page }) => {
  const { isRight, results } = await page.evaluate(async (fixture) => (await import(fixture)).calculateWithoutMemory(65_569), fixture);
  expect(isRight).toBe(true);
  for (const [name, { gaveUp, isKnown, wrong }] of Object.entries<{ gaveUp: number; isKnown: boolean; wrong: number }>(results)) {
    expect({ gaveUp: gaveUp > 2, isKnown, wrong }, name).toEqual({ gaveUp: true, isKnown: true, wrong: 0 });
  }
});

test('the processor finds the rows of a parallel plot when a buffer gets no memory', async ({ page }) => {
  const results = await page.evaluate(async (fixture) => (await import(fixture)).useParallelPlotWithoutMemory(1_000_003), fixture);
  for (const [name, [expected, ...found]] of Object.entries<unknown[][]>(results)) {
    for (const values of found) expect(values, name).toEqual([...expected!.slice(0, -1), true]);
  }
});
