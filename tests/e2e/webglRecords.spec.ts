import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const fixture = `/@fs${resolve('tests/browser/webglRecords.browser.ts')}`;

// Only computers without a GPU have their points in textures.
test.use({ launchOptions: { args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] } });
test.beforeEach(({ page }) => page.goto(`/@fs${resolve('tests/browser/plots.html')}`));

test('records of any length arrive in the texture', async ({ page }) => {
  expect(await page.evaluate(async (fixture) => (await import(fixture)).writeLengths(), fixture)).toEqual([]);
});

for (const chart of ['line', 'map'] as const) {
  test(`a ${chart} plot with any number of rows draws without an error`, async ({ page }) => {
    const warnings: string[] = [];
    page.on('console', (message) => { if (/INVALID_|GL_INVALID/.test(message.text())) warnings.push(message.text()); });
    const result = await page.evaluate(async ({ chart, fixture }) => (await import(fixture)).drawCounts(chart), { chart, fixture });
    expect(result).toEqual({ failed: [], isSoftware: true });
    expect(warnings).toEqual([]);
  });
}
