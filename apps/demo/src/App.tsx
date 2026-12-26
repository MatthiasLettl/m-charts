import { Fragment, lazy, type ReactNode, Suspense, useEffect, useLayoutEffect, useRef } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigationType } from 'react-router-dom';
import { useTexts } from './intl/LanguageProvider.tsx';
import { getCommonTexts } from './intl/texts/common.ts';
import { NOT_FOUND_TITLE, PAGES, SITE_URL } from './pageMeta.ts';
import { OverviewPage } from './routes/OverviewPage.tsx';
import { AGGREGATION_BACKEND_PARAM } from './state/aggregationBackend.ts';

// The start page does not wait for the code of the charts.
const ExplorerPage = lazy(async () => ({ default: (await import('./routes/ExplorerPage.tsx')).ExplorerPage }));
const LabPage = lazy(async () => ({ default: (await import('./routes/LabPage.tsx')).LabPage }));
const NotFoundPage = lazy(async () => ({ default: (await import('./routes/NotFoundPage.tsx')).NotFoundPage }));
const MParallelPlotRoute = lazy(async () => ({ default: (await import('./routes/MParallelPlotRoute.tsx')).MParallelPlotRoute }));
const MParallelPackageFixture = lazy(async () => ({ default: (await import('./routes/MParallelPackageFixture.tsx')).MParallelPackageFixture }));
const MScatterPackageFixture = lazy(async () => ({ default: (await import('./routes/MScatterPackageFixture.tsx')).MScatterPackageFixture }));
const MScatterPlotRoute = lazy(async () => ({ default: (await import('./routes/MScatterPlotRoute.tsx')).MScatterPlotRoute }));
const MLinePlotRoute = lazy(async () => ({ default: (await import('./routes/MLinePlotRoute.tsx')).MLinePlotRoute }));
const MMapPlotRoute = lazy(async () => ({ default: (await import('./routes/MMapPlotRoute.tsx')).MMapPlotRoute }));
const MTablePlotRoute = lazy(async () => ({ default: (await import('./routes/MTablePlotRoute.tsx')).MTablePlotRoute }));
const MHistogramPackageFixture = lazy(async () => ({ default: (await import('./routes/MHistogramPackageFixture.tsx')).MHistogramPackageFixture }));
const MHistogramPlotRoute = lazy(async () => ({ default: (await import('./routes/MHistogramPlotRoute.tsx')).MHistogramPlotRoute }));

// Start each newly opened page at the top. Back/Forward and same-page URL updates
// (search params, hashes) keep the browser's scroll position.
function ScrollToTopOnPageChange() {
  const { pathname } = useLocation();
  const navigationType = useNavigationType();
  const previousPathname = useRef(pathname);
  useLayoutEffect(() => {
    if (previousPathname.current === pathname) return;
    previousPathname.current = pathname;
    if (navigationType !== 'POP' && window.location.hash === '') window.scrollTo(0, 0);
  }, [navigationType, pathname]);
  return null;
}

// Names each chart page in the tab and history and points the canonical link
// at the page without its query. The build writes the same tags into each page's
// HTML (staticPages.ts); this keeps them right during client-side navigation.
function DocumentMeta() {
  const { pathname } = useLocation();
  const t = useTexts(getCommonTexts);
  useEffect(() => {
    // Routes match case-insensitively and with a trailing slash.
    const path = pathname.toLowerCase().replace(/\/+$/u, '') || '/';
    const page = Object.hasOwn(PAGES, path) ? PAGES[path as keyof typeof PAGES] : undefined;
    document.title = t(page?.title ?? NOT_FOUND_TITLE);
    document.querySelector('link[rel="canonical"]')
      ?.setAttribute('href', `${SITE_URL}${page === undefined ? '/' : path}`);
  }, [pathname, t]);
  return null;
}

/**
 * Opens an old `-webgpu` URL on the chart's single route with `renderer=webgpu`.
 * `pagedDefault` keeps the large generated dataset those routes opened by default.
 */
function LegacyRendererRedirect({
  pagedDefault = false,
  params = {},
  to,
}: {
  pagedDefault?: boolean;
  params?: Readonly<Record<string, string>>;
  to: string;
}) {
  const { hash, search } = useLocation();
  const next = new URLSearchParams(search);
  next.set('renderer', 'webgpu');
  for (const [key, value] of Object.entries(params)) if (!next.has(key)) next.set(key, value);
  if (pagedDefault && !next.has('points') && !next.has('webgpuData')) next.set('points', '1000000');
  return <Navigate replace to={{ hash, pathname: to, search: `?${next.toString()}` }} />;
}

/** Starts a chart page anew when it shall show other rows, without loading the document again. */
function DataPage({ children }: { children: ReactNode }) {
  const params = new URLSearchParams(useLocation().search);
  const key = ['points', 'tables', 'turbines', 'webgpuData', 'histMode', AGGREGATION_BACKEND_PARAM].map((name) => params.get(name)).join();
  return <Fragment key={key}>{children}</Fragment>;
}

function LinkedRedirect() {
  const { hash, search } = useLocation();
  return <Navigate replace to={{ hash, pathname: '/explorer', search }} />;
}

export default function App() {
  return (
    <>
      <ScrollToTopOnPageChange />
      <DocumentMeta />
      <Suspense>
        <Routes>
          <Route path="/" element={<OverviewPage />} />
          <Route path="/explorer" element={<ExplorerPage />} />
          <Route path="/lab" element={<LabPage />} />
          <Route path="/m-scatter" element={<DataPage><MScatterPlotRoute /></DataPage>} />
          <Route path="/m-scatter-fixture" element={<MScatterPackageFixture />} />
          <Route path="/m-line" element={<DataPage><MLinePlotRoute /></DataPage>} />
          <Route path="/m-map" element={<DataPage><MMapPlotRoute /></DataPage>} />
          <Route path="/m-parallel" element={<DataPage><MParallelPlotRoute /></DataPage>} />
          <Route path="/m-parallel-fixture" element={<MParallelPackageFixture />} />
          <Route path="/m-table" element={<DataPage><MTablePlotRoute /></DataPage>} />
          <Route path="/m-histogram" element={<DataPage><MHistogramPlotRoute /></DataPage>} />
          <Route path="/m-histogram-fixture" element={<MHistogramPackageFixture />} />
          {/* Old links keep working. Earlier releases had a page for linked charts and one route per renderer. */}
          <Route path="/linked" element={<LinkedRedirect />} />
          <Route
            path="/m-scatter-webgpu"
            element={<LegacyRendererRedirect pagedDefault to="/m-scatter" />}
          />
          <Route
            path="/m-scatter-webgpu-streaming"
            element={<LegacyRendererRedirect params={{ webgpuData: 'stream-local' }} to="/m-scatter" />}
          />
          <Route
            path="/m-parallel-webgpu"
            element={<LegacyRendererRedirect pagedDefault to="/m-parallel" />}
          />
          <Route
            path="/m-histogram-webgpu"
            element={<LegacyRendererRedirect pagedDefault to="/m-histogram" />}
          />
          <Route path="/m-scatter-webgpu-fixture" element={<LegacyRendererRedirect to="/m-scatter-fixture" />} />
          <Route path="/m-parallel-webgpu-fixture" element={<LegacyRendererRedirect to="/m-parallel-fixture" />} />
          <Route path="/m-histogram-webgpu-fixture" element={<LegacyRendererRedirect to="/m-histogram-fixture" />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Suspense>
    </>
  );
}
