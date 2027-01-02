import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const fixture = `/@fs${resolve('tests/browser/streamingWindow.browser.ts')}`;

for (const renderer of ['webgpu', 'webgl2'] as const) {
  test(`${renderer} lines show the newest rows in a moving window, also on a slow computer`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1');
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setCPUThrottlingRate', { rate: 3 });
    const { pictures, withHole } = await page.evaluate(async ({ fixture, renderer }) => (await import(fixture)).moveWindow(renderer, 100), { fixture, renderer });
    expect(pictures).toBeGreaterThan(20);
    // Other work on the computer can take the time of a few pictures.
    expect(withHole / pictures).toBeLessThan(0.1);
  });
}
