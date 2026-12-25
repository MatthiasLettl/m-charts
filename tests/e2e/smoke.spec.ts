import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

import { expect, test, type Page, type Locator } from '@playwright/test';
import {
  PARALLEL_ABOVE_VIEWPORT_DISPLAY_VALUE,
  PARALLEL_AXIS_MAX_DISPLAY_VALUE,
  PARALLEL_AXIS_MIN_DISPLAY_VALUE,
} from '../../packages/m-charts/src/m-parallel/core/index.ts';
import { answerMapTiles } from './basemapTiles.ts';
import { chooseTheme } from './theme.ts';

const dataDir = 'apps/demo/public/data';

// Share the generated files in order, but keep testing independent pages after a failure.
test.describe.configure({ mode: 'default' });

test.beforeAll(() => {
  ensureData('scatter-fast-e2e.json', [
    '--kind',
    'scatter-fast',
    '--count',
    '1000',
    '--seed',
    '1',
    '--out',
    `${dataDir}/scatter-fast-e2e.json`,
    '--schema-out',
    `${dataDir}/scatter-fast-e2e-schema.json`,
  ]);
  ensureData('scatter-webgpu-10m.json', [
    '--kind',
    'scatter-webgpu',
    '--count',
    '10000',
    '--page-size',
    '2500',
    '--seed',
    '1',
    '--out',
    `${dataDir}/scatter-webgpu-10m.json`,
    '--schema-out',
    `${dataDir}/scatter-fast-schema.json`,
  ]);
  ensureData('scatter-webgpu-stream.json', [
    '--kind',
    'scatter-webgpu',
    '--count',
    '10000',
    '--page-size',
    '2500',
    '--seed',
    '1',
    '--out',
    `${dataDir}/scatter-webgpu-stream.json`,
    '--schema-out',
    `${dataDir}/scatter-fast-schema.json`,
  ]);
  ensureData('mixed-table-e2e.secondary.json', [
    '--kind',
    'mixed-tables',
    '--count',
    '1000',
    '--secondary-count',
    '100',
    '--seed',
    '1',
    '--out',
    `${dataDir}/mixed-table-e2e.json`,
    '--secondary-out',
    `${dataDir}/mixed-table-e2e.secondary.json`,
  ]);
  ensureData('parallel-e2e.json', [
    '--kind',
    'parallel',
    '--count',
    '500',
    '--seed',
    '1',
    '--out',
    `${dataDir}/parallel-e2e.json`,
  ]);
  ensureData('histogram-bars-sample.json', [
    '--kind',
    'histogram-bars',
    '--count',
    '36',
    '--seed',
    '1',
    '--out',
    `${dataDir}/histogram-bars-sample.json`,
  ]);
  if (process.env.M_CHARTS_ENABLE_PARALLEL_10M_E2E === '1') {
    ensureData('parallel-webgpu-10m-e2e.json', [
      '--kind',
      'scatter-webgpu',
      '--count',
      '10000000',
      '--page-size',
      '250000',
      '--seed',
      '1',
      '--out',
      `${dataDir}/parallel-webgpu-10m-e2e.json`,
      '--schema-out',
      `${dataDir}/parallel-webgpu-10m-e2e-schema.json`,
    ]);
  }
});

type WebgpuStub = 'adapter' | 'missing' | 'null-adapter' | 'reject';

// Stubs navigator.gpu. With `deferred`, the adapter request stays pending until
// settleWebgpuCheck() releases it, so the checking state is deterministic.
async function stubWebgpuSupport(
  page: Page,
  stub: WebgpuStub,
  options: { deferred?: boolean } = {},
) {
  await page.addInitScript(
    ({ deferred, kind }) => {
      let release = () => {};
      const gate = deferred
        ? new Promise<void>((resolve) => {
            release = resolve;
          })
        : Promise.resolve();
      (window as unknown as { __settleWebgpuCheck?: () => void }).__settleWebgpuCheck = () =>
        release();
      const gpu =
        kind === 'missing'
          ? undefined
          : {
              requestAdapter: () =>
                gate.then(() => {
                  if (kind === 'reject') throw new Error('stubbed adapter failure');
                  return kind === 'adapter' ? {} : null;
                }),
            };
      Object.defineProperty(Navigator.prototype, 'gpu', { configurable: true, get: () => gpu });
    },
    { deferred: options.deferred ?? false, kind: stub },
  );
}

async function settleWebgpuCheck(page: Page) {
  await page.evaluate(() =>
    (window as unknown as { __settleWebgpuCheck?: () => void }).__settleWebgpuCheck?.(),
  );
}

test('pages set their title, canonical link and share preview tags', async ({ page, request }) => {
  const site = 'https://m-charts.matthiaslettl.com';
  const canonical = page.locator('link[rel="canonical"]');
  const meta = (selector: string) => page.locator(`meta[${selector}]`);

  await page.goto('/');
  await expect(page).toHaveTitle('m-charts — WebGL2 & WebGPU charts');
  await expect(canonical).toHaveAttribute('href', `${site}/`);
  await expect(meta('name="theme-color"')).toHaveAttribute('content', '#fafafa');
  await expect(meta('property="og:image"')).toHaveAttribute('content', `${site}/preview-explorer.jpg`);
  await expect(meta('property="og:url"')).toHaveAttribute('content', `${site}/`);
  await expect(meta('name="twitter:card"')).toHaveAttribute('content', 'summary_large_image');
  for (const [asset, type] of [['/preview-explorer.jpg', 'image/jpeg'], ['/preview-lab.jpg', 'image/jpeg'], ['/apple-touch-icon.png', 'image/png']] as const) {
    const response = await request.get(asset);
    expect(response.ok(), asset).toBe(true);
    expect(response.headers()['content-type'], asset).toContain(type);
  }

  await answerMapTiles(page);
  for (const [path, title, canonicalPath = path] of [
    ['/m-scatter', 'Scatter plot'],
    ['/m-line', 'Line chart'],
    ['/m-map', 'Map'],
    ['/m-histogram', 'Histogram'],
    ['/explorer', 'Explorer'],
    ['/lab', 'Lab'],
    ['/linked', 'Explorer', '/explorer'],
    ['/M-Parallel/', 'Parallel coordinates', '/m-parallel'],
  ]) {
    await page.goto(`${path}?renderer=webgl2&theme=dark`);
    await expect(page).toHaveTitle(`${title} (WebGL2 & WebGPU) — m-charts`);
    await expect(canonical).toHaveAttribute('href', `${site}${canonicalPath}`);
    await expect(meta('name="theme-color"')).toHaveAttribute('content', '#09090b');
  }

  await page.goto('/m-table?renderer=webgl2&theme=dark');
  await expect(page).toHaveTitle('Table — m-charts');
  await expect(canonical).toHaveAttribute('href', `${site}/m-table`);

  // Client-side navigation updates the title and canonical link too.
  await page.getByRole('link', { name: 'Overview' }).click();
  await expect(page).toHaveURL(/\/\?/);
  await expect(page).toHaveTitle('m-charts — WebGL2 & WebGPU charts');
  await expect(canonical).toHaveAttribute('href', `${site}/`);

  await page.goto('/unknown-page?theme=dark');
  await expect(page).toHaveTitle('Page not found — m-charts');
  await page.getByRole('link', { name: 'Go to the overview' }).click();
  await expect(page).toHaveURL(/\/\?theme=dark$/);
});

test('overview links only custom plot routes and preserves theme', async ({ page }) => {
  await stubWebgpuSupport(page, 'adapter');
  await page.goto('/?theme=dark&mode=hover&axis=x');

  await expect(
    page.getByRole('heading', {
      name: 'Explore millions of rows without giving up control',
    }),
  ).toBeVisible();
  await expect(page.getByText('MIT license')).toBeVisible();
  await expect(page.getByRole('link', { name: 'MatthiasLettl/m-charts' })).toBeVisible();
  await expect(page.locator('.prototype-card-title')).toHaveText([
    'Scatter',
    'Lines',
    'Map',
    'Histogram',
    'Parallel coordinates',
    'Table',
  ]);

  const card = (chart: string) => page.locator(`.prototype-card[data-chart="${chart}"]`);
  const renderer = (name: string) => page.getByRole('radiogroup', { name: 'Renderer' }).getByRole('radio', { name });
  const variants = (chart: string, title: string, renderer: string) =>
    card(chart).getByRole('group', { name: `${title} ${renderer} variants` });

  // The table draws the same way everywhere. Only the bars above it follow the choice.
  await expect(card('table').getByRole('link', { exact: true, name: 'Open table' })).toHaveAttribute('href', '/m-table?renderer=webgpu&points=1000000&theme=dark');
  await expect(card('table').getByRole('group', { name: 'Table variants' }).getByRole('link')).toHaveCount(2);
  await expect(card('table').getByRole('link', { name: 'All rows at a glance (Table)' }))
    .toHaveAttribute('href', '/m-table?renderer=webgpu&points=1000000&sort=fare.desc&view=overview&theme=dark');

  // WebGPU leads when the browser supports it.
  for (const chart of ['scatter', 'line', 'map', 'histogram', 'parallel']) {
    await expect(card(chart)).toHaveAttribute('data-renderer', 'webgpu');
  }
  await expect(renderer('WebGPU')).toBeEnabled();
  await expect(renderer('WebGPU')).toBeChecked();
  // The button and the picture open the explorer.
  for (const name of ['Open the explorer', 'The explorer: linked charts of a million rides']) {
    await expect(page.getByRole('link', { name })).toHaveAttribute('href', '/explorer?theme=dark');
  }
  // Overview links to the 1M WebGPU routes prepare a missing dataset automatically (?generate=auto).
  const openScatter = card('scatter').getByRole('link', { name: 'Open scatter' });
  await expect(openScatter).toHaveAttribute(
    'href',
    '/m-scatter?mode=hover&axis=x&renderer=webgpu&points=1000000&generate=auto&theme=dark',
  );

  const expectedWebgpuLinks: ReadonlyArray<
    readonly [string, string, string, ReadonlyArray<readonly [string, string]>]
  > = [
    [
      'scatter',
      'Scatter',
      '/m-scatter?mode=hover&axis=x&renderer=webgpu&points=1000000&generate=auto&theme=dark',
      [
        [
          'Multiple tables',
          '/m-scatter?mode=hover&axis=x&renderer=webgpu&points=1000000&generate=auto&tables=multi&theme=dark',
        ],
        ['Streaming', '/m-scatter?mode=hover&axis=x&renderer=webgpu&points=1000000&webgpuData=stream-local&theme=dark'],
        ['Server stream', '/m-scatter?mode=hover&axis=x&renderer=webgpu&webgpuData=stream-function&theme=dark'],
      ],
    ],
    [
      'line',
      'Lines',
      '/m-line?renderer=webgpu&points=1000000&theme=dark',
      [
        ['50 turbines', '/m-line?renderer=webgpu&points=1000000&turbines=50&theme=dark'],
        ['Streaming', '/m-line?renderer=webgpu&points=1000000&webgpuData=stream-local&theme=dark'],
        ['Server stream', '/m-line?renderer=webgpu&webgpuData=stream-function&theme=dark'],
        ['Areas', '/m-line?renderer=webgpu&viz=area&theme=dark'],
      ],
    ],
    [
      'map',
      'Map',
      '/m-map?renderer=webgpu&points=1000000&theme=dark',
      [
        ['Globe', '/m-map?renderer=webgpu&points=1000000&projection=globe&theme=dark'],
        ['Streaming', '/m-map?renderer=webgpu&points=1000000&webgpuData=stream-local&theme=dark'],
        ['Zurich in 3D', '/m-map?renderer=webgpu&basemap=satellite&heights=real&layers=paths%2Cpositions&map=8.6%2C47.3%2C10%2C168%2C76&terrain=true&theme=dark'],
      ],
    ],
    [
      'histogram',
      'Histogram',
      '/m-histogram?renderer=webgpu&points=1000000&theme=dark',
      [
        ['Multiple tables', '/m-histogram?renderer=webgpu&points=1000000&tables=multi&theme=dark'],
        ['Streaming', '/m-histogram?renderer=webgpu&points=1000000&webgpuData=stream-local&theme=dark'],
        ['Server stream', '/m-histogram?renderer=webgpu&webgpuData=stream-function&theme=dark'],
        ['Pre-aggregated bars', '/m-histogram?renderer=webgpu&histMode=bar&theme=dark'],
      ],
    ],
    [
      'parallel',
      'Parallel coordinates',
      '/m-parallel?renderer=webgpu&points=1000000&generate=auto&theme=dark',
      [
        [
          'Multiple tables',
          '/m-parallel?renderer=webgpu&points=1000000&generate=auto&tables=multi&theme=dark',
        ],
        ['Streaming', '/m-parallel?renderer=webgpu&points=1000000&webgpuData=stream-local&theme=dark'],
        ['Server stream', '/m-parallel?renderer=webgpu&webgpuData=stream-function&theme=dark'],
      ],
    ],
  ];
  for (const [chart, title, openHref, links] of expectedWebgpuLinks) {
    await expect(
      card(chart).getByRole('link', { name: `Open ${title.toLowerCase()} (WebGPU)` }),
    ).toHaveAttribute('href', openHref);
    const group = variants(chart, title, 'WebGPU');
    await expect(group.getByRole('link')).toHaveCount(links.length);
    for (const [name, href] of links) {
      await expect(
        group.getByRole('link', { exact: true, name: `${name} (${title}, WebGPU)` }),
      ).toHaveAttribute('href', href);
    }
  }

  // WebGL2 stays one click away, for all cards at once, and keeps the overview search params.
  await renderer('WebGL2').click();
  for (const chart of ['scatter', 'line', 'map', 'histogram', 'parallel']) await expect(card(chart)).toHaveAttribute('data-renderer', 'webgl2');
  await expect(
    variants('histogram', 'Histogram', 'WebGL2').getByRole('link', { name: 'Multiple tables' }),
  ).toHaveAttribute('href', '/m-histogram?renderer=webgl2&tables=multi&theme=dark');

  await renderer('WebGPU').click();
  await expect(openScatter).toHaveAttribute(
    'href',
    '/m-scatter?mode=hover&axis=x&renderer=webgpu&points=1000000&generate=auto&theme=dark',
  );

  // Arrow keys move focus and selection together.
  await renderer('WebGPU').focus();
  // Radix moves focus on the next tick and selects while the key is held, as a
  // real key press does; Playwright's press() releases too fast for that.
  await page.keyboard.down('ArrowRight');
  await expect(renderer('WebGL2')).toBeFocused();
  await page.keyboard.up('ArrowRight');
  await expect(renderer('WebGL2')).toBeChecked();
  await expect(openScatter).toHaveAttribute('href', '/m-scatter?mode=hover&axis=x&renderer=webgl2&theme=dark');
  const focusOutline = await renderer('WebGL2').evaluate((element) => {
    const style = getComputedStyle(element);
    return { style: style.outlineStyle, width: style.outlineWidth };
  });
  expect(focusOutline).toEqual({ style: 'solid', width: '2px' });
  // Tab leaves the radio group for the variant links, then the Open button.
  const focusedOutline = () =>
    page.evaluate(() => {
      const element = document.activeElement;
      if (!element) return null;
      const style = getComputedStyle(element);
      return { name: element.textContent?.trim(), style: style.outlineStyle };
    });
  for (const name of [
    'Multiple tables (Scatter, WebGL2)', 'Streaming (Scatter, WebGL2)', 'Server stream (Scatter, WebGL2)', 'Open scatter (WebGL2)',
  ]) {
    await page.keyboard.press('Tab');
    expect(await focusedOutline()).toEqual({ name, style: 'solid' });
  }
  await card('scatter').getByRole('link', { name: 'Open scatter (WebGL2)' }).click();
  await expect(page).toHaveURL(/\/m-scatter\?mode=hover&axis=x&renderer=webgl2&theme=dark$/);

  // The explicit choice survives a round trip.
  await page.goBack();
  await expect(card('scatter')).toHaveAttribute('data-renderer', 'webgl2');

  await variants('histogram', 'Histogram', 'WebGL2')
    .getByRole('link', { name: 'Pre-aggregated bars' })
    .click();
  await expect(page).toHaveURL('/m-histogram?renderer=webgl2&histMode=bar&theme=dark');
});

test('the tour of the explorer plays once and stops when a step is picked', async ({ page }) => {
  await page.goto('/');
  const step = (name: string) => page.getByRole('group', { name: 'Steps' }).getByRole('button', { name });
  await expect(step('All rides')).toHaveAttribute('aria-pressed', 'true');
  // The tour waits until its picture is in view.
  await page.getByRole('link', { name: 'The explorer: linked charts of a million rides' }).scrollIntoViewIfNeeded();
  // It also waits while another tab is in front.
  const setHidden = (hidden: boolean) => page.evaluate((value) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await setHidden(true);
  await page.waitForTimeout(3600);
  await expect(step('All rides')).toHaveAttribute('aria-pressed', 'true');
  await setHidden(false);
  await expect(step('Rush hour')).toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 });
  await step('All rides').click();
  await expect(step('All rides')).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(3600);
  await expect(step('All rides')).toHaveAttribute('aria-pressed', 'true');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await page.waitForTimeout(3600);
  await expect(step('All rides')).toHaveAttribute('aria-pressed', 'true');
});

test('the start page copies the install command and the example', async ({ context, page }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await page.getByRole('button', { name: 'Copy the install command' }).click();
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('npm install @matthiaslettl/m-charts');
  await page.getByRole('button', { name: 'Copy the example' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/^import \{[^]*plot\.on\('selectionchange'/u);
});

test('overview falls back to WebGL2 when WebGPU is unavailable', async ({ page }) => {
  await stubWebgpuSupport(page, 'missing');
  await page.goto('/?theme=dark');

  await expect(page.getByText('WebGPU is not available in this browser')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open scatter' })).toHaveAttribute(
    'href',
    '/m-scatter?renderer=webgl2&theme=dark',
  );
  await expect(page.getByRole('radio', { name: 'WebGPU' })).toBeDisabled();
  await expect(page.getByRole('radio', { name: 'WebGL2' })).toBeChecked();
  for (const [chart, openName, href] of [
    ['scatter', 'Open scatter (WebGL2)', '/m-scatter?renderer=webgl2&theme=dark'],
    ['histogram', 'Open histogram (WebGL2)', '/m-histogram?renderer=webgl2&theme=dark'],
    ['parallel', 'Open parallel coordinates (WebGL2)', '/m-parallel?renderer=webgl2&theme=dark'],
  ] as const) {
    const card = page.locator(`.prototype-card[data-chart="${chart}"]`);
    await expect(card).toHaveAttribute('data-renderer', 'webgl2');
    await expect(card.getByRole('link', { name: openName })).toHaveAttribute('href', href);
  }

  await page
    .locator('.prototype-card[data-chart="scatter"]')
    .getByRole('link', { name: 'Multiple tables' })
    .click();
  await expect(page).toHaveURL('/m-scatter?renderer=webgl2&tables=multi&theme=dark');
});

for (const stub of ['null-adapter', 'reject'] as const) {
  test(`overview keeps WebGL2 while the WebGPU check is pending (${stub})`, async ({ page }) => {
    await stubWebgpuSupport(page, stub, { deferred: true });
    await page.goto('/?theme=dark');
    const card = page.locator('.prototype-card[data-chart="scatter"]');
    const webgpu = page.getByRole('radio', { name: 'WebGPU' });
    const choice = page.getByRole('radiogroup', { name: 'Renderer' });

    await expect(choice).toContainText('checking');
    await expect(card).toHaveAttribute('data-renderer', 'webgl2');
    await expect(webgpu).toBeDisabled();
    await expect(page.getByRole('link', { name: 'Open scatter' })).toHaveAttribute(
      'href',
      '/m-scatter?renderer=webgl2&theme=dark',
    );

    await settleWebgpuCheck(page);
    await expect(choice).toContainText('not available');
    await expect(webgpu).toBeDisabled();
    await expect(card).toHaveAttribute('data-renderer', 'webgl2');
  });
}

for (const [title, clicks, expected] of [
  ['overview selects WebGPU once a delayed adapter check succeeds', false, 'webgpu'],
  ['overview keeps an explicit WebGL2 choice made during the adapter check', true, 'webgl2'],
] as const) {
  test(title, async ({ page }) => {
    await stubWebgpuSupport(page, 'adapter', { deferred: true });
    await page.goto('/?theme=dark');
    const cards = page.locator('.prototype-card');
    const webgpu = page.getByRole('radio', { name: 'WebGPU' });
    await expect(page.getByRole('radiogroup', { name: 'Renderer' })).toContainText('checking');
    await expect(webgpu).toBeDisabled();
    await expect(cards.first()).toHaveAttribute('data-renderer', 'webgl2');
    if (clicks) await page.getByRole('radio', { name: 'WebGL2' }).click();

    await settleWebgpuCheck(page);
    await expect(webgpu).toBeEnabled();
    await expect(cards.first()).toHaveAttribute('data-renderer', expected);
    await expect(page.getByRole('link', { name: 'Open scatter' })).toHaveAttribute('href', clicks
      ? '/m-scatter?renderer=webgl2&theme=dark'
      : '/m-scatter?renderer=webgpu&points=1000000&generate=auto&theme=dark');
  });
}

const SAW_AUTO_SETUP_SCRIPT = () => {
  // Record whether the automatic progress screen appeared, however briefly.
  new MutationObserver(() => {
    if (document.querySelector('[data-automatic="true"]')) {
      (window as unknown as { __sawAutoSetup?: boolean }).__sawAutoSetup = true;
    }
  }).observe(document, { attributes: true, childList: true, subtree: true });
};

async function sawAutoSetup(page: Page) {
  return page.evaluate(
    () => (window as unknown as { __sawAutoSetup?: boolean }).__sawAutoSetup === true,
  );
}

test('overview links prepare the 1M WebGPU dataset and land on a chart', async ({ page }) => {
  test.setTimeout(120_000);
  test.skip(
    process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1',
    'Set M_CHARTS_ENABLE_WEBGPU_E2E=1 on a WebGPU-capable machine.',
  );
  await page.addInitScript(SAW_AUTO_SETUP_SCRIPT);

  await page.goto('/?theme=dark');
  const openScatter = page.getByRole('link', { name: 'Open scatter' });
  await expect(openScatter).toHaveAttribute(
    'href',
    '/m-scatter?renderer=webgpu&points=1000000&generate=auto&theme=dark',
  );
  await openScatter.click();
  await expect(page.getByTestId('scatter-fast-chart-shell')).toHaveAttribute(
    'data-record-count',
    '1000000',
    { timeout: 90_000 },
  );
  await expect(page.getByTestId('scatter-fast-interaction-surface')).toHaveAttribute(
    'data-plot-ready',
    'true',
    { timeout: 60_000 },
  );
  await expect(page.getByTestId('scatter-webgpu-dataset-setup')).toHaveCount(0);
  // The one-shot parameter is gone, so a reload or a later deletion never regenerates.
  expect(new URL(page.url()).searchParams.get('generate')).toBeNull();
  expect(await sawAutoSetup(page)).toBe(true);

  // The dataset is shared, so the parallel card opens its chart without generating again.
  await page.goto('/?theme=dark');
  await page
    .locator('.prototype-card[data-chart="parallel"]')
    .getByRole('link', { name: 'Open parallel coordinates (WebGPU)' })
    .click();
  await expect(page.getByTestId('parallel-fast-chart-layout')).toHaveAttribute(
    'data-record-count',
    '1000000',
    { timeout: 90_000 },
  );
  await expect(page.locator('.parallel-fast-chart-shell')).toHaveAttribute(
    'data-plot-ready',
    'true',
    { timeout: 60_000 },
  );
  expect(new URL(page.url()).searchParams.get('generate')).toBeNull();
  expect(await sawAutoSetup(page)).toBe(false);
});

test('the parallel card prepares the 1M WebGPU dataset on its own', async ({ page }) => {
  test.setTimeout(120_000);
  test.skip(
    process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1',
    'Set M_CHARTS_ENABLE_WEBGPU_E2E=1 on a WebGPU-capable machine.',
  );
  await page.addInitScript(SAW_AUTO_SETUP_SCRIPT);

  await page.goto('/?theme=light');
  await page
    .locator('.prototype-card[data-chart="parallel"]')
    .getByRole('link', { name: 'Open parallel coordinates (WebGPU)' })
    .click();
  await expect(page.locator('.parallel-fast-chart-shell')).toHaveAttribute(
    'data-plot-ready',
    'true',
    { timeout: 90_000 },
  );
  await expect(page.getByTestId('parallel-fast-chart-layout')).toHaveAttribute(
    'data-record-count',
    '1000000',
  );
  await expect(page.getByTestId('parallel-webgpu-dataset-setup')).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get('generate')).toBeNull();
  expect(await sawAutoSetup(page)).toBe(true);
});

test('cancelling the automatic preparation returns to the explicit setup', async ({ page }) => {
  test.setTimeout(90_000);
  test.skip(
    process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1',
    'Set M_CHARTS_ENABLE_WEBGPU_E2E=1 on a WebGPU-capable machine.',
  );
  // Keep the first dataset worker silent so that run is still in progress when
  // Cancel lands; later runs work normally.
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    let silenced = false;
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (!silenced && String(url).includes('scatterWebgpuDataset')) {
          silenced = true;
          this.postMessage = () => {
            (window as unknown as { __heldDatasetStart?: boolean }).__heldDatasetStart = true;
          };
        }
      }
    };
  });

  await page.goto('/m-scatter?renderer=webgpu&points=1000000&generate=auto&theme=dark');
  const setup = page.getByTestId('scatter-webgpu-dataset-setup');
  await expect(setup).toHaveAttribute('data-automatic', 'true', { timeout: 30_000 });
  // Cancel only once the silenced worker holds the run, so the retry gets a real worker.
  await page.waitForFunction(
    () => (window as unknown as { __heldDatasetStart?: boolean }).__heldDatasetStart === true,
  );
  await setup.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('scatter-webgpu-generate-dataset')).toBeVisible();
  await expect(setup).not.toHaveAttribute('data-automatic', 'true');
  await expect(setup.getByRole('alert')).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get('generate')).toBeNull();

  // Cancel released the dataset lock, so a manual run completes and loads the chart.
  await page.getByTestId('scatter-webgpu-generate-dataset').click();
  await expect(page.getByTestId('scatter-fast-chart-shell')).toHaveAttribute(
    'data-record-count',
    '1000000',
    { timeout: 60_000 },
  );
});

test('generate=auto never starts larger WebGPU datasets', async ({ page }) => {
  test.skip(
    process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1',
    'Set M_CHARTS_ENABLE_WEBGPU_E2E=1 on a WebGPU-capable machine.',
  );
  await page.addInitScript(SAW_AUTO_SETUP_SCRIPT);

  await page.goto('/m-scatter?renderer=webgpu&points=10000000&generate=auto&theme=dark');
  const setup = page.getByTestId('scatter-webgpu-dataset-setup');
  await expect(setup).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('scatter-webgpu-generate-dataset')).toBeEnabled();
  await expect(setup).not.toHaveAttribute('data-automatic', 'true');
  await expect.poll(() => new URL(page.url()).searchParams.get('generate')).toBeNull();
  expect(new URL(page.url()).searchParams.get('points')).toBe('10000000');
  expect(await sawAutoSetup(page)).toBe(false);
});

test('m-histogram WebGPU route preserves the histogram surface and reports availability', async ({
  page,
}) => {
  await page.goto('/m-histogram?renderer=webgpu&histMode=bar&theme=dark');
  await expect(page.getByTestId('histogram-fast-route-host')).toBeVisible();
  if (process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1') {
    await expect(
      page.locator('.histogram-fast-engine-host.histogram-fast-webgpu-host'),
    ).toHaveCount(1);
    await expect(
      page.locator('canvas.histogram-fast-engine-canvas.histogram-fast-webgpu-canvas'),
    ).toHaveCount(1);
  } else {
    // An explicit WebGPU choice is strict: report it instead of a blank surface.
    await expect(page.locator('.histogram-fast-render-error')).toContainText('WebGPU');
  }
  await expect(
    page.getByTestId('histogram-webgpu-input-mode').getByRole('radio', {
      name: 'Pre-aggregated bars',
    }),
  ).toBeChecked();
  await expect(
    page.getByTestId('histogram-webgpu-table-mode').getByRole('button'),
  ).toHaveCount(3);
  const backendRadios = page
    .getByTestId('histogram-webgpu-aggregation-backend')
    .getByRole('radio');
  await expect(backendRadios).toHaveCount(3);
  for (let index = 0; index < 3; index += 1) {
    await expect(backendRadios.nth(index)).toBeDisabled();
  }
  // Without WebGPU no plot mounts, so only the controls above apply.
  if (process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1') {
    await expect.poll(async () => {
      const state = await readHistogramState(page) as {
        binCount?: number;
        stackSegmentCount?: number;
      } | null;
      return (state?.stackSegmentCount ?? 0) > (state?.binCount ?? 0);
    }).toBe(true);
  }
  await expect
    .poll(() => page.getByTestId('histogram-fast-route-host').getAttribute('data-render-state'))
    .toMatch(/^(ready|error)$/u);
});

test('m-histogram WebGPU opt-in renders the exact million-row WASM aggregation', async ({
  page,
}) => {
  test.setTimeout(180_000);
  test.skip(
    process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1',
    'Set M_CHARTS_ENABLE_WEBGPU_E2E=1 on a WebGPU-capable machine.',
  );
  const gpuErrors: string[] = [];
  page.on('console', (message) => {
    if (
      (message.type() === 'error' || message.type() === 'warning') &&
      /WebGPU|GPUValidation|WGSL|Buffer.*usage/u.test(message.text())
    ) {
      gpuErrors.push(message.text());
    }
  });
  page.on('pageerror', (error) => gpuErrors.push(error.message));
  await page.goto(
    '/m-histogram?renderer=webgpu&points=1000000&aggregationBackend=rust-wasm',
    { waitUntil: 'domcontentloaded' },
  );
  const host = page.getByTestId('histogram-fast-route-host');
  await expect(host).toHaveAttribute('data-render-state', 'ready', { timeout: 60_000 });
  await expect(host).toHaveAttribute('data-record-count', '1000000');
  await expect.poll(() => readHistogramState(page)).toMatchObject({
    binCount: 70,
    histMode: 'histogram',
    parameterCount: 3,
    recordCount: 1_000_000,
    sourceIndicesAvailable: false,
  });
  await expect.poll(async () => {
    const state = await readHistogramState(page) as { stackSegmentCount?: number } | null;
    return state?.stackSegmentCount ?? 0;
  }).toBeGreaterThan(70);
  await expect.poll(() =>
    page.evaluate(() => {
      const hook = (globalThis as typeof globalThis & {
        __histogramFastBenchmarkTestHook?: {
          getMetricHistory(): readonly {
            drawCalls?: number;
            phase: string;
            visibleBinCount?: number;
          }[];
        };
      }).__histogramFastBenchmarkTestHook;
      return hook?.getMetricHistory().some(
        (metric) =>
          metric.phase === 'render' &&
          metric.drawCalls === 1 &&
          (metric.visibleBinCount ?? 0) > 0,
      ) ?? false;
    }),
  ).toBe(true);
  const initialViewport = await page.evaluate(
    () => window.__histogramFastRouteStateTestHook?.()?.viewport ?? null,
  );
  expect(initialViewport).not.toBeNull();
  const signalFrame = page.locator('.histogram-fast-overlay-plot-frame').last();
  const signalRect = await signalFrame.boundingBox();
  if (signalRect === null) throw new Error('WebGPU histogram plot frame is unavailable.');
  await page.mouse.move(
    signalRect.x + signalRect.width * 0.25,
    signalRect.y + signalRect.height * 0.35,
  );
  await page.mouse.down({ button: 'left' });
  await page.mouse.move(
    signalRect.x + signalRect.width * 0.75,
    signalRect.y + signalRect.height * 0.55,
    { steps: 8 },
  );
  await page.mouse.up({ button: 'left' });
  await expect.poll(async () => JSON.stringify(
    await page.evaluate(
      () => window.__histogramFastRouteStateTestHook?.()?.viewport ?? null,
    ),
  )).not.toBe(JSON.stringify(initialViewport));
  await page.getByTestId('histogram-fast-reset-viewport').click();
  await expect.poll(async () => JSON.stringify(
    await page.evaluate(
      () => window.__histogramFastRouteStateTestHook?.()?.viewport ?? null,
    ),
  )).toBe(JSON.stringify(initialViewport));
  const selection = await page.evaluate(
    () => window.__histogramFastBenchmarkTestHook?.selectRectangleForBenchmark(),
  );
  expect(selection?.available).toBe(true);
  expect(selection?.selectedSourceCount ?? 0).toBeGreaterThan(0);
  expect(gpuErrors, gpuErrors.join('\n')).toEqual([]);
});

test('m-histogram WebGPU streaming keeps stable colors and a live zoom preview', async ({
  page,
}) => {
  test.setTimeout(180_000);
  test.skip(
    process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1',
    'Set M_CHARTS_ENABLE_WEBGPU_E2E=1 on a WebGPU-capable machine.',
  );
  await page.goto(
    '/m-histogram?renderer=webgpu&points=10000000&webgpuData=stream-local',
    { waitUntil: 'domcontentloaded' },
  );
  const host = page.getByTestId('histogram-fast-route-host');
  await expect(host).toHaveAttribute('data-render-state', 'ready', { timeout: 60_000 });
  await expect.poll(async () => Number(
    await page.getByTestId('histogram-webgpu-stream-progress').getAttribute('data-loaded-count'),
  )).toBeGreaterThanOrEqual(250_000);
  const initialLoadedCount = Number(
    await page.getByTestId('histogram-webgpu-stream-progress').getAttribute('data-loaded-count'),
  );
  const initialPhaseYMax = await page.evaluate(() =>
    window.__histogramFastRouteStateTestHook?.()?.viewport
      ?.subplotById.phase?.y.max ?? null,
  );
  expect(initialPhaseYMax).not.toBeNull();
  if (initialLoadedCount < 10_000_000) {
    await expect.poll(async () => Number(
      await page.getByTestId('histogram-webgpu-stream-progress').getAttribute('data-loaded-count'),
    )).toBeGreaterThan(initialLoadedCount);
    await expect.poll(() => page.evaluate(() =>
      window.__histogramFastRouteStateTestHook?.()?.viewport
        ?.subplotById.phase?.y.max ?? null,
    )).toBeGreaterThan(initialPhaseYMax!);
  }
  await expect.poll(async () => {
    const state = await readHistogramState(page) as { stackSegmentCount?: number } | null;
    return state?.stackSegmentCount ?? Number.POSITIVE_INFINITY;
  }).toBeLessThan(500);

  const signalFrame = page.locator('.histogram-fast-overlay-plot-frame').last();
  const signalRect = await signalFrame.boundingBox();
  if (signalRect === null) throw new Error('Streaming histogram plot frame is unavailable.');
  await page.mouse.move(
    signalRect.x + signalRect.width * 0.25,
    signalRect.y + signalRect.height * 0.35,
  );
  await page.mouse.down({ button: 'left' });
  await page.mouse.move(
    signalRect.x + signalRect.width * 0.75,
    signalRect.y + signalRect.height * 0.55,
    { steps: 8 },
  );
  await expect(page.locator('.histogram-fast-rectangle-zoom')).toBeVisible();
  await page.mouse.up({ button: 'left' });
  await expect(page).toHaveURL(/histViewport\.signalValue\./u);
});

test('theme switch is URL backed on custom routes', async ({ page }) => {
  await page.goto(
    '/m-scatter?mode=hover&axis=x&__e2eScatterFastSchemaDataset=1&__e2eScatterFastSchemaDataUrl=/data/scatter-fast-e2e.json&__e2eScatterFastSchemaUrl=/data/scatter-fast-e2e-schema.json',
  );
  await expect(page.getByTestId('scatter-fast-chart-shell')).toHaveAttribute(
    'data-render-state',
    'ready',
  );
  const themeColor = page.locator('meta[name="theme-color"]');
  await chooseTheme(page, 'Dark');
  await expect.poll(() => new URL(page.url()).searchParams.get('theme')).toBe('dark');
  await expect(themeColor).toHaveAttribute('content', '#09090b');
  expect(new URL(page.url()).searchParams.get('mode')).toBe('hover');
  expect(new URL(page.url()).searchParams.get('axis')).toBe('x');
  // The visualization mode is written straight to history; a theme change must keep it.
  await page.getByRole('radio', { name: 'Bubble', exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('viz')).toBe('bubble');
  await chooseTheme(page, 'Light');
  await expect.poll(() => new URL(page.url()).searchParams.get('theme')).toBe('light');
  await expect(themeColor).toHaveAttribute('content', '#fafafa');
  expect(new URL(page.url()).searchParams.get('viz')).toBe('bubble');
});

test('the theme follows the device until a theme is chosen', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(
    '/m-scatter?renderer=webgl2&__e2ePreserveDrawingBuffer=1&__e2eScatterFastSchemaDataset=1&__e2eScatterFastSchemaDataUrl=/data/scatter-fast-e2e.json&__e2eScatterFastSchemaUrl=/data/scatter-fast-e2e-schema.json',
  );
  const root = page.locator('html');
  const themeButton = page.getByTestId('theme-mode-switch');
  const canvas = '[data-testid="scatter-fast-webgl-canvas"]';
  await expect(themeButton).toHaveAccessibleName('Theme: System');
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await expect.poll(() => readCanvasCornerPixel(page, canvas)).toEqual(PLOT_DARK_BACKGROUND);

  // The open page and its plot follow a change on the device.
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(root).toHaveAttribute('data-theme', 'light');
  await expect.poll(() => readCanvasCornerPixel(page, canvas)).toEqual(PLOT_LIGHT_BACKGROUND);
  expect(new URL(page.url()).searchParams.get('theme')).toBeNull();

  // A chosen theme wins over the device, also after a reload and on other pages.
  await chooseTheme(page, 'Light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(themeButton).toHaveAccessibleName('Theme: Light');
  await page.reload();
  await expect(root).toHaveAttribute('data-theme', 'light');
  await page.getByRole('link', { name: 'Overview', exact: true }).click();
  await expect(page).toHaveURL('/?theme=light');
  await expect(root).toHaveAttribute('data-theme', 'light');

  await chooseTheme(page, 'System');
  await expect(page).toHaveURL('/');
  await expect(root).toHaveAttribute('data-theme', 'dark');
});

test('the page has the theme of the device before the app starts', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.route('**/src/main.tsx*', (route) => route.abort());
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#09090b');
  await page.goto('/?theme=light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('public chart pages expose overview link and hide package fixtures', async ({ page }) => {
  const routes = [
    {
      route:
        '/m-scatter?__e2eScatterFastSchemaDataset=1&__e2eScatterFastSchemaDataUrl=/data/scatter-fast-e2e.json&__e2eScatterFastSchemaUrl=/data/scatter-fast-e2e-schema.json',
      title: 'm-scatter',
    },
    {
      route: '/m-parallel?__e2eParallelFastDataset=/data/parallel-e2e.json',
      title: 'm-parallel',
    },
    {
      route: createHistogramUrl({}),
      title: 'm-histogram',
    },
  ];

  for (const { route, title } of routes) {
    await page.goto(route);
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Overview' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'One table' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Multiple tables' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'How to interact' })).toBeVisible();
    await expect(page.locator('a[href*="-fixture"]')).toHaveCount(0);
  }
});

test('m-scatter routes render one table multi table and package fixture', async ({ page }) => {
  await page.goto(
    '/m-scatter?renderer=webgl2&__e2ePreserveDrawingBuffer=1&__e2eScatterFastSchemaDataset=1&__e2eScatterFastSchemaDataUrl=/data/scatter-fast-e2e.json&__e2eScatterFastSchemaUrl=/data/scatter-fast-e2e-schema.json',
  );
  await expect(page.getByTestId('scatter-fast-chart-shell')).toBeVisible();
  await expect(page.getByTestId('scatter-fast-route-diagnostics')).toContainText('WebGL2 points');
  await assertCanvasNonBlank(page, '.scatter-fast-webgl-canvas');

  await page.goto(
    '/m-scatter?renderer=webgl2&tables=multi&__e2ePreserveDrawingBuffer=1&__e2eFastTableFixture=/data/mixed-table-e2e.json',
  );
  await expect(page.getByTestId('scatter-fast-chart-shell')).toBeVisible();
  await expect(page.getByTestId('scatter-fast-dataset-diagnostics')).toContainText('primary');

  await page.goto('/m-scatter-fixture?renderer=webgl2&theme=dark');
  await expect(page.getByTestId('scatter-fast-fixture')).toBeVisible();
  await expect(page.getByTestId('scatter-fast-chart-shell')).toHaveAttribute(
    'data-renderer',
    'webgl2-points',
  );
});

test('m-scatter WebGPU route exposes the dedicated backend or a useful availability error', async ({
  page,
}) => {
  await page.goto('/m-scatter?renderer=webgpu&points=1000&mode=pan&axis=xy&webgpuData=http');
  const chart = page.getByTestId('scatter-fast-chart-shell');
  await expect(chart).toBeVisible();
  await expect(chart).toHaveAttribute('data-renderer', 'webgpu-points');
  await expect(chart).toHaveAttribute('data-record-count', '1000');
  await expect(page.getByTestId('scatter-fast-dataset-source-format')).toHaveText(
    'paged-webgpu-binary',
  );
  await expect
    .poll(async () => chart.getAttribute('data-render-state'), { timeout: 30_000 })
    .toMatch(/^(ready|error)$/u);

  const state = await chart.getAttribute('data-render-state');
  if (state === 'error') {
    // An explicit WebGPU request never falls back, so no plot or axes mount.
    await expect(page.getByTestId('scatter-fast-render-error')).toContainText(/WebGPU|GPU adapter/u);
    await expect(page.getByTestId('scatter-fast-hit-region')).toHaveCount(0);
  } else {
    await expect(
      page.locator('.scatter-fast-engine-host.scatter-fast-webgpu-host'),
    ).toHaveCount(1);
    await expect(
      page.locator('canvas.scatter-fast-engine-canvas.scatter-fast-webgpu-canvas'),
    ).toHaveCount(1);
    await expect(page.getByTestId('scatter-fast-hit-region')).toHaveCount(3);
    await expect(page.locator('[data-testid="scatter-fast-webgpu-canvas"]')).toHaveCount(1);
  }
});

test('m-scatter renderer switch recreates the plot on the other renderer with the same data', async ({
  page,
}) => {
  test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires a WebGPU adapter.');
  await page.goto(
    '/m-scatter?renderer=webgl2&xMin=0.1&xMax=0.9&__e2eScatterFastSchemaDataset=1&__e2eScatterFastSchemaDataUrl=/data/scatter-fast-e2e.json&__e2eScatterFastSchemaUrl=/data/scatter-fast-e2e-schema.json',
  );
  const chart = page.getByTestId('scatter-fast-chart-shell');
  const surface = page.getByTestId('scatter-fast-interaction-surface');
  const rendererSwitch = page.getByTestId('renderer-switch');
  await expect(chart).toHaveAttribute('data-renderer', 'webgl2-points');
  await expect(surface).toHaveAttribute('data-plot-ready', 'true');
  await expect(rendererSwitch).toHaveAttribute('data-resolved-renderer', 'webgl2');
  await expect(page.getByTestId('scatter-fast-webgl-canvas')).toHaveCount(1);
  const recordCount = await chart.getAttribute('data-record-count');
  const axes = async () => page.getByTestId('scatter-fast-overlay').evaluate((svg) => ({
    hitRegions: [...svg.querySelectorAll('[data-testid="scatter-fast-hit-region"]')].map((rect) =>
      [rect.getAttribute('data-y-key'), rect.getAttribute('data-x-min'), rect.getAttribute('data-x-max')].join(':')),
    xLabels: [...svg.querySelectorAll('.scatter-fast-overlay-x-label')].map((label) => label.textContent),
    yTitles: [...svg.querySelectorAll('.scatter-fast-overlay-y-title')].map((label) => label.textContent),
  }));
  const webglAxes = await axes();
  expect(webglAxes.hitRegions.length).toBeGreaterThan(0);
  expect(webglAxes.xLabels.length).toBeGreaterThan(0);
  // A client-side switch keeps the document; a reload would drop this marker.
  await page.evaluate(() => { (window as unknown as { __sameDocument?: boolean }).__sameDocument = true; });

  await rendererSwitch.getByRole('radio', { name: 'WebGPU', exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('renderer')).toBe('webgpu');
  await expect(chart).toHaveAttribute('data-renderer', 'webgpu-points');
  await expect(surface).toHaveAttribute('data-plot-ready', 'true', { timeout: 30_000 });
  await expect(rendererSwitch).toHaveAttribute('data-resolved-renderer', 'webgpu');
  await expect(page.getByTestId('scatter-fast-webgpu-canvas')).toHaveCount(1);
  await expect(page.getByTestId('scatter-fast-webgl-canvas')).toHaveCount(0);
  await expect(chart).toHaveAttribute('data-record-count', recordCount!);
  expect(await axes()).toEqual(webglAxes);
  expect(new URL(page.url()).searchParams.get('xMin')).toBe('0.1');
  expect(await page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument)).toBe(true);

  // Auto drops the parameter and resolves to WebGPU on this machine.
  await rendererSwitch.getByRole('radio', { name: /^Auto/u }).click();
  await expect.poll(() => new URL(page.url()).searchParams.has('renderer')).toBe(false);
  await expect(page.getByTestId('renderer-switch-resolved')).toHaveAttribute('data-renderer', 'webgpu');
  await expect(chart).toHaveAttribute('data-record-count', recordCount!);

  // The visualization mode is written straight to history; a switch must keep it.
  await page.getByRole('radio', { name: 'Bubble', exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('viz')).toBe('bubble');
  await rendererSwitch.getByRole('radio', { name: 'WebGL2', exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('renderer')).toBe('webgl2');
  expect(new URL(page.url()).searchParams.get('viz')).toBe('bubble');
});

test('m-scatter applies a theme change made while a renderer switch starts the new plot', async ({ page }) => {
  test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires a WebGPU adapter.');
  await gateWebgpuAdapter(page);
  await page.goto(
    '/m-scatter?renderer=webgl2&theme=dark&__e2eScatterFastSchemaDataset=1&__e2eScatterFastSchemaDataUrl=/data/scatter-fast-e2e.json&__e2eScatterFastSchemaUrl=/data/scatter-fast-e2e-schema.json',
  );
  const chart = page.getByTestId('scatter-fast-chart-shell');
  const surface = page.getByTestId('scatter-fast-interaction-surface');
  await expect(surface).toHaveAttribute('data-plot-ready', 'true');
  await expect.poll(() => readCanvasCornerPixel(page, '[data-testid="scatter-fast-webgl-canvas"]'))
    .toEqual(PLOT_DARK_BACKGROUND);

  // Hold WebGPU startup, change the theme while the new plot is pending, then let it attach.
  await page.evaluate(() => (window as unknown as E2eAdapterGate).__e2eHoldAdapter());
  await page.getByTestId('renderer-switch').getByRole('radio', { name: 'WebGPU', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as E2eAdapterGate).__e2eAdapterWaiting))
    .toBe(true);
  await chooseTheme(page, 'Light');
  await expect.poll(() => new URL(page.url()).searchParams.get('theme')).toBe('light');
  await page.evaluate(() => (window as unknown as E2eAdapterGate).__e2eReleaseAdapter());

  await expect(chart).toHaveAttribute('data-renderer', 'webgpu-points');
  await expect(surface).toHaveAttribute('data-plot-ready', 'true', { timeout: 30_000 });
  await expect.poll(() => readCanvasCornerPixel(page, '[data-testid="scatter-fast-webgpu-canvas"]'))
    .toEqual(PLOT_LIGHT_BACKGROUND);
});

async function switchScatterRenderer(page: Page, renderer: 'auto' | 'webgl2' | 'webgpu') {
  const chart = page.getByTestId('scatter-fast-chart-shell');
  // Mark the current canvas so the wait below sees the recreated plot.
  await chart.locator('canvas').first().evaluate((canvas) => { canvas.dataset.e2ePrevious = '1'; });
  await page.getByTestId('renderer-switch').getByRole('radio', {
    exact: true,
    name: renderer === 'auto' ? /^Auto/u : renderer === 'webgpu' ? 'WebGPU' : 'WebGL2',
  }).click();
  await expect(chart.locator('canvas[data-e2e-previous]')).toHaveCount(0, { timeout: 30_000 });
  await expect(chart.locator('canvas')).not.toHaveCount(0);
}

test('m-scatter renderer switch keeps the loaded dataset, client view, selection and viewport', async ({ page }) => {
  test.setTimeout(120_000);
  const hardware = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';
  let datasetRequests = 0;
  await page.route('**/data/scatter-webgpu-10m.json', (route) => {
    datasetRequests += 1;
    return route.fulfill({ path: 'apps/demo/public/data/scatter-webgpu-stream.json' });
  });
  await page.goto(
    '/m-scatter?renderer=webgl2&points=1000&webgpuData=http&mode=select&axis=xy&__e2eScatterFastRouteStateHook=1&__e2eScatterFastSelectionHook=1',
  );
  const chart = page.getByTestId('scatter-fast-chart-shell');
  const surface = page.getByTestId('scatter-fast-interaction-surface');
  const panel = page.getByTestId('scatter-client-view-panel');
  await expect(panel).toBeVisible({ timeout: 60_000 });
  await expect(surface).toHaveAttribute('data-plot-ready', 'true', { timeout: 30_000 });
  await openClientPipeline(panel);
  await page.getByTestId('client-filter-range').click();
  await expect(page.getByTestId('client-view-reset')).toBeEnabled({ timeout: 30_000 });
  const visibleCount = page.getByTestId('client-view-visible-count');
  await expect.poll(async () => Number((await visibleCount.textContent())?.replace(/,/gu, ''))).toBeLessThan(1000);
  const filteredCount = await visibleCount.textContent();

  const box = await page.getByTestId('scatter-fast-hit-region').last().boundingBox();
  if (box === null) throw new Error('Scatter hit region is unavailable.');
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.1);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.9, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  const selectedCount = () => page.evaluate(() => window.__scatterFastSelectionTestHook?.getSelectedCount() ?? 0);
  await expect.poll(selectedCount).toBeGreaterThan(0);
  const selected = await selectedCount();
  const viewport = () => page.evaluate(() => window.__scatterFastRouteStateTestHook?.getFastViewport() ?? null);
  const initialSpan = await getScatterFastViewportXSpan(page);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.down('Alt');
  await page.mouse.wheel(0, -400);
  await page.keyboard.up('Alt');
  await expect.poll(() => new URL(page.url()).searchParams.has('xMin')).toBe(true);
  await expect.poll(() => getScatterFastViewportXSpan(page)).toBeLessThan(initialSpan);
  const viewportBefore = await viewport();
  expect(await selectedCount()).toBe(selected);
  const requestsBefore = datasetRequests;
  expect(requestsBefore).toBeGreaterThan(0);
  const state = () => page.evaluate(() => window.__scatterClientViewTestHook?.getState() ?? null);
  const stateBefore = await state();
  expect(stateBefore?.filters).toHaveLength(1);
  await page.evaluate(() => { (window as unknown as { __sameDocument?: boolean }).__sameDocument = true; });

  for (const renderer of hardware ? ['webgpu', 'auto', 'webgl2'] as const : ['auto', 'webgl2'] as const) {
    await switchScatterRenderer(page, renderer);
    await expect(surface).toHaveAttribute('data-plot-ready', 'true', { timeout: 30_000 });
    if (renderer !== 'auto') {
      await expect(chart).toHaveAttribute('data-renderer', `${renderer}-points`);
    }
    // Same dataset and client view: no refetch, same rules and visible rows.
    expect(datasetRequests).toBe(requestsBefore);
    expect(await state()).toEqual(stateBefore);
    await expect(visibleCount).toHaveText(filteredCount!);
    await expect(chart).toHaveAttribute('data-record-count', '1000');
    expect(await selectedCount()).toBe(selected);
    expect(await viewport()).toEqual(viewportBefore);
  }
  expect(await page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument)).toBe(true);
});

test('m-scatter renderer switch restarts a local stream from the first batch', async ({ page }) => {
  test.setTimeout(180_000);
  const hardware = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';
  const count = 200_000;
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const [first, ...switches] = hardware
    ? ['webgpu', 'auto', 'webgpu', 'webgl2', 'auto'] as const
    : ['webgl2', 'auto', 'webgl2'] as const;
  await page.goto(`/m-scatter?renderer=${first}&points=${count}&webgpuData=stream-local&__e2eScatterFastRouteStateHook=1`);
  const chart = page.getByTestId('scatter-fast-chart-shell');
  const diagnostics = page.getByTestId('scatter-fast-route-diagnostics');
  const progress = page.getByTestId('scatter-webgpu-stream-progress');
  const expectComplete = async () => {
    await expect(diagnostics).toHaveAttribute('data-webgpu-stream-status', 'complete', { timeout: 60_000 });
    await expect(chart).toHaveAttribute('data-render-state', 'ready');
    await expect(chart).toHaveAttribute('data-record-count', String(count));
    await expect(progress).toHaveAttribute('data-loaded-count', String(count));
  };
  await expect(diagnostics).toHaveAttribute('data-webgpu-stream-kind', 'local');
  await expectComplete();
  for (const renderer of switches) {
    await switchScatterRenderer(page, renderer);
    await expectComplete();
    await expect(page.getByTestId('scatter-fast-render-error')).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});

test('m-scatter axes never show the same label twice', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(
    '/m-scatter?renderer=webgl2&__e2eScatterFastRouteStateHook=1&__e2eScatterFastSchemaDataset=1&__e2eScatterFastSchemaDataUrl=/data/scatter-fast-e2e.json&__e2eScatterFastSchemaUrl=/data/scatter-fast-e2e-schema.json',
  );
  const surface = page.getByTestId('scatter-fast-interaction-surface');
  await expect(surface).toHaveAttribute('data-plot-ready', 'true', { timeout: 60_000 });
  const full = await page.evaluate(() => window.__scatterFastRouteStateTestHook?.getFastViewport() ?? null);
  expect(full).not.toBeNull();
  const hour = 3_600_000;
  // Datetime x spans in ms, including the 1.5-3 day spans that used to repeat dates.
  for (const span of [36 * hour, 54 * hour, 72 * hour, 30 * hour, 2 * hour, null]) {
    const url = new URL(page.url());
    if (span === null) {
      url.searchParams.delete('xMin');
      url.searchParams.delete('xMax');
    } else {
      url.searchParams.set('xMin', String(full!.x.min));
      url.searchParams.set('xMax', String(full!.x.min + span));
    }
    await page.goto(url.href);
    await expect(surface).toHaveAttribute('data-plot-ready', 'true', { timeout: 30_000 });
    const axes = await page.getByTestId('scatter-fast-overlay').evaluate((svg) =>
      [...svg.querySelectorAll('g[data-plot-id]')].map((group) => ({
        plot: group.getAttribute('data-plot-id'),
        x: [...group.querySelectorAll('.scatter-fast-overlay-x-label')].map((label) => label.textContent ?? ''),
        y: [...group.querySelectorAll('.scatter-fast-overlay-y-label')].map((label) => label.textContent ?? ''),
      })));
    expect(axes.some(({ x }) => x.length > 1)).toBe(true);
    for (const { plot, x, y } of axes) {
      expect(new Set(x).size, `${span} ms, ${plot} x: ${x.join(' | ')}`).toBe(x.length);
      expect(new Set(y).size, `${span} ms, ${plot} y: ${y.join(' | ')}`).toBe(y.length);
    }
    if (span === 36 * hour) {
      expect(axes.flatMap(({ x }) => x).every((label) => /^\d{2}-\d{2} \d{2}:\d{2}$/u.test(label))).toBe(true);
    }
  }
});

test('old m-scatter WebGPU URLs redirect to the single route', async ({ page }) => {
  await page.goto('/m-scatter-webgpu?mode=pan&theme=dark#chart');
  await expect(page).toHaveURL(/\/m-scatter\?/u);
  const url = new URL(page.url());
  expect(url.searchParams.get('renderer')).toBe('webgpu');
  // The old route opened the generated million-point dataset by default.
  expect(url.searchParams.get('points')).toBe('1000000');
  expect(url.searchParams.get('mode')).toBe('pan');
  expect(url.searchParams.get('theme')).toBe('dark');
  expect(url.hash).toBe('#chart');

  await page.goto('/m-scatter-webgpu?points=1000&webgpuData=http');
  await expect.poll(() => new URL(page.url()).search).toBe('?points=1000&webgpuData=http&renderer=webgpu');

  await page.goto('/m-scatter-webgpu-fixture');
  await expect(page).toHaveURL(/\/m-scatter-fixture\?renderer=webgpu$/u);
});

test('m-scatter WebGPU preserves supplied styles and switches client style sources', async ({
  page,
}) => {
  await page.goto(
    '/m-scatter?renderer=webgpu&points=1000&webgpuData=http&__e2ePreserveDrawingBuffer=1&__e2eScatterFastRouteStateHook=1',
  );
  const panel = page.getByTestId('scatter-client-view-panel');
  const chart = page.getByTestId('scatter-fast-chart-shell');
  await expect(panel).toBeVisible();
  await openClientPipeline(panel);
  await expect(page.getByTestId('client-style-dataset-base')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => chart.getAttribute('data-render-state')).toMatch(/^(ready|error)$/u);
  if (await chart.getAttribute('data-render-state') === 'error') {
    await expect(page.getByTestId('scatter-fast-render-error')).toContainText(/WebGPU|GPU adapter/u);
    return;
  }

  const styleSource = () => page.evaluate(() =>
    window.__scatterFastRouteStateTestHook?.getWebgpuDiagnostics()
      ?.clientView?.styleSource ?? null,
  );
  await expect.poll(styleSource).toBe('source');
  await expect(page.locator('.scatter-fast-webgpu-canvas')).toBeVisible();
  const suppliedStyleSignature = await getCanvasPixelSignature(
    page,
    '.scatter-fast-webgpu-canvas',
  );

  await panel.getByText('Styles', { exact: true }).click();
  await page.getByTestId('client-style-data-only').click();
  await expect.poll(styleSource).toBe('client-only');
  await expect.poll(() => getCanvasPixelSignature(
    page,
    '.scatter-fast-webgpu-canvas',
  )).not.toBe(suppliedStyleSignature);

  await page.getByTestId('client-style-dataset-base').click();
  await expect.poll(styleSource).toBe('source');
  await expect.poll(() => getCanvasPixelSignature(
    page,
    '.scatter-fast-webgpu-canvas',
  )).toBe(suppliedStyleSignature);

  await page.getByTestId('client-style-preset').click();
  await expect.poll(styleSource).toBe('client-composed');
  await expect.poll(() => getCanvasPixelSignature(
    page,
    '.scatter-fast-webgpu-canvas',
  )).not.toBe(suppliedStyleSignature);

  await panel.getByRole('button', { name: 'Reset all' }).click();
  await expect.poll(styleSource).toBe('source');
  await expect.poll(() => getCanvasPixelSignature(
    page,
    '.scatter-fast-webgpu-canvas',
  )).toBe(suppliedStyleSignature);
});

test('m-scatter WebGPU client pipeline filters, transforms, styles, exports, and resets', async ({
  page,
}) => {
  await page.goto(
    '/m-scatter?renderer=webgpu&points=1000&mode=select&axis=xy&__e2eScatterFastRouteStateHook=1&__e2eScatterFastSelectionHook=1',
  );
  await expect(page.getByTestId('scatter-webgpu-dataset-setup')).toBeVisible();
  await page.getByTestId('scatter-webgpu-generate-dataset').click();
  const panel = page.getByTestId('scatter-client-view-panel');
  await expect(panel).toBeVisible();
  await expect(page.getByTestId('client-view-visible-count')).toHaveText('1,000');
  await openClientPipeline(panel);
  await expect(page.getByTestId('client-style-dataset-base')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('client-view-style-source')).toHaveText('Dataset base');
  const initialState = await page.evaluate(() => window.__scatterClientViewTestHook?.getState());
  expect(initialState?.sourceStyleMode).toBe('preserve');
  expect(initialState?.styles).toHaveLength(0);

  const chart = page.getByTestId('scatter-fast-chart-shell');
  await expect.poll(() => chart.getAttribute('data-render-state')).toMatch(/^(ready|error)$/u);
  const webgpuReady = await chart.getAttribute('data-render-state') === 'ready';
  if (webgpuReady) {
    await expect.poll(() => page.evaluate(() =>
      window.__scatterFastRouteStateTestHook?.getWebgpuDiagnostics()
        ?.clientView?.styleSource ?? null,
    )).toBe('source');
  }

  await page.getByTestId('client-filter-range').click();
  await expect.poll(async () => Number(
    (await page.getByTestId('client-view-visible-count').textContent())?.replace(/,/gu, ''),
  )).toBeLessThan(1000);
  await page.getByTestId('client-filter-category').click();
  await page.getByTestId('client-filter-boolean').click();

  await panel.getByText('Transformations', { exact: true }).click();
  await page.getByLabel('Scale factor', { exact: true }).fill('');
  await expect(page.getByTestId('client-transform-affine')).toBeDisabled();
  await page.getByLabel('Scale factor', { exact: true }).fill('-2');
  await page.getByLabel('Offset', { exact: true }).fill('10');
  await page.getByTestId('client-transform-affine').click();
  await page.getByLabel('Difference direction').selectOption('backward');
  await page.getByLabel('Missing neighbor').selectOption('zero');
  await page.getByLabel('Difference groups').selectOption('phase');
  await page.getByTestId('client-transform-delta').click();
  await panel.getByText('Styles', { exact: true }).click();
  await page.getByTestId('client-style-preset').click();
  await expect(page.getByTestId('client-style-dataset-base')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('client-view-style-source')).toHaveText('Dataset base');
  if (webgpuReady) {
    await expect.poll(() => page.evaluate(() =>
      window.__scatterFastRouteStateTestHook?.getWebgpuDiagnostics()
        ?.clientView?.styleSource ?? null,
    )).toBe('client-composed');
  }
  await page.getByTestId('client-style-dataset-base').click();
  await expect(page.getByTestId('client-view-style-source')).toHaveText('Dataset base');
  if (webgpuReady) {
    await expect.poll(() => page.evaluate(() =>
      window.__scatterFastRouteStateTestHook?.getWebgpuDiagnostics()
        ?.clientView?.styleSource ?? null,
    )).toBe('client-composed');
  }
  await page.getByTestId('client-style-data-only').click();
  await expect(page.getByTestId('client-style-data-only')).toHaveAttribute('aria-pressed', 'true');

  const state = await page.evaluate(() => window.__scatterClientViewTestHook?.getState());
  expect(state?.filters).toHaveLength(3);
  expect(state?.transformations).toHaveLength(2);
  expect(state?.transformations[0]).toMatchObject({ factor: -2, offset: 10 });
  expect(state?.transformations[1]).toMatchObject({ direction: 'backward', missingValue: 'zero', partitionBy: ['phase'] });
  expect(state?.styles[0]?.channels.shape).toMatchObject({ op: 'categorical', values: { '0': 0, '1': 1, '2': 2, '3': 3, '4': 4 } });
  expect(state?.styles).toHaveLength(1);
  expect(state?.sourceStyleMode).toBe('ignore');
  expect(() => JSON.stringify(state)).not.toThrow();
  await expect(page.getByTestId('client-view-source-upload')).toHaveText('0 B');
  await expect(page.getByTestId('client-view-network-refetch')).toHaveText('none');

  await panel.getByRole('button', { name: 'Reset all' }).click();
  await expect(page.getByTestId('client-view-visible-count')).toHaveText('1,000');
  const resetState = await page.evaluate(() => window.__scatterClientViewTestHook?.getState());
  expect(resetState?.filters).toHaveLength(0);
  expect(resetState?.transformations).toHaveLength(0);
  expect(resetState?.styles).toHaveLength(0);
  expect(resetState?.sourceStyleMode).toBe('preserve');
  await expect(page.getByTestId('client-view-style-source')).toHaveText('Dataset base');
  if (webgpuReady) {
    await expect.poll(() => page.evaluate(() =>
      window.__scatterFastRouteStateTestHook?.getWebgpuDiagnostics()
        ?.clientView?.styleSource ?? null,
    )).toBe('source');
  }

  if (await chart.getAttribute('data-render-state') === 'error') {
    await expect(page.getByTestId('scatter-fast-render-error')).toContainText(/WebGPU|GPU adapter/u);
    return;
  }
  const hitRegion = page.getByTestId('scatter-fast-hit-region').last();
  const box = await hitRegion.boundingBox();
  if (box === null) throw new Error('WebGPU selection hit region is unavailable.');
  await page.mouse.move(box.x + box.width * 0.44, box.y + box.height * 0.25);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(box.x + box.width * 0.54, box.y + box.height * 0.75, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  await expect(page.getByTestId('client-filter-selection-inside')).toBeEnabled();
  const selectedCount = await page.evaluate(() =>
    window.__scatterFastSelectionTestHook?.getSelectedCount() ?? 0,
  );
  expect(selectedCount).toBeGreaterThan(0);
  await expect(page.getByRole('dialog', { name: 'Selection filter actions' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Keep inside', exact: false }).click();
  await expect(page.getByTestId('client-view-visible-count')).toHaveText(
    selectedCount.toLocaleString('en-US'),
  );
  const selectionState = await page.evaluate(() => window.__scatterClientViewTestHook?.getState());
  expect(selectionState?.filters.some(({ id }) => id === 'demo-selection')).toBe(true);
  await panel.getByRole('button', { name: 'Reset all' }).click();
  await expect(page.getByTestId('client-view-visible-count')).toHaveText('1,000');
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.1);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.9, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  const largeSelectedCount = await page.evaluate(() =>
    window.__scatterFastSelectionTestHook?.getSelectedCount() ?? 0,
  );
  expect(largeSelectedCount).toBeGreaterThan(selectedCount);
  await page.keyboard.press('Alt+o');
  await expect(page.getByTestId('client-view-visible-count')).toHaveText(
    (1000 - largeSelectedCount).toLocaleString('en-US'),
  );
});

test('m-scatter WebGPU selection actions retain transformed rows and compose filters', async ({ page }) => {
  await page.goto('/m-scatter?renderer=webgpu&points=1000&webgpuData=http&__e2eScatterFastRouteStateHook=1&__e2eScatterFastSelectionHook=1');
  const chart = page.getByTestId('scatter-fast-chart-shell');
  await expect.poll(() => chart.getAttribute('data-render-state')).toMatch(/^(ready|error)$/u);
  test.skip(await chart.getAttribute('data-render-state') === 'error', 'WebGPU adapter unavailable');
  const panel = page.getByTestId('scatter-client-view-panel');
  await openClientPipeline(panel);
  await panel.getByText('Transformations', { exact: true }).click();
  await page.getByTestId('client-transform-delta').click();
  await page.getByLabel('Scale factor', { exact: true }).fill('-3');
  await page.getByLabel('Offset', { exact: true }).fill('20');
  await page.getByTestId('client-transform-affine').click();
  const visibleCount = async () => Number((await page.getByTestId('client-view-visible-count').textContent())?.replace(/,/gu, ''));
  const select = async (left: number, right: number) => {
    const box = await page.getByTestId('scatter-fast-hit-region').last().boundingBox();
    if (box === null) throw new Error('Missing selection region');
    await page.mouse.move(box.x + box.width * left, box.y + box.height * 0.05);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(box.x + box.width * right, box.y + box.height * 0.95, { steps: 6 });
    await page.mouse.up({ button: 'right' });
    await expect(page.getByTestId('client-selection-menu')).toBeVisible();
    return page.evaluate(() => window.__scatterFastSelectionTestHook?.getSelectedCount() ?? 0);
  };
  const selected = await select(0.2, 0.8);
  expect(selected).toBeGreaterThan(0);
  await page.getByTestId('client-selection-menu').getByRole('button', { name: 'Keep inside' }).click();
  await expect.poll(visibleCount).toBe(selected);
  await expect(page.getByTestId('client-selection-menu')).toBeHidden();
  const excluded = await select(0.3, 0.5);
  await page.getByTestId('client-selection-menu').getByRole('button', { name: 'Keep outside' }).click();
  await expect.poll(visibleCount).toBe(selected - excluded);
  await page.getByRole('button', { name: 'Remove demo-selection-2', exact: true }).click();
  await expect.poll(visibleCount).toBe(selected);
  await select(0.25, 0.65);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('client-selection-menu')).toBeHidden();
  await expect.poll(visibleCount).toBe(selected);
  await panel.getByRole('button', { name: 'Reset all' }).click();
  await expect.poll(visibleCount).toBe(1000);
  const lassoBox = await page.getByTestId('scatter-fast-hit-region').last().boundingBox();
  if (lassoBox === null) throw new Error('Missing lasso region');
  await page.mouse.move(lassoBox.x + lassoBox.width * 0.2, lassoBox.y + lassoBox.height * 0.1);
  await page.keyboard.down('Space');
  await page.mouse.down({ button: 'right' });
  for (const [x, y] of [[0.8, 0.1], [0.8, 0.9], [0.2, 0.9], [0.2, 0.1]]) {
    await page.mouse.move(lassoBox.x + lassoBox.width * x!, lassoBox.y + lassoBox.height * y!, { steps: 4 });
  }
  await page.mouse.up({ button: 'right' });
  await page.keyboard.up('Space');
  await expect(page.getByTestId('client-selection-menu')).toBeVisible();
  const lassoSelected = await page.evaluate(() => window.__scatterFastSelectionTestHook?.getSelectedSourceIndices() ?? []);
  expect(lassoSelected.length).toBeGreaterThan(0);
  await page.getByTestId('client-selection-menu').getByRole('button', { name: 'Keep inside' }).click();
  await expect.poll(visibleCount).toBe(lassoSelected.length);
  const state = await page.evaluate(() => window.__scatterClientViewTestHook?.getState());
  expect(state?.filters[0]?.predicate).toEqual({ field: 'sourceRow', op: 'in', values: lassoSelected });
  await panel.getByText('Pipeline diagnostics and state', { exact: true }).click();
  const downloadPromise = page.waitForEvent('download');
  await panel.getByRole('button', { name: 'Download pipeline state' }).click();
  const download = await downloadPromise;
  const path = await download.path();
  if (path === null) throw new Error('Missing state download');
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(state);
});

test('m-scatter WebGPU configurable styles and transforms feed WASM aggregation', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/m-scatter?renderer=webgpu&points=1000&webgpuData=http&__e2eScatterFastRouteStateHook=1');
  const chart = page.getByTestId('scatter-fast-chart-shell');
  await expect.poll(() => chart.getAttribute('data-render-state')).toMatch(/^(ready|error)$/u);
  test.skip(await chart.getAttribute('data-render-state') === 'error', 'WebGPU adapter unavailable');
  const panel = page.getByTestId('scatter-client-view-panel');
  await openClientPipeline(panel);
  await panel.getByText('Styles', { exact: true }).click();
  await page.getByLabel('Color mapping').selectOption('gradient');
  await page.getByLabel('Glyph shape').selectOption('4');
  await panel.getByRole('checkbox', { name: 'opacity', exact: true }).uncheck();
  await page.getByTestId('client-style-preset').click();
  await page.getByTestId('client-style-dataset-base').click();
  const state = await page.evaluate(() => window.__scatterClientViewTestHook?.getState());
  expect(state?.styles[0]?.channels.color).toMatchObject({ op: 'continuous' });
  expect(state?.styles[0]?.channels.shape).toEqual({ op: 'constant', value: 4 });
  expect(state?.styles[0]?.channels.opacity).toBeUndefined();
  expect(state?.sourceStyleMode).toBe('preserve');
  await page.getByTestId('client-style-inspect').click();
  await expect(chart).toHaveAttribute('data-render-state', 'ready');
  // The controlled inputs reflect the router state after navigation settles.
  const bubble = page.getByRole('radio', { name: 'Bubble', exact: true });
  await bubble.click();
  await expect(bubble).toBeChecked();
  const wasm = page.getByRole('radio', { name: 'Rust/WASM', exact: true });
  await wasm.click();
  await expect(wasm).toBeChecked();
  await panel.getByText('Transformations', { exact: true }).click();
  await page.getByLabel('Scale factor', { exact: true }).fill('0');
  await page.getByLabel('Offset', { exact: true }).fill('42');
  await page.getByTestId('client-transform-affine').click();
  await page.getByTestId('client-filter-range').click();
  await page.getByTestId('client-style-inspect').click();
  await page.getByRole('button', { name: 'Reset viewport', exact: true }).click();
  await expect.poll(() => page.evaluate(() =>
    window.__scatterFastRouteStateTestHook?.getWebgpuDiagnostics()?.aggregationBackend,
  )).toBe('rust-wasm');
  await expect(page.getByTestId('client-view-source-upload')).toHaveText('0 B');
  await expect(chart).toHaveAttribute('data-render-state', 'ready');
  const viewport = await page.evaluate(() => window.__scatterFastRouteStateTestHook?.getFastViewport());
  expect(viewport?.yByPlot['signal']?.min).toBeLessThanOrEqual(42);
  expect(viewport?.yByPlot['signal']?.max).toBeGreaterThanOrEqual(42);
  expect(errors).toEqual([]);
});

for (const renderer of ['WebGL2', 'WebGPU']) test(`m-scatter ${renderer} reference lines create, rename, inspect, drag, and delete`, async ({
  page,
}) => {
  test.skip(renderer === 'WebGPU' && process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires a WebGPU adapter.');
  await page.goto(`/m-scatter?renderer=${renderer.toLowerCase()}&points=1000&webgpuData=http`);
  const chart = page.getByTestId('scatter-fast-chart-shell');
  await expect(chart).toBeVisible();
  const hitRegion = page.getByTestId('scatter-fast-hit-region').first();
  const box = await hitRegion.boundingBox();
  if (box === null) throw new Error('Scatter hit region is unavailable.');

  await page.keyboard.down('Alt');
  await page.mouse.dblclick(box.x + box.width * 0.4, box.y + box.height * 0.5);
  await page.keyboard.up('Alt');
  await expect(page.getByTestId('scatter-reference-line-dialog')).toBeVisible();
  await page.getByTestId('scatter-reference-line-name-input').fill('Video cue');
  await page.getByTestId('scatter-reference-line-dialog').getByRole('button', {
    name: 'Save',
  }).click();
  const controls = page.getByTestId('scatter-reference-line-controls');
  await expect(controls).toHaveAttribute('data-reference-line-count', '1');
  await expect(controls).toContainText('Video cue');
  await expect(page.getByTestId('scatter-reference-line')).toHaveCount(3);

  const firstLine = page.getByTestId('scatter-reference-line').first();
  const originalX = Number(await firstLine.getAttribute('x1'));
  const overlayBox = await page.getByTestId('scatter-reference-line-layer').boundingBox();
  if (overlayBox === null) throw new Error('Reference-line overlay is unavailable.');
  await page.keyboard.down('Shift');
  await page.mouse.move(overlayBox.x + originalX, box.y + box.height * 0.55);
  const tooltip = page.getByTestId('scatter-reference-line-tooltip');
  await expect(tooltip).toContainText('Video cue');
  const label = await controls.locator('.scatter-reference-line-list li span').first().innerText();
  await expect(tooltip.locator('dd')).toHaveText(label);
  expect(label).not.toMatch(/^\d{4}-\d{2}-\d{2}T/u);
  await page.keyboard.up('Shift');
  await expect(page.getByTestId('scatter-reference-line-tooltip')).toHaveCount(0);

  await page.mouse.move(overlayBox.x + originalX, box.y + box.height * 0.55);
  await expect(chart).toHaveCSS('cursor', 'col-resize');
  await page.mouse.down();
  await page.mouse.move(overlayBox.x + originalX + 70, box.y + box.height * 0.55, {
    steps: 5,
  });
  await page.mouse.up();
  await expect.poll(async () => Number(await firstLine.getAttribute('x1'))).toBeGreaterThan(
    originalX + 50,
  );

  await page.getByTestId('scatter-fast-x-axis').selectOption('signalValue');
  await expect(controls).toHaveAttribute('data-reference-line-count', '1');
  await expect(controls).toHaveAttribute('data-visible-reference-line-count', '0');
  await expect(controls).toContainText('Hidden on current X axis');
  await expect(page.getByTestId('scatter-reference-line-layer')).toHaveCount(0);
  await page.getByTestId('scatter-fast-x-axis').selectOption('timestampNs');
  await expect(controls).toHaveAttribute('data-visible-reference-line-count', '1');
  await expect(page.getByTestId('scatter-reference-line')).toHaveCount(3);

  const renameVideoCue = controls.getByRole('button', { name: 'Rename Video cue' });
  await renameVideoCue.click();
  await page.getByTestId('scatter-reference-line-name-input').fill('Discarded rename');
  await page.getByTestId('scatter-reference-line-name-input').press('Escape');
  await expect(page.getByTestId('scatter-reference-line-dialog')).toHaveCount(0);
  await expect(controls).toContainText('Video cue');
  await expect(controls).not.toContainText('Discarded rename');
  await expect(renameVideoCue).toBeFocused();

  await page.keyboard.down('Alt');
  await page.mouse.dblclick(box.x + box.width * 0.65, box.y + box.height * 0.5);
  await page.keyboard.up('Alt');
  await page.getByTestId('scatter-reference-line-name-input').press('Escape');
  await expect(controls).toHaveAttribute('data-reference-line-count', '1');
  await expect(page.getByTestId('scatter-fast-interaction-surface')).toBeFocused();

  await page.keyboard.down('Alt');
  await page.mouse.dblclick(box.x + box.width * 0.7, box.y + box.height * 0.5);
  await page.keyboard.up('Alt');
  await page.getByTestId('scatter-reference-line-dialog').getByRole('button', {
    name: 'Save',
  }).click();
  await expect(controls).toHaveAttribute('data-reference-line-count', '2');
  await controls.getByRole('button', { name: 'Delete Video cue' }).click();
  await expect(controls).toHaveAttribute('data-reference-line-count', '1');
  await page.getByTestId('scatter-reference-line-clear-all').click();
  await expect(controls).toHaveAttribute('data-reference-line-count', '0');
  await expect(page.getByTestId('scatter-reference-line-layer')).toHaveCount(0);
});

test.describe('mobile scatter reference lines', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test('rename stays above the keyboard and Escape preserves the name', async ({ page }) => {
    await page.addInitScript(() => {
      sessionStorage.setItem('m-charts:scatter-webgpu:reference-lines', JSON.stringify([{
        id: 'demo-reference-1', label: 'Threshold', axis: 'x',
        coordinate: { kind: 'datetime-ns', epochNs: '1700000000000000000', referenceSpaceId: 'demo-time' },
      }]));
    });
    await page.goto('/m-scatter?renderer=webgl2&points=1000&webgpuData=http&theme=dark');
    await expect(page.locator('.scatter-reference-line-list li')).toHaveCSS('border-left-color', 'rgb(217, 72, 95)');
    const rename = page.getByRole('button', { name: 'Rename Threshold' });
    await rename.tap();
    const dialog = page.getByTestId('scatter-reference-line-dialog');
    const input = dialog.getByRole('textbox');
    await expect(input).toBeFocused();
    // Smaller input text triggers Safari's page zoom. Reserve the lower half
    // of the visual viewport for the keyboard and its suggestion bar.
    expect(await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
    expect(await dialog.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThan(844 / 2);
    await input.fill('New name');
    await input.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(rename).toBeFocused();
  });
});

test('m-scatter WebGL2 streams a large dataset and preserves interactive zoom', async ({ page }) => {
  const count = Number(process.env.M_CHARTS_STREAM_E2E_POINTS ?? 0);
  test.skip(count < 10_000_000 || process.env.M_CHARTS_STREAM_E2E_FULL !== '1',
    'Set M_CHARTS_STREAM_E2E_POINTS and M_CHARTS_STREAM_E2E_FULL=1 for the large stream.');
  test.setTimeout(180_000);
  await page.goto(`/m-scatter?renderer=webgl2&webgpuData=stream-local&points=${count}&__e2eScatterFastRouteStateHook=1`);
  const shell = page.getByTestId('scatter-fast-chart-shell');
  const progress = page.getByTestId('scatter-webgpu-stream-progress');
  await expect(shell).toHaveAttribute('data-render-state', 'ready', { timeout: 30_000 });
  await expect.poll(async () => Number(await progress.getAttribute('data-loaded-count')),
    { timeout: 30_000 }).toBeGreaterThanOrEqual(1_000_000);
  const initialSpan = await getScatterFastViewportXSpan(page);
  await page.getByTestId('scatter-fast-hit-region').last().hover();
  await page.keyboard.down('Alt');
  await page.mouse.wheel(0, -400);
  await page.keyboard.up('Alt');
  await expect.poll(() => getScatterFastViewportXSpan(page)).toBeLessThan(initialSpan);
  await expect(page.getByTestId('scatter-fast-route-diagnostics'))
    .toHaveAttribute('data-webgpu-stream-status', 'complete', { timeout: 120_000 });
  await expect(shell).toHaveAttribute('data-record-count', String(count));
  expect(await getScatterFastViewportXSpan(page)).toBeLessThan(initialSpan);
  await expect(page.getByTestId('streaming-viewport-controls')).toHaveAttribute('data-following', 'false');
  const error = await shell.locator('canvas').first().evaluate((canvas: HTMLCanvasElement) =>
    canvas.getContext('webgl2')?.getError());
  expect(error).toBe(0);
});

test('m-scatter WebGPU streaming is integrated and preserves its viewport', async ({
  page,
}) => {
  const localPointCount = Number(process.env.M_CHARTS_STREAM_E2E_POINTS ?? 1_000_000);
  const validatePartialLargeStream = localPointCount >= 10_000_000 &&
    process.env.M_CHARTS_STREAM_E2E_FULL !== '1';
  test.setTimeout(localPointCount > 1_000_000 ? 600_000 : 120_000);
  await page.goto('/m-scatter-webgpu-streaming?points=1000');
  await expect(page).toHaveURL(/\/m-scatter\?(?=.*renderer=webgpu)(?=.*webgpuData=stream-local)/u);

  await page.goto(
    '/m-scatter-webgpu-streaming?webgpuData=stream-http&xMin=100&xMax=500',
  );
  await expect(page).toHaveURL(/\/m-scatter\?.*renderer=webgpu/u);
  const chart = page.getByTestId('scatter-fast-chart-shell');
  const diagnostics = page.getByTestId('scatter-fast-route-diagnostics');
  await expect(chart).toBeVisible();
  await expect(diagnostics).toHaveAttribute('data-webgpu-dataset-mode', 'stream');
  await expect(diagnostics).toHaveAttribute('data-webgpu-stream-kind', 'http');
  await expect(page.getByTestId('scatter-webgpu-table-mode')).toContainText('Streaming');
  await expect(page.getByTestId('scatter-webgpu-stream-source')).toContainText('HTTP pages');
  const httpStreamCount = await page.evaluate(async () => {
    const response = await fetch('/data/scatter-webgpu-stream.json');
    return ((await response.json()) as { count: number }).count;
  });
  await expect
    .poll(async () => chart.getAttribute('data-render-state'), { timeout: 30_000 })
    .toMatch(/^(ready|error)$/u);

  const status = await chart.getAttribute('data-render-state');
  if (process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1') {
    expect(status).toBe('ready');
  }
  if (status === 'ready') {
    await expect(page.getByTestId('scatter-fast-hit-region')).toHaveCount(3);
    await expect(diagnostics).toHaveAttribute('data-webgpu-stream-status', 'complete', {
      timeout: 30_000,
    });
    await expect(chart).toHaveAttribute('data-record-count', String(httpStreamCount));
    expect(new URL(page.url()).searchParams.get('xMin')).toBe('100');
    expect(new URL(page.url()).searchParams.get('xMax')).toBe('500');

    await page.addInitScript(() => {
      const state = {
        lastFrameAt: 0,
        maxFrameGapMs: 0,
        maxLongTaskMs: 0,
      };
      (globalThis as typeof globalThis & {
        __scatterStreamResponsiveness?: typeof state;
      }).__scatterStreamResponsiveness = state;
      const measureFrame = (at: number) => {
        if (state.lastFrameAt > 0) {
          state.maxFrameGapMs = Math.max(state.maxFrameGapMs, at - state.lastFrameAt);
        }
        state.lastFrameAt = at;
        requestAnimationFrame(measureFrame);
      };
      requestAnimationFrame(measureFrame);
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          state.maxLongTaskMs = Math.max(state.maxLongTaskMs, entry.duration);
        }
      }).observe({ entryTypes: ['longtask'] });
    });
    await page.goto(
      `/m-scatter?renderer=webgpu&webgpuData=stream-local&points=${localPointCount}&__e2eScatterFastRouteStateHook=1`,
    );
    const localChart = page.getByTestId('scatter-fast-chart-shell');
    const localDiagnostics = page.getByTestId('scatter-fast-route-diagnostics');
    await expect(localDiagnostics).toHaveAttribute('data-webgpu-stream-kind', 'local');
    await expect(localChart).toHaveAttribute('data-render-state', 'ready', { timeout: 120_000 });
    await page.evaluate(() => {
      const state = (globalThis as typeof globalThis & {
        __scatterStreamResponsiveness?: {
          lastFrameAt: number;
          maxFrameGapMs: number;
          maxLongTaskMs: number;
        };
      }).__scatterStreamResponsiveness;
      if (state !== undefined) {
        state.lastFrameAt = performance.now();
        state.maxFrameGapMs = 0;
        state.maxLongTaskMs = 0;
      }
    });
    if (localPointCount >= 10_000_000) {
      await expect.poll(async () => Number(
        await page.getByTestId('scatter-webgpu-stream-progress').getAttribute('data-loaded-count'),
      ), { timeout: 120_000 }).toBeGreaterThanOrEqual(1_000_000);
      const streamingXSpan = await getScatterFastViewportXSpan(page);
      const streamingHitRegion = page.getByTestId('scatter-fast-hit-region').last();
      const streamingHitBox = await streamingHitRegion.boundingBox();
      if (streamingHitBox === null) {
        throw new Error('Streaming WebGPU hit region is unavailable during ingestion.');
      }
      await page.mouse.move(
        streamingHitBox.x + streamingHitBox.width / 2,
        streamingHitBox.y + streamingHitBox.height / 2,
      );
      await page.keyboard.down('Alt');
      await page.mouse.wheel(0, -400);
      await page.keyboard.up('Alt');
      await expect.poll(() => getScatterFastViewportXSpan(page), { timeout: 2_000 })
        .toBeLessThan(streamingXSpan);
      await page.getByTestId('scatter-fast-reset-viewport').click();
      await expect(page.getByTestId('streaming-viewport-controls')).toHaveAttribute('data-following', 'true');
      await expect.poll(async () => Number(
        await page.getByTestId('scatter-webgpu-stream-progress').getAttribute('data-loaded-count'),
      ), { timeout: 120_000 }).toBeGreaterThanOrEqual(2_000_000);
      const responsiveness = await getScatterStreamResponsiveness(page);
      expect(responsiveness.maxLongTaskMs).toBeLessThan(250);
      expect(responsiveness.maxFrameGapMs).toBeLessThan(500);
      if (validatePartialLargeStream) {
        await page.goto('/');
        return;
      }
    }
    await expect(localDiagnostics).toHaveAttribute('data-webgpu-stream-status', 'complete', {
      timeout: localPointCount > 1_000_000 ? 480_000 : 120_000,
    });
    await expect(localChart).toHaveAttribute('data-record-count', String(localPointCount));
    await expect.poll(() => page.evaluate(() => {
      const hook = (globalThis as typeof globalThis & {
        __scatterFastRouteStateTestHook?: {
          getWebgpuDiagnostics(): { cacheReady: boolean } | null;
        };
      }).__scatterFastRouteStateTestHook;
      return hook?.getWebgpuDiagnostics()?.cacheReady ?? false;
    })).toBe(true);

    const initialXSpan = await getScatterFastViewportXSpan(page);
    const hitRegion = page.getByTestId('scatter-fast-hit-region').last();
    const hitBox = await hitRegion.boundingBox();
    if (hitBox === null) throw new Error('Streaming WebGPU hit region is unavailable.');
    await page.mouse.move(hitBox.x + hitBox.width / 2, hitBox.y + hitBox.height / 2);
    await page.keyboard.down('Alt');
    await page.mouse.wheel(0, -400);
    await page.keyboard.up('Alt');
    await expect.poll(() => getScatterFastViewportXSpan(page), { timeout: 2_000 })
      .toBeLessThan(initialXSpan);
  } else {
    await expect(page.getByTestId('scatter-fast-render-error')).toContainText(/WebGPU|GPU adapter/u);
  }
});

test('the server-function sample is a capped chunked response used by all WebGPU routes', async ({
  page,
}) => {
  await page.goto('/');
  const stream = await page.evaluate(async () => {
    const response = await fetch('/api/webgpu-stream?count=1000000000');
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error('Missing response body.');
    const decoder = new TextDecoder();
    let chunkCount = 0;
    let json = '';
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      chunkCount += 1;
      json += decoder.decode(result.value, { stream: true });
    }
    json += decoder.decode();
    const payload = JSON.parse(json) as { records: unknown[] };
    return {
      cacheControl: response.headers.get('cache-control'),
      chunkCount,
      count: payload.records.length,
      countHeader: response.headers.get('x-m-charts-record-count'),
      protocol: response.headers.get('x-m-charts-stream-protocol'),
      status: response.status,
    };
  });
  expect(stream.status).toBe(200);
  expect(stream.cacheControl).toContain('no-store');
  expect(stream.protocol).toBe('m-charts-webgpu-record-stream-v1');
  expect(stream.countHeader).toBe('5000');
  expect(stream.count).toBe(5_000);
  expect(stream.chunkCount).toBeGreaterThan(3);

  for (const route of ['/m-scatter', '/m-histogram', '/m-parallel']) {
    await page.goto(`${route}?renderer=webgpu&webgpuData=stream-function`);
    await expect(page.getByText(/hard-capped at 5,000|capped live response/u)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Server function' })).toHaveClass(
      /is-active/u,
    );
  }
});

async function getScatterStreamResponsiveness(page: Page): Promise<{
  maxFrameGapMs: number;
  maxLongTaskMs: number;
}> {
  const responsiveness = await page.evaluate(() =>
    (globalThis as typeof globalThis & {
      __scatterStreamResponsiveness?: {
        maxFrameGapMs: number;
        maxLongTaskMs: number;
      };
    }).__scatterStreamResponsiveness ?? null,
  );
  if (responsiveness === null) {
    throw new Error('Streaming responsiveness instrumentation is unavailable.');
  }
  return responsiveness;
}

async function getScatterFastViewportXSpan(page: Page): Promise<number> {
  const span = await page.evaluate(() => {
    const hook = (globalThis as typeof globalThis & {
      __scatterFastRouteStateTestHook?: {
        getFastViewport(): { x: { max: number; min: number } } | null;
      };
    }).__scatterFastRouteStateTestHook;
    const x = hook?.getFastViewport()?.x;
    return x === undefined ? null : x.max - x.min;
  });
  if (span === null) throw new Error('Fast scatter viewport is unavailable.');
  return span;
}

test('m-scatter WebGPU combines its selected primary size with the fixed secondary table', async ({
  page,
}) => {
  test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires a WebGPU adapter.');
  await page.goto(
    '/m-scatter?renderer=webgpu&points=1000&tables=multi&webgpuData=http&__e2eFastTableFixture=/data/mixed-table-e2e.json',
  );
  const chart = page.getByTestId('scatter-fast-chart-shell');
  const diagnostics = page.getByTestId('scatter-fast-route-diagnostics');
  await expect(chart).toHaveAttribute('data-record-count', '1100', { timeout: 30_000 });
  await expect(diagnostics).toHaveAttribute('data-table-mode', 'multi');
  await expect(diagnostics).toHaveAttribute('data-table-count', '2');
  await expect(diagnostics).toHaveAttribute(
    'data-table-record-counts',
    'benchmark-primary:1000,benchmark-secondary:100',
  );
  await expect(page.getByTestId('scatter-fast-hit-region')).toHaveCount(5);
  await expect(page.getByTestId('scatter-fast-x-axis')).toContainText(
    'Secondary signal',
  );

  const datasetDetails = page.getByTestId('scatter-webgpu-dataset-details');
  await expect(datasetDetails).not.toHaveAttribute('open', '');
  await datasetDetails.getByText('Dataset details', { exact: true }).click();
  await expect(datasetDetails).toHaveAttribute('open', '');
  await expect(datasetDetails).toContainText(
    'Denser views use a deterministic representative sample',
  );

  const tableModeControl = page.getByTestId('scatter-webgpu-table-mode');
  await expect(tableModeControl.getByRole('button', { name: 'Multiple tables' }))
    .toHaveClass(/is-active/u);
  await page.evaluate(() => {
    (globalThis as typeof globalThis & { __webgpuDocumentMarker?: string })
      .__webgpuDocumentMarker = 'old-document';
  });
  await tableModeControl.getByRole('button', { name: 'Single table' }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('tables')).toBeNull();
  await expect.poll(() => page.evaluate(() =>
    (globalThis as typeof globalThis & { __webgpuDocumentMarker?: string })
      .__webgpuDocumentMarker ?? null,
  )).toBeNull();
  await expect(chart).toHaveAttribute('data-record-count', '1000', { timeout: 30_000 });
  await expect(diagnostics).toHaveAttribute('data-table-mode', 'single');

  await tableModeControl.getByRole('button', { name: 'Multiple tables' }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('tables')).toBe('multi');
  await expect(chart).toHaveAttribute('data-record-count', '1100', { timeout: 30_000 });
  await expect(diagnostics).toHaveAttribute('data-table-mode', 'multi');

  await page.evaluate(() => {
    (globalThis as typeof globalThis & { __webgpuDocumentMarker?: string })
      .__webgpuDocumentMarker = 'old-document';
  });
  // X mode and X axis switches update the plot in place on both renderers.
  const marker = () => page.evaluate(() =>
    (globalThis as typeof globalThis & { __webgpuDocumentMarker?: string })
      .__webgpuDocumentMarker ?? null);
  const surface = page.getByTestId('scatter-fast-interaction-surface');
  const xTitle = page.getByTestId('scatter-fast-overlay-x-title');
  const valueTitle = await xTitle.textContent();
  await page.getByRole('button', { name: 'X index' }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('xMode')).toBe('index');
  await expect(surface).toHaveAttribute('data-plot-ready', 'true', { timeout: 30_000 });
  await expect(xTitle).not.toHaveText(valueTitle!);
  expect(await marker()).toBe('old-document');
  await expect(chart).toHaveAttribute('data-record-count', '1100');
  await expect(chart).toHaveAttribute('data-renderer', 'webgpu-points');

  await page.getByTestId('scatter-fast-x-axis').selectOption('secondarySignal');
  await expect.poll(() => new URL(page.url()).searchParams.get('xAxis'))
    .toBe('secondarySignal');
  expect(new URL(page.url()).searchParams.get('xMode')).toBe('value');
  await expect(surface).toHaveAttribute('data-plot-ready', 'true', { timeout: 30_000 });
  await expect(xTitle).toContainText('Secondary signal');
  expect(await marker()).toBe('old-document');
  await expect(chart).toHaveAttribute('data-record-count', '1100');
});

test('m-scatter WebGPU generates, reuses, switches, and deletes its browser-local dataset', async ({
  page,
}) => {
  await page.goto('/m-scatter?renderer=webgpu&points=1000&theme=dark');
  await expect(page.getByTestId('scatter-webgpu-dataset-setup')).toBeVisible();
  await page.getByTestId('scatter-webgpu-generate-dataset').click();
  await expect(page.getByTestId('scatter-fast-chart-shell')).toHaveAttribute(
    'data-record-count',
    '1000',
    { timeout: 30_000 },
  );
  await expect(page.getByTestId('scatter-fast-dataset-source-format')).toHaveText(
    'indexeddb-webgpu-binary',
  );

  await page.reload();
  await expect(page.getByTestId('scatter-fast-chart-shell')).toHaveAttribute(
    'data-record-count',
    '1000',
    { timeout: 30_000 },
  );
  await expect(page.getByTestId('scatter-webgpu-dataset-setup')).toHaveCount(0);

  await page.getByTestId('scatter-webgpu-table-mode').getByRole('button', {
    name: 'Streaming',
  }).click();
  await expect(page).toHaveURL(/webgpuData=stream-local/u);
  await expect(page.getByTestId('scatter-fast-chart-shell')).toHaveAttribute(
    'data-record-count',
    '1000',
    { timeout: 30_000 },
  );
  const advancedDiagnostics = page.locator('details.route-advanced-diagnostics');
  if (!(await advancedDiagnostics.evaluate(
    (element) => (element as HTMLDetailsElement).open,
  ))) {
    await advancedDiagnostics.locator(':scope > summary').click();
  }
  const diagnostics = page.getByTestId('scatter-fast-dataset-diagnostics');
  await diagnostics.getByText('Dataset diagnostics', { exact: true }).click();
  await expect(diagnostics).toContainText('indexeddb://');
  await page.getByTestId('scatter-webgpu-table-mode').getByRole('button', {
    name: 'Single table',
  }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('webgpuData')).toBeNull();

  await page.evaluate(() => {
    (globalThis as typeof globalThis & { __webgpuDocumentMarker?: string })
      .__webgpuDocumentMarker = 'old-document';
  });
  await page.getByTestId('scatter-webgpu-dataset-size').getByRole('button', {
    name: '1M',
  }).click();
  await expect(page).toHaveURL(/points=1000000/u);
  expect(new URL(page.url()).searchParams.get('theme')).toBe('dark');
  await expect(page.getByTestId('scatter-webgpu-dataset-setup')).toBeVisible();
  await expect.poll(() => page.evaluate(() =>
    (globalThis as typeof globalThis & { __webgpuDocumentMarker?: string })
      .__webgpuDocumentMarker ?? null,
  )).toBeNull();

  await page.goto('/m-scatter?renderer=webgpu&points=1000&theme=dark');
  await expect(page.getByTestId('scatter-fast-chart-shell')).toHaveAttribute(
    'data-record-count',
    '1000',
    { timeout: 30_000 },
  );
  await page.getByText('Dataset details').click();
  await page.getByTestId('scatter-webgpu-delete-dataset').click();
  await expect(page.getByTestId('scatter-webgpu-dataset-setup')).toBeVisible();
});

test('m-scatter WebGPU opt-in renders and preserves pan and selection interactions', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const gpuErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && /WebGPU|GPUValidation|WGSL/u.test(message.text())) {
      gpuErrors.push(message.text());
    }
  });
  page.on('pageerror', (error) => gpuErrors.push(error.message));
  test.skip(
    process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1',
    'Set M_CHARTS_ENABLE_WEBGPU_E2E=1 on a WebGPU-capable machine.',
  );
  await page.goto(
    '/m-scatter?renderer=webgpu&points=10000&mode=pan&axis=xy&__e2eScatterFastSelectionHook=1&__e2eScatterFastRouteStateHook=1',
  );
  await page.getByTestId('scatter-webgpu-generate-dataset').click();
  const chart = page.getByTestId('scatter-fast-chart-shell');
  await expect(chart).toHaveAttribute('data-render-state', 'ready', { timeout: 60_000 });
  await page.evaluate(() => {
    const hook = (globalThis as typeof globalThis & {
      __scatterFastRouteStateTestHook?: {
        setSelectedSourceIndices(sourceIndices: Uint32Array): void;
      };
    }).__scatterFastRouteStateTestHook;
    hook?.setSelectedSourceIndices(Uint32Array.from({ length: 1000 }, (_, index) => index));
  });
  await expect.poll(() => page.evaluate(() => {
    const hook = (globalThis as typeof globalThis & {
      __scatterFastRouteStateTestHook?: {
        getWebgpuDiagnostics(): { selectedStorageMode: string } | null;
      };
    }).__scatterFastRouteStateTestHook;
    return hook?.getWebgpuDiagnostics()?.selectedStorageMode ?? null;
  })).toBe('bitset');
  const hitRegion = page.getByTestId('scatter-fast-hit-region').first();
  const box = await hitRegion.boundingBox();
  if (box === null) throw new Error('Scatter hit region is unavailable.');
  await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.5);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.55, { steps: 5 });
  await page.mouse.up({ button: 'middle' });
  await expect
    .poll(() =>
      page.getByTestId('scatter-fast-route-diagnostics').getAttribute('data-drag-pan-ms'),
    )
    .not.toBe('pending');

  await page.goto(
    '/m-scatter?renderer=webgpu&points=10000&mode=select&axis=xy&__e2eScatterFastSelectionHook=1',
  );
  await expect(chart).toHaveAttribute('data-render-state', 'ready', { timeout: 60_000 });
  await expect(chart).toHaveAttribute('data-mode', 'select');
  const selectionBox = await page.getByTestId('scatter-fast-hit-region').first().boundingBox();
  if (selectionBox === null) throw new Error('WebGPU selection hit region is unavailable.');
  // The center of this size-relative fixture is in the steady phase, so keep
  // both the X range and categorical Y band inside that populated region.
  await page.mouse.move(selectionBox.x + selectionBox.width * 0.45, selectionBox.y + selectionBox.height * 0.3);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(selectionBox.x + selectionBox.width * 0.75, selectionBox.y + selectionBox.height * 0.45, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  await expect
    .poll(() => page.evaluate(() =>
      (globalThis as typeof globalThis & {
        __scatterFastSelectionTestHook?: { getSelectedCount(): number };
      }).__scatterFastSelectionTestHook?.getSelectedCount() ?? 0,
    ))
    .toBeGreaterThan(0);

  for (const visualizationMode of ['bubble', 'heatmap'] as const) {
    await page.goto(
      `/m-scatter?renderer=webgpu&points=10000&mode=${visualizationMode === 'heatmap' ? 'select' : 'pan'}&axis=xy&viz=${visualizationMode}&__e2eScatterFastSelectionHook=1&__e2eScatterFastRouteStateHook=1`,
    );
    await expect(chart).toHaveAttribute('data-render-state', 'ready', { timeout: 60_000 });
    await expect(page.getByTestId('scatter-fast-route-diagnostics')).toHaveAttribute(
      'data-visualization-mode',
      visualizationMode,
    );
    await expect(page.getByTestId('scatter-fast-webgpu-canvas')).toHaveAttribute(
      'data-renderer',
      `webgpu-${visualizationMode}`,
    );
    await expect.poll(() => page.evaluate(() => {
      const hook = (globalThis as typeof globalThis & {
        __scatterFastRouteStateTestHook?: {
          getWebgpuDiagnostics(): { aggregationBackend: string } | null;
        };
      }).__scatterFastRouteStateTestHook;
      return hook?.getWebgpuDiagnostics()?.aggregationBackend ?? null;
    })).toBe('rust-wasm');
    await expect(page.getByTestId('scatter-fast-route-diagnostics')).toHaveAttribute(
      'data-aggregate-backend-preference',
      'auto',
    );
    const activeBackendIndicator = page.getByTestId(
      'scatter-fast-aggregation-backend-active-indicator',
    );
    await expect(activeBackendIndicator).toHaveAttribute('data-backend', 'rust-wasm');
    await expect(activeBackendIndicator).toHaveText('Running now: Rust/WASM');
    const backendSelector = page.getByTestId('scatter-fast-aggregation-backend-select');
    await backendSelector.getByRole('radio', { name: 'TypeScript' }).click();
    await expect(
      backendSelector.getByRole('radio', { name: 'TypeScript' }),
    ).toBeChecked();
    await expect(chart).toHaveAttribute('data-render-state', 'ready', { timeout: 60_000 });
    await expect(page).toHaveURL(/aggregationBackend=typescript/u);
    await expect(page.getByTestId('scatter-fast-route-diagnostics')).toHaveAttribute(
      'data-aggregate-backend-preference',
      'typescript',
    );
    await expect.poll(() => page.evaluate(() => {
      const hook = (globalThis as typeof globalThis & {
        __scatterFastRouteStateTestHook?: {
          getWebgpuDiagnostics(): {
            aggregationBackend: string;
            aggregationBackendPreference: string;
          } | null;
        };
      }).__scatterFastRouteStateTestHook;
      const diagnostics = hook?.getWebgpuDiagnostics();
      return diagnostics === null || diagnostics === undefined
        ? null
        : `${diagnostics.aggregationBackendPreference}/${diagnostics.aggregationBackend}`;
    })).toBe('typescript/typescript');
    await expect(activeBackendIndicator).toHaveAttribute('data-backend', 'typescript');
    await expect(activeBackendIndicator).toHaveText('Running now: TypeScript');
    await backendSelector.getByRole('radio', { name: 'Rust/WASM' }).click();
    await expect(
      backendSelector.getByRole('radio', { name: 'Rust/WASM' }),
    ).toBeChecked();
    await expect(chart).toHaveAttribute('data-render-state', 'ready', { timeout: 60_000 });
    await expect(page).toHaveURL(/aggregationBackend=rust-wasm/u);
    await expect.poll(() => page.evaluate(() => {
      const hook = (globalThis as typeof globalThis & {
        __scatterFastRouteStateTestHook?: {
          getWebgpuDiagnostics(): {
            aggregationBackend: string;
            aggregationBackendPreference: string;
          } | null;
        };
      }).__scatterFastRouteStateTestHook;
      const diagnostics = hook?.getWebgpuDiagnostics();
      return diagnostics === null || diagnostics === undefined
        ? null
        : `${diagnostics.aggregationBackendPreference}/${diagnostics.aggregationBackend}`;
    })).toBe('rust-wasm/rust-wasm');
    await expect(activeBackendIndicator).toHaveAttribute('data-backend', 'rust-wasm');
    await expect(activeBackendIndicator).toHaveText('Running now: Rust/WASM');
    const aggregateAttribute = visualizationMode === 'bubble'
      ? 'data-aggregate-count'
      : 'data-aggregate-populated-cell-count';
    await expect.poll(async () => Number(
      await page.getByTestId('scatter-fast-route-diagnostics').getAttribute(aggregateAttribute),
    )).toBeGreaterThan(0);
    if (visualizationMode === 'heatmap') {
      const heatmapRegion = await page.getByTestId('scatter-fast-hit-region').first().boundingBox();
      if (heatmapRegion === null) throw new Error('WebGPU heatmap hit region is unavailable.');
      await page.mouse.move(
        heatmapRegion.x + heatmapRegion.width * 0.45,
        heatmapRegion.y + heatmapRegion.height * 0.3,
      );
      await page.mouse.down({ button: 'right' });
      await page.mouse.move(
        heatmapRegion.x + heatmapRegion.width * 0.75,
        heatmapRegion.y + heatmapRegion.height * 0.45,
        { steps: 5 },
      );
      await page.mouse.up({ button: 'right' });
      await expect.poll(() => page.evaluate(() =>
        (globalThis as typeof globalThis & {
          __scatterFastSelectionTestHook?: { getSelectedCount(): number };
        }).__scatterFastSelectionTestHook?.getSelectedCount() ?? 0,
      )).toBeGreaterThan(0);
    }
  }

  await page.goto('/m-scatter-fixture?renderer=webgpu');
  const fixture = page.getByTestId('scatter-fast-chart-shell');
  await expect(fixture).toHaveAttribute('data-renderer', 'webgpu-points');
  await expect(fixture).toHaveAttribute('data-render-state', 'ready');
  await expect(fixture).toHaveAttribute('data-selected-count', '3');
  expect(gpuErrors, gpuErrors.join('\n')).toEqual([]);
});

test('m-scatter aggregate modes render sparse alternate x-axis values', async ({ page }) => {
  for (const mode of ['bubble', 'heatmap'] as const) {
    await page.goto(
      `/m-scatter?renderer=webgl2&tables=multi&xAxis=secondarySignal&xMode=value&mode=pan&axis=xy&viz=${mode}&__e2ePreserveDrawingBuffer=1&__e2eFastTableFixture=/data/mixed-table-e2e.json`,
    );
    await expect(page.getByTestId('scatter-fast-chart-shell')).toBeVisible();
    await expect(page.getByTestId('scatter-fast-route-diagnostics')).toHaveAttribute(
      'data-visualization-mode',
      mode,
    );
    await expect
      .poll(() =>
        page.getByTestId('scatter-fast-route-diagnostics').getAttribute('data-aggregate-status'),
      )
      .toBe('ready');
    await expect
      .poll(() =>
        page.getByTestId('scatter-fast-route-diagnostics').evaluate((element, mode) => {
          const attribute =
            mode === 'bubble'
              ? 'data-aggregate-count'
              : 'data-aggregate-populated-cell-count';
          return Number(element.getAttribute(attribute) ?? 0);
        }, mode),
      )
      .toBeGreaterThan(0);
    await assertCanvasHasNonBackgroundPixels(page, '.scatter-fast-webgl-canvas');
  }
});

test('WebGL2 rejects oversized point textures before preparing large datasets', async ({ page }) => {
  await page.addInitScript(() => {
    const original = WebGL2RenderingContext.prototype.getParameter;
    WebGL2RenderingContext.prototype.getParameter = function (key) {
      return key === this.MAX_TEXTURE_SIZE ? 4096 : original.call(this, key);
    };
  });
  for (const chart of ['scatter', 'parallel']) {
    await page.goto(`/m-${chart}?renderer=webgl2&points=25000000`);
    await expect(page.getByRole('alert')).toContainText('16,777,216 rows per WebGL2 texture');
    await expect(page.getByTestId(`${chart}-webgpu-generate-dataset`)).toHaveCount(0);
    const sizes = page.getByTestId(`${chart}-webgpu-${chart === 'scatter' ? 'dataset-size' : 'point-count'}`);
    await sizes.getByRole('button', { name: '10M' }).click();
    await expect(page.getByTestId(`${chart}-webgpu-generate-dataset`)).toBeVisible();
  }
});

for (const renderer of ['webgl2', 'webgpu'] as const) {
  test(`${renderer} keeps zoomed histogram counts distinct`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1');
    await page.setViewportSize({ width: 390, height: 844 });
    const search = new URLSearchParams({ renderer, points: '1000000' });
    const axes = { signalValue: 1_000, phase: 10_000, accepted: 110_000 };
    for (const [id, min] of Object.entries(axes)) {
      search.set(`histViewport.${id}.yMin`, String(min));
      search.set(`histViewport.${id}.yMax`, String(min + 100));
    }
    await page.goto(`/m-histogram?${search}`);
    for (const [id, min] of Object.entries(axes)) {
      const labels = page.locator(`[data-plot-id="${id}"].histogram-fast-overlay-plot-frame`)
        .locator('..').locator('.histogram-fast-overlay-y-label');
      await expect(labels).toHaveText([0, 25, 50, 75, 100].map((delta) => (min + delta).toLocaleString('en-US')));
    }
    search.set('histViewport.accepted.yMax', '110010');
    await page.goto(`/m-histogram?${search}`);
    const labels = page.locator('[data-plot-id="accepted"].histogram-fast-overlay-plot-frame')
      .locator('..').locator('.histogram-fast-overlay-y-label');
    await expect(labels).toHaveText(['110000', '110002.5', '110005', '110007.5', '110010']);
    const scales = await labels.evaluateAll((items) => items.map((item) => (item as SVGTextElement).getCTM()?.a));
    expect(new Set(scales).size).toBe(1);
  });
}

test('histogram axis labels fit the plotting area on narrow and wide screens', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto(createHistogramUrl({}));
  const chart = page.getByTestId('histogram-fast-route-host');
  await expect(chart).toHaveAttribute('data-render-state', 'ready');
  await page.evaluate(() => document.fonts.ready);
  // The demo CSS colours replace the axes' default alpha instead of multiplying with it.
  const strokes = await page.evaluate(() => ['grid-line', 'plot-frame'].map((part) => {
    const style = getComputedStyle(document.querySelector(`.histogram-fast-overlay-${part}`)!);
    return [style.stroke, style.strokeOpacity];
  }));
  expect(strokes[0]).toEqual(['rgba(113, 113, 122, 0.24)', '1']);
  expect(strokes[1]![1]).toBe('1');
  for (const width of [320, 390, 800, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => page.locator('.histogram-fast-overlay').evaluate((host) => {
      const area = host.getBoundingClientRect();
      if (!(host instanceof SVGSVGElement) || Math.abs(host.viewBox.baseVal.width - area.width) > 1) return false;
      const labels = Array.from(host.querySelectorAll('.histogram-fast-overlay-x-label'),
        (label) => label.getBoundingClientRect());
      return labels.length > 0 && labels.every((box, i) => {
        const previous = labels[i - 1];
        return box.left >= area.left && box.right <= area.right &&
          (!previous || previous.y !== box.y || box.left > previous.right);
      });
    }), `histogram at ${width}px`).toBe(true);
  }
});

test('m-histogram x axes never show the same label twice', async ({ page }) => {
  // The generated demo data spans about 2.5 days, where dates alone repeat.
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/m-histogram?renderer=webgl2');
    await expect(page.getByTestId('histogram-fast-route-host')).toHaveAttribute('data-render-state', 'ready', {
      timeout: 30_000,
    });
    const labelsBySubplot = await page.getByTestId('histogram-default-axes').evaluate((svg) =>
      Array.from(svg.querySelectorAll('.histogram-fast-overlay-plot-frame'), (frame) => ({
        id: frame.getAttribute('data-plot-id'),
        labels: Array.from(frame.parentElement!.querySelectorAll('.histogram-fast-overlay-x-label'),
          (label) => label.textContent?.trim() ?? ''),
      })));
    expect(labelsBySubplot.map(({ id }) => id)).toContain('timestampNs');
    // Distinct by precision, not by dropping ticks: the wide timestamp axis keeps all five.
    if (width === 1440) {
      expect(labelsBySubplot.find(({ id }) => id === 'timestampNs')!.labels).toHaveLength(5);
    }
    for (const { id, labels } of labelsBySubplot) {
      expect(labels.length, `${id} labels at ${width}px`).toBeGreaterThan(1);
      expect(new Set(labels).size, `${id} at ${width}px: ${labels.join(' | ')}`).toBe(labels.length);
    }
  }
});

test('mobile parallel axis labels and zoom controls fit the chart', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto('/m-parallel?points=10000&webgpuData=http&pf.signalValue.min=55&pf.signalValue.max=75');
  const chart = page.locator('.parallel-fast-chart-shell');
  await expect(chart.getByTestId('parallel-axis-restore-max')).toBeVisible();
  for (const kind of ['categorical', 'boolean']) {
    const axis = chart.locator(`.parallel-fast-axis-guide[data-axis-kind="${kind}"]`).first();
    await expect(axis.locator('.parallel-fast-axis-tick-label').first()).toBeVisible();
    await expect(axis.locator('.parallel-fast-axis-value')).toHaveCount(0);
  }
  await page.evaluate(() => document.fonts.ready);
  const bounds = await chart.evaluate((host) => {
    const right = host.getBoundingClientRect().right;
    const labels = Array.from(host.querySelectorAll('.parallel-fast-axis-label'), (el) => el.getBoundingClientRect());
    const resets = Array.from(host.querySelectorAll('.parallel-fast-axis-range-reset'), (el) => el.getBoundingClientRect());
    return {
      inset: Math.min(...resets.map((box) => right - box.right)),
      gap: Math.min(...labels.slice(1).map((box, i) => box.left - labels[i]!.right)),
    };
  });
  expect(bounds.inset).toBeGreaterThan(0);
  expect(bounds.gap).toBeGreaterThan(0);

  await page.goto('/m-parallel?points=10000&webgpuData=http&pf.signalValue.min=67.5&pf.signalValue.max=67.5001');
  const signal = chart.locator('.parallel-fast-axis-guide[data-axis="signalValue"]');
  await expect(signal.getByTestId('parallel-fast-axis-value-max')).toHaveText('67.5001 a.u.');
  await page.evaluate(() => document.fonts.ready);
  const ticks = signal.locator('.parallel-fast-axis-tick-label');
  await expect(ticks).toHaveText(['67.50002', '67.50004', '67.50006', '67.50008'], { useInnerText: true });
  expect(await ticks.evaluateAll((items) => items.every((el) => el.scrollWidth <= el.clientWidth))).toBe(true);
});

test('m-parallel routes render one table multi table and package fixture', async ({ page }) => {
  await page.goto(
    '/m-parallel?renderer=webgl2&__e2ePreserveDrawingBuffer=1&__e2eParallelFastDataset=/data/parallel-e2e.json',
  );
  await expect(page.getByTestId('parallel-fast-chart-layout')).toBeVisible();
  await expect(page.getByTestId('parallel-fast-route-diagnostics')).toContainText('WebGL2');
  await expect(page.getByTestId('parallel-viewport-status')).toHaveText(
    'All axes at full range',
  );
  await expect(page.getByTestId('parallel-reset-viewport')).toBeDisabled();
  await assertCanvasNonBlank(page, '.parallel-fast-webgl-canvas');

  await page.goto(
    '/m-parallel?renderer=webgl2&tables=multi&__e2ePreserveDrawingBuffer=1&__e2eFastTableFixture=/data/mixed-table-e2e.json',
  );
  await expect(page.getByTestId('parallel-fast-chart-layout')).toBeVisible();
  await expect(page.getByTestId('parallel-fast-route-diagnostics')).toHaveAttribute(
    'data-table-mode',
    'multi',
  );

  await page.goto('/m-parallel-fixture?theme=dark');
  await expect(page.getByTestId('parallel-fast-chart-layout')).toBeVisible();
  // The fixture uses the package default axes.
  await expect(page.getByTestId('parallel-fast-axis-overlay')).toBeVisible();
  await expect(page.locator('.parallel-fast-axis-guide')).toHaveCount(4);
});

test('m-parallel switches renderer in place and keeps the data', async ({ page }) => {
  test.skip(
    process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1',
    'Set M_CHARTS_ENABLE_WEBGPU_E2E=1 on a WebGPU-capable machine.',
  );
  await page.goto('/m-parallel?renderer=webgl2&__e2eParallelFastDataset=/data/parallel-e2e.json');
  const chart = page.getByTestId('parallel-fast-chart-layout');
  await expect(chart).toHaveAttribute('data-renderer', 'webgl2-segments');
  await expect(chart).toHaveAttribute('data-render-state', 'ready');
  await expect(page.locator('.parallel-fast-webgl-canvas-base')).toHaveCount(1);
  const records = await chart.getAttribute('data-record-count');
  const axes = await page.locator('.parallel-fast-axis-guide').evaluateAll((guides) =>
    guides.map((guide) => `${guide.getAttribute('data-axis')}:${guide.getAttribute('data-tick-labels')}`));
  expect(axes.length).toBeGreaterThan(1);
  await page.evaluate(() => {
    (globalThis as typeof globalThis & { __parallelSwitchMarker?: string }).__parallelSwitchMarker = 'kept';
  });

  const rendererSwitch = page.getByTestId('renderer-switch');
  await rendererSwitch.getByRole('radio', { name: 'WebGPU' }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('renderer')).toBe('webgpu');
  await expect(chart).toHaveAttribute('data-renderer', 'webgpu-parallel-density');
  await expect(chart).toHaveAttribute('data-render-state', 'ready', { timeout: 30_000 });
  await expect(rendererSwitch).toHaveAttribute('data-resolved-renderer', 'webgpu');
  await expect(page.locator('.parallel-fast-webgpu-canvas-base')).toHaveCount(1);
  await expect(page.locator('.parallel-fast-webgl-canvas-base')).toHaveCount(0);
  await expect(chart).toHaveAttribute('data-record-count', records!);
  // One set of package axes, rebuilt for the new plot from the same data.
  await expect(page.getByTestId('parallel-fast-axis-overlay')).toHaveCount(1);
  expect(await page.locator('.parallel-fast-axis-guide').evaluateAll((guides) =>
    guides.map((guide) => `${guide.getAttribute('data-axis')}:${guide.getAttribute('data-tick-labels')}`))).toEqual(axes);
  expect(await page.evaluate(() =>
    (globalThis as typeof globalThis & { __parallelSwitchMarker?: string }).__parallelSwitchMarker,
  )).toBe('kept');
  await expect(page.getByTestId('parallel-fast-route-diagnostics')).toContainText('WebGPU density');

  // Brushing works through the default axes on the new renderer.
  const guide = page.locator('.parallel-fast-axis-guide').first();
  const box = await guide.boundingBox();
  if (box === null) throw new Error('Parallel axis guide is unavailable.');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.3);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.6, { steps: 4 });
  await page.mouse.up({ button: 'right' });
  await expect(guide.getByTestId('parallel-fast-axis-brush')).toHaveCount(1);
});

test('m-parallel keeps brushes and axis zoom across a renderer switch', async ({ page }) => {
  const gpu = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';
  await page.goto(
    '/m-parallel?renderer=webgl2&__e2eParallelFastBrushHook=1&__e2eParallelFastDataset=/data/parallel-e2e.json',
  );
  const chart = page.getByTestId('parallel-fast-chart-layout');
  await expect(chart).toHaveAttribute('data-render-state', 'ready');
  const hooksReady = () => page.evaluate(() => typeof (window as typeof window & {
    __parallelFastPrototypeTestHooks?: { setAxisViewports?: unknown };
  }).__parallelFastPrototypeTestHooks?.setAxisViewports === 'function');
  await expect.poll(hooksReady).toBe(true);
  await page.evaluate(() => (window as typeof window & {
    __parallelFastPrototypeTestHooks?: {
      setAxisViewports(viewports: Record<string, { max: number; min: number }>): void;
    };
  }).__parallelFastPrototypeTestHooks?.setAxisViewports({ memoryUsage: { max: 70, min: 60 } }));
  await expect(page.getByTestId('parallel-viewport-status')).toHaveText('1 axis adjusted');

  const brushed = page.locator('.parallel-fast-axis-guide:not([data-axis="memoryUsage"])').first();
  const brushedAxis = await brushed.getAttribute('data-axis');
  const box = await brushed.boundingBox();
  if (box === null) throw new Error('Parallel axis guide is unavailable.');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.2);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.7, { steps: 4 });
  await page.mouse.up({ button: 'right' });
  const selection = page.getByLabel('Parallel fast selected records');
  await expect(selection).toHaveAttribute('data-active-brush-count', '1');
  const selected = await selection.getAttribute('data-selected-count');
  expect(Number(selected)).toBeGreaterThan(0);

  // A cancelled brush leaves the committed one, also in the panel.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.75);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.9, { steps: 4 });
  await expect(selection).toHaveAttribute('data-selection-freshness', 'stale');
  await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1 })));
  await expect(selection).toHaveAttribute('data-selection-freshness', 'exact');
  await expect(selection).toHaveAttribute('data-active-brush-count', '1');
  await expect(selection).toHaveAttribute('data-selected-count', selected!);
  await page.mouse.up({ button: 'right' });

  const zoomedTicks = await page.locator('.parallel-fast-axis-guide[data-axis="memoryUsage"]')
    .getAttribute('data-tick-labels');

  const target = gpu ? 'WebGPU' : 'Auto';
  await page.getByTestId('renderer-switch').locator(`[role="radio"][value="${target.toLowerCase()}"]`).click();
  // Auto is the default and drops the parameter.
  await expect.poll(() => new URL(page.url()).searchParams.get('renderer'))
    .toBe(gpu ? 'webgpu' : null);
  if (gpu) await expect(chart).toHaveAttribute('data-renderer', 'webgpu-parallel-density');
  await expect(chart).toHaveAttribute('data-render-state', 'ready', { timeout: 30_000 });
  await expect(selection).toHaveAttribute('data-active-brush-count', '1');
  await expect(selection).toHaveAttribute('data-selected-count', selected!);
  await expect(page.locator(`.parallel-fast-axis-guide[data-axis="${brushedAxis}"]`)
    .getByTestId('parallel-fast-axis-brush')).toHaveCount(1);
  await expect(page.getByTestId('parallel-viewport-status')).toHaveText('1 axis adjusted');
  await expect(page.locator('.parallel-fast-axis-guide[data-axis="memoryUsage"]'))
    .toHaveAttribute('data-tick-labels', zoomedTicks!);
  expect(new URL(page.url()).searchParams.get('pf.memoryUsage.min')).toBe('60');
});

test('m-parallel replays a local stream after each renderer switch', async ({ page }) => {
  test.setTimeout(240_000);
  const gpu = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';
  await page.goto(`/m-parallel?renderer=${gpu ? 'webgpu' : 'webgl2'}&points=1000000&webgpuData=stream-local`);
  const chart = page.getByTestId('parallel-fast-chart-layout');
  const progress = page.getByTestId('parallel-webgpu-stream-progress');
  const expectComplete = async (renderer: string) => {
    await expect(chart).toHaveAttribute('data-renderer', renderer, { timeout: 60_000 });
    await expect(progress).toHaveAttribute('data-loaded-count', '1000000', { timeout: 120_000 });
    await expect(chart).toHaveAttribute('data-record-count', '1000000', { timeout: 120_000 });
    await expect(chart).toHaveAttribute('data-render-state', 'ready', { timeout: 120_000 });
  };
  const steps: [string, string][] = gpu
    ? [['Auto', 'webgpu-parallel-density'], ['WebGPU', 'webgpu-parallel-density'], ['WebGL2', 'webgl2-segments']]
    : [['Auto', 'webgl2-segments']];
  await expectComplete(gpu ? 'webgpu-parallel-density' : 'webgl2-segments');
  // A switch must not briefly start the new plot from the aborted stream.
  await page.evaluate(() => {
    const errors: string[] = [];
    (window as unknown as { __streamSwitchErrors: string[] }).__streamSwitchErrors = errors;
    const record = () => {
      const state = document.querySelector('[data-testid="parallel-fast-chart-layout"]')?.getAttribute('data-render-state');
      const alert = document.querySelector('[role="alert"]')?.textContent;
      if (state === 'error') errors.push(`render-state: ${alert ?? ''}`);
      else if (alert) errors.push(`alert: ${alert}`);
    };
    new MutationObserver(record).observe(document.body, { attributes: true, childList: true, subtree: true });
  });
  for (const [label, renderer] of steps) {
    await page.getByTestId('renderer-switch').locator(`[role="radio"][value="${label.toLowerCase()}"]`).click();
    await expect.poll(() => new URL(page.url()).searchParams.get('renderer'))
      .toBe(label === 'Auto' ? null : label.toLowerCase());
    await expectComplete(renderer);
  }
  expect(await page.evaluate(() => (window as unknown as { __streamSwitchErrors: string[] }).__streamSwitchErrors)).toEqual([]);
});

test('m-parallel retries a failed WebGL2 capacity check after a renderer switch', async ({ page }) => {
  test.skip(
    process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1',
    'The WebGPU option is disabled without a WebGPU adapter.',
  );
  await page.addInitScript(() => {
    const original = WebGL2RenderingContext.prototype.getParameter;
    WebGL2RenderingContext.prototype.getParameter = function (key) {
      return key === this.MAX_TEXTURE_SIZE ? 4096 : original.call(this, key);
    };
  });
  await page.goto('/m-parallel?renderer=webgl2&points=25000000');
  await expect(page.getByRole('alert')).toContainText('16,777,216 rows per WebGL2 texture');
  await page.getByTestId('renderer-switch').locator('[role="radio"][value="webgpu"]').click();
  await expect.poll(() => new URL(page.url()).searchParams.get('renderer')).toBe('webgpu');
  // A fresh browser has no stored 25M dataset, so the check passes and offers generation.
  await expect(page.getByTestId('parallel-webgpu-generate-dataset')).toBeVisible();
  await expect(page.getByText('rows per WebGL2 texture')).toHaveCount(0);
  await page.getByTestId('renderer-switch').locator('[role="radio"][value="webgl2"]').click();
  await expect(page.getByRole('alert')).toContainText('16,777,216 rows per WebGL2 texture');
});

test('m-parallel applies a theme change made while a renderer switch starts the new plot', async ({ page }) => {
  test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires a WebGPU adapter.');
  await gateWebgpuAdapter(page);
  await page.goto('/m-parallel?renderer=webgl2&theme=dark&__e2eParallelFastDataset=/data/parallel-e2e.json');
  const chart = page.getByTestId('parallel-fast-chart-layout');
  await expect(chart).toHaveAttribute('data-render-state', 'ready');
  await expect.poll(() => readCanvasCornerPixel(page, '.parallel-fast-webgl-canvas-base'))
    .toEqual(PLOT_DARK_BACKGROUND);

  await page.evaluate(() => (window as unknown as E2eAdapterGate).__e2eHoldAdapter());
  await page.getByTestId('renderer-switch').locator('[role="radio"][value="webgpu"]').click();
  await expect.poll(() => page.evaluate(() => (window as unknown as E2eAdapterGate).__e2eAdapterWaiting))
    .toBe(true);
  await chooseTheme(page, 'Light');
  await expect.poll(() => new URL(page.url()).searchParams.get('theme')).toBe('light');
  await page.evaluate(() => (window as unknown as E2eAdapterGate).__e2eReleaseAdapter());

  await expect(chart).toHaveAttribute('data-renderer', 'webgpu-parallel-density');
  await expect(chart).toHaveAttribute('data-render-state', 'ready', { timeout: 30_000 });
  await expect.poll(() => readCanvasCornerPixel(page, '.parallel-fast-webgpu-canvas-base'))
    .toEqual(PLOT_LIGHT_BACKGROUND);
});

test('m-parallel checks WebGL2 limits before reloading a stream on an explicit switch', async ({ page }) => {
  test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires a WebGPU adapter.');
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const getParameter = WebGL2RenderingContext.prototype.getParameter;
    WebGL2RenderingContext.prototype.getParameter = function (key) {
      return key === this.MAX_TEXTURE_SIZE ? 2048 : getParameter.call(this, key);
    };
    // The local stream reads browser storage first. Count it to see whether the
    // route started loading a dataset WebGL2 cannot hold.
    const open = IDBFactory.prototype.open;
    const counter = window as unknown as { __e2eIndexedDbOpens: number };
    counter.__e2eIndexedDbOpens = 0;
    IDBFactory.prototype.open = function (...args: Parameters<IDBFactory['open']>) {
      counter.__e2eIndexedDbOpens += 1;
      return open.apply(this, args);
    };
  });
  await page.goto('/m-parallel?renderer=webgpu&points=10000000&webgpuData=stream-local');
  const chart = page.getByTestId('parallel-fast-chart-layout');
  const rendererSwitch = page.getByTestId('renderer-switch');
  await expect(chart).toHaveAttribute('data-renderer', 'webgpu-parallel-density', { timeout: 60_000 });
  await expect(rendererSwitch).toHaveAttribute('data-resolved-renderer', 'webgpu');
  await page.evaluate(() => { (window as unknown as { __e2eIndexedDbOpens: number }).__e2eIndexedDbOpens = 0; });

  // The WebGPU plot is still mounted when WebGL2 is requested. The reload must
  // use the requested renderer, not the one the old plot resolved.
  await rendererSwitch.locator('[role="radio"][value="webgl2"]').click();
  await expect(page.getByRole('alert')).toContainText('4,194,304 rows per WebGL2 texture');
  expect(await page.evaluate(() => (window as unknown as { __e2eIndexedDbOpens: number }).__e2eIndexedDbOpens))
    .toBe(0);
});

test('m-parallel axes never show the same label twice', async ({ page }) => {
  await page.goto('/m-parallel?renderer=webgl2');
  const chart = page.getByTestId('parallel-fast-chart-layout');
  await expect(chart).toHaveAttribute('data-render-state', 'ready', { timeout: 30_000 });
  const labelsByAxis = await page.locator('.parallel-fast-axis-guide').evaluateAll((guides) =>
    guides.map((guide) => ({
      axis: guide.getAttribute('data-axis'),
      labels: [...guide.querySelectorAll(
        '.parallel-fast-axis-tick-label, .parallel-fast-axis-value-min, .parallel-fast-axis-value-max',
      )].map((label) => label.textContent?.trim() ?? ''),
    })));
  expect(labelsByAxis.length).toBeGreaterThan(1);
  for (const { axis, labels } of labelsByAxis) {
    expect(labels.length, `${axis} labels`).toBeGreaterThan(1);
    expect(new Set(labels).size, `${axis}: ${labels.join(' | ')}`).toBe(labels.length);
  }
});

test('old m-parallel WebGPU URLs redirect to the single route', async ({ page }) => {
  await page.goto('/m-parallel-webgpu?theme=dark&tables=multi');
  await expect(page).toHaveURL(/\/m-parallel\?/u);
  const params = new URL(page.url()).searchParams;
  expect(Object.fromEntries(params)).toEqual({
    points: '1000000', renderer: 'webgpu', tables: 'multi', theme: 'dark',
  });
  await expect(page.getByRole('heading', { name: 'm-parallel' })).toBeVisible();
  await expect(page.getByTestId('renderer-switch').getByRole('radio', { name: 'WebGPU' })).toBeChecked();

  await page.goto('/m-parallel-webgpu-fixture');
  await expect(page).toHaveURL('/m-parallel-fixture?renderer=webgpu');
});

test('package fixtures fill the viewport without the demo top bar', async ({ page }) => {
  for (const path of ['/m-scatter-fixture', '/m-parallel-fixture', '/m-histogram-fixture']) {
    await page.goto(`${path}?theme=dark`);
    const shell = page.locator('main.prototype-shell');
    await expect(shell.locator('.app-topbar')).toHaveCount(0);
    const viewportHeight = page.viewportSize()?.height ?? 0;
    const content = await shell.evaluate((element) => {
      const rect = element.firstElementChild?.getBoundingClientRect();
      const canvases = [...element.querySelectorAll('canvas')].map(
        (canvas) => canvas.getBoundingClientRect().bottom,
      );
      return { bottom: Math.max(0, ...canvases), height: rect?.height ?? 0 };
    });
    expect(content.height, path).toBeGreaterThan(viewportHeight * 0.8);
    // The plot itself fits inside the viewport instead of being clipped.
    expect(content.bottom, path).toBeLessThanOrEqual(viewportHeight);
  }
});

test('m-parallel WebGPU matches shared dataset controls and reload behavior', async ({
  page,
}) => {
  await page.goto('/m-parallel?renderer=webgpu&points=1000000&theme=dark');
  await expect(page.getByTestId('parallel-webgpu-dataset-setup')).toBeVisible();
  const sizeControl = page.getByTestId('parallel-webgpu-point-count');
  await expect(sizeControl.getByRole('button', { name: '1M' })).toHaveClass(/is-active/u);
  await expect(
    page.getByTestId('parallel-webgpu-table-mode').getByRole('button', {
      name: 'Single table',
    }),
  ).toHaveClass(/is-active/u);
  await expect(page.getByTestId('parallel-webgpu-table-mode').getByRole('button')).toHaveCount(3);
  const details = page.getByTestId('parallel-webgpu-dataset-details');
  await details.getByText('Dataset details', { exact: true }).click();
  await expect(details).toContainText('complete source data');

  await page.evaluate(() => {
    (globalThis as typeof globalThis & { __parallelDocumentMarker?: string })
      .__parallelDocumentMarker = 'old-document';
  });
  await sizeControl.getByRole('button', { name: '10M' }).click();
  await expect(page).toHaveURL(/points=10000000/u);
  expect(new URL(page.url()).searchParams.get('theme')).toBe('dark');
  await expect.poll(() => page.evaluate(() =>
    (globalThis as typeof globalThis & { __parallelDocumentMarker?: string })
      .__parallelDocumentMarker ?? null,
  )).toBeNull();
  await expect(page.getByTestId('parallel-webgpu-dataset-setup')).toBeVisible();

  await page.evaluate(() => {
    (globalThis as typeof globalThis & { __parallelDocumentMarker?: string })
      .__parallelDocumentMarker = 'old-document';
  });
  await page.getByTestId('parallel-webgpu-table-mode').getByRole('button', {
    name: 'Multiple tables',
  }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('tables')).toBe('multi');
  await expect.poll(() => page.evaluate(() =>
    (globalThis as typeof globalThis & { __parallelDocumentMarker?: string })
      .__parallelDocumentMarker ?? null,
  )).toBeNull();
});

test('WebGPU local streaming retains the selected multiple-table dataset', async ({
  page,
}) => {
  for (const route of ['/m-scatter', '/m-histogram', '/m-parallel']) {
    await page.goto(`${route}?renderer=webgpu&points=1000000&tables=multi`);
    await page.getByRole('button', { name: 'Streaming', exact: true }).click();
    await expect.poll(() => {
      const url = new URL(page.url());
      return `${url.searchParams.get('webgpuData')}:${url.searchParams.get('tables')}`;
    }).toBe('stream-local:multi');
  }
});

test('m-parallel WebGPU streaming exposes a usable frame while data is arriving', async ({
  page,
}) => {
  test.setTimeout(180_000);
  test.skip(
    process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1',
    'Set M_CHARTS_ENABLE_WEBGPU_E2E=1 on a WebGPU-capable machine.',
  );
  await page.goto(
    '/m-parallel?renderer=webgpu&points=1000000&webgpuData=stream-local&__e2eParallelFastBrushHook=1',
    { waitUntil: 'domcontentloaded' },
  );
  const chart = page.getByTestId('parallel-fast-chart-layout');
  const shell = page.getByRole('region', { name: 'Parallel fast WebGPU chart' });
  await expect(shell).toHaveAttribute('data-plot-ready', 'true', { timeout: 60_000 });
  await expect(page.getByTestId('parallel-fast-plot-loading')).toHaveCount(0);
  let observedStreamUpdates = 0;
  let previousLoadedCount = 0;
  const prefixMismatches: { loadedCount: number; renderedCount: number }[] = [];
  await expect.poll(async () => {
    // Both values describe the same React commit. Separate browser round trips
    // can straddle a stream batch and report a false prefix mismatch.
    const { loadedCount, renderedCount } = await page.evaluate(() => ({
      loadedCount: Number(document.querySelector('[data-testid="parallel-webgpu-stream-progress"]')?.getAttribute('data-loaded-count')),
      renderedCount: Number(document.querySelector('[data-testid="parallel-fast-chart-layout"]')?.getAttribute('data-record-count')),
    }));
    if (loadedCount > previousLoadedCount) {
      observedStreamUpdates += 1;
      previousLoadedCount = loadedCount;
      if (renderedCount !== loadedCount) prefixMismatches.push({ loadedCount, renderedCount });
    }
    return loadedCount;
  }, { timeout: 120_000 }).toBe(1_000_000);
  expect(prefixMismatches).toEqual([]);
  expect(observedStreamUpdates).toBeGreaterThan(1);
  await expect.poll(async () => Number(
    await page.getByTestId('parallel-webgpu-stream-progress').getAttribute('data-loaded-count'),
  ), { timeout: 120_000 }).toBe(1_000_000);
  await expect(chart).toHaveAttribute('data-record-count', '1000000', {
    timeout: 120_000,
  });
  await expect(chart).toHaveAttribute('data-render-state', 'ready', {
    timeout: 120_000,
  });
  await expect.poll(() => page.evaluate(() =>
    (window as typeof window & {
      __parallelFastPrototypeTestHooks?: {
        getWebgpuDiagnostics(): { renderMode: string } | null;
      };
    }).__parallelFastPrototypeTestHooks?.getWebgpuDiagnostics()?.renderMode ?? null,
  )).toBe('hybrid');

  const diagnostics = () => page.evaluate(() => (
    window as typeof window & {
      __parallelFastPrototypeTestHooks?: {
        getWebgpuDiagnostics(): {
          densityVisible: boolean;
          hoverSearchRecordCount: number;
          lastAggregationPairCount: number;
        } | null;
      };
    }
  ).__parallelFastPrototypeTestHooks?.getWebgpuDiagnostics() ?? null);
  await expect.poll(diagnostics).toMatchObject({ densityVisible: true });
  const initialDiagnostics = await diagnostics();
  const bounds = await chart.boundingBox();
  const signal = await page.locator(
    '.parallel-fast-axis-guide[data-axis="signalValue"] .parallel-fast-axis-line',
  ).boundingBox();
  if (bounds === null || signal === null) throw new Error('Parallel chart axes are unavailable.');
  const untouchedPairs = {
    x: Math.ceil(bounds.x + 20),
    y: Math.ceil(bounds.y + 30),
    width: Math.floor(bounds.width * 0.6),
    height: Math.floor(bounds.height - 60),
  };
  const beforeZoom = await page.screenshot({ clip: untouchedPairs });
  // Use the actual gesture so the test covers the demo, bindings and renderer.
  await page.mouse.move(signal.x, signal.y + signal.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(signal.x, signal.y + signal.height * 0.6, { steps: 5 });
  await page.mouse.up();
  await expect(chart).toHaveAttribute('data-axis-viewport-count', '1');
  await expect.poll(diagnostics).toMatchObject({
    densityVisible: true,
    lastAggregationPairCount: 1,
    hoverSearchRecordCount: initialDiagnostics!.hoverSearchRecordCount,
  });
  expect(await page.screenshot({ clip: untouchedPairs })).toEqual(beforeZoom);
  await expect(chart).toHaveAttribute('data-record-count', '1000000');
  await page.getByRole('button', { name: 'Show all / Resume following', exact: true }).click();
  await expect(chart).toHaveAttribute('data-axis-viewport-count', '0');
  expect(await page.screenshot({ clip: untouchedPairs })).toEqual(beforeZoom);
});

test('m-parallel WebGPU loads a stored 10M dataset without a tab crash', async ({
  page,
}) => {
  test.setTimeout(300_000);
  test.skip(
    process.env.M_CHARTS_ENABLE_PARALLEL_10M_E2E !== '1',
    'Set M_CHARTS_ENABLE_PARALLEL_10M_E2E=1 for the large browser-memory gate.',
  );
  const gpuErrors: string[] = [];
  page.on('console', (message) => {
    if (
      (message.type() === 'error' || message.type() === 'warning') &&
      /WebGPU|GPUValidation|WGSL|Buffer.*usage/u.test(message.text())
    ) {
      gpuErrors.push(message.text());
    }
  });
  page.on('pageerror', (error) => gpuErrors.push(error.message));
  const pointCount = 10_000_000;
  await page.goto(
    `/m-parallel?renderer=webgpu&points=${pointCount}&webgpuData=http&__e2eParallelFastBrushHook=1&__e2eParallelWebgpuManifest=/data/parallel-webgpu-10m-e2e.json`,
  );
  const chart = page.getByTestId('parallel-fast-chart-layout');
  await expect(chart).toHaveAttribute('data-record-count', String(pointCount), {
    timeout: 240_000,
  });
  await expect
    .poll(async () => {
      const state = await chart.getAttribute('data-render-state');
      if (state === 'error' && process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1') {
        const alert = await page.getByRole('alert').textContent();
        throw new Error(
          [alert, ...gpuErrors].filter((message) => message !== null).join('\n'),
        );
      }
      return state;
    }, { timeout: 240_000 })
    .toBe(
      process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1' ? 'ready' : 'error',
    );
  await expect(page.getByTestId('parallel-webgpu-point-count')).toBeVisible();
  await expect(page.getByTestId('parallel-webgpu-table-mode')).toBeVisible();
  if (process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1') {
    await expect.poll(() => page.evaluate(() => {
      return (
        window as typeof window & {
          __parallelFastPrototypeTestHooks?: {
            getWebgpuDiagnostics: () => { densityVisible: boolean } | null;
          };
        }
      ).__parallelFastPrototypeTestHooks?.getWebgpuDiagnostics()
        ?.densityVisible ?? false;
    }), { timeout: 240_000 }).toBe(true);
    const initialDiagnostics = await page.evaluate(() => {
      return (
        window as typeof window & {
          __parallelFastPrototypeTestHooks?: {
            getWebgpuDiagnostics: () => {
              coordinateQuantizationBits: number;
              refinedCoordinatePrecisionBits: number;
              densityVisible: boolean;
              hoverSearchRecordCount: number;
              lastAggregationMs: number;
              lastAggregationPairCount: number;
              representativeRecordCount: number;
              uploadBytes: number;
            } | null;
          };
        }
      ).__parallelFastPrototypeTestHooks?.getWebgpuDiagnostics() ?? null;
    });
    expect(initialDiagnostics).not.toBeNull();
    expect(initialDiagnostics?.coordinateQuantizationBits).toBe(16);
    expect(initialDiagnostics?.refinedCoordinatePrecisionBits).toBe(32);
    expect(initialDiagnostics?.densityVisible).toBe(true);
    expect(initialDiagnostics?.hoverSearchRecordCount).toBe(
      initialDiagnostics?.representativeRecordCount,
    );
    expect(initialDiagnostics!.hoverSearchRecordCount).toBeLessThan(pointCount);
    expect(initialDiagnostics!.uploadBytes).toBeGreaterThanOrEqual(
      pointCount * 10,
    );
    const signalAxis = page.locator(
      '.parallel-fast-axis-guide[data-axis="signalValue"]',
    );
    const signalAxisLine = signalAxis.locator('.parallel-fast-axis-line');
    const initialSignalAxisLineBounds = await signalAxisLine.boundingBox();
    if (initialSignalAxisLineBounds === null) {
      throw new Error('Signal axis line is unavailable.');
    }
    await expect(signalAxis).toHaveAttribute('data-above-viewport', 'false');
    await expect(signalAxis).toHaveAttribute('data-below-viewport', 'false');
    await expect(signalAxis).toHaveAttribute('data-missing-values', 'false');
    const aggregationStartedAt = performance.now();
    await page.evaluate(() => {
      (
        window as typeof window & {
          __parallelFastPrototypeTestHooks?: {
            setAxisViewports: (
              viewports: Record<string, { max: number; min: number }>,
            ) => void;
          };
        }
      ).__parallelFastPrototypeTestHooks?.setAxisViewports({
        signalValue: { max: 80, min: 60 },
      });
    });
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            return (
              window as typeof window & {
                __parallelFastPrototypeTestHooks?: {
                  getWebgpuDiagnostics: () => {
                    densityVisible: boolean;
                    lastAggregationMs: number;
                    lastAggregationPairCount: number;
                    refinedRecordCount: number;
                    refinementQualifiedRecordCount: number;
                    refinementStride: number;
                  } | null;
                };
              }
            ).__parallelFastPrototypeTestHooks?.getWebgpuDiagnostics() ?? null;
          }),
        { timeout: 15_000 },
      )
      .toMatchObject({ densityVisible: true, lastAggregationPairCount: 1 });
    expect(performance.now() - aggregationStartedAt).toBeLessThan(15_000);
    const zoomDiagnostics = await page.evaluate(() => {
      return (
        window as typeof window & {
          __parallelFastPrototypeTestHooks?: {
            getWebgpuDiagnostics: () => {
              densityVisible: boolean;
              hoverSearchRecordCount: number;
              lastAggregationMs: number;
              lastAggregationPairCount: number;
              refinedRecordCount: number;
              refinementQualifiedRecordCount: number;
              refinementStride: number;
              representativeRecordCount: number;
            } | null;
          };
        }
      ).__parallelFastPrototypeTestHooks?.getWebgpuDiagnostics() ?? null;
    });
    expect(zoomDiagnostics?.lastAggregationPairCount).toBe(1);
    expect(zoomDiagnostics?.densityVisible).toBe(true);
    expect(zoomDiagnostics!.refinedRecordCount).toBe(0);
    expect(zoomDiagnostics?.hoverSearchRecordCount).toBe(
      initialDiagnostics?.hoverSearchRecordCount,
    );
    expect(zoomDiagnostics!.refinementQualifiedRecordCount).toBe(0);
    expect(zoomDiagnostics!.refinementStride).toBe(1);
    expect(zoomDiagnostics!.lastAggregationMs).toBeLessThan(5_000);
    await expect(signalAxis).toHaveAttribute('data-above-viewport', 'true');
    await expect(signalAxis).toHaveAttribute('data-below-viewport', 'true');
    await expect(
      signalAxis.locator('.parallel-fast-axis-overflow-rail-above'),
    ).toHaveAttribute('data-visible', 'true');
    await expect(
      signalAxis.locator('.parallel-fast-axis-overflow-rail-below'),
    ).toHaveAttribute('data-visible', 'true');
    const zoomedSignalAxisLineBounds = await signalAxisLine.boundingBox();
    expect(zoomedSignalAxisLineBounds).toEqual(initialSignalAxisLineBounds);

    const detailRefinementStartedAt = performance.now();
    await page.evaluate(() => {
      (
        window as typeof window & {
          __parallelFastPrototypeTestHooks?: {
            setAxisViewports: (
              viewports: Record<string, { max: number; min: number }>,
            ) => void;
          };
        }
      ).__parallelFastPrototypeTestHooks?.setAxisViewports({
        signalValue: { max: 67.7, min: 67.5 },
      });
    });
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const diagnostics = (
              window as typeof window & {
                __parallelFastPrototypeTestHooks?: {
                  getWebgpuDiagnostics: () => {
                    densityVisible: boolean;
                    hoverSearchRecordCount: number;
                    lastAggregationPairCount: number;
                    refinedRecordCount: number;
                    refinementQualifiedRecordCount: number;
                    refinementStride: number;
                    representativeRecordCount: number;
                  } | null;
                };
              }
            ).__parallelFastPrototypeTestHooks?.getWebgpuDiagnostics() ?? null;
            return diagnostics === null
              ? null
              : {
                  ...diagnostics,
                  stableRepresentatives:
                    diagnostics.hoverSearchRecordCount === diagnostics.representativeRecordCount,
                };
          }),
        { timeout: 15_000 },
      )
      .toMatchObject({
        densityVisible: true,
        stableRepresentatives: true,
        lastAggregationPairCount: 1,
        refinementStride: 1,
      });
    expect(performance.now() - detailRefinementStartedAt).toBeLessThan(15_000);
    const detailDiagnostics = await page.evaluate(() => {
      return (
        window as typeof window & {
          __parallelFastPrototypeTestHooks?: {
            getWebgpuDiagnostics: () => {
              hoverSearchRecordCount: number;
              lastAggregationMs: number;
              refinedCoordinatePrecisionBits: number;
              refinedRecordCount: number;
              representativeRecordCount: number;
            } | null;
          };
        }
      ).__parallelFastPrototypeTestHooks?.getWebgpuDiagnostics() ?? null;
    });
    expect(detailDiagnostics).not.toBeNull();
    expect(detailDiagnostics?.refinedCoordinatePrecisionBits).toBe(32);
    expect(detailDiagnostics!.refinedRecordCount).toBeLessThanOrEqual(
      detailDiagnostics!.representativeRecordCount,
    );
    expect(detailDiagnostics!.hoverSearchRecordCount).toBe(
      initialDiagnostics!.hoverSearchRecordCount,
    );
    expect(detailDiagnostics!.lastAggregationMs).toBeLessThan(5_000);

    const bounds = await chart.boundingBox();
    if (bounds === null) throw new Error('Parallel WebGPU chart is unavailable.');
    const overflowHoverPoint = {
      x: initialSignalAxisLineBounds.x + initialSignalAxisLineBounds.width / 2,
      y: bounds.y +
        (1 - PARALLEL_ABOVE_VIEWPORT_DISPLAY_VALUE) * bounds.height,
    };
    await page.keyboard.down('Shift');
    await page.mouse.move(overflowHoverPoint.x, overflowHoverPoint.y);
    const projectionMarker = page.getByTestId(
      'parallel-fast-inspection-projection-marker',
    );
    await expect(projectionMarker).toBeVisible({ timeout: 10_000 });
    const overflowMarkerBounds = await projectionMarker.boundingBox();
    if (overflowMarkerBounds === null) {
      throw new Error('Overflow hover projection marker is unavailable.');
    }
    expect(Math.hypot(
      overflowMarkerBounds.x + overflowMarkerBounds.width / 2 -
        overflowHoverPoint.x,
      overflowMarkerBounds.y + overflowMarkerBounds.height / 2 -
        overflowHoverPoint.y,
    )).toBeLessThan(8);
    // Read the full-population count and latency together, before the next aggregation.
    const overflowHover = await page.waitForFunction((rows) => {
      const diagnostics = (
        window as typeof window & {
          __parallelFastPrototypeTestHooks?: {
            getWebgpuDiagnostics: () => {
              hoverSearchRecordCount: number;
              lastHoverResolveMs: number;
              lastHoverUsedFullPopulation: boolean;
            } | null;
          };
        }
      ).__parallelFastPrototypeTestHooks?.getWebgpuDiagnostics();
      if (!diagnostics?.lastHoverUsedFullPopulation || diagnostics.hoverSearchRecordCount !== rows) return null;
      return { resolveMs: diagnostics.lastHoverResolveMs };
    }, pointCount, { timeout: 10_000 });
    expect((await overflowHover.jsonValue()).resolveMs).toBeLessThan(250);
    const hitCount = Number(await chart.getAttribute('data-hover-highlight-count'));
    expect(hitCount).toBeGreaterThan(1);
    await expect.poll(() => page.evaluate(() => (
      window as typeof window & {
        __parallelFastPrototypeTestHooks?: {
          getInspection: () => { sourceIndices?: Uint32Array } | null;
        };
      }
    ).__parallelFastPrototypeTestHooks?.getInspection()?.sourceIndices?.length)).toBe(hitCount);
    const hitLabel = page.getByTestId('parallel-fast-inspection-count');
    await expect(hitLabel).toContainText(`${hitCount.toLocaleString('en-US')} records here`);
    await page.keyboard.up('Shift');
    await expect(hitLabel).toBeHidden();
    await expect(chart).toHaveAttribute('data-hover-highlight-count', '0');
    const hoverPoint = {
      x: bounds.x + bounds.width * 0.84,
      y: bounds.y + bounds.height * 0.5,
    };
    await page.keyboard.down('Shift');
    await page.mouse.move(hoverPoint.x, hoverPoint.y);
    await expect(projectionMarker).toBeVisible({ timeout: 10_000 });
    const markerBounds = await projectionMarker.boundingBox();
    if (markerBounds === null) throw new Error('Hover projection marker is unavailable.');
    const markerCenter = {
      x: markerBounds.x + markerBounds.width / 2,
      y: markerBounds.y + markerBounds.height / 2,
    };
    expect(Math.hypot(
      markerCenter.x - hoverPoint.x,
      markerCenter.y - hoverPoint.y,
    )).toBeLessThan(25);
    await expect.poll(() => page.evaluate(({ x, y }) => {
      const canvas = document.querySelector<HTMLCanvasElement>(
        'canvas.parallel-fast-hover-canvas, canvas.parallel-fast-webgl-hover-canvas',
      );
      if (canvas === null) return 0;
      const context = canvas.getContext('2d');
      if (context === null) return 0;
      const rect = canvas.getBoundingClientRect();
      const canvasX = Math.round((x - rect.left) * canvas.width / rect.width);
      const canvasY = Math.round((y - rect.top) * canvas.height / rect.height);
      const radius = 5;
      const pixels = context.getImageData(
        Math.max(0, canvasX - radius),
        Math.max(0, canvasY - radius),
        radius * 2 + 1,
        radius * 2 + 1,
      ).data;
      let maxAlpha = 0;
      for (let offset = 3; offset < pixels.length; offset += 4) {
        maxAlpha = Math.max(maxAlpha, pixels[offset] ?? 0);
      }
      return maxAlpha;
    }, markerCenter), { timeout: 5_000 }).toBeGreaterThan(0);
    await page.keyboard.up('Shift');
    await page.getByRole('button', { name: 'Reset viewport' }).click();
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            return (
              window as typeof window & {
                __parallelFastPrototypeTestHooks?: {
                  getWebgpuDiagnostics: () => {
                    densityVisible: boolean;
                    hoverSearchRecordCount: number;
                    lastAggregationMs: number;
                    refinedRecordCount: number;
                    representativeRecordCount: number;
                  } | null;
                };
              }
            ).__parallelFastPrototypeTestHooks?.getWebgpuDiagnostics() ?? null;
          }),
        { timeout: 15_000 },
      )
      .toMatchObject({ densityVisible: true, refinedRecordCount: 0 });
    const resetDiagnostics = await page.evaluate(() => {
      return (
        window as typeof window & {
          __parallelFastPrototypeTestHooks?: {
            getWebgpuDiagnostics: () => {
              hoverSearchRecordCount: number;
              lastAggregationMs: number;
              representativeRecordCount: number;
            } | null;
          };
        }
      ).__parallelFastPrototypeTestHooks?.getWebgpuDiagnostics() ?? null;
    });
    expect(resetDiagnostics?.hoverSearchRecordCount).toBe(
      resetDiagnostics?.representativeRecordCount,
    );
    expect(resetDiagnostics!.lastAggregationMs).toBeLessThan(5_000);
    expect(gpuErrors, gpuErrors.join('\n')).toEqual([]);
  }
});

test('m-parallel WebGPU renders density and preserves zoom reset and hover', async ({
  page,
}) => {
  test.setTimeout(120_000);
  test.skip(
    process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1',
    'Set M_CHARTS_ENABLE_WEBGPU_E2E=1 on a WebGPU-capable machine.',
  );
  const gpuErrors: string[] = [];
  page.on('console', (message) => {
    if (
      (message.type() === 'error' || message.type() === 'warning') &&
      /WebGPU|GPUValidation|WGSL|Buffer.*usage/u.test(message.text())
    ) {
      gpuErrors.push(message.text());
    }
  });
  page.on('pageerror', (error) => gpuErrors.push(error.message));
  await page.goto('/m-parallel-fixture?renderer=webgpu');
  const chart = page.getByTestId('parallel-fast-chart-layout');
  await expect(chart).toHaveAttribute('data-renderer', 'webgpu-parallel-density');
  await page.waitForTimeout(1_000);
  expect(gpuErrors, gpuErrors.join('\n')).toEqual([]);
  await expect
    .poll(
      async () => ({
        errors: gpuErrors,
        state: await chart.getAttribute('data-render-state'),
      }),
      { timeout: 60_000 },
    )
    .toEqual({ errors: [], state: 'ready' });
  const bounds = await chart.boundingBox();
  if (bounds === null) throw new Error('Parallel WebGPU fixture is unavailable.');
  const latencyAxis = page.locator(
    '.parallel-fast-axis-guide[data-axis="latency"]',
  );
  const axisBounds = await latencyAxis.boundingBox();
  if (axisBounds === null) throw new Error('Latency axis is unavailable.');
  await page.mouse.move(
    axisBounds.x + axisBounds.width / 2,
    axisBounds.y + axisBounds.height * 0.2,
  );
  await page.mouse.down({ button: 'left' });
  await page.mouse.move(
    axisBounds.x + axisBounds.width / 2,
    axisBounds.y + axisBounds.height * 0.65,
    { steps: 6 },
  );
  await expect(chart).toHaveAttribute('data-axis-viewport-count', '0');
  await page.mouse.up({ button: 'left' });
  await expect(chart).toHaveAttribute('data-axis-viewport-count', '1');
  const viewportBeforeSmallPan = await chart.getAttribute('data-axis-viewports');
  const viewportFeedback = page.locator('.parallel-fast-axis-viewport-box');
  const latencyAxisLine = latencyAxis.locator('.parallel-fast-axis-line');
  const smallPanStartY = axisBounds.y + axisBounds.height * 0.5;
  await page.mouse.move(axisBounds.x + axisBounds.width / 2, smallPanStartY);
  await page.mouse.down({ button: 'middle' });
  await expect(viewportFeedback).toBeVisible();
  // The pan feedback and axis layout settle on the next render frame.
  await expect.poll(async () => {
    const feedbackBounds = await viewportFeedback.boundingBox();
    const axisLineBounds = await latencyAxisLine.boundingBox();
    if (feedbackBounds === null || axisLineBounds === null) return null;
    return {
      yOffset: Math.round(feedbackBounds.y) - Math.round(axisLineBounds.y),
      heightDifference: Math.round(feedbackBounds.height) - Math.round(axisLineBounds.height),
    };
  }).toEqual({ yOffset: 0, heightDifference: 0 });
  await page.mouse.move(
    axisBounds.x + axisBounds.width / 2,
    smallPanStartY + 8,
    { steps: 3 },
  );
  await page.mouse.up({ button: 'middle' });
  await expect
    .poll(() => chart.getAttribute('data-axis-viewports'))
    .not.toBe(viewportBeforeSmallPan);
  const zoomedBrushStartY = axisBounds.y + axisBounds.height * 0.3;
  const zoomedBrushEndY = axisBounds.y + axisBounds.height * 0.55;
  await page.mouse.move(axisBounds.x + axisBounds.width / 2, zoomedBrushStartY);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(axisBounds.x + axisBounds.width / 2, zoomedBrushEndY, {
    steps: 5,
  });
  await page.mouse.up({ button: 'right' });
  const zoomedLatencyBrush = latencyAxis.getByTestId('parallel-fast-axis-brush');
  await expect(zoomedLatencyBrush).toBeVisible();
  await expect
    .poll(async () => {
      const brushBounds = await zoomedLatencyBrush.boundingBox();
      if (brushBounds === null) return null;
      return {
        bottom: Math.round(brushBounds.y + brushBounds.height),
        top: Math.round(brushBounds.y),
      };
    })
    .toEqual({
      bottom: Math.round(zoomedBrushEndY),
      top: Math.round(zoomedBrushStartY),
    });
  await page.getByTestId('parallel-fixture-reset-zoom').click();
  await expect(chart).toHaveAttribute('data-axis-viewport-count', '0');
  await page.keyboard.down('Shift');
  // The fixture's middle stage is a known crossing. The canvas center is
  // outside the three-pixel hit tolerance at some viewport sizes.
  await page.mouse.move(
    bounds.x + bounds.width / 3,
    bounds.y + bounds.height * (1 - (PARALLEL_AXIS_MIN_DISPLAY_VALUE + PARALLEL_AXIS_MAX_DISPLAY_VALUE) / 2),
  );
  await expect
    .poll(() => chart.getAttribute('data-hover-source-index'), {
      timeout: 10_000,
    })
    .not.toBe('none');
  await page.keyboard.up('Shift');
  await expect
    .poll(async () => Number(await chart.getAttribute('data-draw-call-count')))
    .toBeGreaterThan(0);
  await page.mouse.move(
    axisBounds.x + axisBounds.width / 2,
    axisBounds.y + axisBounds.height * 0.25,
  );
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(
    axisBounds.x + axisBounds.width / 2,
    axisBounds.y + axisBounds.height * 0.65,
    { steps: 5 },
  );
  await page.mouse.up({ button: 'right' });
  await expect
    .poll(async () => Number(await chart.getAttribute('data-selected-count')))
    .toBeGreaterThan(0);
  await expect
    .poll(async () => Number(await chart.getAttribute('data-selected-count')))
    .toBeLessThan(24);
  const observedAtAxis = page.locator(
    '.parallel-fast-axis-guide[data-axis="observedAt"]',
  );
  const observedAtBounds = await observedAtAxis.boundingBox();
  if (observedAtBounds === null) throw new Error('Observed-at axis is unavailable.');
  await page.mouse.move(
    observedAtBounds.x + observedAtBounds.width / 2,
    observedAtBounds.y + observedAtBounds.height * 0.3,
  );
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(
    observedAtBounds.x + observedAtBounds.width / 2,
    observedAtBounds.y + observedAtBounds.height * 0.55,
    { steps: 4 },
  );
  await page.mouse.up({ button: 'right' });
  const edgeBrush = observedAtAxis.getByTestId('parallel-fast-axis-brush');
  await expect(edgeBrush).toBeVisible();
  const edgeBrushBounds = await edgeBrush.boundingBox();
  if (edgeBrushBounds === null) throw new Error('Observed-at brush is unavailable.');
  expect(edgeBrushBounds.x).toBeGreaterThanOrEqual(bounds.x);
  expect(edgeBrushBounds.x + edgeBrushBounds.width).toBeLessThanOrEqual(
    bounds.x + bounds.width,
  );
  await expect(edgeBrush.locator('.parallel-fast-axis-brush-band')).toHaveAttribute(
    'title',
    / – /u,
  );
  const latencyBrush = latencyAxis.getByTestId('parallel-fast-axis-brush');
  expect(
    await latencyBrush.locator('span').evaluateAll((labels) =>
      labels.every((label) => label.scrollWidth <= label.clientWidth),
    ),
  ).toBe(true);
  expect(gpuErrors, gpuErrors.join('\n')).toEqual([]);
});

test('m-histogram routes render raw multi table bar mode and package fixture', async ({ page }) => {
  await page.goto(createHistogramUrl({}));
  await expect(page.getByTestId('histogram-fast-route-host')).toBeVisible();
  await expect.poll(() => readHistogramState(page)).toMatchObject({
    histMode: 'histogram',
    tableMode: 'single',
  });
  await assertCanvasNonBlank(page, '.histogram-fast-webgl-canvas');

  await page.goto(createHistogramUrl({ tables: 'multi' }));
  await expect.poll(() => readHistogramState(page)).toMatchObject({
    histMode: 'histogram',
    tableMode: 'multi',
  });

  await page.goto(createHistogramUrl({ histMode: 'bar' }));
  await expect.poll(() => readHistogramState(page)).toMatchObject({
    histMode: 'bar',
  });
  await expect.poll(async () => {
    const state = await readHistogramState(page) as {
      binCount?: number;
      stackSegmentCount?: number;
    } | null;
    return (state?.stackSegmentCount ?? 0) > (state?.binCount ?? 0);
  }).toBe(true);

  await page.goto('/m-histogram-fixture?renderer=webgl2&theme=dark&__e2ePreserveDrawingBuffer=1');
  await expect(page.getByTestId('histogram-fast-fixture')).toBeVisible();
  await expect(page.getByTestId('histogram-fast-fixture-host')).toHaveAttribute(
    'data-renderer',
    'webgl2-histogram',
  );
});

test('m-histogram renderer switch recreates the plot with the same data', async ({ page }) => {
  test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires a WebGPU adapter.');
  await page.goto(createHistogramUrl({ renderer: 'webgpu' }));
  const host = page.getByTestId('histogram-fast-route-host');
  const yLabels = page.locator('.histogram-fast-overlay-y-label');
  await expect(host).toHaveAttribute('data-renderer', 'webgpu-histogram');
  await expect(host).toHaveAttribute('data-render-state', 'ready');
  await expect(page.locator('canvas.histogram-fast-webgpu-canvas')).toHaveCount(1);
  await expect(yLabels.first()).toBeVisible();
  const readData = async () => {
    const state = await readHistogramState(page) as {
      binCount: number;
      populatedBinCount: number;
      recordCount: number;
    } | null;
    return state && { bins: state.binCount, populated: state.populatedBinCount, records: state.recordCount };
  };
  const before = await readData();
  const labelsBefore = await yLabels.allTextContents();
  expect(before?.records).toBeGreaterThan(0);
  await page.evaluate(() => {
    (globalThis as { __histogramSwitchMarker?: string }).__histogramSwitchMarker = 'kept';
  });

  const rendererSwitch = page.getByTestId('renderer-switch');
  await rendererSwitch.getByRole('radio', { name: 'WebGL2' }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('renderer')).toBe('webgl2');
  await expect(host).toHaveAttribute('data-renderer', 'webgl2-histogram');
  await expect(host).toHaveAttribute('data-render-state', 'ready');
  await expect(rendererSwitch).toHaveAttribute('data-resolved-renderer', 'webgl2');
  await expect(page.locator('canvas.histogram-fast-webgpu-canvas')).toHaveCount(0);
  await assertCanvasNonBlank(page, 'canvas.histogram-fast-webgl-canvas');
  // One set of default axes, redrawn for the same bins and counts.
  await expect(page.getByTestId('histogram-default-axes')).toHaveCount(1);
  await expect.poll(readData).toEqual(before);
  await expect(yLabels).toHaveText(labelsBefore);
  // No full page reload.
  expect(await page.evaluate(() =>
    (globalThis as { __histogramSwitchMarker?: string }).__histogramSwitchMarker)).toBe('kept');

  await rendererSwitch.getByRole('radio', { name: /^Auto/u }).click();
  await expect.poll(() => new URL(page.url()).searchParams.has('renderer')).toBe(false);
  await expect(host).toHaveAttribute('data-renderer', 'webgpu-histogram');
  await expect(host).toHaveAttribute('data-render-state', 'ready');
  await expect.poll(readData).toEqual(before);
});

test('m-histogram renderer switch keeps selection and client filters', async ({ page }) => {
  test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires a WebGPU adapter.');
  test.setTimeout(120_000);
  await page.goto(createHistogramUrl({ renderer: 'webgpu' }));
  const host = page.getByTestId('histogram-fast-route-host');
  await expect(host).toHaveAttribute('data-renderer', 'webgpu-histogram');
  await expect(host).toHaveAttribute('data-render-state', 'ready');

  const panel = page.getByTestId('client-view-panel');
  await openClientPipeline(panel);
  await panel.getByText('Pipeline diagnostics and state', { exact: true }).click();
  const visible = panel.getByTestId('client-view-visible-count');
  const unfiltered = await visible.textContent();
  await panel.getByTestId('client-filter-category').click();
  await expect(visible).not.toHaveText(unfiltered ?? '');
  const filtered = await visible.textContent();

  const frame = await page.locator('.histogram-fast-overlay-plot-frame').last().boundingBox();
  if (frame === null) throw new Error('Histogram plot frame is unavailable.');
  await page.mouse.move(frame.x + frame.width * 0.2, frame.y + frame.height * 0.1);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(frame.x + frame.width * 0.6, frame.y + frame.height * 0.95, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  type Counts = { engineSelectedCount: number; selectedCount: number } | null;
  const readCounts = async () => {
    const state = await readHistogramState(page) as Counts;
    return state && { engine: state.engineSelectedCount, sidebar: state.selectedCount };
  };
  await expect.poll(async () => (await readCounts())?.sidebar ?? 0).toBeGreaterThan(0);
  const selected = (await readCounts())!.sidebar;
  const selectedBins = page.locator('.selection-grid > div', { hasText: 'Selected bins' }).locator('dd');
  const binCount = await selectedBins.textContent();
  expect(Number(binCount?.replace(/,/gu, ''))).toBeGreaterThan(0);

  const rendererSwitch = page.getByTestId('renderer-switch');
  for (const [option, resolved] of [['WebGL2', 'webgl2'], [/^Auto/u, 'webgpu']] as const) {
    await rendererSwitch.getByRole('radio', { name: option }).click();
    await expect(host).toHaveAttribute('data-renderer', `${resolved}-histogram`);
    await expect(host).toHaveAttribute('data-render-state', 'ready');
    // The replacement plot holds the same rows the sidebar reports.
    await expect.poll(readCounts).toEqual({ engine: selected, sidebar: selected });
    await expect(visible).toHaveText(filtered ?? '');
    // The bin count survives every switch, not only the first.
    await expect(selectedBins).toHaveText(binCount ?? '');
  }

  // The restored selection still feeds "Keep inside" on the replacement plot.
  await panel.getByTestId('client-filter-selection-inside').click();
  await expect(visible).toHaveText(selected.toLocaleString('en-US'));
});

test('m-histogram clearing a selection during a renderer switch keeps it cleared', async ({ page }) => {
  test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires a WebGPU adapter.');
  await gateWebgpuAdapter(page);
  await page.goto(createHistogramUrl({ renderer: 'webgl2' }));
  const host = page.getByTestId('histogram-fast-route-host');
  await expect(host).toHaveAttribute('data-render-state', 'ready');
  const frame = await page.locator('.histogram-fast-overlay-plot-frame').last().boundingBox();
  if (frame === null) throw new Error('Histogram plot frame is unavailable.');
  await page.mouse.move(frame.x + frame.width * 0.2, frame.y + frame.height * 0.1);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(frame.x + frame.width * 0.6, frame.y + frame.height * 0.95, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  type Counts = { engineSelectedCount: number; selectedCount: number } | null;
  const readCounts = async () => {
    const state = await readHistogramState(page) as Counts;
    return state && { engine: state.engineSelectedCount, sidebar: state.selectedCount };
  };
  await expect.poll(async () => (await readCounts())?.sidebar ?? 0).toBeGreaterThan(0);

  // Hold WebGPU startup, clear the selection, then let the new plot attach.
  await page.evaluate(() => (window as unknown as E2eAdapterGate).__e2eHoldAdapter());
  await page.getByTestId('renderer-switch').getByRole('radio', { name: 'WebGPU', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as E2eAdapterGate).__e2eAdapterWaiting))
    .toBe(true);
  await page.getByRole('button', { name: 'Clear selection' }).click();
  await page.evaluate(() => (window as unknown as E2eAdapterGate).__e2eReleaseAdapter());
  await expect(host).toHaveAttribute('data-renderer', 'webgpu-histogram');
  await expect(host).toHaveAttribute('data-render-state', 'ready', { timeout: 30_000 });
  await expect.poll(readCounts).toEqual({ engine: 0, sidebar: 0 });
});

test('m-histogram renderer switch keeps a pre-aggregated bar selection', async ({ page }) => {
  test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires a WebGPU adapter.');
  await page.goto(createHistogramUrl({ histMode: 'bar', renderer: 'webgpu' }));
  const host = page.getByTestId('histogram-fast-route-host');
  await expect(host).toHaveAttribute('data-renderer', 'webgpu-histogram');
  await expect(host).toHaveAttribute('data-render-state', 'ready');
  const selectedBins = page.locator('.selection-grid > div', { hasText: 'Selected bins' }).locator('dd');
  await expect(selectedBins).toHaveText('none');

  const frame = await page.locator('.histogram-fast-overlay-plot-frame').first().boundingBox();
  if (frame === null) throw new Error('Histogram plot frame is unavailable.');
  await page.mouse.move(frame.x + frame.width * 0.1, frame.y + frame.height * 0.05);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(frame.x + frame.width * 0.7, frame.y + frame.height * 0.98, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  await expect(selectedBins).not.toHaveText('none');
  const selected = await selectedBins.textContent();
  expect(Number(selected?.replace(/,/gu, ''))).toBeGreaterThan(0);

  // Bars have no source rows, so the replacement plot must restore bins.
  await page.getByTestId('renderer-switch').getByRole('radio', { name: 'WebGL2', exact: true }).click();
  await expect(host).toHaveAttribute('data-renderer', 'webgl2-histogram');
  await expect(host).toHaveAttribute('data-render-state', 'ready');
  await expect(selectedBins).toHaveText(selected ?? '');
});

test('m-histogram renderer switch restarts streams with focus kept', async ({ page }) => {
  test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires a WebGPU adapter.');
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const host = page.getByTestId('histogram-fast-route-host');
  const progress = page.getByTestId('histogram-webgpu-stream-progress');
  const rendererSwitch = page.getByTestId('renderer-switch');
  const frameHeights = () => page.locator('.histogram-fast-overlay-plot-frame').evaluateAll((frames) =>
    Object.fromEntries(frames.map((frame) => [
      frame.getAttribute('data-plot-id'), frame.getBoundingClientRect().height,
    ])));
  const expectStreamed = async (renderer: 'webgl2' | 'webgpu', count: string, focused?: string) => {
    await expect(host).toHaveAttribute('data-renderer', `${renderer}-histogram`, { timeout: 60_000 });
    await expect(host).toHaveAttribute('data-render-state', 'ready', { timeout: 60_000 });
    await expect(progress).toHaveAttribute('data-loaded-count', count, { timeout: 90_000 });
    if (focused !== undefined) {
      await expect.poll(async () => {
        const heights = await frameHeights();
        const others = Object.entries(heights).filter(([id]) => id !== focused).map(([, height]) => height);
        return others.length > 0 && others.every((height) => heights[focused]! > height * 1.5);
      }).toBe(true);
    }
  };

  await page.goto('/m-histogram?renderer=webgpu&points=1000000&webgpuData=stream-local&subplot=signalValue');
  await expectStreamed('webgpu', '1000000', 'signalValue');
  for (const [option, resolved] of [[/^Auto/u, 'webgpu'], ['WebGL2', 'webgl2'], ['WebGPU', 'webgpu']] as const) {
    await rendererSwitch.getByRole('radio', { name: option }).click();
    await expectStreamed(resolved, '1000000', 'signalValue');
    expect(new URL(page.url()).searchParams.get('webgpuData')).toBe('stream-local');
  }

  await page.goto('/m-histogram?renderer=webgl2&webgpuData=stream-function');
  await expectStreamed('webgl2', '5000');
  await rendererSwitch.getByRole('radio', { name: 'WebGPU' }).click();
  await expectStreamed('webgpu', '5000');
  expect(errors).toEqual([]);
});

test('m-histogram streaming applies a theme change made while a renderer switch starts the new plot', async ({ page }) => {
  test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires a WebGPU adapter.');
  await gateWebgpuAdapter(page);
  await page.goto('/m-histogram?renderer=webgl2&theme=dark&webgpuData=stream-function&__e2ePreserveDrawingBuffer=1');
  const host = page.getByTestId('histogram-fast-route-host');
  await expect(host).toHaveAttribute('data-renderer', 'webgl2-histogram');
  await expect(host).toHaveAttribute('data-render-state', 'ready');
  const canvas = '[data-testid="histogram-fast-engine-canvas"]';
  await expect.poll(() => readCanvasCornerPixel(page, canvas)).toEqual(PLOT_DARK_BACKGROUND);

  // Streaming plots skip the regular re-apply on attach, so the change must still land.
  await page.evaluate(() => (window as unknown as E2eAdapterGate).__e2eHoldAdapter());
  await page.getByTestId('renderer-switch').getByRole('radio', { name: 'WebGPU', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as E2eAdapterGate).__e2eAdapterWaiting))
    .toBe(true);
  await chooseTheme(page, 'Light');
  await expect.poll(() => new URL(page.url()).searchParams.get('theme')).toBe('light');
  await page.evaluate(() => (window as unknown as E2eAdapterGate).__e2eReleaseAdapter());

  await expect(host).toHaveAttribute('data-renderer', 'webgpu-histogram');
  await expect(host).toHaveAttribute('data-render-state', 'ready', { timeout: 30_000 });
  await expect.poll(() => readCanvasCornerPixel(page, canvas)).toEqual(PLOT_LIGHT_BACKGROUND);
});

test('old m-histogram WebGPU URLs redirect to the shared route', async ({ page }) => {
  const gpu = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';
  await page.goto('/m-histogram-webgpu?theme=dark');
  await expect.poll(() => {
    const url = new URL(page.url());
    return `${url.pathname}?${[...url.searchParams].map(([key, value]) => `${key}=${value}`).sort().join('&')}`;
  }).toBe('/m-histogram?points=1000000&renderer=webgpu&theme=dark');
  const host = page.getByTestId('histogram-fast-route-host');
  await expect(host).toBeVisible();
  if (gpu) {
    // The old overview link had no generate=auto; the dataset still loads.
    await expect(host).toHaveAttribute('data-renderer', 'webgpu-histogram', { timeout: 60_000 });
    await expect(host).toHaveAttribute('data-render-state', 'ready', { timeout: 60_000 });
    await expect(page.locator('.histogram-fast-overlay-plot-frame')).not.toHaveCount(0);
  }

  await page.goto('/m-histogram-webgpu-fixture?theme=dark');
  await expect(page).toHaveURL(/\/m-histogram-fixture\?/u);
  expect(new URL(page.url()).searchParams.get('renderer')).toBe('webgpu');
  if (gpu) {
    await expect(page.getByTestId('histogram-fast-fixture-host'))
      .toHaveAttribute('data-renderer', 'webgpu-histogram');
  }
});

test('m-histogram reset viewport restores the full range in one action', async ({ page }) => {
  await page.goto(createHistogramUrl({}));
  await expect.poll(() =>
    page.evaluate(
      () => window.__histogramFastRouteStateTestHook?.()?.viewport ?? null,
    ),
  ).not.toBeNull();
  const initialViewport = await page.evaluate(
    () => window.__histogramFastRouteStateTestHook?.()?.viewport ?? null,
  );
  expect(initialViewport).not.toBeNull();

  const continuousFrame = page.locator('.histogram-fast-overlay-plot-frame').last();
  const frame = await continuousFrame.boundingBox();
  if (frame === null) throw new Error('Histogram plot frame is unavailable.');
  await page.mouse.move(
    frame.x + frame.width * 0.25,
    frame.y + frame.height * 0.35,
  );
  await page.mouse.down({ button: 'left' });
  await page.mouse.move(
    frame.x + frame.width * 0.75,
    frame.y + frame.height * 0.55,
    { steps: 8 },
  );
  await page.mouse.up({ button: 'left' });

  await expect.poll(async () => {
    const viewport = await page.evaluate(
      () => window.__histogramFastRouteStateTestHook?.()?.viewport ?? null,
    );
    return JSON.stringify(viewport);
  }).not.toBe(JSON.stringify(initialViewport));

  await page.getByTestId('histogram-fast-reset-viewport').click();
  await expect.poll(async () => {
    const viewport = await page.evaluate(
      () => window.__histogramFastRouteStateTestHook?.()?.viewport ?? null,
    );
    return JSON.stringify(viewport);
  }).toBe(JSON.stringify(initialViewport));
});

test('basic custom interactions expose selection hover and measurement hooks', async ({ page }) => {
  await page.goto(
    '/m-scatter?renderer=webgl2&mode=hover&axis=xy&__e2ePreserveDrawingBuffer=1&__e2eScatterFastSchemaDataset=1&__e2eScatterFastSchemaDataUrl=/data/scatter-fast-e2e.json&__e2eScatterFastSchemaUrl=/data/scatter-fast-e2e-schema.json&__e2eScatterFastHoverHook=1&__e2eScatterFastMeasurementHook=1',
  );
  await expect(page.getByTestId('scatter-fast-interaction-surface')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          typeof window.__scatterFastHoverTestHook?.getCurrentHover === 'function' &&
          typeof window.__scatterFastMeasurementTestHook?.getCurrent === 'function',
      ),
    )
    .toBe(true);

  await page.goto(
    '/m-parallel?__e2eParallelFastBrushHook=1&__e2eParallelFastDataset=/data/parallel-e2e.json',
  );
  await expect(page.getByTestId('parallel-fast-interaction-surface')).toBeVisible();
  await page.keyboard.press('Shift');
  const parallelPoint = await plotPoint(page, '[data-testid="parallel-fast-interaction-surface"]');
  await page.mouse.move(parallelPoint.x, parallelPoint.y);
  await expect(page.getByTestId('parallel-fast-axis-overlay')).toBeVisible();
  await page.keyboard.up('Shift');

  await page.goto(createHistogramUrl({ mode: 'select' }));
  const histogramPoint = await plotPoint(page, '.histogram-fast-overlay-plot-frame');
  await page.mouse.move(histogramPoint.x, histogramPoint.y);
  await expect
    .poll(() =>
      page.evaluate(() => window.__histogramFastRouteStateTestHook?.()?.recordCount ?? 0),
    )
    .toBeGreaterThan(0);
});

test('parallel inspection axis markers follow zoomed axis viewports', async ({ page }) => {
  await page.goto(
    '/m-parallel?__e2eParallelFastBrushHook=1&__e2eParallelFastDataset=/data/parallel-e2e.json',
  );
  await expect(page.getByTestId('parallel-fast-interaction-surface')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          typeof (
            window as typeof window & {
              __parallelFastPrototypeTestHooks?: {
                setAxisViewports?: unknown;
              };
            }
          ).__parallelFastPrototypeTestHooks?.setAxisViewports === 'function',
      ),
    )
    .toBe(true);

  await page.evaluate(() => {
    const hooks = (
      window as typeof window & {
        __parallelFastPrototypeTestHooks?: {
          inspectRecord: (recordId: string, axis: string) => void;
          setAxisViewports: (
            viewports: Record<string, { max: number; min: number }>,
          ) => void;
        };
      }
    ).__parallelFastPrototypeTestHooks;
    hooks?.setAxisViewports({ memoryUsage: { max: 70, min: 60 } });
    hooks?.inspectRecord('pc-000006', 'memoryUsage');
  });
  await expect
    .poll(() => new URL(page.url()).searchParams.get('pf.memoryUsage.min'))
    .toBe('60');
  expect(new URL(page.url()).searchParams.get('pf.memoryUsage.max')).toBe('70');
  await expect(page.getByTestId('parallel-viewport-status')).toHaveText(
    '1 axis adjusted',
  );
  await expect(page.getByTestId('parallel-reset-viewport')).toBeEnabled();

  const marker = page.locator(
    '[data-testid="parallel-fast-inspection-axis-marker"][data-axis="memoryUsage"]',
  );
  const label = page.locator(
    '[data-testid="parallel-fast-inspection-axis-label"][data-axis="memoryUsage"]',
  );
  await expect(marker).toBeVisible();
  await expect(label).toHaveAttribute('data-value-text', /63\.2/u);
  const normalizedViewportValue = (63.247 - 60) / (70 - 60);
  const expectedMarkerTop = (
    1 - (
      PARALLEL_AXIS_MIN_DISPLAY_VALUE +
      normalizedViewportValue * (
        PARALLEL_AXIS_MAX_DISPLAY_VALUE - PARALLEL_AXIS_MIN_DISPLAY_VALUE
      )
    )
  ) * 100;
  await expect
    .poll(async () => {
      const style = await marker.getAttribute('style');
      return Number.parseFloat(style?.match(/top:\s*([\d.]+)/u)?.[1] ?? 'NaN');
    })
    .toBeCloseTo(expectedMarkerTop, 3);

  await page.reload();
  const reloadedChart = page.getByTestId('parallel-fast-chart-layout');
  await expect(reloadedChart).toHaveAttribute('data-axis-viewport-count', '1');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          typeof (
            window as typeof window & {
              __parallelFastPrototypeTestHooks?: {
                inspectRecord?: unknown;
              };
            }
          ).__parallelFastPrototypeTestHooks?.inspectRecord === 'function',
      ),
    )
    .toBe(true);
  await page.evaluate(() => {
    (
      window as typeof window & {
        __parallelFastPrototypeTestHooks?: {
          inspectRecord: (recordId: string, axis: string) => void;
        };
      }
    ).__parallelFastPrototypeTestHooks?.inspectRecord('pc-000006', 'memoryUsage');
  });
  await expect(marker).toBeVisible();
  await expect
    .poll(async () => {
      const style = await marker.getAttribute('style');
      return Number.parseFloat(style?.match(/top:\s*([\d.]+)/u)?.[1] ?? 'NaN');
    })
    .toBeCloseTo(expectedMarkerTop, 3);

  await page.getByRole('button', { name: 'Reset viewport' }).click();
  await expect(reloadedChart).toHaveAttribute('data-axis-viewport-count', '0');
  await expect(page.getByTestId('parallel-viewport-status')).toHaveText(
    'All axes at full range',
  );
  await expect(page.getByTestId('parallel-reset-viewport')).toBeDisabled();
  await expect
    .poll(() => new URL(page.url()).searchParams.has('pf.memoryUsage.min'))
    .toBe(false);
  expect(new URL(page.url()).searchParams.has('pf.memoryUsage.max')).toBe(false);
});

test('m-scatter heatmap selection clears hover inspection', async ({ page }) => {
  await page.goto(
    '/m-scatter?renderer=webgl2&mode=select&axis=xy&viz=heatmap&heatBinPx=16&__e2ePreserveDrawingBuffer=1&__e2eScatterFastSchemaDataset=1&__e2eScatterFastSchemaDataUrl=/data/scatter-fast-e2e.json&__e2eScatterFastSchemaUrl=/data/scatter-fast-e2e-schema.json&__e2eScatterFastHoverHook=1&__e2eScatterFastSelectionHook=1&__e2eScatterFastRouteStateHook=1',
  );
  await expect(page.getByTestId('scatter-fast-interaction-surface')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__scatterFastRouteStateTestHook?.getVisualizationMode?.() ?? null,
      ),
    )
    .toBe('heatmap');
  await expect
    .poll(() =>
      page.getByTestId('scatter-fast-route-diagnostics').getAttribute('data-aggregate-status'),
    )
    .toBe('ready');

  await page.evaluate(() => {
    window.__scatterFastHoverTestHook?.setHoverSourceIndex(0);
  });
  await expect
    .poll(() =>
      page.evaluate(() => window.__scatterFastHoverTestHook?.getCurrentHover?.()?.point.sourceIndex),
    )
    .toBe(0);
  await expect(page.getByTestId('scatter-fast-cursor-tooltip')).toHaveCount(1);

  const point = await plotPoint(page, '[data-testid="scatter-fast-chart-shell"]');
  await page.mouse.move(point.x - 80, point.y - 40);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(point.x + 80, point.y + 40, { steps: 4 });
  await page.mouse.up({ button: 'right' });

  await expect
    .poll(() =>
      page.evaluate(() => window.__scatterFastSelectionTestHook?.getSelectedCount?.() ?? 0),
    )
    .toBeGreaterThan(0);
  await expect
    .poll(() =>
      page.evaluate(() => ({
        hover: window.__scatterFastHoverTestHook?.getCurrentHover?.() ?? null,
        sourceIndex: window.__scatterFastHoverTestHook?.getHoverSourceIndex?.() ?? null,
      })),
    )
    .toEqual({ hover: null, sourceIndex: null });
  await expect(page.getByTestId('scatter-fast-cursor-tooltip')).toHaveCount(0);
  await expect(page.getByTestId('scatter-fast-inspection-aggregate-heatmap')).toHaveCount(0);
});

function ensureData(fileName: string, args: readonly string[]): void {
  if (existsSync(`${dataDir}/${fileName}`)) {
    return;
  }
  execFileSync('pnpm', ['generate:data', '--', ...args], {
    stdio: 'inherit',
  });
}

function createHistogramUrl(options: {
  histMode?: 'bar';
  mode?: string;
  // These checks read the WebGL2 canvas. Auto would pick WebGPU on GPU runs.
  renderer?: 'auto' | 'webgl2' | 'webgpu';
  tables?: 'multi';
}): string {
  const params = new URLSearchParams({
    ...(options.renderer === 'auto' ? {} : { renderer: options.renderer ?? 'webgl2' }),
    __e2ePreserveDrawingBuffer: '1',
    __e2eScatterFastSchemaDataUrl: '/data/scatter-fast-e2e.json',
    __e2eScatterFastSchemaUrl: '/data/scatter-fast-e2e-schema.json',
  });
  if (options.tables === 'multi') {
    params.set('tables', 'multi');
    params.set('__e2eFastTableFixture', '/data/mixed-table-e2e.json');
  }
  if (options.histMode === 'bar') {
    params.set('histMode', 'bar');
  }
  if (options.mode !== undefined) {
    params.set('mode', options.mode);
  }
  return `/m-histogram?${params.toString()}`;
}

async function assertCanvasNonBlank(page: Page, selector: string): Promise<void> {
  await expect
    .poll(async () =>
      page.locator(selector).first().evaluate((canvas) => {
        const target = canvas as HTMLCanvasElement;
        const sample = document.createElement('canvas');
        sample.width = Math.max(1, target.width);
        sample.height = Math.max(1, target.height);
        const context = sample.getContext('2d', { willReadFrequently: true });
        if (context === null || target.width === 0 || target.height === 0) {
          return false;
        }
        context.drawImage(target, 0, 0);
        const data = context.getImageData(0, 0, sample.width, sample.height).data;
        for (let index = 3; index < data.length; index += 4) {
          if (data[index] !== 0) {
            return true;
          }
        }
        return false;
      }),
    )
    .toBe(true);
}

type E2eAdapterGate = {
  __e2eAdapterWaiting: boolean;
  __e2eHoldAdapter(): void;
  __e2eReleaseAdapter(): void;
};

/** Lets a test hold `navigator.gpu.requestAdapter` to keep WebGPU startup pending. */
async function gateWebgpuAdapter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const gpu = (navigator as Navigator & { gpu?: object }).gpu;
    if (gpu === undefined) return;
    const prototype = Object.getPrototypeOf(gpu) as { requestAdapter(...args: unknown[]): Promise<unknown> };
    const requestAdapter = prototype.requestAdapter;
    const gate = window as unknown as E2eAdapterGate;
    let held: Promise<void> | null = null;
    let release = () => {};
    gate.__e2eAdapterWaiting = false;
    gate.__e2eHoldAdapter = () => {
      held = new Promise((resolve) => { release = resolve; });
    };
    gate.__e2eReleaseAdapter = () => {
      held = null;
      gate.__e2eAdapterWaiting = false;
      release();
    };
    prototype.requestAdapter = async function (this: unknown, ...args: unknown[]) {
      if (held !== null) {
        gate.__e2eAdapterWaiting = true;
        await held;
      }
      return requestAdapter.apply(this, args);
    };
  });
}

const PLOT_DARK_BACKGROUND = [17, 17, 19];
const PLOT_LIGHT_BACKGROUND = [255, 255, 255];

/** Reads one composited pixel near the canvas corner, where the plot clears to its theme background. */
async function readCanvasCornerPixel(page: Page, selector: string): Promise<number[]> {
  const box = await page.locator(selector).first().boundingBox();
  if (box === null) return [];
  const png = await page.screenshot({
    animations: 'disabled',
    clip: { height: 1, width: 1, x: Math.round(box.x + 3), y: Math.round(box.y + 3) },
  });
  // A 1x1 8-bit RGB(A) PNG: the row's filter cannot change its only pixel.
  const colorType = png[25];
  const idat: Buffer[] = [];
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    if (png.toString('ascii', offset + 4, offset + 8) === 'IDAT') {
      idat.push(png.subarray(offset + 8, offset + 8 + length));
    }
    offset += length + 12;
  }
  const row = inflateSync(Buffer.concat(idat));
  expect(colorType === 2 || colorType === 6).toBe(true);
  return [row[1]!, row[2]!, row[3]!];
}

async function getCanvasPixelSignature(page: Page, selector: string): Promise<string> {
  // WebGPU textures are presented to the compositor and then discarded; a
  // later drawImage readback may be transparent even when the plot is visible.
  const pixels = await page.locator(selector).first().screenshot({ animations: 'disabled' });
  return createHash('sha256').update(pixels).digest('hex');
}

async function assertCanvasHasNonBackgroundPixels(page: Page, selector: string): Promise<void> {
  await expect
    .poll(async () =>
      page.locator(selector).first().evaluate((canvas) => {
        const target = canvas as HTMLCanvasElement;
        const sample = document.createElement('canvas');
        sample.width = Math.max(1, target.width);
        sample.height = Math.max(1, target.height);
        const context = sample.getContext('2d', { willReadFrequently: true });
        if (context === null || target.width === 0 || target.height === 0) {
          return 0;
        }
        context.drawImage(target, 0, 0);
        const data = context.getImageData(0, 0, sample.width, sample.height).data;
        let nonBackgroundPixels = 0;
        for (let index = 0; index < data.length; index += 4) {
          const red = data[index] ?? 0;
          const green = data[index + 1] ?? 0;
          const blue = data[index + 2] ?? 0;
          const alpha = data[index + 3] ?? 0;
          const lightBackground = red > 225 && green > 225 && blue > 225;
          if (alpha > 0 && !lightBackground) {
            nonBackgroundPixels += 1;
          }
        }
        return nonBackgroundPixels;
      }),
    )
    .toBeGreaterThan(1000);
}

async function plotPoint(
  page: Page,
  selector: string,
): Promise<{ x: number; y: number }> {
  const box = await page.locator(selector).first().boundingBox();
  expect(box).not.toBeNull();
  return {
    x: box!.x + box!.width / 2,
    y: box!.y + box!.height / 2,
  };
}

async function readHistogramState(page: Page): Promise<unknown> {
  return page.evaluate(() => window.__histogramFastRouteStateTestHook?.() ?? null);
}

async function openClientPipeline(panel: Locator): Promise<void> {
  // The client pipeline panel is collapsed by default in the demo sidebar.
  const disclosure = panel.locator('details.client-pipeline-disclosure');
  if ((await disclosure.getAttribute('open')) === null) {
    await disclosure.locator(':scope > summary').click();
  }
  await expect(disclosure).toHaveAttribute('open', '');
}
