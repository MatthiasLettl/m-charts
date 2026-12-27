import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const fixture = `/@fs${resolve('tests/browser/parallelRandom.browser.ts')}`;

for (const seed of [1, 2, 3]) {
  test(`shaders count like a loop after random changes of a chart, part ${seed}`, async ({ page }) => {
    test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1');
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    const { differences, done, errors } = await page.evaluate(async ({ fixture, options }) => (await import(fixture)).compareRandomCounts(options), { fixture, options: { seed, steps: Number(process.env.STEPS ?? 60) } });
    if (process.env.STEPS) console.log(JSON.stringify(done));
    expect(errors).toEqual([]);
    expect(differences).toEqual([]);
    for (const change of ['append', 'axes', 'brush', 'color', 'counts', 'exact counts', 'filter', 'rows inside of brushes', 'styled counts', 'values']) expect(done[change], change).toBeGreaterThan(0);
  });
}
