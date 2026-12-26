import { spawn } from 'node:child_process';
import { chromium, type Browser, type Page } from '@playwright/test';

/**
 * What a visitor of the demo waits for, measured on the built pages.
 *
 *   pnpm benchmark:demo
 *   pnpm benchmark:demo --pages scatter-10m,explorer --renderers webgpu
 *   pnpm benchmark:demo --url https://m-charts.matthiaslettl.com
 *
 * A recording of the page tells when the chart is there: `firstMs` is when most of the last picture shows, and
 * `doneMs` when nothing changes any more. `blockedMs` is the longest time in which the page did not answer.
 * Every page opens twice, `again` is the second visit, with everything the first one stored.
 */
const list = (name: string, fallback: string) => {
  const index = process.argv.indexOf(`--${name}`);
  return (index < 0 ? fallback : process.argv[index + 1] ?? fallback).split(',');
};

const pages: Record<string, string> = {
  'scatter-1m': '/m-scatter?points=1000000&generate=auto',
  'scatter-10m': '/m-scatter?points=10000000&generate=auto',
  'scatter-25m': '/m-scatter?points=25000000&generate=auto',
  'histogram-1m': '/m-histogram?points=1000000&generate=auto',
  'histogram-10m': '/m-histogram?points=10000000&generate=auto',
  'histogram-25m': '/m-histogram?points=25000000&generate=auto',
  'parallel-1m': '/m-parallel?points=1000000&generate=auto',
  'parallel-10m': '/m-parallel?points=10000000&generate=auto',
  'parallel-25m': '/m-parallel?points=25000000&generate=auto',
  'line-1m': '/m-line?points=1000000',
  'line-10m': '/m-line?points=10000000',
  'line-25m': '/m-line?points=25000000',
  'map-1m': '/m-map?points=1000000&basemap=none',
  'map-10m': '/m-map?points=10000000&basemap=none',
  'map-25m': '/m-map?points=25000000&basemap=none',
  'table-1m': '/m-table?points=1000000',
  'table-10m': '/m-table?points=10000000',
  'table-25m': '/m-table?points=25000000',
  explorer: '/explorer',
  'explorer-5m': '/explorer?points=5000000',
  'explorer-wind': '/explorer?sample=wind',
  'explorer-flights': '/explorer?sample=flights',
  ...Object.fromEntries(['galaxy', 'word', 'lines', 'globe', 'stream', 'rules', 'wall'].map((name) => [`lab-${name}`, `/lab?experiment=${name}`])),
};

const port = Number(process.env.M_CHARTS_E2E_PORT ?? 5186);
const given = list('url', '')[0];
const url = given || `http://127.0.0.1:${port}`;
const server = given ? undefined : spawn('pnpm', ['--filter', '@m-charts/demo', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { detached: true, stdio: 'ignore' });
if (!given) {
  for (let tries = 0; ; tries++) {
    if (await fetch(url).then((response) => response.ok, () => false)) break;
    if (tries > 100) throw new Error('The preview did not start. Run `pnpm build` first.');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

interface Frame { readonly atMs: number; readonly data: string }

/** Opens the page and records it until it rests for `restMs`. */
async function record(page: Page, target: string, restMs = 1200, limitMs = 60_000) {
  const session = await page.context().newCDPSession(page);
  const frames: Frame[] = [];
  let start = 0;
  let lastChange = Date.now();
  session.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    if (frames.at(-1)?.data !== data) {
      frames.push({ atMs: metadata.timestamp! * 1000 - start, data });
      lastChange = Date.now();
    }
    void session.send('Page.screencastFrameAck', { sessionId }).catch(() => undefined);
  });
  await page.goto('about:blank');
  await session.send('Page.startScreencast', { everyNthFrame: 1, format: 'jpeg', maxHeight: 450, maxWidth: 720, quality: 60 });
  start = Date.now();
  await page.goto(target, { waitUntil: 'commit' });
  while (Date.now() - start < limitMs) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const loading = await page.evaluate(() => (window as unknown as { loading: { last: number; longest: number } }).loading.last).catch(() => 0);
    // While the page is blocked or a worker counts, the picture rests as well.
    const busy = await page.evaluate(() => document.querySelector('[role="progressbar"],[aria-busy="true"],progress') !== null).catch(() => true);
    if (!busy && loading > 0 && Date.now() - lastChange > restMs) break;
  }
  const blocked = await page.evaluate(() => (window as unknown as { loading: { longest: number; total: number } }).loading);
  await session.send('Page.stopScreencast');
  await session.detach();
  return { blocked, frames: frames.filter(({ atMs }) => atMs >= 0) };
}

/** Difference of every frame to the last one, 1 for the emptiest. */
async function compare(browser: Browser, frames: readonly Frame[]) {
  const page = await browser.newPage();
  const differences = await page.evaluate(async (pictures) => {
    const read = async (data: string) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${data}`)).blob());
      const context = new OffscreenCanvas(180, 112).getContext('2d', { willReadFrequently: true })!;
      context.drawImage(bitmap, 0, 0, 180, 112);
      return context.getImageData(0, 0, 180, 112).data;
    };
    const last = await read(pictures.at(-1)!);
    const result: number[] = [];
    for (const picture of pictures) {
      const pixels = await read(picture);
      let sum = 0;
      for (let i = 0; i < pixels.length; i++) sum += Math.abs(pixels[i]! - last[i]!) > 12 ? 1 : 0;
      result.push(sum / pixels.length);
    }
    return result;
  }, frames.map(({ data }) => data));
  await page.close();
  return differences;
}

const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu'], channel: 'chromium', headless: true });
try {
  for (const name of list('pages', Object.keys(pages).join(','))) {
    for (const renderer of list('renderers', 'webgpu,webgl2')) {
      const context = await browser.newContext({ deviceScaleFactor: Number(list('dpr', '2')[0]), viewport: { height: 900, width: 1440 } });
      const throttle = Number(list('slow', '1')[0]);
      try {
        for (const visit of list('visits', 'first,again')) {
          const page = await context.newPage();
          await page.addInitScript(() => {
            const loading = { last: 0, longest: 0, total: 0 };
            Object.assign(window, { loading });
            let last = performance.now();
            const channel = new MessageChannel();
            channel.port1.onmessage = () => {
              const now = performance.now();
              const pause = now - last;
              loading.longest = Math.max(loading.longest, pause);
              if (pause > 50) loading.total += pause;
              last = loading.last = now;
              setTimeout(() => channel.port2.postMessage(0), 4);
            };
            channel.port2.postMessage(0);
          });
          if (throttle > 1) await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: throttle });
          const errors: string[] = [];
          page.on('pageerror', (error) => errors.push(error.message));
          const path = pages[name]!;
          const { blocked, frames } = await record(page, `${url}${path}${path.includes('?') ? '&' : '?'}renderer=${renderer}`);
          const differences = await compare(browser, frames);
          const most = Math.max(...differences);
          const first = differences.findIndex((difference) => difference < most * 0.35);
          let done = differences.length - 1;
          while (done > 0 && differences[done - 1]! < 0.004) done--;
          console.log(JSON.stringify({
            page: name, renderer, visit,
            firstMs: Math.round(frames[first]!.atMs), doneMs: Math.round(frames[done]!.atMs),
            blockedMs: Math.round(blocked.longest), blockedTotalMs: Math.round(blocked.total), frames: frames.length,
            ...(errors.length > 0 && { errors }),
          }));
          const shots = list('shots', '')[0];
          if (shots) await page.screenshot({ path: `${shots}/${name}-${renderer}-${visit}.png` });
          await page.close();
        }
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
  if (server?.pid) process.kill(-server.pid);
}
