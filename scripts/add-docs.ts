// Puts the built documentation below `/docs` of the built demo, so that one
// deployment serves both. `llms.txt` is also where agents look for it: at the root.
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SITE_URL } from '../apps/demo/src/pageMeta.ts';

const site = 'apps/demo/dist';
const docs = 'apps/docs/dist';
cpSync(docs, join(site, 'docs'), { recursive: true });
cpSync(join(docs, 'llms.txt'), join(site, 'llms.txt'));
const robots = join(site, 'robots.txt');
writeFileSync(robots, `${readFileSync(robots, 'utf8')}Sitemap: ${SITE_URL}/docs/sitemap-index.xml\n`);
