import { readdirSync, readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { AGENT_PROMPT } from '../../apps/docs/agentPrompt.ts';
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

for (const name of ['first-chart', 'scatter', 'lines', 'line-axes', 'histogram', 'filter', 'live', 'linked']) {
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

test('the wind example counts hits on each Y axis and distinct rows across them', async ({ page }) => {
  await page.goto(`${BASE}/examples/line-axes/`);
  await expect(page.locator('body')).toHaveAttribute('data-ready', '');
  const { x, y, width, height } = (await page.locator('.line-plot-overlay-plot-frame').boundingBox())!;
  // Hours 9 to 19. At 14 and 15 only the wind reading is inside the box.
  await page.mouse.move(x + width * 0.37, y + height * 0.03);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(x + width * 0.8, y + height * 0.65, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  await expect(page.locator('#count')).toHaveText('11 rows · 9 power · 11 wind');
  await page.keyboard.press('Escape');
  await expect(page.locator('#count')).toHaveText('0 rows · 0 power · 0 wind');

  const move = (u: number, v: number) => page.mouse.move(x + width * u, y + height * v, { steps: 5 });
  // Two lobes cross the bottom edge. The zero at 15:00 is inside. The one at 14:00 is between them.
  await page.keyboard.down('Space');
  await move(0.52, 0.8);
  await page.mouse.down({ button: 'right' });
  for (const [u, v] of [[0.56, 0.8], [0.56, 1.05], [0.61, 1.05], [0.61, 0.8],
    [0.65, 0.8], [0.65, 1.15], [0.52, 1.15], [0.52, 0.8]] as const) await move(u, v);
  await page.mouse.up({ button: 'right' });
  await page.keyboard.up('Space');
  await expect(page.locator('#count')).toHaveText('1 row · 1 power · 0 wind');
  await page.keyboard.press('Escape');

  // Zoom Y until the zero reading at 14:00 is just below the plot. A lasso crossing the bottom edge
  // still includes the wind reading at that hour but cannot reach the hidden point.
  await move(0.495, 0.06);
  await page.mouse.down();
  await move(0.505, 0.9);
  await page.mouse.up();
  await page.keyboard.down('Space');
  await move(0.566, 0.02);
  await page.mouse.down({ button: 'right' });
  await move(0.601, 0.02);
  await move(0.601, 1.22);
  await move(0.566, 1.22);
  await move(0.566, 0.02);
  await page.mouse.up({ button: 'right' });
  await page.keyboard.up('Space');
  await expect(page.locator('#count')).toHaveText('1 row · 0 power · 1 wind');
});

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

test('copies a page and the prompt, downloads everything and switches the language', async ({ page }) => {
  await page.goto(pageUrl('en', 'guides/scatter'));
  await page.getByRole('button', { name: 'Copy page as Markdown' }).click();
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^# Scatter plots\n/u);

  await page.getByRole('button', { name: 'Language: English' }).click();
  await page.getByRole('link', { name: 'Deutsch' }).click();
  await expect(page).toHaveURL(pageUrl('de', 'guides/scatter'));
  await expect(page.getByRole('heading', { level: 1, name: 'Streudiagramme' })).toBeVisible();

  await page.goto(pageUrl('de', 'index'));
  const link = page.getByRole('link', { name: 'Doku als Datei laden' });
  const { x } = (await link.boundingBox())!;
  await page.getByRole('button', { name: 'Prompt kopieren' }).click();
  await expect(page.locator('.download').getByRole('button', { name: 'Kopiert' })).toBeVisible();
  expect((await link.boundingBox())!.x).toBe(x);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(AGENT_PROMPT);
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  const { version } = JSON.parse(readFileSync('packages/m-charts/package.json', 'utf8')) as { version: string };
  expect(download.suggestedFilename()).toBe(`m-charts-${version}.md`);
  expect(readFileSync((await download.path())!, 'utf8')).toBe(readFileSync('packages/m-charts/llms.md', 'utf8'));
});

for (const width of [320, 390, 820, 1440]) {
  test(`the header has everything in one line at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ height: 800, width });
    await page.goto(pageUrl('de', 'guides/scatter'));
    const names = ['Suchen', 'Sprache: Deutsch', 'Darstellung: System', ...(width < 800 ? ['Menü'] : [])];
    const items = [page.getByRole('link', { name: 'm-charts auf GitHub' }), ...names.map((name) => page.getByRole('button', { exact: true, name }))];
    const boxes = await Promise.all([page.locator('.site-title'), ...items].map(async (item) => (await item.boundingBox())!));
    boxes.sort((a, b) => a.x - b.x);
    for (const [index, box] of boxes.entries()) {
      expect(Math.abs(box.y + box.height / 2 - 28)).toBeLessThan(2);
      expect(box.x + box.width).toBeLessThanOrEqual(boxes[index + 1]?.x ?? width);
    }
    // Every menu stays inside the page.
    for (const name of ['Sprache: Deutsch', 'Darstellung: System']) {
      await page.getByRole('button', { name }).click();
      const menu = (await page.locator('.header-menu:popover-open').boundingBox())!;
      expect(menu.x).toBeGreaterThanOrEqual(0);
      expect(menu.x + menu.width).toBeLessThanOrEqual(width);
      const button = (await page.getByRole('button', { name }).boundingBox())!;
      if (width > 320) expect(Math.abs(menu.x + menu.width - button.x - button.width)).toBeLessThan(1);
    }
    await page.keyboard.press('Escape');
    if (width < 800) await page.getByRole('button', { exact: true, name: 'Menü' }).click();
    await expect(page.getByRole('link', { name: 'Live-Demo' })).toHaveAttribute('href', '/?lang=de');
  });
}

test('keeps the theme from and to the demo, and on the next page', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(`${pageUrl('en', 'guides/scatter')}?theme=light#selection`);
  await expect(page).toHaveURL(`${pageUrl('en', 'guides/scatter')}#selection`);
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-theme', 'light');
  await expect(page.getByRole('link', { name: 'Live demo' })).toHaveAttribute('href', '/?theme=light');
  await page.goto(pageUrl('en', 'guides/tables'));
  await expect(root).toHaveAttribute('data-theme', 'light');
  await page.getByRole('button', { name: 'Theme: Light' }).click();
  // With the keyboard: the arrow goes to the next choice.
  await page.getByRole('radio', { name: 'Light' }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('button', { name: 'Theme: System' })).toBeVisible();
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(root).toHaveAttribute('data-theme', 'light');
  await expect(page.getByRole('link', { name: 'Live demo' })).toHaveAttribute('href', '/');
});

test('links to the demo in the text keep the language and the theme too', async ({ page }) => {
  await page.goto(`${pageUrl('de', 'guides/tables')}?theme=dark`);
  const links = page.locator('main a[href*="/m-table"]');
  await expect(links.first()).toHaveAttribute('href', /\/m-table\?lang=de&theme=dark$/u);
  await expect(page.locator('main a[href*="/docs/"][href*="theme="]')).toHaveCount(0);
});

test('a menu of the header closes when the keyboard leaves it, and stays out of print', async ({ page }) => {
  await page.setViewportSize({ height: 800, width: 390 });
  await page.goto(pageUrl('en', 'guides/scatter'));
  const button = page.getByRole('button', { name: 'Theme: System' });
  const menu = page.locator('#theme-menu');
  await button.click();
  await expect(menu).toBeVisible();
  await button.click();
  await expect(menu).toBeHidden();
  await button.press('Enter');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('radio', { name: 'System' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(menu).toBeHidden();
  await expect(page.locator('.menu-toggle')).toBeFocused();
  await button.click();
  await page.emulateMedia({ media: 'print' });
  for (const hidden of [menu, button, page.locator('.menu-toggle'), page.getByRole('link', { name: 'm-charts on GitHub' }), page.locator('.page-actions')]) await expect(hidden).toBeHidden();
  await expect(page.locator('.site-title')).toBeVisible();
});

test('the word next to the search field has room in every language', async ({ page }) => {
  await page.setViewportSize({ height: 800, width: 390 });
  for (const [language, search, cancel] of [['en', 'Search', 'Cancel'], ['de', 'Suchen', 'Abbrechen']] as const) {
    await page.goto(pageUrl(language, 'index'));
    await page.getByRole('button', { exact: true, name: search }).click();
    const field = (await page.getByRole('textbox', { name: search }).boundingBox())!;
    const button = (await page.getByRole('button', { name: cancel }).boundingBox())!;
    expect(button.x - field.x - field.width).toBeGreaterThanOrEqual(8);
    expect(button.x + button.width).toBeLessThanOrEqual(390);
  }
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
