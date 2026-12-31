/**
 * Takes the pictures of the demo's start page and the link previews of all pages from the running demo:
 *
 *   pnpm dev --port 5292
 *   pnpm exec tsx scripts/capture-start-page.ts http://localhost:5292
 *
 * Add `tour`, `tour-de`, `cards`, `card-map`, `previews`, `preview-map`, `lab`, `icon` or `website` for only a part
 * of them. `website` takes the general picture in full size and upright for phones, for pages about m-charts elsewhere.
 * Needs a GPU with WebGPU. Run it again when the explorer or the charts look different.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { chromium, type Locator, type Page } from '@playwright/test';

const base = process.argv[2] ?? 'http://localhost:5173';
const demo = new URL('../apps/demo/', import.meta.url);
const assets = new URL('src/assets/', demo);
const sharedPictures = new URL('../docs/pictures/', import.meta.url);
/** The drawing for 48 pixels and more. */
const LOGO = new URL('../docs/logo/mark.svg', import.meta.url);
const THEMES = ['light', 'dark'] as const;

type Box = Readonly<Record<'height' | 'width' | 'x' | 'y', number>>;
type Margin = Readonly<Record<'bottom' | 'left' | 'right' | 'top', number>>;
type Point = readonly [x: number, y: number];

/** What the plots keep free for their axes. */
const SCATTER_MARGIN: Margin = { bottom: 50, left: 104, right: 12, top: 12 };
const HISTOGRAM_MARGIN: Margin = { bottom: 28, left: 96, right: 12, top: 6 };

const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu'], channel: 'chromium' });
const encoder = await browser.newPage();

async function save(page: Page, name: string, clip: Box, quality = 0.82, folder = assets): Promise<void> {
  const png = await page.screenshot({ clip });
  const webp = await encoder.evaluate(async ({ quality: level, source }) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { height: image.height, width: image.width });
    canvas.getContext('2d')!.drawImage(image, 0, 0);
    return canvas.toDataURL('image/webp', level);
  }, { quality, source: `data:image/png;base64,${png.toString('base64')}` });
  const bytes = Buffer.from(webp.slice(webp.indexOf(',') + 1), 'base64');
  await writeFile(new URL(`${name}.webp`, folder), bytes);
  console.log(`${name}: ${Math.round(clip.width * 2)} x ${Math.round(clip.height * 2)}, ${Math.round(bytes.length / 1000)} KB`);
}

const boxOf = async (locator: Locator) => (await locator.boundingBox())!;

const inside = ({ height, width, x, y }: Box, { bottom, left, right, top }: Margin): Box => (
  { height: height - top - bottom, width: width - left - right, x: x + left, y: y + top });

/** Drags between two places, given as shares of the area inside the axes. */
async function drag(page: Page, canvas: Locator, margin: Margin, from: Point, to: Point, button: 'left' | 'right'): Promise<void> {
  const box = inside(await boxOf(canvas), margin);
  await page.mouse.move(box.x + box.width * from[0], box.y + box.height * from[1]);
  await page.mouse.down({ button });
  await page.mouse.move(box.x + box.width * to[0], box.y + box.height * to[1], { steps: 8 });
  await page.mouse.up({ button });
  await page.mouse.move(2, 2);
  await page.waitForTimeout(1200);
}

/** The names of the panels in the languages of the demo. */
const TOURS = {
  de: { distributions: 'Verteilungen', scatter: 'Fahrpreis nach Strecke' },
  en: { distributions: 'Distributions', scatter: 'Fare by Distance' },
} as const;

/** The explorer in three steps: all rides, the morning selected, the airport rides up close. */
async function captureTour(theme: (typeof THEMES)[number], size: 'desktop' | 'phone' | 'tablet', language: keyof typeof TOURS): Promise<void> {
  const names = TOURS[language];
  const viewport = { desktop: { height: 860, width: 1280 }, phone: { height: 900, width: 390 }, tablet: { height: 960, width: 1024 } }[size];
  const page = await browser.newPage({ colorScheme: theme, deviceScaleFactor: 2, viewport });
  await page.goto(`${base}/explorer?points=1000000&lang=${language}`);
  if (size === 'phone') await page.addStyleTag({ content: `
    [aria-label="${names.scatter}"] .h-96 { height: 15rem }
    [aria-label="${names.distributions}"] > div > div { height: 11rem }
    [aria-label="${names.distributions}"] > div > div > :nth-child(n + 2) { display: none }` });
  await page.locator('main[data-charts="ready"]').waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);

  const scatter = page.getByRole('region', { name: names.scatter });
  const histograms = page.getByRole('region', { name: names.distributions });
  const top = await boxOf(scatter);
  const main = await boxOf(page.locator('main'));
  const distributions = await boxOf(histograms);
  const clip: Box = size === 'desktop' ? main
    : size === 'tablet' ? { ...main, height: top.y + top.height + 11 - main.y }
      : { height: distributions.y + distributions.height + 8 - (top.y - 8), width: 390, x: 0, y: top.y - 8 };
  const shot = (step: number) => save(page, `tour-${language}-${step}-${size}-${theme}`, clip);

  await shot(1);
  await drag(page, histograms.locator('canvas').first(), HISTOGRAM_MARGIN, [6.2 / 24, 0.4], [10.2 / 24, 0.45], 'right');
  await shot(2);
  await page.keyboard.press('Escape');
  // One axis after the other: 20 to 32 km, then 45 to 75 euros.
  await drag(page, scatter.locator('canvas').first(), SCATTER_MARGIN, [20 / 40, 0.5], [32 / 40, 0.52], 'left');
  await drag(page, scatter.locator('canvas').first(), SCATTER_MARGIN, [0.5, 1 - 75 / 120], [0.52, 1 - 45 / 120], 'left');
  await shot(3);
  await page.close();
}

/** The middle of a plot in the shape of the cards, or in another one. */
function cut({ height, width, x, y }: Box, aspect = 16 / 9): Box {
  const w = Math.min(width, height * aspect);
  const h = w / aspect;
  return { height: h, width: w, x: x + (width - w) / 2, y: y + (height - h) / 2 };
}

/**
 * Labels that would be too small in a picture. Only elements whose classes begin like this. Others can name them in a
 * selector.
 */
const LABELS = '[class^="parallel-fast-axis-label"], [class^="parallel-fast-axis-value"], [class^="parallel-fast-axis-tick"], [class*="overlay-x-label"], [class*="overlay-y-label"], [class*="axis-title"], [aria-label="Power by Time"] button';
const hideLabels = (page: Page) => page.addStyleTag({ content: `${LABELS} { visibility: hidden !important }` });

/** Flights over a part of the map. The page names the sources of the map next to the picture. */
async function openMap(page: Page, view: string): Promise<Locator> {
  await page.goto(`${base}/m-map?renderer=webgpu&points=1000000&map=${view}`);
  const plot = page.getByTestId('map-route-host');
  await page.locator('[data-testid="map-route-host"][data-render-state="ready"]').waitFor({ timeout: 60_000 });
  await page.addStyleTag({ content: '[data-testid="map-legend"], [data-testid="map-gestures"], .maplibregl-control-container { visibility: hidden !important }' });
  // The tiles of the map.
  await page.waitForTimeout(5000);
  return plot;
}

/** Rides in a table of this width. */
async function openTable(page: Page, query: string, width: number): Promise<Locator> {
  await page.goto(`${base}/m-table?renderer=webgpu&points=1000000&${query}`);
  const plot = page.getByTestId('table-route-host');
  await page.locator('[data-testid="table-route-host"][data-render-state="ready"]').waitFor({ timeout: 60_000 });
  await page.addStyleTag({ content: `[data-testid="table-route-host"] { width: ${width}px !important }` });
  await page.waitForTimeout(1500);
  return plot;
}

/** One plot for each card, without labels. */
async function captureCard(theme: (typeof THEMES)[number], chart: 'histogram' | 'line' | 'map' | 'parallel' | 'scatter' | 'table'): Promise<void> {
  const page = await browser.newPage({
    colorScheme: theme, deviceScaleFactor: 2, viewport: chart === 'parallel' ? { height: 1800, width: 820 } : { height: 790, width: 1120 },
  });
  let plot: Locator;
  if (chart === 'scatter') {
    await page.goto(`${base}/explorer?points=1000000`);
    await page.locator('main[data-charts="ready"]').waitFor({ timeout: 60_000 });
    plot = page.getByRole('region', { name: 'Fare by Distance' }).locator('canvas').first();
  } else if (chart === 'parallel') {
    // The rides show best what this chart is for.
    await page.goto(`${base}/explorer?points=1000000`);
    await page.locator('main[data-charts="ready"]').waitFor({ timeout: 60_000 });
    plot = page.getByRole('region', { name: 'All values of a row' }).locator('canvas').first();
  } else if (chart === 'line') {
    // Three wind turbines over ten days of the month.
    await page.goto(`${base}/explorer?sample=wind&points=1000000`);
    await page.locator('main[data-charts="ready"]').waitFor({ timeout: 60_000 });
    plot = page.getByRole('region', { name: 'Power by Time' }).locator('canvas').first();
    await drag(page, plot, SCATTER_MARGIN, [0.05, 0.5], [0.38, 0.52], 'left');
  } else if (chart === 'map') {
    plot = await openMap(page, '10,46,3.2');
  } else if (chart === 'table') {
    plot = await openTable(page, 'rowColor=mark&checkboxes=off&columns=ride:90:h,info:36:h,pickup:150:h,driver:120,zone:110,distance:160,duration:160,fare:160', 720);
  } else {
    await page.goto(`${base}/m-histogram?renderer=webgpu&points=1000000`);
    plot = page.locator('.histogram-fast-engine-overlay').last();
    await plot.waitFor({ timeout: 90_000 });
    await page.getByRole('button', { name: /^Signal value/u }).first().click();
  }
  await hideLabels(page);
  await page.waitForTimeout(['line', 'parallel', 'scatter', 'table'].includes(chart) ? 1500 : 6000);
  const box = await boxOf(plot);
  // The large histogram is the last of three.
  const area = chart === 'histogram' ? { height: box.height * 0.5, width: box.width * 0.83, x: box.x + box.width * 0.14, y: box.y + box.height * 0.42 }
    : chart === 'line' || chart === 'scatter' ? inside(box, SCATTER_MARGIN) : chart === 'table' ? { ...box, height: box.width * 9 / 16 } : box;
  // Thin lines everywhere make the file of the map large.
  await save(page, `card-${chart}-${theme}`, cut(area), chart === 'map' ? 0.4 : undefined);
  await page.close();
}

/** Opens the galaxy without the words on top of it. */
async function openGalaxy(page: Page): Promise<Box> {
  await page.goto(`${base}/lab?renderer=webgpu&points=10000000`);
  await page.addStyleTag({ content: '[data-testid="lab-controls"], [data-testid="lab-words"], [data-testid="lab-caption"] { visibility: hidden !important }' });
  await page.getByTestId('lab-hud').getByText('10,000,000 stars').waitFor({ state: 'attached', timeout: 60_000 });
  await page.waitForTimeout(5000);
  return inside(await boxOf(page.getByTestId('lab-plot')), { bottom: 48, left: 104, right: 12, top: 12 });
}

/** The galaxy with room for words on its left. */
async function captureLab(): Promise<void> {
  const page = await browser.newPage({ colorScheme: 'dark', deviceScaleFactor: 2, reducedMotion: 'reduce', viewport: { height: 720, width: 2000 } });
  const box = await openGalaxy(page);
  const [height, width] = [440, 1232];
  await save(page, 'lab', { height, width, x: box.x + box.width / 2 - width * 0.68, y: box.y + (box.height - height) / 2 }, 0.6);
  await page.close();
}

const PREVIEW = { height: 630, width: 1200 };
const PANEL = { height: 384, width: 1088 };
const PANEL_GAP = 20;

interface Picture { readonly height: number; readonly source: string; readonly width: number }

async function openExplorer(sample: 'rides' | 'wind', viewport: { height: number; width: number }): Promise<Page> {
  const page = await browser.newPage({ colorScheme: 'dark', deviceScaleFactor: 2, viewport });
  await page.goto(`${base}/explorer?sample=${sample}&points=1000000`);
  await page.locator('main[data-charts="ready"]').waitFor({ timeout: 60_000 });
  await hideLabels(page);
  await page.waitForTimeout(1500);
  return page;
}

async function take(page: Page, area: Box, width: number, height: number): Promise<Picture> {
  const png = await page.screenshot({ clip: cut(area, width / height) });
  return { height, source: `data:image/png;base64,${png.toString('base64')}`, width };
}

/** What the plots of a link preview show, side by side. */
const PREVIEWS: Readonly<Record<string, () => Promise<readonly Picture[]>>> = {
  /** The large histogram of the demo page. Its bars are stacked by category. */
  async histogram() {
    const page = await browser.newPage({ colorScheme: 'dark', deviceScaleFactor: 2, viewport: { height: 860, width: 1660 } });
    await page.goto(`${base}/m-histogram?renderer=webgpu&points=1000000`);
    const plot = page.locator('.histogram-fast-engine-overlay').last();
    await plot.waitFor({ timeout: 90_000 });
    await page.getByRole('button', { name: /^Signal value/u }).first().click();
    await hideLabels(page);
    await page.waitForTimeout(6000);
    // The last of three histograms.
    const picture = await take(page, inside(await boxOf(plot), { bottom: 42, left: 96, right: 12, top: 317 }), PANEL.width, PANEL.height);
    await page.close();
    return [picture];
  },
  async lab() {
    const page = await browser.newPage({ colorScheme: 'dark', deviceScaleFactor: 2, reducedMotion: 'reduce', viewport: { height: 720, width: 1660 } });
    const picture = await take(page, await openGalaxy(page), PANEL.width, PANEL.height);
    await page.close();
    return [picture];
  },
  async line() {
    const page = await openExplorer('wind', { height: 1400, width: 1000 });
    const plot = page.getByRole('region', { name: 'Power by Time' }).locator('canvas').first();
    await drag(page, plot, SCATTER_MARGIN, [0.05, 0.5], [0.45, 0.52], 'left');
    const picture = await take(page, inside(await boxOf(plot), SCATTER_MARGIN), PANEL.width, PANEL.height);
    await page.close();
    return [picture];
  },
  async map() {
    const page = await browser.newPage({ colorScheme: 'dark', deviceScaleFactor: 2, viewport: { height: 860, width: 1660 } });
    const picture = await take(page, await boxOf(await openMap(page, '9,48.5,4')), PANEL.width, PANEL.height);
    await page.close();
    return [picture];
  },
  async parallel() {
    const page = await openExplorer('rides', { height: 1400, width: 1000 });
    const picture = await take(page, await boxOf(page.getByRole('region', { name: 'All values of a row' }).locator('canvas').first()), PANEL.width, PANEL.height);
    await page.close();
    return [picture];
  },
  /** Rows with text next to all rows at a glance. */
  async table() {
    const page = await browser.newPage({ colorScheme: 'dark', deviceScaleFactor: 2, viewport: { height: 900, width: 1660 } });
    const width = (PANEL.width - PANEL_GAP) / 2;
    const pictures: Picture[] = [];
    for (const query of ['sort=pickup', 'view=overview&sort=fare.desc']) {
      const box = await boxOf(await openTable(page, `${query}&rowColor=mark&checkboxes=off&columns=ride:90:h,info:36:h,pickup:150:h,driver:120${query.startsWith("view") ? ":h" : ""},zone:110,distance:160,duration:160,fare:160`, 640));
      pictures.push(await take(page, { ...box, height: box.width * PANEL.height / width }, width, PANEL.height));
    }
    await page.close();
    return pictures;
  },
  async scatter() {
    const page = await openExplorer('rides', { height: 1400, width: 1000 });
    const picture = await take(page, inside(await boxOf(page.getByRole('region', { name: 'Fare by Distance' }).locator('canvas').first()), SCATTER_MARGIN), PANEL.width, PANEL.height);
    await page.close();
    return [picture];
  },
};

/** Logo, headline and address above the plots, in the size that messengers and social networks ask for. */
async function capturePreview(name: string, headline: string, credit = ''): Promise<void> {
  const pictures = await PREVIEWS[name]!();
  const read = async (path: string) => (await readFile(new URL(path, demo))).toString('base64');
  const [mark, sans, mono] = await Promise.all([
    readFile(LOGO, 'utf8'),
    read('node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2'),
    read('node_modules/@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2'),
  ]);
  const page = await browser.newPage({ viewport: PREVIEW });
  await page.setContent(`<!doctype html><style>
    @font-face { font-family: Sans; font-weight: 100 900; src: url(data:font/woff2;base64,${sans}) }
    @font-face { font-family: Mono; font-weight: 100 900; src: url(data:font/woff2;base64,${mono}) }
    * { box-sizing: border-box; margin: 0 }
    body { background: radial-gradient(60% 70% at 100% 0, #1e1033, #0000), radial-gradient(40% 50% at 0 100%, #06281c, #0000), #09090b;
      color: #fafafa; font-family: Sans; height: 630px; overflow: hidden; padding: 48px 56px }
    header { align-items: center; display: flex; gap: 20px; height: 72px }
    header svg { background: #18181b; border-radius: 22%; height: 72px; width: 72px }
    header b { font-size: 68px; font-weight: 700; letter-spacing: -0.05em; line-height: 1 }
    address { font: 500 19px/32px Mono; margin-left: auto; text-align: right }
    address span { color: #a1a1aa; display: block }
    p { font-size: 34px; font-weight: 400; letter-spacing: -0.02em; line-height: 44px; margin: 14px 0 20px; color: #d4d4d8 }
    p strong { color: #fafafa; font-weight: 650 }
    main { display: flex; gap: ${PANEL_GAP}px; position: relative }
    small { background: #09090bcc; border-radius: 6px; bottom: 12px; color: #d4d4d8; font-size: 15px; padding: 2px 8px; position: absolute; right: 12px }
    small:empty { display: none }
    main img { border: 1px solid #27272a; border-radius: 16px; display: block }
  </style>
  <header>${mark}<b>m-charts</b><address>m-charts.matthiaslettl.com<span>npm i @matthiaslettl/m-charts</span></address></header>
  <p>${headline}</p>
  <main>${pictures.map(({ height, source, width }) => `<img height="${height}" src="${source}" width="${width}">`).join('')}<small>${credit}</small></main>`);
  await page.evaluate(() => document.fonts.ready);
  // Some messengers skip pictures above 300 KB.
  const picture = await page.screenshot({ quality: 88, type: 'jpeg' });
  await writeFile(new URL(`public/preview-${name}.jpg`, demo), picture);
  console.log(`preview-${name}: ${Math.round(picture.length / 1000)} KB`);
  await page.close();
}

/** What the background of the maps is made of, and its license. */
const MAP_CREDIT = 'VersaTiles © OpenStreetMap contributors · ESA WorldCover 2021 (CC BY 4.0)';

/** A map with charts of the same flights on top of it. The app draws them with `flightCharts.ts`. */
async function openFlights(body: string, style: string, viewport: { height: number; width: number }): Promise<Page> {
  const page = await browser.newPage({ colorScheme: 'dark', deviceScaleFactor: 2, viewport });
  await page.route(`${base}/flights`, (route) => route.fulfill({
    body: `<!doctype html><html lang="en"><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0 }
      body { background: #09090b; color: #fafafa; font-family: "Geist Variable"; height: 100vh; overflow: hidden }
      [data-chart] { overflow: hidden; position: absolute }
      [data-chart]:not([data-chart="map"]) { background: #111113; border-radius: 14px; box-shadow: 0 0 0 1px #3f3f46, 0 12px 32px #000a }
      small { background: #09090bb3; border-radius: 5px; color: #d4d4d8; padding: 1px 6px; position: absolute }
      .maplibregl-control-container { display: none }
      ${style}
    </style>${body}<small>${MAP_CREDIT}</small><script type="module" src="/src/capture/flightCharts.ts"></script></html>`,
    contentType: 'text/html',
    headers: { 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Opener-Policy': 'same-origin' },
  }));
  await page.goto(`${base}/flights`);
  await page.locator('body[data-ready]').waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  return page;
}

/** Four charts, two in a row. */
const getTiles = (left: number, top: number) => ['scatter', 'histogram', 'parallel', 'table'].map((chart, index) =>
  `<div data-chart="${chart}" style="height: 148px; left: ${left + index % 2 * 248}px; top: ${top + Math.floor(index / 2) * 164}px; width: 232px"></div>`).join('');
const WORDS = `
    i { inset: 0; position: absolute }
    header { align-items: center; display: flex; position: absolute }
    header svg { background: #18181b; border-radius: 22% }
    header b { font-weight: 700; letter-spacing: -0.05em; line-height: 1 }
    p { color: #d4d4d8; letter-spacing: -0.02em; line-height: 1.22; position: absolute }
    p strong { color: #fafafa; display: block; font-weight: 650 }`;

/** Most kinds of charts with the same selection, next to the name and what it is for. */
const openWide = async () => openFlights(`
    <div data-chart="map" data-opacity="0.9" data-scale="2.2" data-view="13.8,47.9,3.75" style="height: 630px; left: 430px; top: 0; width: 770px"></div>
    <i></i><header>${await readFile(LOGO, 'utf8')}<b>m-charts</b></header>
    <p><strong>Explore millions of rows</strong> without giving up control</p><code>npm i @matthiaslettl/m-charts</code>
    ${getTiles(48, 278)}`, `${WORDS}
    i { background: linear-gradient(90deg, #09090b 37%, #09090b00 60%) }
    header { gap: 18px; left: 44px; top: 40px }
    header svg { height: 72px; width: 72px }
    header b { font-size: 66px }
    p { font-size: 35px; left: 46px; top: 126px }
    code { color: #a1a1aa; font: 500 18px/32px "Geist Mono Variable"; left: 47px; position: absolute; top: 220px }
    small { bottom: 10px; font-size: 12px; right: 12px }`, PREVIEW);

/** The link preview of the start page and the picture of the READMEs. */
async function captureGeneralPreview(): Promise<void> {
  const page = await openWide();
  const png = await page.screenshot();
  // Half as large, for smooth lines.
  await page.close();
  const small = await browser.newPage({ viewport: PREVIEW });
  await small.setContent(`<style>body { margin: 0 }</style><img src="data:image/png;base64,${png.toString('base64')}" width="${PREVIEW.width}">`);
  const picture = await small.screenshot({ quality: 84, type: 'jpeg' });
  await small.close();
  await writeFile(new URL('public/preview-explorer.jpg', demo), picture);
  console.log(`preview-explorer: ${Math.round(picture.length / 1000)} KB`);
}

const TALL = { height: 716, width: 536 };

/** The same for other websites: in full size, and upright for phones. There, the page has to name the sources of the map. */
async function captureWebsite(): Promise<void> {
  const wide = await openWide();
  await save(wide, 'charts-wide', { ...PREVIEW, x: 0, y: 0 }, undefined, sharedPictures);
  await wide.close();
  const tall = await openFlights(`
    <div data-chart="map" data-opacity="0.9" data-scale="2.2" data-view="10.5,43.2,3.2" style="height: 596px; left: 0; top: 120px; width: 536px"></div>
    <i></i><header>${await readFile(LOGO, 'utf8')}<b>m-charts</b></header>
    <p><strong>Explore millions of rows</strong> without giving up control</p>
    ${getTiles(28, 376)}`, `${WORDS}
    i { background: linear-gradient(#09090b 26%, #09090b00 42%) }
    header { gap: 16px; left: 26px; top: 28px }
    header svg { height: 62px; width: 62px }
    header b { font-size: 57px }
    p { font-size: 32px; left: 28px; top: 104px }
    small { display: none }`, TALL);
  await save(tall, 'charts-tall', { ...TALL, x: 0, y: 0 }, undefined, sharedPictures);
  await tall.close();
}

/** Phones round its corners themselves. */
async function captureIcon(): Promise<void> {
  const page = await browser.newPage({ viewport: { height: 180, width: 180 } });
  await page.setContent(`<style>* { margin: 0 } svg { background: #18181b; color: #fafafa; display: block }</style>${await readFile(LOGO, 'utf8')}`);
  await page.screenshot({ path: fileURLToPath(new URL('public/apple-touch-icon.png', demo)) });
  await page.close();
}

const only = process.argv[3];
if (only === undefined || only === 'icon') await captureIcon();
if ([undefined, 'previews', 'preview-explorer'].includes(only)) await captureGeneralPreview();
if (only === undefined || only === 'website') await captureWebsite();
for (const theme of THEMES) {
  for (const language of ['en', 'de'] as const) {
    if (only === undefined || only === 'tour' || only === `tour-${language}`) {
      await Promise.all((['desktop', 'tablet', 'phone'] as const).map((size) => captureTour(theme, size, language)));
    }
  }
  await Promise.all((['scatter', 'line', 'map', 'histogram', 'parallel', 'table'] as const)
    .filter((chart) => [undefined, 'cards', `card-${chart}`].includes(only)).map((chart) => captureCard(theme, chart)));
}
if (only === undefined || only === 'lab') await captureLab();
await Promise.all([
  ['histogram', '<strong>Histograms</strong> over millions of rows'],
  ['lab', '<strong>Play with millions of points</strong> and see how far your device goes'],
  ['line', '<strong>Lines and areas</strong> that keep every spike'],
  ['map', '<strong>Maps</strong> with millions of positions and paths', MAP_CREDIT],
  ['parallel', '<strong>Parallel coordinates</strong> for millions of rows'],
  ['scatter', '<strong>Scatter plots</strong> with millions of points'],
  ['table', '<strong>Tables</strong> with millions of rows'],
].filter(([name]) => [undefined, 'previews', `preview-${name}`].includes(only))
  .map(([name, headline, credit]) => capturePreview(name!, headline!, credit)));
await browser.close();
