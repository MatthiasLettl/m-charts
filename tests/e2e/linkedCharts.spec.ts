import { expect, test, type Page } from '@playwright/test';

const open = async (page: Page, query = '') => {
  await page.goto(`/linked?renderer=webgl2&points=5000${query}`);
  await expect(page.locator('main[data-charts="ready"]')).toBeVisible({ timeout: 25_000 });
};
const matches = async (page: Page) =>
  Number((await page.getByTestId('linked-count').innerText()).split(' ')[0]!.replaceAll(',', ''));

test('the overview opens the linked charts, which follow selections and quick filters', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1280 });
  await page.goto('/?theme=dark');
  await expect(page.getByRole('link', { name: 'Open linked charts' })).toHaveAttribute('href', '/linked?theme=dark');

  await open(page);
  expect(await matches(page)).toBe(5000);
  const night = page.getByRole('button', { name: 'Night rides' });
  await night.click();
  await expect(night).toHaveAttribute('aria-pressed', 'true');
  const nightRides = await matches(page);
  expect(nightRides).toBeGreaterThan(100);
  expect(nightRides).toBeLessThan(2500);

  const box = (await page.getByRole('region', { name: 'Fare by distance' }).locator('canvas').first().boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.1);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.7, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  await expect.poll(() => matches(page)).toBeLessThan(nightRides);

  await night.click();
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect.poll(() => matches(page)).toBe(5000);
  await expect(page.getByRole('button', { name: 'Clear all' })).toBeDisabled();
});

test('the linked charts fit a phone', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await open(page, '&theme=dark');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
