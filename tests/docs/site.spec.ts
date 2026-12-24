import { readdirSync, readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { BASE, LANGUAGES, pageUrl, SLUGS } from '../../apps/docs/pages.ts';

const EXAMPLES = readdirSync('apps/docs/src/examples').filter((file) => file.endsWith('.ts')).map((file) => file.slice(0, -3));

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  page.on('console', (message) => {
    // The icon of the site belongs to the demo.
    if (message.type() === 'error' && !message.location().url.endsWith('/favicon.ico')) errors.push(message.text());
  });
  return errors;
}

for (const name of EXAMPLES) {
  test(`example ${name} draws and follows the dark mode`, async ({ page }) => {
    const errors = collectErrors(page);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(`${BASE}/examples/${name}/`);
    await expect(page.locator('body')).toHaveAttribute('data-ready', '');
    await expect(page.locator('#error')).toBeHidden();
    await expect(page.locator('canvas').first()).toBeVisible();
    const light = await page.screenshot();
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'dark';
      document.dispatchEvent(new Event('themechange'));
    });
    await expect.poll(async () => (await page.screenshot()).equals(light)).toBe(false);
    expect(errors).toEqual([]);
  });
}

test('the box appears while dragging, and a line can be moved', async ({ page }) => {
  await page.goto(`${BASE}/examples/overlays/`);
  await expect(page.locator('body')).toHaveAttribute('data-ready', '');
  const line = page.locator('svg.overlays .reference-line');
  await expect(line).toBeAttached();
  await expect(page.locator('.tooltip')).toBeHidden();
  const box = (await page.locator('#chart').boundingBox())!;
  const x = box.x + Number(await line.getAttribute('x1'));
  await page.mouse.move(x, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(x + 100, box.y + 100, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator('#line')).not.toHaveText('12:00');
  await page.mouse.move(box.x + 120, box.y + 60);
  await page.mouse.down();
  await page.mouse.move(box.x + 260, box.y + 180, { steps: 4 });
  await expect(page.locator('.rectangle-zoom')).toBeAttached();
  await page.mouse.up();
  await expect(page.locator('.rectangle-zoom')).not.toBeAttached();
});

for (const name of ['first-chart', 'scatter', 'lines', 'histogram', 'filter', 'live', 'linked']) {
  test(`example ${name} shows the data through the box while dragging`, async ({ page }) => {
    await page.goto(`${BASE}/examples/${name}/`);
    await expect(page.locator('body')).toHaveAttribute('data-ready', '');
    const box = (await page.locator('canvas').first().boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.6, { steps: 4 });
    await expect(page.locator('.rectangle-zoom, .rectangle-selection')).toHaveCSS('fill', /^rgba\(.+, 0\.1/u);
    await page.mouse.up();
  });
}

test('selecting in one chart filters the others', async ({ page }) => {
  await page.goto(`${BASE}/examples/linked/`);
  await expect(page.locator('body')).toHaveAttribute('data-ready', '');
  const box = (await page.locator('#histogram').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 30);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(box.x + box.width - 40, box.y + 120, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  await expect(page.locator('#count')).not.toContainText('200,000 of 200,000');
  await page.locator('#clear').click();
  await expect(page.locator('#count')).toContainText('200,000 of 200,000');
});

test('every page exists in both languages and as Markdown', async ({ request }) => {
  await Promise.all(LANGUAGES.flatMap((language) => SLUGS.map(async (slug) => {
    const url = pageUrl(language, slug);
    const page = await request.get(url);
    expect(page.status(), url).toBe(200);
    const html = await page.text();
    expect(html, url).toContain(`<html lang="${language}"`);
    const markdown = /data-copy-page="([^"]+)"/u.exec(html)![1]!;
    expect((await request.get(markdown)).status(), markdown).toBe(200);
  })));
});

for (const language of LANGUAGES) {
  test(`no page in ${language} scrolls sideways on a phone or misses its styles`, async ({ page }) => {
    const missing: string[] = [];
    page.on('response', (response) => { if (response.status() === 404 && response.url().endsWith('.css')) missing.push(response.url()); });
    await page.setViewportSize({ height: 844, width: 390 });
    for (const slug of SLUGS) {
      await page.goto(pageUrl(language, slug), { waitUntil: 'domcontentloaded' });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), slug).toBeLessThanOrEqual(0);
    }
    expect(missing).toEqual([]);
  });
}

test('copies a page, downloads everything and switches the language', async ({ page }) => {
  await page.goto(pageUrl('en', 'guides/scatter'));
  await page.getByRole('button', { name: 'Copy page as Markdown' }).click();
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^# Scatter plots\n/u);

  await page.getByRole('combobox', { name: 'Select language' }).first().selectOption({ label: 'Deutsch' });
  await expect(page).toHaveURL(pageUrl('de', 'guides/scatter'));
  await expect(page.getByRole('heading', { level: 1, name: 'Streudiagramme' })).toBeVisible();

  await page.goto(pageUrl('de', 'index'));
  const link = page.getByRole('link', { name: 'Alles herunterladen' });
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  const { version } = JSON.parse(readFileSync('packages/m-charts/package.json', 'utf8')) as { version: string };
  expect(download.suggestedFilename()).toBe(`m-charts-${version}.md`);
  expect(readFileSync((await download.path())!, 'utf8')).toBe(readFileSync('packages/m-charts/llms.md', 'utf8'));
});

test('finds a page with the keyboard, in its language', async ({ page }) => {
  await page.goto(pageUrl('de', 'index'));
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('textbox', { name: 'Suchen' }).fill('Mausrad');
  await expect(page.locator('.pagefind-ui__result-link').first()).toHaveAttribute('href', /^\/docs\/de\//u);
  await expect(page.locator('.pagefind-ui__message')).toHaveText(/^\d+ Ergebnisse? für „Mausrad“$/u);
});

test('the wheel scrolls the page past a chart until someone clicks it', async ({ page }) => {
  await page.goto(pageUrl('en', 'guides/scatter'));
  const frame = page.locator('.example iframe').first();
  await frame.scrollIntoViewIfNeeded();
  await expect(page.frameLocator('.example iframe').first().locator('body')).toHaveAttribute('data-ready', '');
  const box = (await frame.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(150, box.height / 2));
  const before = await page.evaluate(() => scrollY);
  await page.mouse.wheel(0, 200);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(before);
});
