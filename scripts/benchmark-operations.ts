import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { build } from 'esbuild';
import { chromium, firefox, webkit } from '@playwright/test';

/**
 * How long each step of working with a chart takes: starting, zooming, selecting, filtering, coloring, linking.
 *
 *   pnpm benchmark:operations --charts scatter,linked --renderers webgpu --rows 10000000
 *   pnpm benchmark:operations --charts scatter --modes heatmap,bubble --rows 100000000
 *   pnpm benchmark:operations --charts map --modes points,path,tracks
 *   pnpm benchmark:operations --charts line --modes points,series,unsorted
 *
 * `--shared` puts the columns into shared memory on a page that is isolated from other origins, so that all cores can test rows.
 * `--styled` gives every row its own color, size, shape, opacity and direction, and adds three filters and two formulas.
 * `--profile` lists the functions that take the most time, and `--profile --step brushFirst` only those of one step.
 * `firstMs` is the time until the first picture, `doneMs` until the last one, `blockedMs` the longest time in which the page did not answer.
 */
const list = (name: string, fallback: string) => {
  const index = process.argv.indexOf(`--${name}`);
  return (index < 0 ? fallback : process.argv[index + 1] ?? fallback).split(',');
};
/** The functions that take the most time on the page, without what they call. */
function summarize({ nodes, samples = [], timeDeltas = [] }: { nodes: { callFrame: { functionName: string; lineNumber: number }; children?: number[]; id: number }[]; samples?: number[]; timeDeltas?: number[] }) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const parent = new Map(nodes.flatMap((node) => (node.children ?? []).map((child) => [child, node.id] as const)));
  const times = new Map<string, number>();
  samples.forEach((id, index) => {
    const names: string[] = [];
    for (let at: number | undefined = id; at !== undefined && names.length < 4; at = parent.get(at)) {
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
  bundle: true, entryPoints: ['tests/browser/operations.browser.ts'], format: 'iife', globalName: 'benchmark', write: false,
});
const html = `<!doctype html><style>body{margin:0}</style><div id="host"></div><script>${outputFiles[0]!.text.replaceAll('</script', '<\\/script')}</script>`;
const isShared = process.argv.includes('--shared');
const server = createServer((_, response) => {
  if (isShared) response.setHeader('cross-origin-opener-policy', 'same-origin').setHeader('cross-origin-embedder-policy', 'require-corp');
  response.setHeader('content-type', 'text/html; charset=utf-8');
  response.end(html);
}).listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
const launch = {
  chromium: () => chromium.launch({
    args: ['--enable-unsafe-webgpu', ...(process.platform === 'linux' ? ['--enable-features=Vulkan', '--use-angle=vulkan'] : [])], channel: 'chromium',
  }),
  firefox: () => firefox.launch({ firefoxUserPrefs: { 'dom.webgpu.enabled': true }, headless: !process.argv.includes('--headed') }),
  webkit: () => webkit.launch(),
};
try {
  for (const name of list('browsers', 'chromium') as (keyof typeof launch)[]) {
    for (const chart of list('charts', 'scatter,histogram,parallel,linked')) {
      for (const mode of ['line', 'map', 'scatter'].includes(chart) ? list('modes', 'points') : ['points']) {
        for (const renderer of list('renderers', 'webgpu,webgl2')) {
          for (const rows of list('rows', '10000000')) {
            // Every case gets a fresh browser, so that the memory of the last one is free again.
            const browser = await launch[name]();
            try {
              const page = await browser.newPage({ deviceScaleFactor: Number(list('dpr', '1')[0]), viewport: { height: 900, width: 1300 } });
              page.on('pageerror', (error) => console.error(error.message));
              await page.goto(url);
              const session = process.argv.includes('--profile') ? await page.context().newCDPSession(page) : undefined;
              await session?.send('Profiler.enable');
              const [step] = list('step', '');
              if (session && step === '') await session.send('Profiler.start');
              if (session && step !== '') {
                await page.exposeFunction('profileStep', async (name: string, isStart: boolean) => {
                  if (name !== step) return;
                  if (isStart) await session.send('Profiler.start');
                  else console.table(summarize((await session.send('Profiler.stop')).profile));
                });
              }
              const result = await page.evaluate(([chart, renderer, rows, mode, shared, limit, styled]) =>
                (globalThis as unknown as { benchmark: typeof import('../tests/browser/operations.browser.js') })
                  .benchmark.measureOperations(chart as never, renderer as never, Number(rows), mode as never, shared === 'shared', limit === '' ? {} : { previewRowLimit: Number(limit) }, styled === 'styled'),
              [chart, renderer, rows, mode, isShared ? 'shared' : '', list('preview-limit', '')[0]!, process.argv.includes('--styled') ? 'styled' : ''])
                .catch((error: Error) => ({ error: error.message.split('\n')[0] }));
              if (session && step === '') console.table(summarize((await session.send('Profiler.stop')).profile));
              if (process.argv.includes('--table')) {
                console.log(`\n${name} ${chart} ${mode} ${renderer} ${rows}`);
                console.table(result);
              } else console.log(JSON.stringify({ browser: name, chart, mode, renderer, rows: Number(rows), shared: isShared, styled: process.argv.includes('--styled'), ...result }));
            } finally {
              await browser.close();
            }
          }
        }
      }
    }
  }
} finally {
  server.close();
}
