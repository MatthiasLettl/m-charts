import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { isolatePage } from './isolatePage.ts';

const fixture = `/@fs${resolve('tests/browser/parallelCounts.browser.ts')}`;

// From 2^24 rows on, the parts of a color share a word while a shader counts them.
for (const { crowded, rows, styled } of [
  { crowded: false, rows: 3_000_001, styled: true }, { crowded: false, rows: 17_000_001, styled: true }, { crowded: true, rows: 3_000_001, styled: true },
  { crowded: true, rows: 17_000_001, styled: true }, { crowded: true, rows: 3_000_001, styled: false },
]) {
  test(`a shader adds up ${styled ? 'the colors of ' : ''}${rows} ${crowded ? 'crowded ' : ''}rows exactly like the CPU`, async ({ page }) => {
    test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1');
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    const { errors, results } = await page.evaluate(async ({ fixture, options }) => (await import(fixture)).compareCounts(options), { fixture, options: { crowded, rows, styled } });
    expect(errors).toEqual([]);
    expect(results).toMatchObject([
      { differs: 0, heavyDiffers: 0, isKept: false },
      // Only the changed rows are added and taken away.
      { differs: 0, heavyDiffers: 0, isKept: true },
      // A draft has the same rows as one of the CPU.
      ...(rows < 2 ** 24 ? [{ differs: 0, heavyDiffers: 0, unitDiffers: 0 }] : []),
    ]);
    // The few cells of crowded rows are all drawn as lines.
    if (crowded) expect(results[0].heavy).toBeGreaterThan(1000);
    else expect(results[0].lines).toBeGreaterThan(rows);
  });
}

test('counts without colors do not complete the colors of the rows', async ({ page }) => {
  await isolatePage(page);
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  const result = await page.evaluate(async (fixture) => (await import(fixture)).countWithoutColors({ rows: 2_000_000 }), fixture);
  expect(result).toEqual({ hasColors: false, isCounted: true, seemsComplete: false });
});

test('pages only load what a view changes, and have the same as new ones', async ({ page }) => {
  test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1');
  const rows = 5_000_000;
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  const { errors, results } = await page.evaluate(async ({ fixture, rows }) => (await import(fixture)).comparePages({ rows }), { fixture, rows });
  expect(errors).toEqual([]);
  for (const step of Object.values(results)) expect(step).toMatchObject({ clamped: false, differs: 0 });
  const bytes = Object.fromEntries(Object.entries(results as Record<string, { bytes: number }>).map(([name, step]) => [name, step.bytes]));
  // The steps of a formula cover all of its values as long as a filter leaves enough of them.
  expect(bytes).toMatchObject({ filter: 0, otherFilter: 0, start: 0 });
  // Otherwise only its column is loaded again.
  expect(bytes.narrowFilter).toBe(rows * 2);
  expect(bytes.unfilter).toBe(rows * 2);
  // A shader paints the colors from the columns.
  expect(bytes.color).toBeLessThan(2_000);
  // The colors of a column that an axis has only take a palette.
  expect(bytes.palette).toBeLessThan(2_000);
  expect(bytes.paletteAgain).toBeLessThan(2_000);
  expect(bytes.formula).toBe(rows * 2);
  expect(bytes.rowColors).toBeLessThan(rows * 2 + 2_000);
  expect(bytes.plain).toBe(0);
});

for (const own of ['nothing', 'colors', 'opacities'] as const) {
  test(`a shader paints the colors of kernels over ${own} of the data`, async ({ page }) => {
    test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1');
    const rows = 5_000_001;
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    const { errors, results } = await page.evaluate(async ({ fixture, options }) => (await import(fixture)).comparePaintings(options), { fixture, options: { own, rows } });
    expect(errors).toEqual([]);
    // Stored steps can only move a value over the edge between two steps of a color.
    const all = ['places', 'waves', 'joined', 'twoColumns', 'again', 'soon'];
    const some = ['formula', 'open'];
    for (const name of own === 'opacities' ? all : [...some, ...all]) {
      expect(results[name].most, name).toBeLessThanOrEqual(1);
      expect(results[name].differs, name).toBeLessThan(rows * 0.05);
      // At most two columns that no axis has, and two rules with one bit per row. The first rows without a value also need the colors of the data.
      const isFirst = own === 'colors' && name === 'formula';
      expect(results[name].bytes, name).toBeLessThan(rows * (isFirst ? 8.3 : 4.3));
      if (isFirst) expect(results[name].bytes, name).toBeGreaterThan(rows * 4.1);
      else expect(results[name].bytes, name).not.toBe(rows * 4);
    }
    // A scale of several colors needs no rows of a rule.
    expect(results.joined.bytes).toBeLessThan(2_000);
    // Some rows have their final colors before all others.
    for (const [name, { early }] of Object.entries(results as Record<string, { early: number | null }>)) expect(early ?? 0, name).toBe(0);
    expect(results.soon.early).toBe(0);
    // Not without the shader, or without the columns that it reads.
    expect([results.late.early, results.again.early]).toEqual([null, null]);
    // Kernels paint until a new shader is ready.
    expect(results.late.most).toBeLessThanOrEqual(1);
    expect(results.late.bytes).toBeGreaterThan(rows * 0.5);
    // A value far away or a division by nearly nothing leaves too few steps, and only kernels take an opacity back. They paint these.
    for (const name of own === 'opacities' ? [...some, 'far', 'steep'] : ['far', 'steep']) expect(results[name], name).toMatchObject({ bytes: rows * 4, differs: 0, most: 0 });
  });
}
