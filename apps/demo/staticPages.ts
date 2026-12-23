import { NOT_FOUND_TITLE, PAGES, SITE_URL } from './src/pageMeta.ts';

/**
 * Turns the built `index.html` into one HTML file per page, so crawlers and link
 * previews read each page's own tags without running JavaScript. Unknown URLs
 * get `404.html`, which Vercel serves with status 404.
 */
export function createStaticPages(indexHtml: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const [path, { description, noindex = false, preview, title }] of Object.entries(PAGES)) {
    const url = `${SITE_URL}${path}`;
    let html = replaceTag(indexHtml, /(<title>)[^<]*(<)/u, title);
    html = replaceTag(html, /(<link rel="canonical" href=")[^"]*(")/u, url);
    html = replaceTag(html, /(<meta property="og:url" content=")[^"]*(")/u, url);
    for (const name of ['property="og:title"', 'name="twitter:title"']) {
      html = replaceTag(html, new RegExp(`(<meta ${name} content=")[^"]*(")`, 'u'), title);
    }
    for (const name of ['name="description"', 'property="og:description"', 'name="twitter:description"']) {
      html = replaceTag(html, new RegExp(`(<meta ${name} content=")[^"]*(")`, 'u'), description);
    }
    for (const name of ['property="og:image"', 'name="twitter:image"']) {
      html = replaceTag(html, new RegExp(`(<meta ${name} content=")[^"]*(")`, 'u'), `${SITE_URL}${preview.image}`);
    }
    html = replaceTag(html, /(<meta property="og:image:alt" content=")[^"]*(")/u, preview.alt);
    files[path === '/' ? 'index.html' : `${path.slice(1)}/index.html`] = noindex ? addNoindex(html) : html;
  }
  files['404.html'] = addNoindex(
    replaceTag(indexHtml, /(<title>)[^<]*(<)/u, NOT_FOUND_TITLE)
      .replace(/\s*<link rel="canonical"[^>]*>/u, ''),
  );
  files['robots.txt'] = `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`;
  files['sitemap.xml'] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...Object.entries(PAGES)
      .filter(([, page]) => page.noindex !== true)
      .map(([path]) => `  <url><loc>${SITE_URL}${path}</loc></url>`),
    '</urlset>',
    '',
  ].join('\n');
  return files;
}

function replaceTag(html: string, pattern: RegExp, value: string): string {
  if (!pattern.test(html)) throw new Error(`index.html has no tag matching ${pattern.source}`);
  const escaped = value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  return html.replace(pattern, (_match, start: string, end: string) => `${start}${escaped}${end}`);
}

function addNoindex(html: string): string {
  return html.replace('</title>', '</title>\n    <meta name="robots" content="noindex" />');
}
