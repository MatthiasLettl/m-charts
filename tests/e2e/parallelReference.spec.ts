import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { isolatePage } from './isolatePage.ts';

const fixture = `/@fs${resolve('tests/browser/parallelReference.browser.ts')}`;
const hardware = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';

/** Errors and warnings of a page. The tests read its pictures, which some drivers call slow. */
const collectMessages = (page: Page, messages: string[]) => page.on('console', (message) => {
  if (['error', 'warning'].includes(message.type()) && !message.text().includes('GPU stall due to ReadPixels')) messages.push(message.text());
});

const cases = {
  'every line of colored rows': { rows: 60_000, styled: true },
  'very transparent rows': { faint: 2, rows: 60_000, styled: true },
  'a deep zoom': { rows: 60_000, viewports: { v0: { max: 50.5, min: 50 }, v1: { max: 41, min: 40 } } },
  'a selection in a zoomed view': { brush: { max: 80, min: 70 }, rows: 60_000, viewports: { v0: { max: 90, min: 30 } } },
  'many axes': { axes: 8, rows: 40_000 },
  'compact columns': { compact: true, rows: 250_000, styled: true },
  'a deep zoom into compact columns': {
    brush: { max: 51_000, min: 30_010 }, compact: true, rows: 250_000, viewports: { v0: { max: 30_100, min: 30_000.5 }, v1: { max: 41_000, min: 20_000 } },
  },
  'more rows than the CPU counts for WebGPU': { rows: 250_000 },
  'a few lines': { rows: 60 },
  'a plot that was hidden while it counted': { hides: true, rows: 250_000, viewports: { v0: { max: 90, min: 10 } } },
};

test('webgpu parallel plots look the same when their rows arrive in thousands of small pages', async ({ page }) => {
  test.skip(!hardware);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  const result = await page.evaluate(async (fixture) => (await import(fixture)).compareSmallPages(), fixture);
  expect(errors).toEqual([]);
  expect(result.painted).toBeGreaterThan(0.002);
  expect(result.differs).toBe(0);
});

for (const delay of [0, 5, 40, 200]) {
  test(`webgpu parallel plots go on with another device when theirs is lost after ${delay} ms`, async ({ page }) => {
    test.skip(!hardware);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    const result = await page.evaluate(async ({ fixture, options }) => (await import(fixture)).loseDevice(options), { fixture, options: { delay, rows: 3_000_000 } });
    expect(errors).toEqual([]);
    const released = { isDestroyed: true, late: 0 };
    expect(result).toEqual({ devices: [released, released], isSame: true, used: 2 });
  });
}

for (const renderer of ['webgl2', 'webgpu'] as const) {
  // Few rows are drawn one by one, others from their counts.
  for (const rows of [20_000, 200_000]) {
    test(`${renderer} parallel plots mix the colors of ${rows} crossing lines evenly`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
      const result = await page.evaluate(async ({ fixture, options }) => (await import(fixture)).compareCrossingColors(options),
        { fixture, options: { renderer, rows } });
      expect(result.mixed).toBeGreaterThan(0.05);
      expect(result.far).toBeLessThan(0.05);
    });
  }

  // Few different lines are all drawn as lines, many are added up in blocks.
  for (const height of [200, 500]) {
    test(`${renderer} parallel plots draw clean edges with a height of ${height} pixels`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
      const result = await page.evaluate(async ({ fixture, options }) => (await import(fixture)).countRaggedPixels(options),
        { fixture, options: { height, renderer } });
      expect(result.cells > 65_536).toBe(height > 200);
      expect(result.ragged).toBeLessThan(10);
    });
  }

  test(`${renderer} parallel plots highlight the lines of the hovered rows and nothing else`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    const pictures = await page.evaluate(async ({ fixture, renderer }) => (await import(fixture)).compareHoveredLines({ renderer }), { fixture, renderer });
    expect(pictures).toHaveLength(2);
    for (const { extra, missing, painted, rows } of pictures) {
      expect(rows).toBeGreaterThanOrEqual(40);
      expect(painted).toBeGreaterThan(0.02);
      expect(missing).toBeLessThan(0.001);
      expect(extra).toBeLessThan(0.005);
    }
  });

  test(`${renderer} parallel plots keep a brush when the app selects other rows right after it`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    const { apart, none, together } = await page.evaluate(async ({ fixture, renderer }) => (await import(fixture)).compareBrushWithoutRows({ renderer }),
      { fixture, renderer });
    expect(apart).toBeLessThan(none * 0.8);
    expect(together).toBeCloseTo(apart, 3);
  });

  // Many rows of a list become a mask.
  for (const rows of [50, 2_000_000]) {
    test(`${renderer} parallel plots notice other numbers in arrays they know, with ${rows} rows`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware || rows > 50 && !hardware);
      await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
      const result = await page.evaluate(async ({ fixture, options }) => (await import(fixture)).compareRefilledArrays(options), { fixture, options: { renderer, rows } });
      const right = { changes: true, isRight: true };
      expect(result).toEqual({ preselected: right, selected: right, values: right, visible: right });
    });
  }

  // The CPU finds the rows of a dragged brush for fewer rows, a shader for more.
  for (const [rows, filters, compact] of [[300_000, false], [1_200_000, false], [1_200_000, true], [1_200_000, true, true]] as const) {
    const name = `${rows} rows of ${compact ? 'compact columns in ' : ''}a brush while it is dragged${filters ? ' next to a filter' : ''}`;
    test(`${renderer} parallel plots show ${name}`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      collectMessages(page, errors);
      await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
      const result = await page.evaluate(async ({ fixture, options }) => (await import(fixture)).compareDraggedBrushes(options),
        { fixture, options: { compact, filters, renderer, rows } });
      expect(errors).toEqual([]);
      const { selected, selectedCount } = result;
      expect(selected).toBeGreaterThan(rows / 100);
      expect(result).toMatchObject({ cancelled: 0, committed: 0, events: [{ count: selected, rows: selected }], kept: 0, none: 0, selectedCount: selected });
      expect(selectedCount).toBe(selected);
      expect(result.changed).toBeGreaterThan(0.2);
      expect(result.dragged).toBeLessThan(0.001);
      expect(result.other).toBeLessThan(0.001);
    });
  }

  for (const colorBy of ['axis', 'codes', 'column', 'some rows']) {
    test(`${renderer} parallel plots show the colors and rows of a client view like those of the data: ${colorBy}`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      collectMessages(page, errors);
      await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
      const result = await page.evaluate(async ({ fixture, options }) => (await import(fixture)).compareClientView(options),
        { fixture, options: { colorBy, renderer } });
      expect(errors).toEqual([]);
      expect(result.painted).toBeGreaterThan(0.2);
      expect(result.far).toBeLessThan(0.001);
    });
  }

  for (const rows of [3_000, 1_200_000]) {
    test(`${renderer} parallel plots move the axes of a client view with ${rows} rows`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      collectMessages(page, errors);
      await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
      const result = await page.evaluate(async ({ fixture, options }) => (await import(fixture)).compareMovedAxes(options),
        { fixture, options: { renderer, rows } });
      expect(errors).toEqual([]);
      expect(result).toMatchObject({ events: 0, refused: 'TypeError' });
      // One event for each move, and the first one at once.
      expect(result.layouts).toEqual(['cadb', 'cadb', result.before.axes, result.last.axes]);
      expect(result.changed).toBeGreaterThan(0.05);
      expect(result.moved).toEqual(result.direct);
      expect(result.moved.axes).toBe('cadb');
      expect(result.moved.rows.length).toBeGreaterThan(0);
      expect(result.back).toEqual(result.before);
      expect(result.both).toEqual(result.last);
      expect(result.both.selected).not.toBe(result.before.selected);
      expect(result.far).toBeLessThan(0.001);
      expect(result.farBack).toBeLessThan(0.001);
      expect(result.farBoth).toBeLessThan(0.001);
    });
  }

  for (const fails of [false, true]) {
    test(`${renderer} parallel plots draw the same from columns in shared memory${fails ? ' when the threads fail' : ''}`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      collectMessages(page, errors);
      await isolatePage(page);
      await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
      const result = await page.evaluate(async ({ fixture, options }) => (await import(fixture)).compareSharedColumns(options),
        { fixture, options: { fails, renderer } });
      expect(errors).toEqual([]);
      expect(result.painted).toBeGreaterThan(0.2);
      expect(result.unsharedTables).toBe(0);
      if (renderer === 'webgl2') {
        expect(result.tables).toBeGreaterThan(0);
        expect(result.different).toBe(0);
      } else {
        // The graphics card counts the lines, and adds the real ones in any order. A few values are one step off in every run.
        expect(result.most).toBeLessThanOrEqual(1);
        expect(result.different).toBeLessThan(100);
      }
    });
  }

  for (const [name, options] of Object.entries(cases)) {
    test(`${renderer} parallel plots match a reference that draws each line: ${name}`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
      await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
      const result = await page.evaluate(async ({ fixture, options }) => (await import(fixture)).compareWithReference(options),
        { fixture, options: { ...options, renderer } });
      expect(errors).toEqual([]);
      expect(result.painted).toBeGreaterThan(0.01);
      // Up to 65,536 lines are drawn one by one. Thin lines of more rows can be a row of pixels off in places.
      const limit = options.rows > 65_536 ? { pixels: 0.005, tone: 6 } : { pixels: 0.0015, tone: 4.5 };
      expect(result.missing).toBeLessThan(limit.pixels);
      expect(result.extra).toBeLessThan(limit.pixels);
      expect(result.tone).toBeLessThan(limit.tone);
    });
  }
}
