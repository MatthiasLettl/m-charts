import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

for (const [name, length] of [['small', 10_000], ['large', 5_000_000]] as const) {
  test(`parts of a ${name} buffer go to their places`, async ({ page }) => {
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    const result = await page.evaluate(
      async ({ fixture, length }) => (await import(fixture)).writeParts(length), { fixture: `/@fs${resolve('tests/browser/webglBuffer.browser.ts')}`, length },
    );
    expect(result).toEqual({ error: 0, isBound: true, wrong: 0 });
  });
}
