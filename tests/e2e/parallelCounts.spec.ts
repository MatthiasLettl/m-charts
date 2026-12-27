import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const fixture = `/@fs${resolve('tests/browser/parallelCounts.browser.ts')}`;

// From 2^24 rows on, the parts of a color share a word while a shader counts them.
for (const rows of [3_000_001, 17_000_001]) {
  test(`a shader adds up the colors of ${rows} rows exactly like the CPU`, async ({ page }) => {
    test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1');
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    const { errors, results } = await page.evaluate(async ({ fixture, rows }) => (await import(fixture)).compareCounts({ rows }), { fixture, rows });
    expect(errors).toEqual([]);
    expect(results).toMatchObject([
      { differs: 0, heavyDiffers: 0, isKept: false },
      // Only the changed rows are added and taken away.
      { differs: 0, heavyDiffers: 0, isKept: true },
    ]);
    expect(results[0].lines).toBeGreaterThan(rows);
  });
}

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

test('a shader paints the colors of kernels', async ({ page }) => {
  test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1');
  const rows = 5_000_001;
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  const { errors, results } = await page.evaluate(async ({ fixture, rows }) => (await import(fixture)).comparePaintings({ rows }), { fixture, rows });
  expect(errors).toEqual([]);
  // Stored steps can only move a value over the edge between two steps of a color.
  for (const name of ['formula', 'open', 'twoColumns']) {
    expect(results[name].most, name).toBeLessThanOrEqual(1);
    expect(results[name].differs, name).toBeLessThan(rows * 0.05);
    // At most two columns that no axis has, and two rules with one bit per row.
    expect(results[name].bytes, name).toBeLessThan(rows * 4.3);
    expect(results[name].bytes, name).not.toBe(rows * 4);
  }
  // A value far away or a division by nearly nothing leaves too few steps, so kernels paint these.
  for (const name of ['far', 'steep']) expect(results[name], name).toMatchObject({ bytes: rows * 4, differs: 0, most: 0 });
});
