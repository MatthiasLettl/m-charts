import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { build } from 'esbuild';
import { chromium, firefox, webkit } from '@playwright/test';
import type { StreamRequest } from '../tests/browser/streaming.browser.js';

/**
 * How fast a chart shows rows that arrive in batches, and whether the page answers meanwhile.
 *
 *   pnpm benchmark:streaming --charts scatter,line --renderers webgpu --rows 25000000 --batch 262144
 *   pnpm benchmark:streaming --batch 1000 --rows 2000000 --first 1000000     many small batches behind many rows
 *   pnpm benchmark:streaming --pace 10000000 --rows 25000000 --gestures      zooming and hovering while rows arrive
 *   pnpm benchmark:streaming --first 5000000 --rows 6000000 --pace 500000 --selected 100000    with selected rows
 *   pnpm benchmark:streaming --first 25000000 --rows 25200000 --batch 10000 --steps    one small batch after the other, each until it shows
 *   pnpm benchmark:streaming --styled --gestures --pace 5000000              with filters, formulas and a look for every row
 *   pnpm benchmark:streaming --charts scatter --linked histogram,parallel --pace 5000000     with a selection in each of the linked charts
 *   pnpm benchmark:streaming --charts scatter --looks bubble --places 200     40,000 places that all rows share
 *   pnpm benchmark:streaming --charts histogram --compact --rows 1000000000   with 8 and 16 bits per value, for a billion rows
 *   pnpm benchmark:streaming --server --pace 5000000 --batch 65536           from a server on this computer
 *
 * `doneMs` is the time until all rows show, `blockedMs` the longest time in which the page did not answer.
 */
const list = (name: string, fallback: string) => {
  const index = process.argv.indexOf(`--${name}`);
  return (index < 0 ? fallback : process.argv[index + 1] ?? fallback).split(',');
};
const isSet = (name: string) => process.argv.includes(`--${name}`);
const number = (name: string) => isSet(name) ? { [name]: Number(list(name, '0')[0]) } : {};

/** The functions that take the most time on the page, without what they call. */
function summarize({ nodes, samples = [], timeDeltas = [] }: { nodes: { callFrame: { functionName: string; lineNumber: number }; children?: number[]; id: number }[]; samples?: number[]; timeDeltas?: number[] }) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const parent = new Map(nodes.flatMap((node) => (node.children ?? []).map((child) => [child, node.id] as const)));
  const times = new Map<string, number>();
  samples.forEach((id, index) => {
    const names: string[] = [];
    for (let at: number | undefined = id; at !== undefined && names.length < Number(list('depth', '4')[0]); at = parent.get(at)) {
      const { functionName, lineNumber } = byId.get(at)!.callFrame;
      if (functionName !== '(root)') names.push(`${functionName || 'anonymous'}:${lineNumber + 1}`);
    }
    const name = names.join(' < ');
    times.set(name, (times.get(name) ?? 0) + timeDeltas[index]! / 1000);
  });
  return [...times].filter(([name]) => !name.startsWith('(idle)') && !name.startsWith('(program)')).sort((a, b) => b[1] - a[1]).slice(0, 25)
    .map(([name, ms]) => ({ ms: Math.round(ms), name }));
}

const { outputFiles } = await build({
  alias: { '@matthiaslettl/m-charts': `${process.cwd()}/packages/m-charts/src/index.ts` },
  bundle: true, entryPoints: ['tests/browser/streaming.browser.ts'], format: 'iife', globalName: 'benchmark', write: false,
});
const html = `<!doctype html><style>body{margin:0}</style><div id="host"></div><script>${outputFiles[0]!.text.replaceAll('</script', '<\\/script')}</script>`;
/** Blocks with the same few random numbers, each block with one column after the other. */
async function sendRows(query: URLSearchParams, response: ServerResponse) {
  const [batch, pace, rows] = ['batch', 'pace', 'rows'].map((name) => Number(query.get(name) ?? 0)) as [number, number, number];
  const block = Buffer.from(Float32Array.from({ length: batch * 3 }, Math.random).buffer);
  const startedAt = performance.now();
  for (let sent = 0; sent < rows && !response.destroyed; sent += batch) {
    const waitMs = pace > 0 ? startedAt + sent / pace * 1000 - performance.now() : 0;
    if (waitMs > 1) await new Promise((resolve) => setTimeout(resolve, waitMs));
    const count = Math.min(batch, rows - sent);
    const bytes = count === batch ? block : Buffer.concat([0, 1, 2].map((column) => block.subarray(column * batch * 4, (column * batch + count) * 4)));
    if (!response.write(bytes)) {
      // Lets go of the event that does not come.
      const waiting = new AbortController();
      await Promise.race([once(response, 'drain', waiting), once(response, 'close', waiting)]).finally(() => waiting.abort());
    }
  }
  response.end();
}

const server = createServer((request, response) => {
  const { pathname, searchParams } = new URL(request.url!, 'http://localhost');
  if (pathname === '/rows') return void sendRows(searchParams, response);
  response.setHeader('content-type', 'text/html; charset=utf-8');
  response.end(html);
}).listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
const launch = {
  chromium: () => chromium.launch({
    args: [
      '--enable-unsafe-webgpu', '--enable-precise-memory-info',
      ...(process.platform === 'linux' ? ['--enable-features=Vulkan', '--use-angle=vulkan'] : []),
    ],
    channel: 'chromium',
  }),
  firefox: () => firefox.launch({ firefoxUserPrefs: { 'dom.webgpu.enabled': true }, headless: !isSet('headed') }),
  webkit: () => webkit.launch(),
};
const results: Record<string, object> = {};
try {
  for (const name of list('browsers', 'chromium') as (keyof typeof launch)[]) {
    for (const chart of list('charts', 'scatter,histogram,parallel,line,map,table') as StreamRequest['chart'][]) {
      for (const look of chart === 'scatter' || chart === 'table' ? list('looks', 'points') : ['points']) {
        // A table draws without a GPU API.
        for (const renderer of chart === 'table' ? ['webgl2'] : list('renderers', 'webgpu,webgl2')) {
          for (const rows of list('rows', '10000000')) {
            for (const batch of list('batch', '262144')) {
              // Every case gets a fresh browser, so that the memory of the last one is free again.
              const browser = await launch[name]();
              try {
                const page = await browser.newPage({ deviceScaleFactor: Number(list('dpr', '1')[0]), viewport: { height: 900, width: 1300 } });
                page.on('pageerror', (error) => console.error(error.message));
                await page.goto(url);
                const session = isSet('profile') ? await page.context().newCDPSession(page) : undefined;
                await session?.send('Profiler.enable');
                await session?.send('Profiler.start');
                const request = {
                  batch: Number(batch), chart, compact: isSet('compact'), gestures: isSet('gestures'), isCounted: !isSet('uncounted'), look, renderer, rows: Number(rows), ...number('first'), ...number('pace'), ...number('places'), ...number('selected'), steps: isSet('steps'), styled: isSet('styled'),
                  ...(isSet('linked') && { linked: list('linked', '') }), ...(isSet('server') && { url: `${url}rows` }),
                } as StreamRequest;
                let timer: NodeJS.Timeout | undefined;
                const result = await Promise.race([
                  page.evaluate((options) =>
                    (globalThis as unknown as { benchmark: typeof import('../tests/browser/streaming.browser.js') }).benchmark.measureStream(options), request),
                  new Promise<never>((_, reject) => {
                    timer = setTimeout(reject, Number(list('limit', '60')[0]) * 1000, new Error('Takes too long.'));
                  }),
                ]).catch((error: Error) => ({ error: error.message.split('\n')[0] })).finally(() => clearTimeout(timer));
                if (session) console.table(summarize((await session.send('Profiler.stop')).profile));
                results[[name, chart, ...(look === 'points' ? [] : [look]), renderer, rows, batch].join(' ')] = result;
                if (!isSet('table')) console.log(JSON.stringify({ browser: name, ...request, ...result }));
              } finally {
                await browser.close();
              }
            }
          }
        }
      }
    }
  }
  if (isSet('table')) console.table(results);
} finally {
  server.close();
}
