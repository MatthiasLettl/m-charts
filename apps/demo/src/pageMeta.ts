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
    description: 'Explore a million rows or your own CSV and Parquet files in the browser: m-charts draws linked scatter plots, histograms, and parallel coordinates on WebGL2 and WebGPU.',
    title: 'm-charts — WebGL2 & WebGPU charts',
  },
  '/linked': {
    description: 'Try linked charts on WebGL2 or WebGPU: select in a scatter plot, histogram, or parallel coordinates and the others follow, over millions of records.',
    title: 'Linked charts (WebGL2 & WebGPU) — m-charts',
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
  '/m-parallel': {
    description: 'Try interactive parallel coordinates on WebGL2 or WebGPU: brush, zoom, and compare millions of records across many axes in the browser.',
    title: 'Parallel coordinates (WebGL2 & WebGPU) — m-charts',
  },
  '/m-parallel-fixture': {
    description: FIXTURE_DESCRIPTION,
    noindex: true,
    title: 'Parallel coordinates fixture — m-charts',
  },
  '/overview': {
    description: 'What m-charts does and what it leaves to your app, with a gallery of its scatter plots, histograms, and parallel coordinates.',
    title: 'Overview — m-charts',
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
