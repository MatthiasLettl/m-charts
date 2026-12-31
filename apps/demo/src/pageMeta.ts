export const SITE_URL = 'https://m-charts.matthiaslettl.com';
export const NOT_FOUND_TITLE = 'Page not found — m-charts';

export interface PageMeta {
  description: string;
  /** Internal test pages stay reachable but out of search results. */
  noindex?: boolean;
  /** Picture that messengers and social networks show, taken by `scripts/capture-start-page.ts`. */
  preview: { alt: string; image: string };
  /** The page translates it. Addresses and link previews stay English. */
  title: string;
}

const FIXTURE_DESCRIPTION = 'Internal m-charts test page that mounts a chart directly from typed inputs.';
const EXPLORER_PREVIEW = {
  alt: 'm-charts: a million positions of flights on a map and in a scatter plot, a histogram, parallel coordinates and a table, with the flights from and to Frankfurt highlighted in all of them.',
  image: '/preview-explorer.jpg',
};

const pages = {
  '/': {
    description: 'Explore millions of rows in the browser without giving up control. WebGPU and WebGL2 charting library for scatter plots, lines, maps, histograms, parallel coordinates and tables, with per-row styling, configurable gestures and typed events.',
    preview: EXPLORER_PREVIEW,
    title: 'm-charts — WebGPU & WebGL2 charts',
  },
  '/explorer': {
    description: 'Explore a million rows or your own CSV and Parquet files in the browser: select in one chart and the others follow.',
    preview: EXPLORER_PREVIEW,
    title: 'Explorer (WebGPU & WebGL2) — m-charts',
  },
  '/lab': {
    description: 'Fly into a galaxy of millions of stars, watch half a million rows arrive per second, and find out how many points your device can handle. All in the browser.',
    preview: { alt: 'm-charts: a spiral galaxy made of five million points.', image: '/preview-lab.jpg' },
    title: 'Lab (WebGPU & WebGL2) — m-charts',
  },
  '/m-histogram': {
    description: 'Try an interactive histogram on WebGPU or WebGL2: zoom, brush, and select bins over millions of rows in the browser.',
    preview: { alt: 'm-charts: histogram of a million values, with bars stacked by category.', image: '/preview-histogram.jpg' },
    title: 'Histogram (WebGPU & WebGL2) — m-charts',
  },
  '/m-histogram-fixture': {
    description: FIXTURE_DESCRIPTION,
    noindex: true,
    preview: EXPLORER_PREVIEW,
    title: 'Histogram fixture — m-charts',
  },
  '/m-line': {
    description: 'Try an interactive line chart on WebGPU or WebGL2: zoom, hover, and select among millions of measurements in the browser, with every spike visible.',
    preview: { alt: 'm-charts: power of three wind turbines as lines, with every spike visible.', image: '/preview-line.jpg' },
    title: 'Line chart (WebGPU & WebGL2) — m-charts',
  },
  '/m-map': {
    description: 'Try an interactive map on WebGPU or WebGL2: millions of positions and paths, flat, on a globe or over mountains in 3D, in the browser.',
    preview: { alt: 'm-charts: a million positions of flights over Europe as paths on a map, colored by altitude.', image: '/preview-map.jpg' },
    title: 'Map (WebGPU & WebGL2) — m-charts',
  },
  '/m-parallel': {
    description: 'Try interactive parallel coordinates on WebGPU or WebGL2: brush, zoom, and compare millions of rows across many axes in the browser.',
    preview: { alt: 'm-charts: a million taxi rides as parallel coordinates, colored by zone.', image: '/preview-parallel.jpg' },
    title: 'Parallel coordinates (WebGPU & WebGL2) — m-charts',
  },
  '/m-parallel-fixture': {
    description: FIXTURE_DESCRIPTION,
    noindex: true,
    preview: EXPLORER_PREVIEW,
    title: 'Parallel coordinates fixture — m-charts',
  },
  '/m-scatter': {
    description: 'Try an interactive scatter plot on WebGPU or WebGL2: zoom, hover, and select among millions of points in the browser.',
    preview: { alt: 'm-charts: a million taxi rides as a scatter plot, colored by zone.', image: '/preview-scatter.jpg' },
    title: 'Scatter plot (WebGPU & WebGL2) — m-charts',
  },
  '/m-scatter-fixture': {
    description: FIXTURE_DESCRIPTION,
    noindex: true,
    preview: EXPLORER_PREVIEW,
    title: 'Scatter plot fixture — m-charts',
  },
  '/m-table': {
    description: 'Try an interactive table in the browser: sort, filter, zoom and select millions of rows, linked with histograms.',
    preview: { alt: 'm-charts: a million taxi rides as a table with text and bars, next to an overview of all rows at once.', image: '/preview-table.jpg' },
    title: 'Table — m-charts',
  },
} as const satisfies Readonly<Record<string, PageMeta>>;

type Page = (typeof pages)[keyof typeof pages];
/** Every page by path. The build writes one HTML file per entry and a sitemap. */
export const PAGES: Readonly<Record<string, PageMeta & Pick<Page, 'title'>>> = pages;
