import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const hardware = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';
const images = `/@fs${resolve('tests/browser/scatterInteractionImages.browser.ts')}`;
const contracts = `/@fs${resolve('tests/browser/rendererContracts.browser.ts')}`;

test.beforeEach(async ({ page }) => {
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  await page.exposeFunction('capture', async () => (await page.locator('#host').screenshot()).toString('base64'));
});

for (const [mode, corners] of [['points', 1], ['bubble', 6]] as const) {
  test(`${mode} never keep a computer without a graphics card busy with all rows at once`, async ({ page }) => {
    test.skip(hardware, 'Graphics cards draw this many rows in one go.');
    const result = await page.evaluate(async ({ images, mode }) => (await import(images)).dragBeforeFirstPicture(mode, 400_000), { images, mode });
    expect(result.colorCount).toBeGreaterThan(2);
    expect(result.mostRows).toBeLessThanOrEqual(125_000 * corners);
    expect(result.share).toBeLessThan(0.001);
  });
}

for (const [mode, rows] of [['points', 1_200_000], ['density', 5_000_000], ['selection', 1_200_000], ['bubble', 1_200_000], ['heatmap', 1_200_000]] as const) {
  test(`WebGL2 ${mode} moves finished images during a drag and shows every point at rest`, async ({ page }) => {
    test.skip(!hardware, 'Millions of points need a GPU.');
    const result = await page.evaluate(async ({ images, mode, rows }) =>
      (await import(images)).dragScatter(mode, rows), { images, mode, rows });
    // At rest, after work outside the canvas and after a commit, the image is that of a new plot. Only the edge of
    // a glyph can round differently in a larger texture, which happens to a few of the pixels.
    expect(result).toMatchObject({ error: 0, lastShownMatches: true });
    for (const { share } of [result.committed, result.idle, result.settled]) expect(share).toBeLessThan(2e-5);
    // Cells and bubbles are drawn again in every frame.
    if (mode === 'bubble' || mode === 'heatmap') return;
    // Slow GPUs move the last image in between, and quick ones draw every point in every frame.
    expect(result.cached + result.fresh).toBeGreaterThan(30);
    expect(result.fresh).toBeGreaterThan(0);
    // Images follow each other as fast as the GPU draws them, but never more than one per plot and frame.
    // Selected points take a second pass.
    expect(result.mostRowsPerStep).toBeLessThanOrEqual((mode === 'selection' ? 8 : 4) * rows);
    expect(result.densityFrames > 0).toBe(mode === 'density');
    // The moved image may lie half a pixel off and shows the counts of its own window.
    expect(result.moving.share).toBeLessThan(0.05);
    expect(result.zoomed.share).toBeLessThan(0.05);
  });
}

for (const [mode, rows] of [['points', 1_200_000], ['selection', 900_000], ['bubble', 200_000], ['heatmap', 200_000]] as const) {
  test(`WebGL2 ${mode} keeps up with small steps and jumps after a zoom`, async ({ page }) => {
    test.skip(!hardware);
    const { most, shares } = await page.evaluate(async ({ images, mode, rows }) =>
      (await import(images)).jumpScatter(mode, rows), { images, mode, rows });
    // An image can end and the next one start in the same frame.
    expect(most).toBeLessThanOrEqual(2 * rows);
    // Small glyphs change at their edges when an image lies half a pixel off.
    expect(Math.max(...shares)).toBeLessThan(0.1);
  });
}

test('webgpu shows new points of many rows during a gesture', async ({ page }) => {
  test.skip(!hardware);
  const result = await page.evaluate(async (images) => (await import(images)).flyScatter('webgpu', 40_000_000, 'preview'), images);
  // Most rows are hidden, so a picture takes much less time than all of them would.
  if (result.lastPictureMs < 150) expect(result.new).toBeGreaterThan(5);
  expect(result.settled.share).toBeLessThan(2e-5);
});

for (const renderer of ['webgl2', 'webgpu'] as const) {
  test(`${renderer} counts bubbles again all the time while the view gets closer`, async ({ page }) => {
    test.skip(!hardware);
    const result = await page.evaluate(async ({ images, renderer }) => (await import(images)).flyScatter(renderer, 1_000_000, 'preview', 'bubble'), { images, renderer });
    // Bubbles keep their size, so the last picture of them never fits a closer view.
    if (result.lastPictureMs < 150) expect(result.new).toBeGreaterThan(10);
    expect(result.settled.share).toBeLessThan(2e-5);
  });

  test(`${renderer} shows the bubbles of new places before a drag ends`, async ({ page }) => {
    test.skip(!hardware);
    const { share } = await page.evaluate(async ({ images, renderer }) => (await import(images)).holdBubbles(renderer, 1_500_000), { images, renderer });
    // The image of WebGL2 may lie half a pixel off.
    expect(share).toBeLessThan(renderer === 'webgpu' ? 2e-5 : 0.05);
  });
}

for (const renderer of ['webgl2', 'webgpu'] as const) {
  for (const reason of ['commit', 'preview'] as const) {
    test(`${renderer} shows new points while the view moves all the time (${reason})`, async ({ page }) => {
      test.skip(!hardware);
      const result = await page.evaluate(async ({ images, reason, renderer }) =>
        (await import(images)).flyScatter(renderer, 3_000_000, reason), { images, reason, renderer });
      // Views come faster than their pictures and must not cancel them. Those that take very long wait for the end of a gesture.
      if (reason === 'commit' || result.lastPictureMs < 200) expect(result.new).toBeGreaterThan(2);
      // The last one follows the view meanwhile. A slow GPU needs a few frames for that too.
      expect(result.moved + result.new).toBeGreaterThan(Math.min(result.steps * 2 / 3, result.new * 5));
      expect(result.colorCount).toBeGreaterThan(2);
      expect(result.settled.share).toBeLessThan(2e-5);
    });
  }
}

// WebGPU starts again with a large frame, but finishes one that it handed over as a whole.
for (const [renderer, rows] of [['webgl2', 400_000], ['webgpu', 60_000]] as const) {
  test(`${renderer} shows all rows of a stream that pauses while a frame is in work`, async ({ page }) => {
    test.skip(!hardware);
    const { first, last } = await page.evaluate(async ({ images, renderer, rows }) =>
      (await import(images)).pauseStream(renderer, rows), { images, renderer, rows });
    expect(first).toBeGreaterThan(20);
    expect(last).toBeGreaterThan(20);
  });
}

for (const renderer of ['webgl2', 'webgpu'] as const) {
  for (const [name, options] of Object.entries({
    'colors': { rows: 150_000 },
    'colors in a part of the data': { isZoomed: true, rows: 450_000 },
    'one color': { hasOneColor: true, rows: 450_000 },
    'large batches': { batch: 220_000, rows: 1_300_000, selected: 60_000 },
    'selected rows': { rows: 450_000, selected: 60_000 },
    'sorted rows': { batch: 59_999, isSorted: true, rows: 1_400_000 },
  })) {
    test(`${renderer} draws only the new rows of a stream with ${name}`, async ({ page }) => {
      test.skip(!hardware);
      const result = await page.evaluate(async ({ images, options, renderer }) =>
        (await import(images)).growStream(renderer, options), { images, options, renderer });
      expect(result.colorCount).toBeGreaterThan(2);
      expect(result.open.share).toBeLessThan(2e-5);
      expect(result.finished.share).toBeLessThan(2e-5);
      expect(result.checkedRows).toBe(0);
      if ('isSorted' in options) return;
      // Both plots draw them once, and once more for the selection.
      expect(result.drawn).toBeLessThanOrEqual(result.newRows * 4);
    });
  }
}

for (const renderer of ['webgl2', 'webgpu'] as const) {
  test(`${renderer} keeps the order of rows that are sorted by X while the view zooms`, async ({ page }) => {
    test.skip(!hardware);
    const { all, part } = await page.evaluate(async ({ images, renderer }) => (await import(images)).zoomPairs(renderer), { images, renderer });
    expect(all.filter(Boolean).length).toBeGreaterThan(100);
    expect(part).toEqual(all);
  });
}

test('WebGPU has all rows of a stream that went on while its lost device came back', async ({ page }) => {
  test.skip(!hardware);
  const { restored, share } = await page.evaluate(async (images) => (await import(images)).loseStreamDevice('webgpu'), images);
  expect(restored).toBe(1);
  expect(share).toBeLessThan(2e-5);
});

for (const renderer of ['webgl2', 'webgpu'] as const) {
  test(`${renderer} colors rows by Y while the origin of Y moves`, async ({ page }) => {
    test.skip(!hardware);
    const { colorCount, errors, share } = await page.evaluate(async ({ images, renderer }) => (await import(images)).colorWhileMoving(renderer), { images, renderer });
    expect(errors).toEqual([]);
    expect(colorCount).toBeGreaterThan(100);
    expect(share).toBeLessThan(2e-5);
  });
}

test('WebGPU counts bubbles on the GPU while the origin of X moves', async ({ page }) => {
  test.skip(!hardware);
  const { colorCount, errors, isCounted, share } = await page.evaluate(async (images) => (await import(images)).countWhileMoving(), images);
  expect(errors).toEqual([]);
  expect(isCounted).toBe(true);
  expect(colorCount).toBeGreaterThan(1);
  expect(share).toBeLessThan(2e-5);
});

for (const [name, width, options] of [
  ['the density of a large screen', 2_560, { height: 1_440, overviewMode: 'density', rows: 2_000_000 }],
  ['a very wide plot', 6_016, { height: 400, overviewMode: 'points', rows: 20_000 }],
] as const) {
  test(`WebGPU draws ${name} on devices with small buffers and textures`, async ({ page }) => {
    test.skip(!hardware);
    await page.setViewportSize({ height: options.height, width });
    const result = await page.evaluate(async ({ images, options }) => (await import(images)).drawWithinLimits(options), { images, options });
    expect(result.errors).toEqual([]);
    expect(result.colorCount).toBeGreaterThan(20);
    // Margins of another size round the edges of a few marks differently.
    expect(result.share).toBeLessThan(2e-5);
  });
}

for (const renderer of ['webgl2', 'webgpu'] as const) {
  test(`${renderer} shows large marks through small holes in what lies above them`, async ({ page }) => {
    test.skip(!hardware);
    await page.setViewportSize({ height: 900, width: 1_200 });
    for (const radius of [30, 60, 70, 140, 280]) {
      const { red } = await page.evaluate(async ({ images, radius, renderer }) =>
        (await import(images)).drawBelowHoles(renderer, radius), { images, radius, renderer });
      expect(red, `radius ${radius}`).toBeGreaterThan(100);
    }
  });
}

test('WebGPU shows the last view of a pan as soon as the GPU has time, also while a stream is open', async ({ page }) => {
  test.skip(!hardware);
  const { last, shown, whileBusy } = await page.evaluate(async (images) => (await import(images)).panOpenStream(60_000), images);
  expect(whileBusy).toBeLessThan(last);
  expect(shown).toBe(last);
});

for (const renderer of ['webgl2', 'webgpu'] as const) {
  test(`${renderer} plots with the same Y column can be deep in different places of it`, async ({ page }) => {
    test.skip(!hardware);
    const result = await page.evaluate(async ({ images, renderer }) =>
      (await import(images)).shareColumn(renderer, 20_000), { images, renderer });
    expect(result.colorCount).toBeGreaterThan(2);
    expect(result.share).toBeLessThan(2e-5);
  });

  for (const isCalculated of [false, true]) {
    test(`${renderer} plots keep ${isCalculated ? 'calculated ' : ''}columns with a near origin while styles and rows change`, async ({ page }) => {
      test.skip(!hardware);
      const errors: string[] = [];
      page.on('console', (message) => { if (/destroyed|invalid/iu.test(message.text())) errors.push(message.text()); });
      const result = await page.evaluate(async ({ images, isCalculated, renderer }) =>
        (await import(images)).restyleDeepPlots(renderer, 300_000, isCalculated), { images, isCalculated, renderer });
      expect(errors).toEqual([]);
      expect(result.colorCount).toBeGreaterThan(2);
      // A near origin may be off by an eighth of a pixel.
      expect(result.share).toBeLessThan(5e-4);
      expect(result.movedColumns).toBe(0);
    });
  }
}

for (const renderer of ['webgl2', 'webgpu'] as const) {
  for (const mode of ['bubble', 'points'] as const) {
    test(`${renderer} ${mode} get another size`, async ({ page }) => {
      test.skip(!hardware);
      const { changed, settled } = await page.evaluate(async ({ images, mode, renderer }) =>
        (await import(images)).resizeMarks(renderer, mode), { images, mode, renderer });
      expect(changed).toBeGreaterThan(0.01);
      expect(settled).toBe(0);
    });
  }
}

for (const renderer of ['webgl2', 'webgpu'] as const) {
  test(`${renderer} leaves out bubbles beyond the edge of the view`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const { colorCount, shares } = await page.evaluate(async ({ images, renderer }) =>
      (await import(images)).leaveBubbleOutside(renderer), { images, renderer });
    expect(colorCount).toBeGreaterThan(2);
    // On the edge it belongs to the view, and a millisecond next to it not yet.
    expect(shares).toEqual([0, 0, 0, expect.any(Number)]);
    expect(shares[3]).toBeGreaterThan(0.001);
  });
  test(`${renderer} draws the bubbles that an app counted as they are`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const { moved, shares: [, share] } = await page.evaluate(async ({ images, renderer }) => (await import(images)).drawOwnBubbles(renderer), { images, renderer });
    expect(share).toBeGreaterThan(0.0001);
    expect(moved).toBeGreaterThan(0.0001);
  });
  test(`${renderer} draws each cell of a heatmap at its place`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const { cells, largest, selectedPixels } = await page.evaluate(async ({ images, renderer }) =>
      (await import(images)).drawOwnHeatmap(renderer), { images, renderer });
    expect(cells).toBeGreaterThan(20);
    expect(largest).toBeLessThanOrEqual(2);
    expect(selectedPixels).toBeGreaterThan(100);
  });
  test(`${renderer} draws bubbles that lie exactly on the edge of the view`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    expect(await page.evaluate(async ({ images, renderer }) => (await import(images)).drawEdgeBubble(renderer), { images, renderer }))
      .toBeGreaterThan(0.0001);
  });
  test(`${renderer} finds selected rows of a heatmap in short steps, and at once for points`, async ({ page }) => {
    test.skip(!hardware);
    const result = await page.evaluate(async ({ images, renderer }) => (await import(images)).selectWhileCounting(renderer), { images, renderer });
    expect(result).toMatchObject({ atOnce: 0, later: [500_000], share: 0 });
    expect(result.colorCount).toBeGreaterThan(2);
  });
}

for (const renderer of ['webgl2', 'webgpu'] as const) for (const chart of ['scatter', 'heatmap', 'line', 'map', 'histogram', 'parallel'] as const) {
  test(`${renderer} ${chart} keeps its picture while its size changes`, async ({ page }) => {
    test.skip(!hardware);
    const result = await page.evaluate(async ({ chart, contracts, renderer }) => (await import(contracts)).resizePlot(chart, renderer), { chart, contracts, renderer });
    expect(result).toEqual({ empty: 0, expected: result.expected, width: result.expected });
  });
}

for (const [chart, onlyHover, count] of [
  ['scatter', false, 1], ['line', false, 1], ['map', false, 1], ['histogram', false, 1], ['parallel', false, 2], ['parallel', true, 1],
] as const) {
  test(`${chart} looks the same after it lost its ${onlyHover ? 'hovered lines' : 'contexts'}`, async ({ page }) => {
    const result = await page.evaluate(async ({ chart, contracts, onlyHover }) =>
      (await import(contracts)).loseContexts(chart, onlyHover), { chart, contracts, onlyHover });
    expect(result).toEqual({ count, hovered: onlyHover, isEmpty: false, isSame: true });
  });
}

for (const chart of ['scatter', 'line', 'histogram', 'parallel'] as const) {
  test(`${chart} reports its GPU and prefers WebGL2 on a GPU to WebGPU in software`, async ({ page }) => {
    test.skip(!hardware);
    const result = await page.evaluate(async ({ contracts, chart }) => {
      const { plots } = await import(contracts);
      const inspect = async (renderer: string) => {
        const plot = await plots[chart]({ renderer });
        const { fallbackReason, gpu, renderer: resolved, software } = plot.getDiagnostics();
        plot.dispose();
        return { fallbackReason, named: typeof gpu === 'string' && gpu.length > 0, resolved, software };
      };
      const [webgpu, webgl2] = [await inspect('webgpu'), await inspect('webgl2')];
      // Only the information changes, so that the adapter still works.
      Object.defineProperty(GPUAdapter.prototype, 'info', {
        value: { architecture: '', description: '', device: '', isFallbackAdapter: true, vendor: '' },
      });
      return { auto: await inspect('auto'), forced: await inspect('webgpu'), webgl2, webgpu };
    }, { chart, contracts });
    expect(result.webgpu).toEqual({ fallbackReason: undefined, named: true, resolved: 'webgpu', software: false });
    expect(result.webgl2).toEqual({ fallbackReason: undefined, named: true, resolved: 'webgl2', software: false });
    expect(result.auto).toEqual({
      fallbackReason: expect.stringMatching(/software/u), named: true, resolved: 'webgl2', software: false,
    });
    expect(result.forced).toMatchObject({ resolved: 'webgpu', software: true });
  });
}
