import { expect, test, type Page } from '@playwright/test';

import { getCommonTexts } from '../../apps/demo/src/intl/texts/common.ts';
import { getExplorerTexts } from '../../apps/demo/src/intl/texts/explorer.ts';
import { getHistogramTexts } from '../../apps/demo/src/intl/texts/histogram.ts';
import { getLineTexts } from '../../apps/demo/src/intl/texts/line.ts';
import { getMapTexts } from '../../apps/demo/src/intl/texts/map.ts';
import { getOverviewTexts } from '../../apps/demo/src/intl/texts/overview.ts';
import { getParallelTexts } from '../../apps/demo/src/intl/texts/parallel.ts';
import { getScatterTexts } from '../../apps/demo/src/intl/texts/scatter.ts';
import { getTableTexts } from '../../apps/demo/src/intl/texts/table.ts';
import { answerMapTiles } from './basemapTiles.ts';

// The language never follows the browser. Only the visitor changes it.
test.use({ locale: 'de-DE' });

async function choose(page: Page, language: 'Deutsch' | 'English') {
  await page.getByTestId('language-switch').first().click();
  await page.getByRole('radio', { name: language }).click();
  await page.keyboard.press('Escape');
}

/** Texts on the page, without the names of the charts in the header, that have a German version but stand there in English. */
async function findEnglish(page: Page, texts: readonly { (language: 'de'): (key: never) => string; readonly english: readonly string[] }[]) {
  const german = new Set(texts.flatMap((get) => get.english.filter((key) => !key.includes('{')).map((key) => get('de')(key as never))));
  const english = new Set(texts.flatMap((get) => get.english.filter((key) => !german.has(key))));
  const shown = await page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const found: string[] = [];
    while (walker.nextNode()) {
      const { parentElement, textContent } = walker.currentNode;
      if (parentElement?.closest('script, style, pre, code, h1') == null) found.push(textContent!.trim());
    }
    for (const element of document.querySelectorAll('[aria-label], [title]')) {
      found.push(element.getAttribute('aria-label') ?? '', element.getAttribute('title') ?? '');
    }
    return found;
  });
  return [...new Set(shown)].filter((text) => english.has(text));
}

test('the pages are English until the visitor picks German, and links keep the choice', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Explore millions of rows without giving up control');
  await choose(page, 'Deutsch');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Millionen Zeilen erkunden, ohne die Kontrolle abzugeben');
  expect(new URL(page.url()).searchParams.get('lang')).toBe('de');
  expect(await findEnglish(page, [getCommonTexts, getOverviewTexts])).toEqual([]);

  await page.locator('a[href^="/m-histogram"]').first().click();
  await expect(page).toHaveURL(/\/m-histogram\?.*lang=de/u);
  await expect(page).toHaveTitle('Histogramm (WebGL2 und WebGPU) — m-charts');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await choose(page, 'English');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  expect(new URL(page.url()).searchParams.has('lang')).toBe(false);
});

for (const [name, path, texts, axis] of [
  ['explorer', '/explorer?renderer=webgl2&points=5000', getExplorerTexts, ['Distance (km)', 'Strecke (km)']],
  ['scatter plot', '/m-scatter?renderer=webgl2&points=10000', getScatterTexts, ['Process phase', 'Prozessphase']],
  ['line chart', '/m-line?renderer=webgl2&points=10000', getLineTexts, null],
  ['map', '/m-map?renderer=webgl2&points=10000', getMapTexts, null],
  ['histogram', '/m-histogram?renderer=webgl2&points=10000', getHistogramTexts, ['Process phase', 'Prozessphase']],
  ['table', '/m-table?points=1000000', getTableTexts, null],
  ['parallel coordinates', '/m-parallel?renderer=webgl2&points=10000', getParallelTexts, ['Process phase', 'Prozessphase']],
] as const) {
  test(`switching the language of the ${name} keeps the chart and its view`, async ({ page }) => {
    await page.setViewportSize({ height: 900, width: 1280 });
    await answerMapTiles(page);
    await page.goto(path);
    const canvas = page.locator('main canvas').first();
    await expect(page.locator('[data-render-state="ready"], [data-charts="ready"], [data-render-state="rendered"]').first()).toBeAttached({ timeout: 40_000 });
    if (axis !== null) await expect(page.locator('main').getByText(axis[0], { exact: true }).first()).toBeAttached();

    // Zoom, so that there is a view to lose.
    const box = (await canvas.boundingBox())!;
    const before = page.url();
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.3, { steps: 5 });
    await page.mouse.up();
    // These pages keep the zoom out of the address. A drag over the bars above the table filters it.
    const reset = name === 'explorer' ? ['Reset zoom', 'Zoom zurücksetzen'] as const : name === 'table' ? ['Clear all filters', 'Alle Filter entfernen'] as const : null;
    const expectView = async (language: 0 | 1) => {
      if (reset !== null) await expect(page.getByRole('button', { name: reset[language] }).first()).toBeVisible();
      // The explorer starts its charts again with the names in the other language.
      if (name !== 'explorer') await expect(canvas).toHaveAttribute('data-language-test', 'same');
      expect(view()).toBe(zoomed);
    };
    if (reset !== null) await expect(page.getByRole('button', { name: reset[0] }).first()).toBeVisible();
    else await expect.poll(() => page.url()).not.toBe(before);
    const view = () => { const { searchParams } = new URL(page.url()); searchParams.delete('lang'); return searchParams.toString(); };
    const zoomed = view();
    await canvas.evaluate((element) => { (element as HTMLElement).dataset.languageTest = 'same'; });

    await choose(page, 'Deutsch');
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    if (axis !== null) await expect(page.locator('main').getByText(axis[1], { exact: true }).first()).toBeAttached();
    await expectView(1);
    await page.evaluate(() => { for (const details of document.querySelectorAll('details')) details.open = true; });
    await expect.poll(() => findEnglish(page, [getCommonTexts, texts])).toEqual([]);
    for (const link of await page.locator('a[href^="/"]:not([href^="//"])').all()) await expect(link).toHaveAttribute('href', /[?&]lang=de/u);

    await choose(page, 'English');
    if (axis !== null) await expect(page.locator('main').getByText(axis[0], { exact: true }).first()).toBeAttached();
    await expectView(0);
  });
}

test('the histogram keeps its selection in the language menu, and the language in later zooms', async ({ page }) => {
  await page.goto('/m-histogram?renderer=webgl2&points=10000');
  await expect(page.getByTestId('histogram-fast-route-host')).toHaveAttribute('data-render-state', 'ready');
  const frame = (await page.locator('.histogram-fast-overlay-plot-frame').last().boundingBox())!;
  const drag = async (button: 'left' | 'right') => {
    await page.mouse.move(frame.x + frame.width * 0.2, frame.y + frame.height * 0.1);
    await page.mouse.down({ button });
    await page.mouse.move(frame.x + frame.width * 0.6, frame.y + frame.height * 0.95, { steps: 5 });
    await page.mouse.up({ button });
  };
  const count = page.locator('.selection-grid dd').first();
  await expect(count).toHaveText('none');
  await drag('right');
  await expect(count).toHaveText(/^\d+$/u);
  const selected = (await count.textContent())!;

  // Escape closes the menu, and the chart does not take it as a wish to clear the selection.
  await choose(page, 'Deutsch');
  await expect(page.getByRole('radio', { name: 'Deutsch' })).toBeHidden();
  await expect(count).toHaveText(selected);
  await page.getByTestId('language-switch').click();
  await page.getByRole('radio', { name: 'Deutsch' }).focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('radio', { name: 'Deutsch' })).toBeHidden();
  await expect(count).toHaveText(selected);

  const before = page.url();
  await drag('left');
  await expect.poll(() => page.url()).not.toBe(before);
  await expect(page).toHaveURL(/[?&]lang=de/u);
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
});

test('messages about too many rows are in the language of the page', async ({ page }) => {
  test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires a WebGPU adapter.');
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'deviceMemory', { value: 8 });
    // The least that every device has to offer.
    Object.defineProperty(GPUSupportedLimits.prototype, 'maxStorageBufferBindingSize', { get: () => 2 ** 27 });
  });
  await page.goto('/m-scatter?renderer=webgpu&points=40000000&lang=de');
  await expect(page.getByRole('alert')).toContainText('Dieses Gerät kann mit WebGPU keine 40.000.000 Zeilen zeichnen.');
});

test('the header shows its long sentence only where all of it fits', async ({ page }) => {
  const sentence = page.getByTestId('explorer-sentence');
  for (const [path, long] of [
    ['/explorer?renderer=webgl2&points=5000', /Alles andere bestimmt deine App/u], ['/lab?renderer=webgl2&experiment=words', /wie weit dieses Gerät kommt/u],
  ] as const) {
    await page.goto(`${path}&lang=de`);
    const seen = new Set<boolean>();
    for (const width of [640, 1024, 1280, 1440, 1600, 1920]) {
      await page.setViewportSize({ height: 900, width });
      const { hasLong, isCut } = await sentence.evaluate((element) => {
        const [short, , full] = [...element.children] as HTMLElement[];
        const box = element.getBoundingClientRect();
        const isShown = full!.getBoundingClientRect().top < box.bottom - 1;
        const shown = isShown ? full! : short!;
        return { hasLong: isShown, isCut: shown.scrollWidth > shown.clientWidth || shown.getBoundingClientRect().right > box.right + 0.5 };
      });
      expect(isCut, `${path} ${width}`).toBe(false);
      seen.add(hasLong);
    }
    await expect(sentence).toContainText(long);
    expect(seen).toEqual(new Set([false, true]));
  }
});
