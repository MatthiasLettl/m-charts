// Records that German pages match their English pages again:
//   pnpm docs:translated guides/scatter guides/lines
import { writeFileSync } from 'node:fs';
import { SLUGS } from '../pages.ts';
import { hashText, pagePath, readPage } from './pages.ts';

const slugs = process.argv.slice(2).filter((argument) => argument !== '--');
if (!slugs.length) throw new Error('Name the pages, for example guides/scatter.');
for (const slug of slugs) {
  if (!SLUGS.includes(slug)) throw new Error(`There is no page ${slug}.`);
  const page = readPage('de', slug);
  const source = `source: ${hashText(readPage('en', slug).text)}`;
  const text = page.source ? page.text.replace(/^source: .*$/mu, source) : page.text.replace(/\n---\n/u, `\n${source}\n---\n`);
  writeFileSync(pagePath('de', slug), text);
}
console.log(`Up to date: ${slugs.join(', ')}`);
