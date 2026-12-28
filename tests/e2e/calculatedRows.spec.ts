import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const fixture = `/@fs${resolve('tests/browser/calculatedRows.browser.ts')}`;

// From 32,768 rows on, the columns of formulas also have numbers for the rows that a filter hides.
for (const kind of ['heatmap', 'line', 'map lines', 'map points', 'map segments', 'scatter']) {
  test(`a brush on a formula selects no hidden rows for linked charts: ${kind}`, async ({ page }) => {
    await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
    const count = (rows: number, isCalculated: boolean) => page.evaluate(
      async ({ fixture, isCalculated, kind, rows }) => (await import(fixture)).countSelectedRows(kind, rows, isCalculated), { fixture, isCalculated, kind, rows },
    );
    for (const rows of [3_000, 50_000]) {
      for (const { linked, own } of await count(rows, true)) {
        expect(own).toBeGreaterThan(rows / 8);
        expect(linked).toBe(own);
      }
      // A line on a map only connects the rows that a filter shows.
      if (kind === 'map lines') continue;
      for (const { linked, own } of await count(rows, false)) expect(linked).toBeGreaterThan(own * 1.5);
    }
  });
}
