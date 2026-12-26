import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { build } from 'esbuild';
import { chromium, firefox, webkit, type BrowserType } from '@playwright/test';
import type { InteractionRequest } from '../tests/browser/interactionPerformance.browser.js';

/**
 * Frames per second while a view moves, in each browser of Playwright.
 *
 *   pnpm benchmark:interaction --browsers firefox --charts scatter --rows 1000000,5000000
 *   pnpm benchmark:interaction --charts line --lines 1,1000 --rows 1000000,25000000
 *   pnpm benchmark:interaction --charts scatter --looks heatmap,bubble --rows 10000000
 *   pnpm benchmark:interaction --charts parallel --axes 2,8 --rows 10000000
 *   pnpm benchmark:interaction --charts map --lines 0,10000 --rows 1000000,25000000
 *   pnpm benchmark:interaction --charts table --looks text,colors,elements,overview --rows 1000000,25000000
 *
 * `--motion zoom` also changes the scale of scatter plots, lines and maps, so that the last picture is not enough.
 * A map draws points with `--lines 0`, and otherwise that many paths. Headless Firefox on Linux has no GPU. Pass --headed there, with a display.
 */
const list = (name: string, fallback: string) => {
  const index = process.argv.indexOf(`--${name}`);
  return (index < 0 ? fallback : process.argv[index + 1] ?? fallback).split(',');
};

const browsers: Record<string, () => ReturnType<BrowserType['launch']>> = {
  chromium: () => chromium.launch({
    args: ['--enable-unsafe-webgpu', ...(process.platform === 'linux' ? ['--enable-features=Vulkan', '--use-angle=vulkan'] : [])],
    channel: 'chromium',
  }),
  firefox: () => firefox.launch({
    firefoxUserPrefs: { 'dom.webgpu.enabled': true },
    headless: !process.argv.includes('--headed'),
  }),
  webkit: () => webkit.launch(),
};

const { outputFiles } = await build({
  bundle: true, entryPoints: ['tests/browser/interactionPerformance.browser.ts'],
  format: 'iife', globalName: 'benchmark', write: false,
});
const page = `<!doctype html><style>body{margin:0}#host{height:800px;width:1200px}</style><div id="host"></div><script>${
  outputFiles[0]!.text.replaceAll('</script', '<\\/script')}</script>`;
const server = createServer((_, response) => {
  response.setHeader('content-type', 'text/html; charset=utf-8');
  response.end(page);
}).listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

try {
  for (const name of list('browsers', 'chromium,firefox,webkit')) {
    const browser = await browsers[name]!();
    try {
      for (const chart of list('charts', 'scatter')) {
        // A table draws without a GPU API.
        for (const renderer of chart === 'table' ? ['webgl2'] : list('renderers', 'webgl2,webgpu')) {
          // The lines, axes or looks to measure at each number of rows.
          const [option, variants] = chart === 'line' ? ['lines', list('lines', '1')] : chart === 'map' ? ['lines', list('lines', '0,10000')]
            : chart === 'parallel' ? ['axes', list('axes', '2')] : chart === 'histogram' ? ['lines', ['1']]
              : ['look', list('looks', chart === 'table' ? 'text' : 'points')] as const;
          for (const [rows, variant] of list('rows', '1000000,5000000').flatMap((rows) => variants.map((variant) => [rows, variant]))) {
            const tab = await browser.newPage({ deviceScaleFactor: 1, viewport: { height: 800, width: 1200 } });
            await tab.goto(url);
            const request = { chart, renderer, [option]: option === 'look' ? variant : Number(variant), motion: list('motion', 'drag')[0], rows: Number(rows), seconds: Number(list('seconds', '3')[0]) } as InteractionRequest;
            const result = await tab.evaluate((options) =>
              (globalThis as unknown as { benchmark: typeof import('../tests/browser/interactionPerformance.browser.js') })
                .benchmark.measureInteraction(options), request)
              .catch((error: Error) => ({ ...request, error: error.message.split('\n')[0] }));
            console.log(JSON.stringify({ browser: `${name} ${browser.version()}`, ...result }));
            await tab.close();
          }
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  server.close();
}
