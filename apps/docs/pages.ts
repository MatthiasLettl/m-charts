export const LANGUAGES = ['en', 'de'] as const;
export type Language = (typeof LANGUAGES)[number];

export const SITE_URL = 'https://m-charts.matthiaslettl.com';
export const BASE = '/docs';

export const pageUrl = (language: Language, slug: string) =>
  `${BASE}/${language === 'en' ? '' : `${language}/`}${slug === 'index' ? '' : `${slug}/`}`;
export const markdownUrl = (language: Language, slug: string) =>
  `${BASE}/${language === 'en' ? '' : `${language}/`}${slug}.md`;
export const absoluteUrl = (path: string) => `${SITE_URL}${path}`;

/** The sidebar. Every page needs `content/<language>/<slug>.md`, and every such file an entry here. */
export const GROUPS: readonly { readonly label: Record<Language, string>; readonly pages: readonly string[] }[] = [
  {
    label: { en: 'Start', de: 'Einstieg' },
    pages: ['index', 'tutorials/first-chart', 'tutorials/linked-charts', 'tutorials/live-data'],
  },
  {
    label: { en: 'Charts', de: 'Diagramme' },
    pages: [
      'guides/scatter', 'guides/lines', 'guides/maps', 'guides/histograms', 'guides/parallel-coordinates',
      'guides/tables',
    ],
  },
  {
    label: { en: 'Recipes', de: 'Rezepte' },
    pages: [
      'guides/loading-data', 'guides/filter-and-style', 'guides/linked-plots', 'guides/gestures', 'guides/streaming',
      'guides/axes-and-overlays', 'guides/themes', 'guides/frameworks', 'guides/save-views', 'guides/speed',
      'guides/source-copy',
    ],
  },
  {
    label: { en: 'Background', de: 'Hintergrund' },
    pages: [
      'explanation/how-it-works', 'explanation/renderers', 'explanation/rows-and-selections',
      'explanation/versions',
    ],
  },
  {
    label: { en: 'Reference', de: 'Referenz' },
    pages: [
      'reference/common', 'reference/scatter', 'reference/lines', 'reference/maps', 'reference/histograms',
      'reference/parallel-coordinates', 'reference/tables', 'reference/client-data-view', 'reference/plot-link',
      'reference/gestures', 'reference/streaming', 'reference/fixed-renderers',
    ],
  },
];

export const SLUGS = GROUPS.flatMap((group) => group.pages);

/**
 * Files of the npm package that are made from the English pages. They keep
 * their names, because released versions and other projects link to them.
 */
export const PACKAGE_FILES: Readonly<Record<string, { readonly title: string; readonly pages: readonly string[] }>> = {
  'SCATTER.md': { title: 'Scatter plots', pages: ['guides/scatter', 'reference/scatter'] },
  'LINE.md': { title: 'Lines and areas', pages: ['guides/lines', 'reference/lines'] },
  'MAP.md': { title: 'Maps', pages: ['guides/maps', 'reference/maps'] },
  'HISTOGRAM.md': { title: 'Histograms and bars', pages: ['guides/histograms', 'reference/histograms'] },
  'PARALLEL.md': {
    title: 'Parallel coordinates', pages: ['guides/parallel-coordinates', 'reference/parallel-coordinates'],
  },
  'TABLE.md': { title: 'Tables', pages: ['guides/tables', 'reference/tables'] },
  'GESTURES.md': { title: 'Gestures', pages: ['guides/gestures', 'reference/gestures'] },
  'LINKED_PLOTS.md': { title: 'Linked plots', pages: ['guides/linked-plots', 'reference/plot-link'] },
  'CLIENT_DATA_VIEW.md': {
    title: 'Filters, calculated fields and styles', pages: ['guides/filter-and-style', 'reference/client-data-view'],
  },
  'STREAMING.md': { title: 'Live data', pages: ['guides/streaming', 'reference/streaming'] },
  'PLOTS.md': { title: 'Renderers and shared options', pages: ['explanation/renderers', 'reference/common'] },
  'FIXED_RENDERERS.md': { title: 'Fixed renderers', pages: ['reference/fixed-renderers'] },
};

/** Files of earlier versions whose content moved. They only point to the new place. */
export const MOVED_PACKAGE_FILES: Readonly<Record<string, string>> = {
  'SCATTER_WEBGPU.md': 'guides/scatter',
  'HISTOGRAM_WEBGPU.md': 'guides/histograms',
  'PARALLEL_WEBGPU.md': 'guides/parallel-coordinates',
};
