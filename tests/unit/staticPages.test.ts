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

// Every chart page has a picture of its own, in the size that index.html states and small enough for messengers.
const previews = Object.entries(PAGES).filter(([path]) => /^\/m-[a-z]+$/u.test(path)).map(([, { preview }]) => preview.image);
assert.equal(new Set([...previews, PAGES['/']!.preview.image]).size, previews.length + 1);
for (const [path, { noindex, preview: { alt, image } }] of Object.entries(PAGES)) {
  const html = files[path === '/' ? 'index.html' : `${path.slice(1)}/index.html`]!;
  assert.equal(html.split(`content="${site}${image}"`).length - 1, 2, path);
  assert.ok(html.includes(`<meta property="og:image:alt" content="${alt}" />`), path);
  if (noindex) continue;
  const jpeg = await readFile(new URL(`../../apps/demo/public${image}`, import.meta.url));
  assert.ok(jpeg.length < 300_000, image);
  // The frame header of a JPEG: marker, length, precision, height and width.
  const frame = jpeg.indexOf(Buffer.from([0xff, 0xc0]));
  assert.deepEqual([jpeg.readUInt16BE(frame + 7), jpeg.readUInt16BE(frame + 5)], [1200, 630], image);
}

assert.ok(files['m-scatter-fixture/index.html']!.includes('<meta name="robots" content="noindex" />'));
assert.ok(files['404.html']!.includes('<meta name="robots" content="noindex" />'));
assert.ok(!files['404.html']!.includes('rel="canonical"'));

assert.deepEqual(
  [...files['sitemap.xml']!.matchAll(/<loc>(.*?)<\/loc>/gu)].map((match) => match[1]),
  [`${site}/`, `${site}/explorer`, `${site}/lab`, `${site}/m-histogram`, `${site}/m-line`, `${site}/m-map`, `${site}/m-parallel`, `${site}/m-scatter`, `${site}/m-table`],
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
