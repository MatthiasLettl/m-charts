import { expect, test, type Page } from '@playwright/test';

import { getName, PEOPLE } from '../../apps/demo/src/data/people.ts';

const ROWS = 200_000;
const countNames = (...words: readonly string[]) => {
  let count = 0;
  for (let row = 0; row < ROWS; row += 1) {
    const name = getName(row).toLowerCase();
    if (words.every((word) => name.includes(word))) count += 1;
  }
  return count.toLocaleString('en-US');
};
const open = async (page: Page, search = `points=${ROWS}`) => {
  await page.goto(`/m-table?table=people&${search}`);
  await expect(page.getByTestId('table-route-host')).toHaveAttribute('data-render-state', 'ready', { timeout: 25_000 });
};

test('every key searches different names, and the rows stay sorted', async ({ page }) => {
  await open(page);
  const count = page.getByTestId('table-visible-count');
  await expect(count).toHaveText('200,000 of 200,000 names');

  const input = page.getByTestId('people-search');
  await input.pressSequentially('Anna');
  await expect(count).toContainText(`${countNames('anna')} of 200,000 names · found in`);
  await input.pressSequentially(' BERG');
  await expect(count).toContainText(`${countNames('anna', 'berg')} of 200,000 names`);

  await page.getByRole('columnheader', { name: /Spent/u }).click();
  await expect(page.getByRole('columnheader', { name: /Spent/u })).toHaveAttribute('aria-sort', 'ascending');
  await page.getByRole('button', { name: 'frost' }).click();
  await expect(count).toContainText(`${countNames('frost')} of 200,000 names`);
  await expect(page.getByRole('columnheader', { name: /Spent/u })).toHaveAttribute('aria-sort', 'ascending');

  await input.fill('nobody has this name');
  await expect(count).toContainText('0 of 200,000 names');
  await input.fill('');
  await expect(count).toHaveText('200,000 of 200,000 names');
});

test('the choice of the table opens the names and goes back to the rides', async ({ page }) => {
  await page.goto('/m-table?points=5000&sort=fare');
  const dataset = page.getByTestId('table-dataset');
  await expect(page.getByTestId('table-visible-count')).toHaveText('5,000 of 5,000 rides');
  await dataset.getByRole('button', { name: 'Names' }).click();
  await expect(page).toHaveURL(/\/m-table\?table=people$/u);
  await expect(page.getByTestId('people-search')).toBeEnabled({ timeout: 25_000 });
  await dataset.getByRole('button', { exact: true, name: 'Rides' }).click();
  await expect(page).not.toHaveURL(/table=people/u);
  await expect(page.getByTestId('table-visible-count')).toContainText('rides');
});

test('no name comes twice', () => {
  const names = new Set(Array.from({ length: ROWS }, (_, row) => getName(row)));
  expect(names.size).toBe(ROWS);
  expect(PEOPLE).toBeGreaterThan(10_000_000);
  expect(getName(PEOPLE)).toBe(getName(0));
});
