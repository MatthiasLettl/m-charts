import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

test.skip(process.env.M_CHARTS_RENDERER_BENCHMARK !== '1', 'Run pnpm benchmark:renderers on a real GPU.');

for (const rate of [1, 4]) {
  for (const chart of ['scatter', 'line', 'map', 'histogram', 'parallel'] as const) {
    for (const renderer of ['webgl2', 'webgpu'] as const) {
      test(`${chart} ${renderer} ${rate}x CPU slowdown`, async ({ page }) => {
        test.setTimeout(120_000);
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        const client = await page.context().newCDPSession(page);
        await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
        await client.send('Emulation.setCPUThrottlingRate', { rate });
        const rows = 100_000;
        const url = `/@fs${resolve('tests/browser/rendererPerformance.browser.ts')}`;
        // Sample V8 and backing stores. Driver and GPU memory are outside CDP's heap.
        const memory = async () => {
          const { usedSize, backingStorageSize } = await client.send('Runtime.getHeapUsage');
          return usedSize + backingStorageSize;
        };
        const before = await memory();
        let peak = before;
        let running = true;
        const monitor = (async () => {
          while (running) {
            peak = Math.max(peak, await memory());
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
        })();
        const timing = await page.evaluate(async ({ chart, renderer, rows, url }) => {
          const { benchmark } = await import(url);
          return benchmark(chart, renderer, rows);
        }, { chart, renderer, rows, url }).finally(async () => {
          running = false;
          await monitor;
        });
        const peakMiB = (peak - before) / 2 ** 20;
        const result = { chart, renderer, rows, rate, ...timing, peakMiB };
        console.log(JSON.stringify(result));
        await test.info().attach('renderer-measurements', { body: JSON.stringify(result), contentType: 'application/json' });
        expect(errors).toEqual([]);
        expect(timing.startupMs).toBeLessThan(8000);
        expect(timing.p95Ms).toBeLessThan(500);
        expect(peakMiB).toBeLessThan(256);
      });
    }
  }
}
