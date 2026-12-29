import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Chart, Source } from '../browser/randomChanges.browser.js';

const fixture = `/@fs${resolve('tests/browser/randomChanges.browser.ts')}`;
const hasGpu = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';
/** Sequences of changes per chart and source. More of them find more. */
const seeds = Number(process.env.SEEDS ?? 2);
const CHARTS: readonly Chart[] = ['histogram', 'line', 'map', 'parallel', 'scatter', 'table'];
const SOURCES: readonly Source[] = ['columns', 'stream', 'view'];
const ROWS = [40, 3_000, 60_000];

for (const renderer of ['webgl2', 'webgpu'] as const) {
  for (const chart of CHARTS) {
    if (chart === 'table' && renderer === 'webgpu') continue;
    test(`${chart === 'table' ? 'canvas2d' : renderer} ${chart} looks like a new one after random changes`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hasGpu, 'Requires an actual WebGPU adapter.');
      test.setTimeout((hasGpu ? 30_000 : 90_000) * seeds);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(String(error.stack)));
      page.on('console', (message) => { if (message.type() === 'error' || message.text().includes('GL_INVALID')) errors.push(message.text()); });
      await page.setViewportSize({ height: 600, width: 800 });
      await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
      await page.exposeFunction('capture', async () => (await page.locator('#host').screenshot({ scale: 'css' })).toString('base64'));
      await page.exposeFunction('moveMouse', async (kind: string, x: number, y: number, dx = 0, dy = 0) => {
        await page.mouse.move(x, y);
        if (kind === 'wheel') await page.mouse.wheel(dx, dy);
        if (kind === 'click') await page.mouse.click(x, y);
        if (!kind.endsWith('drag')) return;
        if (kind === 'shift+drag') await page.keyboard.down('Shift');
        await page.mouse.down();
        await page.mouse.move(x + dx, y + dy, { steps: 4 });
        await page.mouse.up();
        await page.keyboard.up('Shift');
      });
      // Without a graphics card, answers can take longer than a test should wait for each of them. With WebGPU, parallel coordinates find the
      // nearest line on 65,534 steps of each axis, which can also cover values that earlier filters showed.
      const gestureCount = !hasGpu || (chart === 'parallel' && renderer === 'webgpu') ? 0 : 5;
      let largestColorCount = 0;
      for (let seed = 1; seed <= seeds; seed += 1) {
        for (const [index, source] of SOURCES.entries()) {
          const options = { chart, gestureCount, renderer, rows: ROWS[(seed + index) % ROWS.length]!, seed: seed * 1_000 + index, source };
          const { answers, colorCount, errors: listenerErrors, expectedAnswers, share, steps } = await page.evaluate(async ({ fixture, options }) => (await import(fixture)).compareAfterChanges(options), { fixture, options });
          const name = `${source}, ${options.rows} rows, seed ${options.seed}: ${steps}`;
          expect.soft([...listenerErrors, ...errors.splice(0)], name).toEqual([]);
          expect.soft(share, name).toBeLessThan(1e-3);
          expect.soft(answers, name).toEqual(expectedAnswers);
          largestColorCount = Math.max(largestColorCount, colorCount);
        }
      }
      expect(largestColorCount).toBeGreaterThan(chart === 'table' ? 10 : 20);
    });
  }
}

for (const renderer of ['webgl2', 'webgpu'] as const) {
  // Rows of a table can have bars, whose length depends on all rows.
  for (const chart of CHARTS.filter((name) => name !== 'table')) {
    test(`${renderer} ${chart} with hidden rows looks like one that never had them`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hasGpu, 'Requires an actual WebGPU adapter.');
      test.setTimeout((hasGpu ? 30_000 : 60_000) * seeds);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(String(error.stack)));
      page.on('console', (message) => { if (message.type() === 'error' || message.text().includes('GL_INVALID')) errors.push(message.text()); });
      await page.setViewportSize({ height: 600, width: 800 });
      await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
      await page.exposeFunction('capture', async () => (await page.locator('#host').screenshot({ scale: 'css' })).toString('base64'));
      let largestColorCount = 0;
      for (let seed = 1; seed <= seeds * 3; seed += 1) {
        // How fine a line with many rows is depends on all of them.
        const options = { chart, renderer, rows: ROWS[seed % (chart === 'line' ? 2 : 3)]!, seed };
        const { colorCount, errors: listenerErrors, share, visibleCount } = await page.evaluate(async ({ fixture, options }) => (await import(fixture)).compareWithVisibleRows(options), { fixture, options });
        const name = `${visibleCount} of ${options.rows} rows, seed ${seed}`;
        expect.soft([...listenerErrors, ...errors.splice(0)], name).toEqual([]);
        expect.soft(share, name).toBeLessThan(1e-3);
        largestColorCount = Math.max(largestColorCount, colorCount);
      }
      expect(largestColorCount).toBeGreaterThan(20);
    });
  }
}
