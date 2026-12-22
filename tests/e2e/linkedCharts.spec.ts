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

  // The histograms filter each other, too.
  const bars = page.getByRole('region', { name: 'Hour, duration' }).locator('canvas');
  await expect(bars).toHaveCount(3);
  const beforeHour = await matches(page);
  const hour = (await bars.first().boundingBox())!;
  await page.mouse.move(hour.x + hour.width * 0.25, hour.y + hour.height * 0.25);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(hour.x + hour.width * 0.4, hour.y + hour.height * 0.6, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  await expect.poll(() => matches(page)).toBeLessThan(beforeHour);

  await night.click();
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect.poll(() => matches(page)).toBe(5000);
  await expect(page.getByRole('button', { name: 'Clear all' })).toBeDisabled();
});

test('another number of rides starts with its own count', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const count = document.querySelector('[data-testid="linked-count"]')!;
    const texts = Object.assign(globalThis, { texts: [] as string[] }).texts;
    new MutationObserver(() => texts.push(count.textContent ?? '')).observe(count, { characterData: true, childList: true, subtree: true });
    history.pushState(null, '', '/linked?renderer=webgl2&points=2000');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByTestId('linked-count')).toHaveText('2,000 of 2,000 rides match');
  await expect(page.locator('main[data-charts="ready"]')).toBeVisible({ timeout: 25_000 });
  const texts = await page.evaluate(() => (globalThis as unknown as { texts: string[] }).texts);
  expect(new Set(texts)).toEqual(new Set(['2,000 of 2,000 rides match']));
});

test('the linked charts fit a phone', async ({ page }) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await open(page, '&theme=dark');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
