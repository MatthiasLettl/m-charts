import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { PAGES } from '../../apps/demo/src/pageMeta.ts';
import { createStaticPages } from '../../apps/demo/staticPages.ts';

const read = (path: string) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
const site = 'https://m-charts.matthiaslettl.com';
const indexHtml = await read('apps/demo/index.html');
const files = createStaticPages(indexHtml);

// The start page's tags in index.html and pageMeta.ts agree.
assert.equal(files['index.html'], indexHtml);

const scatter = files['m-scatter/index.html']!;
assert.match(scatter, /<title>Scatter plot \(WebGL2 &amp; WebGPU\) — m-charts<\/title>/u);
assert.ok(scatter.includes(`<link rel="canonical" href="${site}/m-scatter" />`));
assert.ok(scatter.includes(`<meta property="og:url" content="${site}/m-scatter" />`));
assert.equal(scatter.split(PAGES['/m-scatter']!.description).length - 1, 3);
assert.ok(!scatter.includes('noindex'));

assert.ok(files['m-scatter-fixture/index.html']!.includes('<meta name="robots" content="noindex" />'));
assert.ok(files['404.html']!.includes('<meta name="robots" content="noindex" />'));
assert.ok(!files['404.html']!.includes('rel="canonical"'));

assert.deepEqual(
  [...files['sitemap.xml']!.matchAll(/<loc>(.*?)<\/loc>/gu)].map((match) => match[1]),
  [`${site}/`, `${site}/explorer`, `${site}/m-histogram`, `${site}/m-line`, `${site}/m-parallel`, `${site}/m-scatter`],
);

// Unknown URLs return 404, so every app route needs its own file or a rewrite to one.
const { rewrites } = JSON.parse(await read('vercel.json')) as {
  rewrites: { destination: string; source: string }[];
};
const app = await read('apps/demo/src/App.tsx');
const routes = [...app.matchAll(/\bpath="(\/[^"]*)"/gu)].map((match) => match[1]!);
assert.deepEqual(
  routes.toSorted(),
  [...Object.keys(PAGES), ...rewrites.map(({ source }) => source)].toSorted(),
);
for (const { destination } of rewrites) assert.ok(files[destination.slice(1)], destination);
