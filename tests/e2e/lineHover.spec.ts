import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const fixture = `/@fs${resolve('tests/browser/lineHover.browser.ts')}`;

for (const renderer of ['webgl2', 'webgpu'] as const) {
  test(`${renderer} a hover over a line that is still being sorted finds the right row`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1');
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    const { asked, expected, released, rested } = await page.evaluate(async ({ fixture, renderer }) => (await import(fixture)).hoverEarly(renderer), { fixture, renderer });
    expect(expected).toBeGreaterThan(0);
    expect({ asked, released, rested }).toEqual({ asked: expected, released: [], rested: [expected] });
  });
}
