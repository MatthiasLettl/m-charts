import { readFile } from 'node:fs/promises';

import { expect, test, type Page, type Response } from '@playwright/test';

import type { createBasemapMap } from '../../apps/demo/src/routes/map/basemaps.ts';
import { ZURICH, type ArchiveKind } from '../../apps/demo/src/routes/map/zurich.ts';
import { mapWithLeaf, serveArchives } from './archiveServer.ts';
import { answerMapTiles } from './basemapTiles.ts';

const renderers = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1' ? ['webgl2', 'webgpu'] : ['webgl2'];
const source = (page: Page, name: string) => page.getByTestId('map-source').getByRole('button', { name, exact: true }).click();
const credits = (page: Page) => page.locator('.maplibregl-ctrl-attrib');
const files: ArchiveKind[] = ['map', 'aerial', 'terrain'];
const privateName = 'my local file.pmtiles';
// Keep these independent of the UI so a swapped provider URL fails the test.
const WORLD_URLS = {
  map: 'https://tiles.jasontally.com/basemap.pmtiles',
  aerial: 'https://download.mapterhorn.com/imagery/planet.pmtiles',
  terrain: 'https://download.mapterhorn.com/planet.pmtiles',
};

test.use({ actionTimeout: 10_000 });
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(4000));
});

/** Observe MapLibre's public queries without adding a test API to the demo. */
async function observeMap(page: Page) {
  type Background = Awaited<ReturnType<typeof createBasemapMap>>;
  return page.evaluateHandle(async () => {
    const module = performance.getEntriesByType('resource').find(({ name }) => name.includes('/maplibre-gl.js?'))!;
    const { Map } = await import(module.name);
    const prototype: Background = Map.prototype;
    const setStyle = prototype.setStyle;
    const state: { map?: Background } = {};
    prototype.setStyle = function (...args) {
      state.map = this;
      prototype.setStyle = setStyle;
      return setStyle.apply(this, args);
    };
    return state;
  });
}

/** Count colours in the actual background between the controls and the legend. */
async function imageColours(page: Page) {
  const box = (await page.getByTestId('map-route-host').boundingBox())!;
  const png = await page.screenshot({ clip: {
    x: box.x + box.width / 2 - 100, y: box.y + box.height / 2 - 80, width: 200, height: 160,
  } });
  return page.evaluate(async (data) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, image.height);
    return new Set(new Uint32Array(pixels.data.buffer)).size;
  }, png.toString('base64'));
}

function checkRanges(responses: Response[], kinds: ArchiveKind[]) {
  expect(new Set(responses.map((response) => new URL(response.url()).pathname))).toEqual(new Set(kinds.map((kind) => ZURICH[kind].path)));
  for (const kind of kinds) {
    const { bytes, path } = ZURICH[kind];
    const chunks = responses.filter((response) => new URL(response.url()).pathname === path);
    expect(chunks.length).toBeGreaterThan(1);
    let sum = 0;
    for (const chunk of chunks) {
      const range = chunk.request().headers().range;
      expect(range).toMatch(/^bytes=\d+-\d+$/u);
      expect(chunk.status()).toBe(206);
      expect(chunk.headers()['content-range']).toBe(`${range.replace('=', ' ')}/${bytes}`);
      sum += Number(chunk.headers()['content-length']);
    }
    expect(sum).toBeGreaterThan(16_384);
    expect(sum).toBeLessThan(bytes);
  }
  responses.length = 0;
}

for (const renderer of renderers) {
  test(`${renderer} streams just the chosen archives and reopens the downloads without a network map`, async ({ page }) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on('pageerror', ({ message }) => errors.push(message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    const online = await answerMapTiles(page);
    const ranges: Response[] = [];
    page.on('response', (response) => { if (response.url().endsWith('.pmtiles')) ranges.push(response); });
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto(`/m-map?renderer=${renderer}`);
    const host = page.getByTestId('map-route-host');
    await expect(host).toHaveAttribute('data-renderer', `${renderer}-map`, { timeout: 40_000 });
    await expect(page.getByRole('heading', { name: 'Map source' })).toBeVisible();
    await expect(credits(page)).toContainText('VersaTiles');
    expect(online.length).toBeGreaterThan(0);
    expect(ranges).toEqual([]);

    const view = await observeMap(page);
    const requests: string[] = [];
    const origin = new URL(page.url()).origin;
    page.on('request', (r) => {
      if (/^https?:/u.test(r.url()) && (r.method() !== 'GET' || new URL(r.url()).origin !== origin ||
        r.url().includes('.pmtiles') || r.url().includes('local-') || r.postData() !== null)) requests.push(r.url());
    });
    const city = () => view.evaluate(({ map }) => map?.getLayer('cities') && map.queryRenderedFeatures({ layers: ['cities'] })
      .some((feature) => feature.properties.name === 'Zürich'));
    const elevation = () => view.evaluate(({ map }) => map?.queryTerrainElevation([8.55, 47.46]) ?? 0);
    await source(page, 'Demo files');
    await expect.poll(city).toBe(true);
    await expect(credits(page)).toContainText('OpenStreetMap');
    await expect.poll(() => view.evaluate(({ map }) => map?.areTilesLoaded())).toBe(true);
    checkRanges(ranges, ['map']);
    const terrain = page.getByRole('checkbox', { name: /Terrain/u });
    await terrain.check();
    await expect.poll(elevation).toBeGreaterThan(400);
    await expect.poll(() => view.evaluate(({ map }) => map?.areTilesLoaded())).toBe(true);
    checkRanges(ranges, ['terrain']);
    await terrain.uncheck();
    await expect(credits(page)).not.toContainText('Mapterhorn');
    await expect.poll(city).toBe(true);
    expect(ranges).toEqual([]);
    await page.getByTestId('archive-basemap').getByRole('button', { name: 'Aerial imagery' }).click();
    await expect(credits(page)).toContainText('©swisstopo');
    await expect.poll(() => imageColours(page)).toBeGreaterThan(2000);
    checkRanges(ranges, ['aerial']);
    await page.getByTestId('map-approach').click();
    await expect.poll(() => new URL(page.url()).searchParams.get('map')).toContain(',177,51');
    await expect.poll(elevation).toBeGreaterThan(400);
    expect(await elevation()).toBeLessThan(450);
    await expect(credits(page)).toContainText('Mapterhorn');
    checkRanges(ranges, ['aerial', 'terrain']);
    expect(requests.every((url) => new URL(url).origin === origin && url.endsWith('.pmtiles'))).toBe(true);

    await page.getByText('Download demo files').click();
    await expect(page.getByText('open it under “Your sources”')).toBeVisible();
    const downloads = new Map<ArchiveKind, Buffer>();
    for (const kind of files) {
      const downloading = page.waitForEvent('download');
      const link = page.getByTestId(`download-${kind}`);
      await expect(link).toContainText((ZURICH[kind].bytes / 1e6).toFixed(2));
      await link.click();
      const download = await downloading;
      expect(download.suggestedFilename()).toBe(`zurich-${kind}.pmtiles`);
      const bytes = await readFile(await download.path());
      expect(bytes.length).toBe(ZURICH[kind].bytes);
      downloads.set(kind, bytes);
    }

    await source(page, 'Your sources');
    requests.length = 0;
    const positions = page.getByRole('checkbox', { name: 'Positions' });
    await expect(positions).not.toBeChecked();
    await expect(page.locator('.interaction-guide')).not.toContainText('Frankfurt');
    // Identical file names are common when selecting from different folders.
    for (const kind of files) {
      await page.getByTestId(`local-${kind}`).setInputFiles({ buffer: downloads.get(kind)!, mimeType: 'application/octet-stream', name: privateName });
      if (kind === 'map') await expect.poll(city).toBe(true);
      if (kind === 'aerial') {
        await expect(credits(page)).toContainText('©swisstopo');
        await expect.poll(() => imageColours(page)).toBeGreaterThan(2000);
      }
    }
    // Keep an active DEM and its attribution across a change of background.
    await page.getByTestId('archive-basemap').getByRole('button', { name: 'Protomaps' }).click();
    await terrain.check();
    await expect.poll(elevation).toBeGreaterThan(400);
    await page.getByTestId('map-approach').click();
    await expect.poll(() => view.evaluate(({ map }) => Math.round(map!.getPitch()))).toBe(51);
    await expect(credits(page)).toContainText('Mapterhorn');
    await expect(credits(page)).toContainText('VersaTiles');
    const newDem = withMetadata(downloads.get('terrain')!, { tile_schema: 'rgba', attribution: 'My elevation · Mapterhorn' });
    await page.getByTestId('local-terrain').setInputFiles({ buffer: newDem, mimeType: 'application/octet-stream', name: privateName });
    await expect(credits(page)).toContainText('My elevation');
    await expect.poll(elevation).toBeGreaterThan(400);
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await expect.poll(() => view.evaluate(({ map }) => map!.getZoom())).toBeGreaterThan(13.5);
    expect(new URL(page.url()).searchParams.has('map')).toBe(false);
    expect(requests).toEqual([]);
    // Keep an explicit layer edit after the approach.
    await page.getByRole('checkbox', { name: 'Headings' }).check();
    await source(page, 'Map service');
    await expect(page.getByRole('checkbox', { name: 'Headings' })).toBeChecked();
    await expect(page.locator('.interaction-guide')).toContainText('Frankfurt');
    await expect(credits(page)).toContainText('VersaTiles © OpenStreetMap');
    await expect.poll(() => view.evaluate(({ map }) => map!.getZoom())).toBeLessThan(3);
    expect(errors).toEqual([]);
  });
}

test.describe('vector maps on a phone', () => {
  test.use({ deviceScaleFactor: 2.25, hasTouch: true, isMobile: true, viewport: { height: 747, width: 398 } });

  test('tilts directly into terrain without losing edge tiles and keeps relief in 2D', async ({ page }) => {
    await page.setViewportSize({ width: 398, height: 858 });
    await page.goto('/m-map?source=zurich&lang=de&theme=dark');
    await expect(credits(page)).toContainText('OpenStreetMap', { timeout: 40_000 });
    await expect.poll(() => imageColours(page)).toBeGreaterThan(1000);
    const state = await observeMap(page);
    const terrain = page.getByRole('checkbox', { name: /Gelände/u });
    const pitch = () => state.evaluate(({ map }) => map?.areTilesLoaded() && Math.round(map.getPitch()));
    await page.getByRole('button', { name: 'Zur 3D-Ansicht wechseln' }).click();
    await expect.poll(pitch).toBe(50);
    await expect(terrain).toBeChecked();
    await expect.poll(() => state.evaluate(({ map }) => map!.queryTerrainElevation([8.55, 47.46]) ?? 0)).toBeGreaterThan(400);
    await page.getByRole('button', { name: 'Zur 2D-Ansicht wechseln' }).click();
    await expect.poll(pitch).toBe(0);
    const relief = () => state.evaluate(({ map }) =>
      map?.getStyle()?.layers.filter(({ type }) => type === 'color-relief' || type === 'hillshade').map(({ type }) => type));
    expect(await relief()).toEqual(['color-relief', 'hillshade']);
    await page.getByTestId('archive-basemap').getByRole('button', { name: 'Luftbild' }).click();
    await expect(credits(page)).toContainText('VersaTiles');
    expect(await relief()).toEqual([]);
    await expect(terrain).toBeChecked();
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('draws Zürich when the standalone MapLibre worker cannot be fetched', async ({ page }) => {
    // The attribution and flight paths appear even if only the archive header loads.
    await page.route('**/maplibre-gl-worker*.mjs', (route) => route.abort());
    const ranges: Response[] = [];
    page.on('response', (response) => { if (response.url().endsWith('.pmtiles')) ranges.push(response); });
    await page.goto('/m-map?source=zurich&lang=de&theme=dark');
    await expect(credits(page)).toContainText('OpenStreetMap', { timeout: 40_000 });
    await expect.poll(() => imageColours(page)).toBeGreaterThan(1000);
    checkRanges(ranges, ['map']);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
});

/** Replace only the uncompressed metadata in a copy of an example. */
function withMetadata(data: Buffer, metadata: object) {
  const copy = Buffer.from(data);
  const bytes = Buffer.from(JSON.stringify(metadata));
  const offset = Number(copy.readBigUInt64LE(24));
  expect(bytes.length).toBeLessThan(Number(copy.readBigUInt64LE(32)));
  copy.writeBigUInt64LE(BigInt(bytes.length), 32);
  bytes.copy(copy, offset);
  return copy;
}

const example = (kind: ArchiveKind) => readFile(`apps/demo/public${ZURICH[kind].path}`);

test('world suggestions only fill the address and keep the view across different maximum zooms', async ({ page }) => {
  // Serve small real tiles at the suggested addresses. Never contact a provider in CI.
  const shared = { attribution: '<a href="https://mapterhorn.com/attribution">© Mapterhorn</a>' };
  const data = {
    map: await example('map'),
    aerial: withMetadata(await example('aerial'), shared),
    terrain: withMetadata(await example('terrain'), shared),
  };
  data.map[101] = 15; // Protomaps goes to z15, imagery to z13.
  const requests = new Set<string>();
  await page.route(/^https:\/\//u, async (route) => {
    const url = route.request().url();
    requests.add(url);
    const kind = files.find((key) => WORLD_URLS[key] === url);
    const range = /^bytes=(\d+)-(\d+)$/u.exec(route.request().headers().range ?? '');
    if (!kind || !range) return route.abort();
    const bytes = data[kind];
    const start = Number(range[1]);
    const end = Math.min(Number(range[2]), bytes.length - 1);
    await route.fulfill({
      status: 206, body: bytes.subarray(start, end + 1),
      headers: { 'Access-Control-Allow-Origin': '*', 'Content-Range': `bytes ${start}-${end}/${bytes.length}` },
    });
  });
  await page.goto('/m-map?source=local&renderer=webgl2');
  await expect(page.getByTestId('map-route-host')).toHaveAttribute('data-render-state', 'ready', { timeout: 40_000 });
  const state = await observeMap(page);
  const providers = { map: 'Protomaps · Jason Tally', aerial: 'Mapterhorn Imagery', terrain: 'Mapterhorn Terrain' };
  const labels = { map: 'Basemap', aerial: 'Aerial imagery', terrain: 'Elevation' };
  const layer = (kind: ArchiveKind) => page.getByRole('group', { name: labels[kind], exact: true });
  for (const kind of files) {
    const row = layer(kind);
    await row.getByRole('button', { name: `Enter URL for ${labels[kind]}` }).click();
    await row.getByRole('button', { name: new RegExp(providers[kind], 'u') }).click();
    await expect(row.getByRole('textbox')).toHaveValue(WORLD_URLS[kind]);
    await expect(row.getByRole('textbox')).toBeFocused();
  }
  expect(requests.size).toBe(0);
  const open = async (kind: ArchiveKind) => {
    await layer(kind).getByRole('button', { name: 'Open' }).click();
    await expect(layer(kind).getByRole('textbox')).toHaveCount(0);
    await expect(credits(page)).toContainText(providers[kind]);
    await expect.poll(() => state.evaluate(({ map }) => map?.loaded())).toBe(true);
  };
  await open('map');
  await expect(credits(page).getByRole('link', { name: /OpenStreetMap/u })).toHaveAttribute('href', 'https://www.openstreetmap.org/copyright');
  expect([...requests]).toEqual([WORLD_URLS.map]);
  const zoom = () => state.evaluate(({ map }) => map!.getZoom());
  const start = await zoom();
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(zoom).toBeCloseTo(start + 1);
  await open('aerial');
  expect(await zoom()).toBeCloseTo(start + 1);
  expect(await state.evaluate(({ map }) => map!.getMaxZoom())).toBe(16);
  await expect(credits(page)).not.toContainText('OpenStreetMap');
  await expect(credits(page).getByRole('link', { name: /Copernicus/u })).toHaveAttribute('href', '/world-sources.txt');
  await layer('terrain').getByRole('button', { name: 'Open' }).click();
  await page.getByRole('checkbox', { name: /Terrain/u }).check();
  await expect(credits(page).getByRole('link', { name: 'Mapterhorn Terrain' })).toHaveAttribute('href', 'https://mapterhorn.com/attribution/');
  await page.getByTestId('archive-basemap').getByRole('button', { name: 'Protomaps' }).click();
  await expect(credits(page)).toContainText('Jason Tally');
  await expect(credits(page)).not.toContainText('Imagery');
  expect(await zoom()).toBeCloseTo(start + 1);
  expect(await state.evaluate(({ map }) => map!.getMaxZoom())).toBe(18);
  expect(requests).toEqual(new Set(Object.values(WORLD_URLS)));
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('opens remote archives on demand and mixes them with files without sharing the address or view', async ({ page }) => {
  const server = await serveArchives();
  try {
    await page.context().addCookies([{ url: server.origin, name: 'visitor', value: 'private' }]);
    const responses: Response[] = [];
    page.on('response', (r) => { if (r.url().startsWith(server.origin)) responses.push(r); });
    await page.goto('/m-map?source=local&renderer=webgl2');
    const host = page.getByTestId('map-route-host');
    await expect(host).toHaveAttribute('data-render-state', 'ready', { timeout: 40_000 });
    const state = await observeMap(page);
    const open = async (kind: ArchiveKind, name: string, query = '') => {
      await page.getByRole('button', { name: `Enter URL for ${name}` }).click();
      const field = page.getByRole('textbox', { name: `URL for ${name}` });
      await expect(field).toBeFocused();
      await field.fill(`${server.origin}${ZURICH[kind].path}${query}`);
      if (kind === 'map') expect(server.requests).toEqual([]);
      await field.press('Enter');
      await expect(field).toHaveCount(0);
    };
    const loaded = () => state.evaluate(({ map }) => map?.loaded() && map.areTilesLoaded());
    await open('map', 'Basemap', '?token=for-this-tab');
    await expect(credits(page)).toContainText('OpenStreetMap');
    await expect.poll(loaded).toBe(true);
    await expect.poll(() => state.evaluate(({ map }) => map!.queryRenderedFeatures({ layers: ['cities'] })
      .some((feature) => feature.properties.name === 'Zürich'))).toBe(true);
    expect(server.requests.every((url) => url.endsWith('?token=for-this-tab'))).toBe(true);
    checkRanges(responses, ['map']);
    await open('aerial', 'Aerial imagery', '?hidden');
    await expect(credits(page)).toContainText('swisstopo');
    await expect.poll(loaded).toBe(true);
    await expect.poll(() => imageColours(page)).toBeGreaterThan(2000);
    checkRanges(responses, ['aerial']);
    await page.getByTestId('local-map').setInputFiles(`apps/demo/public${ZURICH.map.path}`);
    await expect(credits(page)).toContainText('OpenStreetMap');
    await expect.poll(loaded).toBe(true);
    await open('terrain', 'Elevation');
    await page.getByRole('button', { name: 'Switch to 3D' }).click();
    await expect.poll(() => state.evaluate(({ map }) => Math.round(map!.getPitch()))).toBe(50);
    await expect.poll(() => state.evaluate(({ map }) => map!.queryTerrainElevation([8.55, 47.46]) ?? 0)).toBeGreaterThan(400);
    await expect.poll(loaded).toBe(true);
    expect(responses.length).toBeGreaterThan(2);
    expect(responses.every((response) => response.url().endsWith(ZURICH.terrain.path) && response.status() === 206)).toBe(true);
    expect(new URL(page.url()).searchParams.has('map')).toBe(false);
    expect(page.url()).not.toContain('for-this-tab');
    await page.getByRole('button', { name: 'Remove URL for Elevation' }).click();
    await expect(page.getByRole('button', { name: 'Enter URL for Elevation' })).toBeFocused();
    await expect(credits(page)).not.toContainText('Mapterhorn');
    await page.getByRole('button', { name: 'Switch to 2D' }).click();
    await expect.poll(() => state.evaluate(({ map }) => map!.getPitch())).toBe(0);
    await expect(page.getByRole('button', { name: 'Switch to 3D' })).toHaveCount(0);
    const count = server.requests.length;
    await page.reload();
    await expect(host).toHaveAttribute('data-render-state', 'ready');
    await expect(page.getByText('Open a basemap or aerial image', { exact: false })).toBeVisible();
    expect(server.requests).toHaveLength(count);
  } finally { server.close(); }
});

test('retries a remote directory after a temporary outage', async ({ page }) => {
  const { data, start } = await mapWithLeaf();
  let offline = true;
  let version = '"original"';
  let headers = 0;
  let leafReads = 0;
  await page.route('**/region.pmtiles', (route) => {
    const [from, to] = route.request().headers().range.slice(6).split('-').map(Number);
    if (from === 0) headers++;
    if (from === start) leafReads++;
    if (offline && from === start) return route.fulfill({ status: 503 });
    return route.fulfill({
      status: 206, headers: { 'Content-Range': `bytes ${from}-${to}/${data.length}`, ETag: version },
      body: data.subarray(from, to + 1),
    });
  });
  await page.goto('/m-map?source=local');
  await expect(page.getByTestId('map-route-host')).toHaveAttribute('data-render-state', 'ready', { timeout: 40_000 });
  const state = await observeMap(page);
  await page.getByRole('button', { name: 'Enter URL for Basemap' }).click();
  const field = page.getByTestId('url-map');
  await field.fill(new URL('/region.pmtiles', page.url()).href);
  await field.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Some map data could not be read.');
  await expect.poll(() => state.evaluate(({ map }) => map?.areTilesLoaded())).toBe(true);
  offline = false;
  // A retry may recover the same archive, but cannot open a different one.
  version = '"replacement"';
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => headers).toBe(2);
  await expect(page.getByRole('alert')).toContainText('open its URL again');
  version = '"original"';
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => state.evaluate(({ map }) => map?.queryRenderedFeatures({ layers: ['cities'] })
    .some((feature) => feature.properties.name === 'Zürich'))).toBe(true);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(leafReads).toBe(2);
});

test('keeps a working map on a URL error and cancels superseded downloads', async ({ page }) => {
  const server = await serveArchives();
  try {
    await page.goto('/m-map?source=local&lang=de');
    await page.getByTestId('local-map').setInputFiles(`apps/demo/public${ZURICH.map.path}`);
    await expect(credits(page)).toContainText('OpenStreetMap', { timeout: 40_000 });
    const toggle = page.getByRole('button', { name: 'URL eingeben für Grundkarte' });
    await toggle.click();
    const field = page.getByTestId('url-map');
    const submit = async (url: string) => {
      await field.fill(url);
      await page.getByRole('button', { name: 'Öffnen', exact: true }).click();
    };
    await submit('file:///example.pmtiles');
    await expect(page.getByRole('alert')).toContainText('HTTPS');
    expect(server.requests).toEqual([]);
    const url = server.origin + ZURICH.map.path;
    for (const [mode, error] of [
      ['private', 'CORS'], ['tilejson', 'direkten Link'], ['whole', 'Teilabrufe'], ['wrong', 'Teilabrufe'], ['changed', 'geändert'],
    ] as const) {
      await submit(`${url}?${mode}`);
      await expect(page.getByRole('alert')).toContainText(error);
      await expect(credits(page)).toContainText('OpenStreetMap');
    }
    await expect.poll(() => server.cancelled).toContain('whole');
    await submit(server.origin + ZURICH.aerial.path);
    await expect(page.getByRole('alert')).toContainText('Protomaps-v4-Archiv');
    await submit(`${url}?slow`);
    await expect.poll(() => server.requests.at(-1)).toContain('?slow');
    await field.press('Escape');
    await expect(toggle).toBeFocused();
    await expect.poll(() => server.cancelled).toContain('slow');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(credits(page)).toContainText('OpenStreetMap');
  } finally { server.close(); }
});

function outsideZurich(data: Buffer) {
  const copy = Buffer.from(data);
  copy.writeInt32LE(-1230000000, 102); // west and east, in 10⁻⁷ degrees
  copy.writeInt32LE(-1220000000, 110);
  return copy;
}

test.describe('local files on a phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { height: 844, width: 390 } });

  test('keeps working files on error, checks layer types and ignores URLs in metadata', async ({ baseURL, page }) => {
    test.setTimeout(60_000);
    const external: string[] = [];
    page.on('request', (r) => {
      if (/^https?:/u.test(r.url()) && (r.method() !== 'GET' || new URL(r.url()).origin !== baseURL ||
        r.url().endsWith('.pmtiles'))) external.push(r.url());
    });
    const set = (kind: ArchiveKind, buffer: Buffer) => page.getByTestId(`local-${kind}`).setInputFiles({
      buffer, mimeType: 'application/octet-stream', name: `${'Z'.repeat(90)}.pmtiles`,
    });
    await page.goto('/m-map?source=local&lang=de&theme=dark&renderer=webgl2');
    await expect(page.getByTestId('map-route-host')).toHaveAttribute('data-render-state', 'ready', { timeout: 40_000 });
    await expect(page.getByRole('heading', { name: 'Kartenquelle' })).toBeVisible();
    const sources = page.getByRole('group', { name: 'Kartenquelle' }).getByRole('button');
    await expect(sources).toHaveText(['Kartendienst', 'Demo-Dateien', 'Eigene Quellen']);
    // Leave the bottom half free for the on-screen keyboard and browser controls.
    await page.getByRole('button', { name: 'URL eingeben für Höhenmodell' }).tap();
    const suggestion = page.getByRole('button', { name: /Mapterhorn Terrain.*URL einsetzen/u });
    await expect.poll(() => suggestion.evaluate((b) => b.getBoundingClientRect().bottom / innerHeight)).toBeLessThan(0.5);
    // The suggestion can still be tappable when the sticky header covers the field.
    const field = page.getByTestId('url-terrain');
    await field.evaluate((input) => window.scrollBy(0, input.getBoundingClientRect().top - 28));
    await suggestion.tap();
    await expect(field).toHaveValue(WORLD_URLS.terrain);
    await expect(field).toBeInViewport({ ratio: 1 });
    await expect.poll(() => field.evaluate((input) =>
      input.getBoundingClientRect().top >= document.querySelector('header')!.getBoundingClientRect().bottom)).toBe(true);
    await field.press('Escape');
    const vector = await example('map');
    const aerial = await example('aerial');
    const terrain = await example('terrain');
    await set('map', vector);
    await expect(credits(page)).toContainText('OpenStreetMap');
    await set('map', vector.subarray(0, 17000));
    await expect(page.getByRole('alert')).toContainText('Archiv nicht lesbar');
    await set('map', withMetadata(vector, { vector_layers: [{ id: 'roads', fields: { class: 'String' } }] }));
    await expect(page.getByRole('alert')).toContainText('Protomaps-v4-Archiv');
    await expect(credits(page)).toContainText('OpenStreetMap');
    await set('map', vector);
    await expect(page.getByRole('alert')).toHaveCount(0);
    // The Zurich flight only applies while the selected map covers Zurich.
    await set('aerial', aerial);
    await set('terrain', terrain);
    await expect(page.getByTestId('map-approach')).toBeVisible();
    await set('map', outsideZurich(vector));
    await expect(page.getByTestId('map-approach')).toHaveCount(0);
    await page.getByRole('button', { name: 'Datei entfernen für Luftbild' }).click();
    await expect(page.getByRole('button', { name: 'Datei wählen für Luftbild' })).toBeFocused();
    await set('map', vector);
    await set('terrain', aerial);
    await expect(page.getByRole('alert')).toContainText('Terrarium');
    await set('terrain', withMetadata(terrain, { tile_schema: 'dem/mapbox', attribution: 'Mapterhorn' }));
    await expect(page.getByRole('alert')).toContainText('Terrarium');
    await set('terrain', outsideZurich(terrain));
    await expect(page.getByRole('alert')).toContainText('unterschiedliche Gebiete');
    await expect(page.getByRole('checkbox', { name: /Gelände/u })).toBeDisabled();
    await set('terrain', terrain);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await set('aerial', terrain);
    await expect(page.getByRole('alert')).toContainText('PNG, JPEG oder WebP');
    await set('aerial', withMetadata(terrain, { tile_schema: 'terrarium' }));
    await expect(page.getByRole('alert')).toContainText('PNG, JPEG oder WebP');
    await expect(page.getByRole('button', { name: 'Datei entfernen für Luftbild' })).toHaveCount(0);
    // Both Mapterhorn planet archives credit the same provider without an encoding tag.
    const shared = { attribution: '© Mapterhorn' };
    await set('aerial', withMetadata(terrain, shared));
    await expect(page.getByRole('alert')).toContainText('PNG, JPEG oder WebP');
    await set('aerial', withMetadata(aerial, { ...shared, tile_schema: 'dem/mapbox' }));
    await expect(page.getByRole('alert')).toContainText('PNG, JPEG oder WebP');
    await set('aerial', withMetadata(aerial, shared));
    await expect(page.getByRole('button', { name: 'Datei entfernen für Luftbild' })).toBeVisible();
    await set('terrain', withMetadata(aerial, shared));
    await expect(page.getByRole('alert')).toContainText('Terrarium');
    await set('terrain', withMetadata(terrain, shared));
    await expect(page.getByRole('alert')).toHaveCount(0);
    const url = 'https://example.invalid/tile';
    await set('aerial', withMetadata(aerial, { attribution: `<img src="${url}"/>My images`, tiles: [url] }));
    await expect(credits(page)).toContainText('My images');
    await expect(credits(page).locator('img')).toHaveCount(0);
    await page.getByRole('checkbox', { name: /Gelände/u }).check();
    await expect(credits(page)).toContainText('Mapterhorn');
    for (const width of [320, 390, 800]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      expect(await sources.evaluateAll((buttons) => buttons.every((button) => button.scrollWidth <= button.clientWidth))).toBe(true);
      const legend = (await page.getByTestId('map-legend').boundingBox())!;
      expect((await credits(page).boundingBox())!.y).toBeGreaterThanOrEqual(legend.y + legend.height);
    }
    await page.getByRole('button', { name: 'Datei entfernen für Luftbild' }).click();
    await expect(credits(page)).toContainText('OpenStreetMap');
    await expect(page.getByTestId('archive-basemap')).toHaveCount(0);
    // Changing the flights remounts the plot, but should not discard a file.
    await page.getByTestId('map-dataset').getByRole('button', { name: 'Streaming' }).click();
    await expect(page.getByTestId('map-dataset').getByRole('button', { name: 'Streaming' })).toHaveAttribute('aria-pressed', 'true');
    await expect(credits(page)).toContainText('OpenStreetMap', { timeout: 20_000 });
    await page.reload();
    await expect(page.getByText('Öffne eine Grundkarte', { exact: false })).toBeVisible({ timeout: 20_000 });
    expect(external).toEqual([]);
  });
});

test('remembers the display before the approach when changing flight datasets', async ({ page }) => {
  await page.goto('/m-map?renderer=webgl2&source=zurich');
  const positions = page.getByRole('checkbox', { name: 'Positions' });
  const dataset = page.getByTestId('map-dataset');
  await expect(page.getByTestId('map-approach')).toBeEnabled({ timeout: 40_000 });
  await page.getByTestId('map-approach').click();
  await expect.poll(() => new URL(page.url()).searchParams.get('map')).toContain(',177,51');
  await dataset.getByRole('button', { name: 'Streaming' }).click();
  await expect(positions).toBeDisabled();
  await source(page, 'Your sources');
  await expect(positions).toBeChecked();
  await dataset.getByRole('button', { name: 'One day of flights' }).click();
  await expect(positions).toBeEnabled();
  await source(page, 'Demo files');
  await expect(positions).not.toBeChecked();
  await expect(page.getByTestId('map-heights').getByRole('button', { name: 'Ground' })).toHaveAttribute('aria-pressed', 'true');
});

test('a later approach cannot change the display of an earlier history entry', async ({ page }) => {
  await page.goto('/m-map?renderer=webgl2&source=zurich&webgpuData=stream-local');
  const dataset = page.getByTestId('map-dataset');
  const heights = page.getByTestId('map-heights');
  await dataset.getByRole('button', { name: 'One day of flights' }).click();
  await heights.getByRole('button', { name: 'Real' }).click();
  await page.getByTestId('map-approach').click();
  await expect.poll(() => new URL(page.url()).searchParams.get('map')).toContain(',177,51');
  await page.goBack();
  await expect(dataset.getByRole('button', { name: 'Streaming' })).toHaveAttribute('aria-pressed', 'true');
  await dataset.getByRole('button', { name: 'One day of flights' }).click();
  await source(page, 'Your sources');
  await expect(heights.getByRole('button', { name: 'Ground' })).toHaveAttribute('aria-pressed', 'true');
});

test('keeps archive errors visible, retries and limits the view to the region', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 846 });
  await page.goto('/m-map?renderer=webgl2&source=zurich');
  await expect(credits(page)).toContainText('OpenStreetMap', { timeout: 40_000 });
  const state = await observeMap(page);
  await page.route('**/zurich-terrain.pmtiles', (route) => route.fulfill({ status: 404 }));
  await page.getByRole('checkbox', { name: /Terrain/u }).check();
  await expect(page.getByRole('alert')).toContainText('Some map data could not be read.');
  await expect.poll(() => state.evaluate(({ map }) => map?.isSourceLoaded('base'))).toBe(true);
  await page.unroute('**/zurich-terrain.pmtiles');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  // A hillshade alone can look convincing even if the 3D surface has no data at this zoom.
  await expect.poll(() => state.evaluate(({ map }) => map?.queryTerrainElevation([8.49, 47.35]) ?? 0)).toBeGreaterThan(800);
  const city = await state.evaluate(({ map }) => map!.queryTerrainElevation([8.546, 47.375]));
  expect(city).toBeGreaterThan(400);
  expect(city).toBeLessThan(450);
  expect(await state.evaluate(({ map }) => {
    map!.jumpTo({ center: [-73, 41], zoom: 2 });
    return map!.getMaxBounds()!.contains(map!.getCenter()) && map!.getZoom() >= 11;
  })).toBe(true);
  // The far corners of a tilted view can show empty space beyond the extract.
  const outside = await state.evaluate(({ map }) => {
    map!.jumpTo({ center: [8.55, 47.43], zoom: 11, bearing: 45, pitch: 55 });
    const view = map!.getBounds();
    const area = map!.getMaxBounds()!;
    return Math.max(area.getWest() - view.getWest(), view.getEast() - area.getEast(),
      area.getSouth() - view.getSouth(), view.getNorth() - area.getNorth());
  });
  expect(outside).toBeLessThan(0.0001);
});
