import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const fixture = `/@fs${resolve('tests/browser/dataCore.browser.ts')}`;
const hardware = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';
const renderers = ['webgl2', 'webgpu'] as const;
const errors = new WeakMap<Page, string[]>();

test.beforeEach(async ({ page }) => {
  const messages: string[] = [];
  errors.set(page, messages);
  page.on('pageerror', (error) => messages.push(error.stack ?? error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' || /INVALID_OPERATION|INVALID_VALUE|GPUValidationError|WebGPU/i.test(message.text())) {
      messages.push(message.text());
    }
  });
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
});
test.afterEach(async ({ page }) => {
  await expect(page.locator('#host > *')).toHaveCount(0);
  expect(errors.get(page)).toEqual([]);
});

for (const renderer of renderers) {
  test(`${renderer} crossfilters scatter, histogram and parallel plots`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const { actual, expected, selections } = await page.evaluate(
      async ({ fixture, renderer }) => (await import(fixture)).exerciseLink(renderer), { fixture, renderer },
    );
    expect(actual).toEqual({ ...expected, cancelled: expected.all });
    expect(selections).toEqual([null, null, null]);
  });
}

for (const renderer of renderers) {
  test(`${renderer} crossfilters lines with the other plots`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const { actual, expected, state } = await page.evaluate(
      async ({ fixture, renderer }) => (await import(fixture)).exerciseLineLink(renderer), { fixture, renderer },
    );
    expect(actual).toEqual(expected);
    expect(state).toBe('ready');
  });
}

for (const renderer of renderers) {
  test(`${renderer} keeps plots and link in step`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const result = await page.evaluate(
      async ({ fixture, renderer }) => (await import(fixture)).exerciseLinkSync(renderer), { fixture, renderer },
    );
    expect(result).toEqual({
      afterClear: [0, null], afterEmpty: ['3', '3'], appended: true, appendedAfterResize: true, brushAgain: true, clearedWhileHidden: null, commandAfterFilter: '4,9',
      commandCleared: null, commandLikeBrush: [0, true], commandLikeOption: '1', commandOverBrush: [0, '4,9'],
      controlled: null, emptyBrush: [1, 0], emptyCommit: [null, null], explicitRows: true, filters: [1, 2], heatmap: true, linkOverBrush: [0, '7'],
      marks: [0, 1, null], newValues: true, previewMarks: [true, true], selectRectangle: true, selectRectangleAsync: true,
      parallelShown: ['0', '1', '0,1'], pending: null, sameRows: true, sampleIds: '4', searchAfterFilter: true, themed: [true, null, 0],
    });
  });
}

for (const renderer of renderers) {
  test(`${renderer} takes over earlier selections`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const result = await page.evaluate(
      async ({ fixture, renderer }) => (await import(fixture)).exerciseConnect(renderer), { fixture, renderer },
    );
    expect(result).toEqual({
      appended: true, commands: [2, 3, 3000], controlled: [null, null, null], emptyBrush: [null, 0, null],
      duringPreview: [null, null, null], hidden: [null, null, null], replaced: [null, null, null],
      rowsAfterBrush: [null, 2, null],
    });
  });

  test(`${renderer} draws compact x columns like floats`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const difference = await page.evaluate(
      async ({ fixture, renderer }) => (await import(fixture)).exerciseCompactX(renderer), { fixture, renderer },
    );
    expect(difference).toEqual({
      'density Uint16Array': 0, 'density Uint8Array': 0, 'points Uint16Array': 0, 'points Uint8Array': 0,
    });
  });

  test(`${renderer} selects in the background like the blocking commands`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const { actual, expected, results } = await page.evaluate(
      async ({ fixture, renderer }) => (await import(fixture)).exerciseAsyncSelection(renderer), { fixture, renderer },
    );
    const backends = [renderer === 'webgpu' ? 'webgpu' : 'cpu'];
    for (const name of ['bytes', 'floats', 'index', 'repeatedIndex', 'time']) {
      expect(results[name], name).toMatchObject({ backends, equal: true });
      expect(results[name].selected, name).toBeGreaterThan(10_000);
    }
    expect(actual).toEqual(expected);
  });
}

for (const renderer of renderers) {
  test(`${renderer} shows every point in the density overview`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const result = await page.evaluate(
      async ({ fixture, renderer }) => (await import(fixture)).exerciseDensity(renderer), { fixture, renderer },
    );
    expect(result.density.overview).toBe('density');
    expect(result.density.selected).toBe(0);
    expect(Math.abs(result.density.filled / result.covered - 1)).toBeLessThan(0.02);
    expect(result.withSelection).toMatchObject({ overview: 'density' });
    expect(result.withSelection.selected).toBeGreaterThan(50);
    expect(result.points.overview).toBe('points');
    expect(result.zoomed.overview).toBe('points');
  });

  test(`${renderer} shows glyphs for points without neighbors in the density overview`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const { group, lone, overview, stack } = await page.evaluate(
      async ({ fixture, renderer }) => (await import(fixture)).measureLonePoint(renderer), { fixture, renderer },
    );
    expect(overview).toBe('density');
    expect(lone).toBeGreaterThan(20);
    // Many points at one place look like one, and points that are close share the area of one.
    expect(stack).toBe(lone);
    expect(group).toBeGreaterThan(10);
    expect(group).toBeLessThan(lone * 1.5);
  });

  test(`${renderer} draws points at their place deep in a year of milliseconds`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const errors = await page.evaluate(
      async ({ fixture, renderer }) => (await import(fixture)).measureDeepPoint(renderer), { fixture, renderer },
    );
    for (const error of errors) expect(error).toBeLessThan(1);
  });

  test(`${renderer} previews, commits and cancels a linked lasso`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    // Space must not scroll the page.
    await page.setViewportSize({ height: 1000, width: 900 });
    const box = await page.evaluate(
      async ({ fixture, renderer }) => (await import(fixture)).createGesturePlots(renderer), { fixture, renderer },
    );
    const read = () => page.evaluate(async () => {
      const { gesture } = globalThis as unknown as { gesture: { read(): unknown; settle(): Promise<void> } };
      await gesture.settle();
      return gesture.read() as { events: string[]; histogram: number; selection: number };
    });
    const at = (x: number, y: number) => [box.x + x * box.width, box.y + y * box.height] as const;
    const drag = async (size: number) => {
      await page.keyboard.down('Space');
      await page.mouse.move(...at(0.2, 0.2));
      await page.mouse.down({ button: 'right' });
      for (const [x, y] of [[0.2 + size, 0.2], [0.2 + size, 0.2 + size], [0.2, 0.2 + size]]) {
        await page.mouse.move(...at(x!, y!), { steps: 4 });
      }
    };
    await drag(0.4);
    const preview = await read();
    expect(preview.histogram).toBeLessThan(40_000);
    expect(preview.histogram).toBeGreaterThan(10_000);
    expect(preview).toMatchObject({ events: ['brushstart'], selection: 0 });
    await page.mouse.up({ button: 'right' });
    await page.keyboard.up('Space');
    await expect.poll(async () => (await read()).selection).toBeGreaterThan(10_000);
    const committed = await read();
    expect(committed.histogram).toBe(committed.selection);

    // A gesture that the browser takes away leaves the selection as it was.
    await drag(0.2);
    const second = await read();
    expect(second.events).toEqual(['brushstart']);
    expect(second.histogram).toBeLessThan(committed.histogram / 2);
    await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1 })));
    expect(await read()).toEqual({ ...committed, events: ['brushcancel'] });
    await page.mouse.up({ button: 'right' });
    await page.keyboard.up('Space');

    // An outline without an area selects nothing, so its preview shows every row.
    await page.evaluate(() => (globalThis as unknown as { gesture: { link: { clear(): void } } }).gesture.link.clear());
    await read();
    await page.keyboard.down('Space');
    await page.mouse.move(...at(0.2, 0.2));
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(...at(0.6, 0.6));
    expect(await read()).toMatchObject({ events: ['brushstart'], histogram: 120_000 });
    await page.mouse.up({ button: 'right' });
    await page.keyboard.up('Space');
    expect(await read()).toEqual({ events: ['brushcancel'], histogram: 120_000, selection: 0 });
    await page.evaluate(() => (globalThis as unknown as { gesture: { dispose(): void } }).gesture.dispose());
  });
}

for (const renderer of renderers) {
  test(`${renderer} histogram shows the same before and after its rows are in order`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const result = await page.evaluate(
      async ({ fixture, renderer }) => (await import(fixture)).exerciseHistogramOrder(renderer), { fixture, renderer },
    );
    expect(result).toEqual({ hasSameCounts: [true, true], hasSamePixels: true, indexed: 1_000_000, isDrawn: true, selected: true });
  });
}

test('plots share one WebGPU device and equal columns', async ({ page }) => {
  test.skip(!hardware);
  const result = await page.evaluate(async (fixture) => (await import(fixture)).exerciseSharedGpu(), fixture);
  // Three scatter plots of x, y and z, and one more scatter plot of the linked rows.
  expect(result.running).toEqual({
    columnBytes: 3 * 20_000 + 2 * 2000, columnCount: 5, devices: 1, plotCount: 6, savedBytes: 3 * 20_000 + 0,
  });
  expect(result.sharedPixels).toEqual([result.ownPixels, result.ownPixels]);
  expect(result.afterFirst).toEqual({ pixels: result.ownPixels, plotCount: 2 });
  expect(result.start).toBe('cancelled');
  expect(result.afterCancel).toMatchObject({ columnCount: 3, plotCount: 2 });
  expect(result.closed).toEqual({ columnBytes: 0, columnCount: 0, plotCount: 0, savedBytes: 0 });
  expect(result.reopenedPixels).toBe(result.ownPixels);
  expect(result.total).toBe(2);
});
