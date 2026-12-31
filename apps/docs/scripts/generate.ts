// Turns the pages in `content` into the files of the website, the Markdown
// files for agents, and the guides in the npm package.
//   pnpm docs:generate          writes them
//   pnpm docs:generate --check  fails if the guides in the package are out of date
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import GithubSlugger from 'github-slugger';
import { AGENT_PROMPT } from '../agentPrompt.ts';
import {
  absoluteUrl, BASE, GROUPS, LANGUAGES, markdownUrl, MOVED_PACKAGE_FILES, PACKAGE_FILES, pageUrl, type Language,
} from '../pages.ts';
import { createApiReader } from './api.ts';
import {
  docsDir, hashText, packageDir, readAnchors, readPages, renderPage, shiftHeadings, type Page, type RenderTarget,
} from './pages.ts';

const GENERATED = '<!-- Generated from apps/docs/content/en by `pnpm docs:generate`. Edit the pages there. -->';
const EDIT_URL = 'https://github.com/MatthiasLettl/m-charts/edit/main/apps/docs/content';
const siteContent = join(docsDir, 'src/content/docs');
const publicDir = join(docsDir, 'public');

export function generateDocs({ check = false } = {}) {
  const api = createApiReader();
  const pages = Object.fromEntries(LANGUAGES.map((language) => [language, readPages(language)])) as Record<Language, Page[]>;
  checkLinks(pages);
  const render = (page: Page, target: RenderTarget) =>
    renderPage(page, pages.en.find((other) => other.slug === page.slug)!, target, api);

  const { version }: { version: string } = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  const complete = createCompleteFile(pages.en, render, version);
  const site = new Map<string, string>([
    [join(publicDir, 'llms-full.txt'), complete.text],
    [join(publicDir, 'llms.txt'), createIndex(pages.en, version)],
  ]);
  for (const page of LANGUAGES.flatMap((language) => pages[language])) {
    const { description, language, slug, title } = page;
    const body = render(page, {
      download: () => renderDownload(language, version, complete.changed),
      kind: 'site',
      link: (other, anchor) => `${pageUrl(language, other)}${anchor}`,
    });
    site.set(join(siteContent, language === 'en' ? '' : language, `${slug}.md`),
      `---\ntitle: ${JSON.stringify(title)}\ndescription: ${JSON.stringify(description)}\neditUrl: ${EDIT_URL}/${language}/${slug}.md\n---\n\n${body}\n`);
    const markdown = render(page, { kind: 'markdown', link: (other, anchor) => absoluteUrl(markdownUrl(language, other)) + anchor });
    site.set(join(publicDir, language === 'en' ? '' : language, `${slug}.md`),
      `# ${title}\n\n${description}\n\n${markdown}\n`);
  }

  const packageFiles = new Map<string, string>();
  const packageLinks = createPackageLinks(pages.en);
  for (const [file, { pages: slugs, title }] of Object.entries(PACKAGE_FILES)) {
    const sections = slugs.map((slug, index) => {
      const page = pages.en.find((other) => other.slug === slug)!;
      const body = render(page, { kind: 'markdown', link: (other, anchor) => packageLinks(file, other, anchor) });
      return index === 0 ? body : `## ${page.title}\n\n${shiftHeadings(body, 1)}`;
    });
    packageFiles.set(file, `${GENERATED}\n\n# ${title}\n\n${sections.join('\n\n')}\n`);
  }
  for (const [file, slug] of Object.entries(MOVED_PACKAGE_FILES)) {
    const target = Object.entries(PACKAGE_FILES).find(([, entry]) => entry.pages.includes(slug))![0];
    packageFiles.set(file, `${GENERATED}\n\n# Moved\n\nOne guide now covers both renderers: [${target}](${target}). ${
      ''}Imports that always use WebGPU are described in [FIXED_RENDERERS.md](FIXED_RENDERERS.md).\n`);
  }
  packageFiles.set('llms.md', complete.text);

  checkPackageLinks(packageFiles);

  const outdated = [...packageFiles].filter(([file, text]) => {
    const path = join(packageDir, file);
    return !existsSync(path) || readFileSync(path, 'utf8') !== text;
  }).map(([file]) => file);
  if (check) {
    if (outdated.length) {
      throw new Error(`Out of date in packages/m-charts: ${outdated.join(', ')}. Run pnpm docs:generate and commit the files.`);
    }
    checkTranslations(pages);
  } else {
    for (const file of outdated) writeFileSync(join(packageDir, file), packageFiles.get(file)!);
  }
  writeSite(site);
  return { outdated, pages: site.size };
}

/** Writes changed files only, so that the development server reloads as little as possible. */
function writeSite(files: Map<string, string>) {
  const stampFile = join(docsDir, '.generated.json');
  const previous: string[] = existsSync(stampFile) ? JSON.parse(readFileSync(stampFile, 'utf8')) : [];
  const current = [...files.keys()].map((file) => relative(docsDir, file));
  for (const file of previous.filter((name) => !current.includes(name))) rmSync(join(docsDir, file), { force: true });
  for (const [file, text] of files) {
    if (existsSync(file) && readFileSync(file, 'utf8') === text) continue;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  writeFileSync(stampFile, JSON.stringify(current));
}

/**
 * Links within the package go to the other guide, all others to the website.
 * A guide holds several pages, so a heading can have another anchor there.
 */
function createPackageLinks(pages: Page[]) {
  const targets = new Map(Object.entries(PACKAGE_FILES).flatMap(([file, { pages: slugs, title }]) => {
    const slugger = new GithubSlugger();
    return slugs.map((slug, index) => {
      const page = pages.find((other) => other.slug === slug)!;
      const top = slugger.slug(index === 0 ? title : page.title);
      const inFile = readAnchors(page.body, slugger);
      return [slug, { anchors: new Map(readAnchors(page.body).map((anchor, i) => [anchor, inFile[i]!])), file, top }] as const;
    });
  }));
  return (from: string, slug: string, anchor: string): string => {
    const target = targets.get(slug);
    if (!target) return absoluteUrl(pageUrl('en', slug)) + anchor;
    const { anchors, file, top } = target;
    const heading = anchor ? anchors.get(anchor.slice(1))! : top;
    return `${file === from ? '' : file}#${heading}`;
  };
}

function createCompleteFile(pages: Page[], render: (page: Page, target: RenderTarget) => string, version: string) {
  const sections = pages.map((page) => {
    const body = render(page, { kind: 'markdown', link: (other, anchor) => absoluteUrl(markdownUrl('en', other)) + anchor });
    return `## ${page.title}\n\n${page.description}\n\n${shiftHeadings(body, 1)}`;
  });
  const body = `${sections.join('\n\n---\n\n')}\n`;
  const path = join(packageDir, 'llms.md');
  const previous = existsSync(path) ? readFileSync(path, 'utf8') : '';
  // The date only moves when the text does. Otherwise a check on another day would fail.
  const changed = (previous.endsWith(`\n${body}`) ? /, last changed ([\d-]+)/u.exec(previous)?.[1] : undefined)
    ?? new Date().toISOString().slice(0, 10);
  const text = [
    GENERATED, '', '# m-charts: the complete documentation', '',
    `m-charts ${version}, last changed ${changed}`, '',
    'All pages of the documentation in one file, for agents and for reading offline. Import everything from',
    '`@matthiaslettl/m-charts`. The examples with HTML are complete. Shorter blocks leave out imports and',
    'variables that the text explains.', '',
    ...GROUPS.map((group) => `- ${group.label.en}: ${group.pages.map((slug) =>
      pages.find((page) => page.slug === slug)!.title).join(', ')}`), '', body,
  ].join('\n');
  return { changed, text };
}

/** The box on the start page: the prompt for agents in a project, and the file for all others. */
function renderDownload(language: Language, version: string, changed: string): string {
  const date = new Intl.DateTimeFormat(language === 'de' ? 'de-DE' : 'en-GB', { dateStyle: 'long', timeZone: 'UTC' })
    .format(new Date(changed));
  const text = language === 'de'
    ? { copied: 'Kopiert', copy: 'Prompt kopieren', download: 'Doku als Datei laden', failed: 'Nicht kopiert',
      note: 'Der Prompt lässt deinen Agenten m-charts installieren und die Doku im Paket lesen. Für Chats ohne Zugriff auf dein Projekt lädst du die Doku als Datei herunter.',
      title: 'Mit deinem Coding-Agenten', version: `Version ${version}, zuletzt geändert am ${date}, auf Englisch` }
    : { copied: 'Copied', copy: 'Copy prompt', download: 'Download docs as a file', failed: 'Not copied',
      note: 'The prompt tells your agent to install m-charts and read the documentation in the package. For chats without access to your project, download the documentation as a file.',
      title: 'With your coding agent', version: `Version ${version}, last changed on ${date}` };
  // An empty line would end the HTML in Markdown. Addresses break after a slash, and the name never at its hyphen.
  const prompt = AGENT_PROMPT.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replace(/(?:@matthiaslettl\/)?m-charts\/?|[^:/]\//gu, (part) => `<span>${part}</span>${part.endsWith('/') ? '<wbr>' : ''}`).replaceAll('\n', '&#10;');
  return `<div class="download"><p><strong>${text.title}</strong><span>${text.note.replaceAll('m-charts', 'm-\u2060charts')}</span></p>${
    ''}<p id="agent-prompt" lang="en">${prompt}</p><div>${
    ''}<button type="button" data-copy-from="#agent-prompt" data-copied="${text.copied}" data-failed="${text.failed}"><span aria-live="polite">${text.copy}</span></button>${
    ''}<a href="${BASE}/llms-full.txt" download="m-charts-${version}.md">${text.download}</a></div><small>${text.version}</small></div>`;
}

/** The short directory from https://llmstxt.org. */
function createIndex(pages: Page[], version: string): string {
  return [
    '# m-charts', '', `> ${pages[0]!.description}`, '',
    `This is the documentation of version ${version}. Every page is also available as Markdown, as listed here.`,
    `All of it in one file: ${absoluteUrl(`${markdownUrl('en', 'llms-full').replace('.md', '.txt')}`)}`, '',
    ...GROUPS.flatMap((group) => [`## ${group.label.en}`, '', ...group.pages.map((slug) => {
      const page = pages.find((other) => other.slug === slug)!;
      return `- [${page.title}](${absoluteUrl(markdownUrl('en', slug))}): ${page.description}`;
    }), '']),
  ].join('\n');
}

function checkLinks(pages: Record<Language, Page[]>) {
  for (const language of LANGUAGES) {
    const anchors = new Map(pages[language].map((page) => [page.slug, new Set(readAnchors(page.body))]));
    for (const page of pages[language]) {
      for (const [, path, anchor] of page.body.matchAll(/\]\((?:\/([^)#\s]*))?#([^)\s]+)\)/gu)) {
        const slug = path === undefined ? page.slug : path.replace(/\/$/u, '') || 'index';
        if (!anchors.get(slug)?.has(anchor!)) {
          throw new Error(`${language}/${page.slug} links to #${anchor} on ${slug}, which has no such heading.`);
        }
      }
    }
  }
}

function checkPackageLinks(files: ReadonlyMap<string, string>) {
  const anchors = new Map([...files].map(([file, text]) => [file, new Set(readAnchors(text))]));
  for (const [from, text] of files) {
    for (const [, file, anchor] of text.matchAll(/\]\((\w+\.md)?(?:#([^)\s]+))?\)/gu)) {
      const target = anchors.get(file ?? from);
      if (!target || (anchor && !target.has(anchor))) throw new Error(`${from} has a broken link to ${file ?? ''}#${anchor ?? ''}.`);
    }
  }
}

function checkTranslations(pages: Record<Language, Page[]>) {
  const outdated = pages.de.filter((page) => page.source !== hashText(pages.en.find((other) => other.slug === page.slug)!.text));
  if (outdated.length) {
    throw new Error(`The English text changed after these German pages were translated: ${outdated.map((page) => page.slug).join(', ')}. ${
      ''}Update them, then run pnpm docs:translated ${outdated.map((page) => page.slug).join(' ')}.`);
  }
}

if (process.argv[1] === import.meta.filename) {
  const { outdated, pages } = generateDocs({ check: process.argv.includes('--check') });
  console.log(`${pages} files for the website${outdated.length ? `, updated in the package: ${outdated.join(', ')}` : ', the guides in the package match'}`);
}
