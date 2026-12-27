import type { ComponentType } from 'react';

import { prepareRowWorkers } from '../data/loadRows.ts';
import { createLazyPage } from './lazyPage.tsx';

const loaders = new Map<string, () => Promise<unknown>>();

/** The start page does not wait for the code of the others. */
function createPage(path: string, load: () => Promise<ComponentType>, { hasRows = false } = {}) {
  const { load: loadPage, Page } = createLazyPage(() => {
    // The workers start while the code loads.
    if (hasRows) prepareRowWorkers();
    return load();
  });
  loaders.set(path, loadPage);
  return Page;
}

/** Loads the code of a page before React starts, see `createLazyPage`. */
export const loadPage = async (pathname: string) => {
  // The page itself reports an error.
  await loaders.get(pathname.toLowerCase().replace(/\/+$/u, ''))?.().catch(() => undefined);
};

export const ExplorerPage = createPage('/explorer', async () => (await import('./ExplorerPage.tsx')).ExplorerPage, { hasRows: true });
export const LabPage = createPage('/lab', async () => {
  const [{ LabPage: Page }, { findExperiment }] = await Promise.all([import('./LabPage.tsx'), import('./lab/experiments.ts')]);
  await findExperiment(new URLSearchParams(window.location.search)).load();
  return Page;
}, { hasRows: true });
export const MHistogramPlotRoute = createPage('/m-histogram', async () => (await import('./MHistogramPlotRoute.tsx')).MHistogramPlotRoute, { hasRows: true });
export const MLinePlotRoute = createPage('/m-line', async () => (await import('./MLinePlotRoute.tsx')).MLinePlotRoute, { hasRows: true });
export const MMapPlotRoute = createPage('/m-map', async () => (await import('./MMapPlotRoute.tsx')).MMapPlotRoute, { hasRows: true });
export const MParallelPlotRoute = createPage('/m-parallel', async () => (await import('./MParallelPlotRoute.tsx')).MParallelPlotRoute, { hasRows: true });
export const MScatterPlotRoute = createPage('/m-scatter', async () => (await import('./MScatterPlotRoute.tsx')).MScatterPlotRoute, { hasRows: true });
export const MTablePlotRoute = createPage('/m-table', async () => (await import('./MTablePlotRoute.tsx')).MTablePlotRoute, { hasRows: true });

export const MHistogramPackageFixture = createPage('/m-histogram-fixture', async () => (await import('./MHistogramPackageFixture.tsx')).MHistogramPackageFixture);
export const MParallelPackageFixture = createPage('/m-parallel-fixture', async () => (await import('./MParallelPackageFixture.tsx')).MParallelPackageFixture);
export const MScatterPackageFixture = createPage('/m-scatter-fixture', async () => (await import('./MScatterPackageFixture.tsx')).MScatterPackageFixture);
export const NotFoundPage = createPage('/404', async () => (await import('./NotFoundPage.tsx')).NotFoundPage);
