import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import GithubSlugger from 'github-slugger';
import { BASE, SLUGS, type Language } from '../pages.ts';
import type { ApiTable, createApiReader } from './api.ts';

export const docsDir = resolve(import.meta.dirname, '..');
export const packageDir = resolve(docsDir, '../../packages/m-charts');

export interface Page {
  body: string;
  description: string;
  language: Language;
  slug: string;
  /** Hash of the English page that a translation was made from. */
  source?: string;
  text: string;
  title: string;
}

export const pagePath = (language: Language, slug: string) => join(docsDir, 'content', language, `${slug}.md`);
export const hashText = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12);

export function readPage(language: Language, slug: string): Page {
  const text = readFileSync(pagePath(language, slug), 'utf8').replace(/\r\n/gu, '\n');
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/u.exec(text);
  if (!match) throw new Error(`${pagePath(language, slug)} needs a title and a description at the top.`);
  const fields = Object.fromEntries(match[1]!.split('\n').map((line) => {
    const index = line.indexOf(':');
    return [line.slice(0, index), line.slice(index + 1).trim()];
  }));
  if (!fields.title || !fields.description) throw new Error(`${language}/${slug} needs a title and a description.`);
  return {
    body: match[2]!.trim(), description: fields.description, language, slug, source: fields.source, text,
    title: fields.title,
  };
}

/** All pages of a language, in the order of the sidebar. */
export function readPages(language: Language): Page[] {
  const directory = join(docsDir, 'content', language);
  const files = readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.md')).map((file) => file.slice(0, -3).replaceAll('\\', '/'));
  const unlisted = files.filter((file) => !SLUGS.includes(file));
  if (unlisted.length) throw new Error(`Add ${unlisted.join(', ')} (${language}) to apps/docs/pages.ts.`);
  const missing = SLUGS.filter((slug) => !files.includes(slug));
  if (missing.length) throw new Error(`Missing in ${language}: ${missing.join(', ')}.`);
  return SLUGS.map((slug) => readPage(language, slug));
}

export const readExample = (name: string) => {
  const file = join(docsDir, 'src/examples', `${name}.ts`);
  if (!existsSync(file)) throw new Error(`There is no example ${name}.`);
  return readFileSync(file, 'utf8').trim();
};

/** The elements of an example. Most only need one for the chart. */
export const readExampleHtml = (name: string) => {
  const file = join(docsDir, 'src/examples', `${name}.html`);
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : '<div id="chart" style="height: 420px"></div>';
};

const FENCE = /^```(\w+)(?: (\S+))?\n([\s\S]*?)^```$/gmu;

/** Code blocks of a page. Translations refer to them by name, so that code exists once. */
export function readSnippets(page: Page) {
  return [...page.body.matchAll(FENCE)].map(([, language, name, code]) => ({ code: code!, language: language!, name }));
}

export interface RenderTarget {
  /** Shown where a page has `::download{}`. */
  download?(language: Language): string;
  /** Turns a link to a page, such as `/guides/scatter/#colors`, into one that works there. */
  link(slug: string, anchor: string): string;
  /** `site` shows examples and labelled boxes; `markdown` is for files that are read as text. */
  kind: 'markdown' | 'site';
}

const EXAMPLE_TITLES: Record<Language, string> = { en: 'Example', de: 'Beispiel' };
const OPEN_EXAMPLE: Record<Language, string> = { en: 'Open the example on its own', de: 'Beispiel einzeln öffnen' };
/** Boxes belong to the app. The examples draw them, although their code leaves it out. */
const DRAG_BOX: Record<Language, string> = {
  en: 'The box while dragging [needs a few more lines](/guides/axes-and-overlays/#the-box-while-dragging).',
  de: 'Der Rahmen beim Ziehen [braucht ein paar Zeilen mehr](/guides/axes-and-overlays/#der-rahmen-beim-ziehen).',
};
const REQUIRED: Record<Language, string> = { en: 'required', de: 'Pflicht' };

export function renderPage(
  page: Page, english: Page, target: RenderTarget, api: ReturnType<typeof createApiReader>,
): string {
  const snippets = new Map(readSnippets(english).flatMap((snippet) => snippet.name ? [[snippet.name, snippet] as const] : []));
  const parts = splitCode(page.body).map((part) => {
    if (part.isCode) return part.text.replace(/^(```\w+) \S+/u, '$1');
    return part.text
      .replace(/^::(\w+)\{([^}]*)\}$/gmu, (_match, directive: string, text: string) =>
        renderDirective(directive, readAttributes(text)))
      .replace(/^:::(note|tip|caution)(?:\[([^\]]*)\])?\n([\s\S]*?)\n:::$/gmu,
        (match, _type: string, title: string | undefined, content: string) => target.kind === 'site' ? match
          : `> ${title ? `**${title}:** ` : ''}${content.trim().replace(/\n/gu, '\n> ')}`)
      .replace(/\]\((?:\/([^)#\s]*))?(#[^)\s]*)?\)/gu, (match, path: string | undefined, anchor = '') => {
        if (match === ']()') throw new Error(`${page.language}/${page.slug} has an empty link.`);
        const slug = path === undefined ? page.slug : path.replace(/\/$/u, '') || 'index';
        if (!SLUGS.includes(slug)) throw new Error(`${page.language}/${page.slug} links to /${path}, which is no page.`);
        return `](${target.link(slug, anchor)})`;
      });
  });
  return parts.join('').trim();

  function renderDirective(directive: string, attributes: Record<string, string>): string {
    if (directive === 'example') {
      const { code: showsCode, height = '420', name = '' } = attributes;
      const source = readExample(name);
      const code = `\`\`\`html\n${readExampleHtml(name)}\n\`\`\`\n\n\`\`\`ts\n${source}\n\`\`\``;
      const note = /create(?:Histogram|Line|Scatter)\w*Plot/u.test(source) && !source.includes('drawOverlays')
        ? `${DRAG_BOX[page.language]}\n\n` : '';
      if (showsCode === 'false' && target.kind === 'markdown') return '';
      if (target.kind === 'markdown') return `${note}${code}`;
      const url = `${BASE}/examples/${name}/`;
      return `<div class="example" data-pagefind-ignore><iframe src="${url}" title="${EXAMPLE_TITLES[page.language]}: ${
        page.title}" loading="lazy" style="height: ${height}px"></iframe><a href="${url}" target="_blank">${
        OPEN_EXAMPLE[page.language]}</a></div>${showsCode === 'false' ? '' : `\n\n${note}${code}`}`;
    }
    if (directive === 'code') {
      const snippet = snippets.get(attributes.name ?? '');
      if (!snippet) throw new Error(`en/${page.slug} has no code block named ${attributes.name}.`);
      return `\`\`\`${snippet.language}\n${snippet.code}\`\`\``;
    }
    if (directive === 'source') return `\`\`\`ts\n${readExample(`parts/${attributes.name}`)}\n\`\`\``;
    if (directive === 'type') return `\`\`\`ts\ntype ${attributes.name} = ${api.alias(attributes.name ?? '')}\n\`\`\``;
    if (directive === 'api') {
      const only = attributes.only?.split(',');
      const omit = attributes.omit?.split(',') ?? [];
      const table = api.table(attributes.name ?? '');
      for (const name of [...only ?? [], ...omit]) {
        if (!table.rows.some((row) => row.name === name)) throw new Error(`${attributes.name} has no ${name}.`);
      }
      const rows = only ? only.map((name) => table.rows.find((row) => row.name === name)!)
        : table.rows.filter((row) => !omit.includes(row.name)).sort((a, b) => Number(b.required) - Number(a.required));
      return renderTable({ ...table, rows }, page.language, target.kind);
    }
    if (directive === 'download') return target.download?.(page.language) ?? '';
    throw new Error(`Unknown directive ::${directive} in ${page.language}/${page.slug}.`);
  }
}

/** API tables are English in every language, because they come from the comments in the code. */
function renderTable({ kind, rows }: ApiTable, language: Language, target: RenderTarget['kind']): string {
  const cell = (text: string) => text.replaceAll('|', '\\|');
  const head = { commands: ['Command', 'Type', 'What it does'], events: ['Event', 'Payload', 'When'],
    options: ['Name', 'Type', 'Meaning'] }[kind];
  const lines = rows.map((row) => {
    const isMarked = kind === 'options' && row.required && rows.some((other) => !other.required);
    return `| \`${row.name}\`${isMarked ? ` (${REQUIRED[language]})` : ''} | \`${cell(row.type)}\` | ${cell(row.description)} |`;
  });
  const table = [`| ${head.join(' | ')} |`, '| --- | --- | --- |', ...lines].join('\n');
  return target === 'site' ? `<div class="api" lang="en">\n\n${table}\n\n</div>` : table;
}

function readAttributes(text: string): Record<string, string> {
  return Object.fromEntries([...text.matchAll(/(\w+)="([^"]*)"/gu)].map(([, name, value]) => [name!, value!]));
}

/** Text outside and inside of code blocks. Directives and links only count outside. */
export function splitCode(body: string): { isCode: boolean; text: string }[] {
  return body.split(/(^```[\s\S]*?^```$)/gmu).map((text) => ({ isCode: text.startsWith('```'), text }));
}

/** Moves headings down, so that a page can follow another one in the same file. */
export function shiftHeadings(body: string, levels: number): string {
  return splitCode(body).map((part) => part.isCode ? part.text
    : part.text.replace(/^(#{1,5}) /gmu, (_match, marks: string) => `${'#'.repeat(marks.length + levels)} `)).join('');
}

/** The anchors of the headings, in order. Repeated ones get a number, as on GitHub. */
export function readAnchors(body: string, slugger = new GithubSlugger()): string[] {
  return splitCode(body).filter((part) => !part.isCode).flatMap((part) =>
    [...part.text.matchAll(/^#{1,6} (.+)$/gmu)].map((match) => slugger.slug(match[1]!.replaceAll('`', ''))));
}
