import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const ROWS = 1_000_003;
const fixture = `/@fs${resolve('tests/browser/scatterStyles.browser.ts')}`;
const hasGpu = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';

/** Everything on the console but the notes that Chromium leaves there when it takes a picture without a graphics card. */
function watchConsole(page: Page): string[] {
  const messages: string[] = [];
  page.on('console', (message) => { if (message.type() !== 'log' && !message.text().includes('GPU stall due to ReadPixels')) messages.push(message.text()); });
  return messages;
}

for (const renderer of ['webgl2', 'webgpu'] as const) {
  test(`${renderer} works out styles like the columns that an application reads`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hasGpu, 'Requires an actual WebGPU adapter.');
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    const { errors, results } = await page.evaluate(
      async ({ fixture, renderer, rows }) => (await import(fixture)).comparePaintedStyles(renderer, rows),
      { fixture, renderer, rows: ROWS },
    );
    expect(errors).toEqual([]);
    for (const [name, { different, far, hasLargestSize }] of Object.entries<Record<string, number | boolean>>(results)) {
      expect({ far, hasLargestSize }, name).toEqual({ far: 0, hasLargestSize: true });
      // The shaders calculate with 32-bit floats, so a value at the edge of two steps can get the other one.
      expect(different, name).toBeLessThan(ROWS / 1_000);
    }
    // Another ramp needs the rows of its rules at most, and no column again.
    expect(results['rules 1'].bytesPerRow).toBeLessThan(0.5);
    // A scale of several colors does not even need these.
    expect(results['joined 1'].bytesPerRow).toBeLessThan(0.01);
  });

  test(`${renderer} works out the same styles when the graphics card cannot keep the columns of the rules`, async ({ page }) => {
    test.slow(!hasGpu, 'Many rows take seconds without a graphics card.');
    test.skip(renderer === 'webgpu' && !hasGpu, 'Requires an actual WebGPU adapter.');
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    // More than one part of the rows.
    const result = await page.evaluate(async ({ fixture, renderer, rows }) => (await import(fixture)).comparePassingColumns(renderer, rows), { fixture, renderer, rows: 2 ** 23 + 300_001 });
    expect(result).toEqual({ different: [0, 0, 0, 0, 0, 0], errors: [] });
  });

  for (const [order, rows] of [
    ['any order', 300_000], ['the order of X', 1_000_000], ['the order of X, and more than keep it', 1_200_000],
  ] as const) test(`${renderer} leaves out only marks that others cover, with rows in ${order}`, async ({ page }) => {
    test.slow(!hasGpu, 'Large marks take seconds without a graphics card.');
    test.skip(renderer === 'webgpu' && !hasGpu, 'Requires an actual WebGPU adapter.');
    const errors = watchConsole(page);
    await page.setViewportSize({ height: 400, width: 400 });
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    await page.exposeFunction('takePicture', async () => (await page.screenshot({ scale: 'css' })).toString('base64'));
    const result = await page.evaluate(
      async ({ fixture, isSorted, renderer, rows }) => (await import(fixture)).compareWithTopRows(renderer, rows, isSorted), { fixture, isSorted: order !== 'any order', renderer, rows },
    );
    expect(Object.values(result.different)).toEqual(Object.values(result.different).map(() => 0));
    // Smaller marks are only cut when the shaders for that are ready in time, and none of them without a graphics card.
    expect(result.cut).toEqual(order === 'any order' || result.isSoftware ? [] : expect.arrayContaining([90, 190]));
    expect(errors).toEqual([]);
  });

  test(`${renderer} cuts large marks where others hide them`, async ({ page }) => {
    test.skip(!hasGpu, 'Marks are only cut with a graphics card.');
    const errors = watchConsole(page);
    await page.setViewportSize({ height: 400, width: 400 });
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    await page.exposeFunction('takePicture', async () => (await page.screenshot({ scale: 'css' })).toString('base64'));
    const result = await page.evaluate(async ({ fixture, renderer }) => (await import(fixture)).compareCutMarks(renderer, 300_000), { fixture, renderer });
    for (const [name, { colors, cuts, largestStep }] of Object.entries<Record<string, number>>(result)) {
      expect(cuts, name).toBeGreaterThan(0);
      expect(colors, name).toBeGreaterThan(1_000);
      // What hides a mark lets through less than half a step of a color.
      expect(largestStep, name).toBeLessThanOrEqual(name === 'opaque' ? 0 : 1);
    }
    expect(errors).toEqual([]);
  });

  test(`${renderer} shows some pictures on the way while the look changes faster than it draws`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hasGpu, 'Requires an actual WebGPU adapter.');
    await page.setViewportSize({ height: 400, width: 800 });
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    await page.exposeFunction('takePicture', async () => (await page.screenshot({ scale: 'css' })).toString('base64'));
    const result = await page.evaluate(async ({ fixture, renderer, rows }) => (await import(fixture)).changeWithoutPause(renderer, rows), { fixture, renderer, rows: hasGpu ? 1_000_000 : 200_000 });
    expect(result).toEqual({ opacity: { isLastShown: true, shown: 3 }, size: { isLastShown: true, shown: 3 } });
  });

  for (const [title, run, rows, largestStep] of [
    ['shows points with the styles that changed while it showed something else', 'compareModeChanges', 300_000, 0],
    ['shows styles of each kind after those of each other kind', 'compareStyleChanges', 50_000, 0],
    // Enough rows that some of them are shown first, also instead of others. How many are drawn at once depends on the time,
    // and points that show through by less than half a step are left out.
    ['shows all rows after changes while they were on their way', 'compareEarlyChanges', 8_400_000, 1],
    ['shows arrays that have other values than before', 'compareRefilledColumns', 100_000, 0],
    ['shows whole numbers with a sign where floats are', 'compareSignedColumns', 3_001, 1],
  ] as const) {
    test(`${renderer} ${title}`, async ({ page }) => {
      test.slow(!hasGpu, 'Many rows take seconds without a graphics card.');
      test.skip(renderer === 'webgpu' && !hasGpu, 'Requires an actual WebGPU adapter.');
      await page.setViewportSize({ height: 400, width: 800 });
      await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
      await page.exposeFunction('takePicture', async () => (await page.screenshot({ scale: 'css' })).toString('base64'));
      const result = await page.evaluate(async ({ fixture, renderer, rows, run }) => (await import(fixture))[run](renderer, rows), { fixture, renderer, rows, run });
      for (const [name, { colors, largestStep: step }] of Object.entries<{ colors: number; largestStep: number }>(result)) {
        expect(step, name).toBeLessThanOrEqual(largestStep);
        expect(colors, name).toBeGreaterThan(run === 'compareModeChanges' ? 300 : 1);
      }
    });
  }
}

test('webgpu shows the same points on a slow graphics card as on a fast one', async ({ page }) => {
  test.skip(!hasGpu, 'Requires an actual WebGPU adapter.');
  await page.setViewportSize({ height: 400, width: 800 });
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  await page.exposeFunction('takePicture', async () => (await page.screenshot({ scale: 'css' })).toString('base64'));
  const result = await page.evaluate(async (fixture) => (await import(fixture)).compareSpeeds(), fixture);
  for (const [name, { colors, largestStep, slowParts }] of Object.entries<Record<string, number>>(result)) {
    expect(largestStep, name).toBe(0);
    expect(colors, name).toBeGreaterThan(10);
    expect(slowParts, name).toBeGreaterThan(0);
  }
});

test('webgpu mixes styles with little memory, or tells why it cannot', async ({ page }) => {
  test.skip(!hasGpu, 'Requires an actual WebGPU adapter.');
  await page.setViewportSize({ height: 400, width: 800 });
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  await page.exposeFunction('takePicture', async () => (await page.screenshot({ scale: 'css' })).toString('base64'));
  // Fewer rows take so little that the charts do not check whether there is room.
  const { results: [full, fuller, enough], starts } = await page.evaluate(async (fixture) => (await import(fixture)).mixStylesWithoutMemory(17_000_000), fixture);
  expect(full).toMatchObject({ picture: { largestStep: 0 }, states: [] });
  expect(full.bytesPerRow).toBeCloseTo(8, 0);
  expect(full.peakPerRow).toBeLessThan(12);
  expect(full.picture.colors).toBeGreaterThan(1_000);
  // The last picture stays.
  const message = 'The memory of the graphics card is not enough for this chart.';
  expect(fuller).toMatchObject({ picture: { largestStep: 0 }, states: [message] });
  expect(enough).toMatchObject({ picture: { largestStep: 0 }, states: ['ready'] });
  expect(starts).toEqual([[message, 'room', 'ready'], [message, 'room', 'ready']]);
});

test('webgpu tells about rows without memory and shows the next ones', async ({ page }) => {
  test.skip(!hasGpu, 'Requires an actual WebGPU adapter.');
  await page.setViewportSize({ height: 400, width: 800 });
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  await page.exposeFunction('takePicture', async () => (await page.screenshot({ scale: 'css' })).toString('base64'));
  const { colors, largestStep, states } = await page.evaluate(async (fixture) => (await import(fixture)).updateWithoutMemory(10_000), fixture);
  expect(states).toEqual(['No memory left.', 'ready']);
  expect(largestStep).toBe(0);
  expect(colors).toBeGreaterThan(1);
});
