/**
 * Takes the pictures of the demo's start page from the running demo:
 *
 *   pnpm dev --port 5292
 *   pnpm exec tsx scripts/capture-start-page.ts http://127.0.0.1:5292
 *
 * Needs a GPU with WebGPU. Run it again when the explorer or the charts look different.
 */
import { writeFile } from 'node:fs/promises';
import { chromium, type Locator, type Page } from '@playwright/test';

const base = process.argv[2] ?? 'http://127.0.0.1:5173';
const assets = new URL('../apps/demo/src/assets/', import.meta.url);
const THEMES = ['light', 'dark'] as const;

type Box = Readonly<Record<'height' | 'width' | 'x' | 'y', number>>;
type Margin = Readonly<Record<'bottom' | 'left' | 'right' | 'top', number>>;
type Point = readonly [x: number, y: number];

/** What the plots keep free for their axes. */
const SCATTER_MARGIN: Margin = { bottom: 50, left: 104, right: 12, top: 12 };
const HISTOGRAM_MARGIN: Margin = { bottom: 28, left: 96, right: 12, top: 6 };

const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu'], channel: 'chromium' });
const encoder = await browser.newPage();

async function save(page: Page, name: string, clip: Box): Promise<void> {
  const png = await page.screenshot({ clip });
  const webp = await encoder.evaluate(async (source) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { height: image.height, width: image.width });
    canvas.getContext('2d')!.drawImage(image, 0, 0);
    return canvas.toDataURL('image/webp', 0.82);
  }, `data:image/png;base64,${png.toString('base64')}`);
  const bytes = Buffer.from(webp.slice(webp.indexOf(',') + 1), 'base64');
  await writeFile(new URL(`${name}.webp`, assets), bytes);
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

/** The explorer in three steps: all rides, the morning selected, the airport rides up close. */
async function captureTour(theme: (typeof THEMES)[number], size: 'desktop' | 'phone' | 'tablet'): Promise<void> {
  const viewport = { desktop: { height: 860, width: 1280 }, phone: { height: 900, width: 390 }, tablet: { height: 960, width: 1024 } }[size];
  const page = await browser.newPage({ colorScheme: theme, deviceScaleFactor: 2, viewport });
  await page.goto(`${base}/explorer?points=1000000`);
  if (size === 'phone') await page.addStyleTag({ content: `
    [aria-label="Fare by Distance"] .h-96 { height: 15rem }
    [aria-label="Distributions"] > div > div { height: 11rem }
    [aria-label="Distributions"] > div > div > :nth-child(n + 2) { display: none }` });
  await page.locator('main[data-charts="ready"]').waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);

  const scatter = page.getByRole('region', { name: 'Fare by Distance' });
  const histograms = page.getByRole('region', { name: 'Distributions' });
  const top = await boxOf(scatter);
  const main = await boxOf(page.locator('main'));
  const distributions = await boxOf(histograms);
  const clip: Box = size === 'desktop' ? main
    : size === 'tablet' ? { ...main, height: top.y + top.height + 11 - main.y }
      : { height: distributions.y + distributions.height + 8 - (top.y - 8), width: 390, x: 0, y: top.y - 8 };
  const shot = (step: number) => save(page, `tour-${step}-${size}-${theme}`, clip);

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

/** The middle of a plot in the shape of the cards. */
function cut({ height, width, x, y }: Box): Box {
  const w = Math.min(width, height * 16 / 9);
  const h = w * 9 / 16;
  return { height: h, width: w, x: x + (width - w) / 2, y: y + (height - h) / 2 };
}

/** One plot for each card, without labels, which would be too small there. */
async function captureCard(theme: (typeof THEMES)[number], chart: 'histogram' | 'line' | 'parallel' | 'scatter'): Promise<void> {
  const page = await browser.newPage({
    colorScheme: theme, deviceScaleFactor: 2, viewport: chart === 'parallel' ? { height: 1800, width: 820 } : { height: 790, width: 1120 },
  });
  // Only elements whose classes begin like this. Others can name them in a selector.
  const hide = '[class^="parallel-fast-axis-label"], [class^="parallel-fast-axis-value"], [class^="parallel-fast-axis-tick"], [class*="overlay-x-label"], [class*="overlay-y-label"], [class*="axis-title"], [aria-label="Power by Time"] button';
  let plot: Locator;
  if (chart === 'parallel') {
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
  } else {
    await page.goto(`${base}/m-${chart}?renderer=webgpu&points=1000000&generate=auto`);
    plot = page.locator(chart === 'scatter' ? '[data-testid="scatter-fast-hit-region"]' : '.histogram-fast-engine-overlay').last();
    await plot.waitFor({ timeout: 90_000 });
    await page.getByRole('button', { name: /^Signal value/u }).first().click();
  }
  await page.addStyleTag({ content: `${hide} { visibility: hidden !important }` });
  await page.waitForTimeout(chart === 'parallel' || chart === 'line' ? 1500 : 6000);
  const box = await boxOf(plot);
  // The large histogram is the last of three.
  const area = chart === 'histogram' ? { height: box.height * 0.5, width: box.width * 0.83, x: box.x + box.width * 0.14, y: box.y + box.height * 0.42 }
    : chart === 'line' ? inside(box, SCATTER_MARGIN) : box;
  await save(page, `card-${chart}-${theme}`, cut(area));
  await page.close();
}

const only = process.argv[3];
for (const theme of THEMES) {
  if (only !== 'cards') await Promise.all((['desktop', 'tablet', 'phone'] as const).map((size) => captureTour(theme, size)));
  if (only !== 'tour') await Promise.all((['scatter', 'line', 'histogram', 'parallel'] as const).map((chart) => captureCard(theme, chart)));
}
await browser.close();
