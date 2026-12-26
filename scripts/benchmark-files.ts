import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, extname, resolve } from 'node:path';
import { chromium, firefox, webkit } from '@playwright/test';

/**
 * How long the explorer takes to open a CSV or Parquet file, measured on the built demo.
 *
 *   node scripts/benchmark-files.ts --files rides.csv,rides.parquet
 *   node scripts/benchmark-files.ts --files rides.csv --browsers chromium,firefox,webkit --isolated no,yes
 *
 * `firstMs` is when all charts show rows of the file, for large files a sample of them, `readMs` when the page has all rows, and `doneMs` when all
 * charts show them. `blockedMs` is the longest time in which the page did not answer. With `--isolated yes` the
 * server sends the headers that allow SharedArrayBuffer. `--dist` measures another build.
 */
const list = (name: string, fallback: string) => {
  const index = process.argv.indexOf(`--${name}`);
  return (index < 0 ? fallback : process.argv[index + 1] ?? fallback).split(',').filter(Boolean);
};

const dist = resolve(list('dist', resolve(import.meta.dirname, '../apps/demo/dist'))[0]!);
const types: Record<string, string> = {
  '.css': 'text/css', '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm',
};
const serve = async (isIsolated: boolean) => {
  const server = createServer(async (request, response) => {
    const path = resolve(dist, `.${new URL(request.url!, 'http://localhost').pathname}`);
    const isFile = path.startsWith(dist) && await stat(path).then((entry) => entry.isFile(), () => false);
    const file = isFile ? path : resolve(dist, 'index.html');
    response.writeHead(200, {
      'content-type': types[extname(file)] ?? 'application/octet-stream',
      ...(isIsolated && { 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-opener-policy': 'same-origin' }),
    });
    createReadStream(file).pipe(response);
  });
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
  return { close: () => server.close(), url: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
};

const files = list('files', '').map((file) => resolve(file));
for (const isolated of list('isolated', 'no')) {
  const server = await serve(isolated === 'yes');
  for (const name of list('browsers', 'chromium')) {
    const browser = name === 'chromium' ? await chromium.launch({ args: ['--enable-unsafe-webgpu'], channel: 'chromium' })
      : await { firefox, webkit }[name as 'firefox' | 'webkit'].launch();
    try {
      for (const renderer of list('renderers', 'webgl2')) {
        for (const file of files) {
          for (let run = 0; run < Number(list('runs', '3')[0]); run += 1) {
            const context = await browser.newContext({ deviceScaleFactor: 2, viewport: { height: 900, width: 1440 } });
            const page = await context.newPage();
            const errors: string[] = [];
            page.on('pageerror', ({ message }) => errors.push(message));
            page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
            await page.addInitScript(() => {
              const times = { done: 0, first: 0, longest: 0, read: 0, start: 0 };
              Object.assign(window, { times });
              document.addEventListener('change', ({ target }) => {
                if ((target as HTMLInputElement).type === 'file') times.start = last = performance.now();
              }, true);
              let last = 0;
              const channel = new MessageChannel();
              channel.port1.onmessage = () => {
                const now = performance.now();
                if (times.start > 0 && times.done === 0) {
                  times.longest = Math.max(times.longest, now - last);
                  // Charts of a sample cover those of a large file at first.
                  const charts = [...document.querySelectorAll('main')].map((main) => main.dataset.charts === 'ready');
                  const hasFile = document.querySelector('[data-testid="explorer-file"]') !== null;
                  const isReading = document.querySelector('progress') !== null;
                  if (times.first === 0 && hasFile && charts.includes(true)) times.first = now;
                  if (times.read === 0 && hasFile && !isReading) times.read = now;
                  if (hasFile && !isReading && charts.length === 1 && charts[0] && !document.querySelector('[inert]')) times.done = now;
                }
                last = now;
                setTimeout(() => channel.port2.postMessage(0), 1);
              };
              channel.port2.postMessage(0);
            });
            await page.goto(`${server.url}/explorer?points=10000&renderer=${renderer}`);
            await page.locator('main[data-charts="ready"]').waitFor();
            await page.waitForTimeout(300);
            await page.locator('input[type="file"]').setInputFiles(file);
            await page.waitForFunction(() => (window as unknown as { times: { done: number } }).times.done > 0
              || document.querySelector('[role="alert"]') !== null, undefined, { polling: 100, timeout: 110_000 });
            const { done, first, longest, read, start } = await page.evaluate(() =>
              (window as unknown as { times: Record<'done' | 'first' | 'longest' | 'read' | 'start', number> }).times);
            const shots = list('shots', '')[0];
            if (shots) await page.screenshot({ path: `${shots}/${basename(file)}-${name}.png` });
            console.log(JSON.stringify({
              file: basename(file), browser: name, renderer, isolated, firstMs: Math.round(first - start), readMs: Math.round(read - start),
              doneMs: Math.round(done - start), blockedMs: Math.round(longest),
              rows: (await page.getByTestId('linked-count').innerText()).replaceAll('\n', ' '), ...(errors.length > 0 && { errors }),
            }));
            await context.close();
          }
        }
      }
    } finally {
      await browser.close();
    }
  }
  server.close();
}
