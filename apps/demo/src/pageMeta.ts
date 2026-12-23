export const SITE_URL = 'https://m-charts.matthiaslettl.com';
export const NOT_FOUND_TITLE = 'Page not found — m-charts';

export interface PageMeta {
  description: string;
  /** Internal test pages stay reachable but out of search results. */
  noindex?: boolean;
  title: string;
}

const FIXTURE_DESCRIPTION = 'Internal m-charts test page that mounts a chart directly from typed inputs.';

/** Every page by path. The build writes one HTML file per entry and a sitemap. */
export const PAGES: Readonly<Record<string, PageMeta>> = {
  '/': {
    description: 'Explore millions of rows in the browser without giving up control. WebGPU and WebGL2 charting library for scatter plots, lines, histograms and parallel coordinates, with per-row styling, configurable gestures and typed events.',
    title: 'm-charts — WebGL2 & WebGPU charts',
  },
  '/explorer': {
    description: 'Explore a million rows or your own CSV and Parquet files in the browser: select in one chart and the others follow.',
    title: 'Explorer (WebGL2 & WebGPU) — m-charts',
  },
  '/m-histogram': {
    description: 'Try an interactive histogram on WebGL2 or WebGPU: zoom, brush, and select bins over millions of records in the browser.',
    title: 'Histogram (WebGL2 & WebGPU) — m-charts',
  },
  '/m-histogram-fixture': {
    description: FIXTURE_DESCRIPTION,
    noindex: true,
    title: 'Histogram fixture — m-charts',
  },
  '/m-line': {
    description: 'Try an interactive line chart on WebGL2 or WebGPU: zoom, hover, and select among millions of measurements in the browser, with every spike visible.',
    title: 'Line chart (WebGL2 & WebGPU) — m-charts',
  },
  '/m-parallel': {
    description: 'Try interactive parallel coordinates on WebGL2 or WebGPU: brush, zoom, and compare millions of records across many axes in the browser.',
    title: 'Parallel coordinates (WebGL2 & WebGPU) — m-charts',
  },
  '/m-parallel-fixture': {
    description: FIXTURE_DESCRIPTION,
    noindex: true,
    title: 'Parallel coordinates fixture — m-charts',
  },
  '/m-scatter': {
    description: 'Try an interactive scatter plot on WebGL2 or WebGPU: zoom, hover, and select among millions of points in the browser.',
    title: 'Scatter plot (WebGL2 & WebGPU) — m-charts',
  },
  '/m-scatter-fixture': {
    description: FIXTURE_DESCRIPTION,
    noindex: true,
    title: 'Scatter plot fixture — m-charts',
  },
};
