import { useEffect, useLayoutEffect, useRef } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigationType } from 'react-router-dom';
import { OverviewPage } from './routes/OverviewPage.tsx';
import { MParallelPlotRoute } from './routes/MParallelPlotRoute.tsx';
import { MParallelPackageFixture } from './routes/MParallelPackageFixture.tsx';
import { MScatterPackageFixture } from './routes/MScatterPackageFixture.tsx';
import { MScatterPlotRoute } from './routes/MScatterPlotRoute.tsx';
import { MHistogramPackageFixture } from './routes/MHistogramPackageFixture.tsx';
import { MHistogramPlotRoute } from './routes/MHistogramPlotRoute.tsx';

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

const SITE_URL = 'https://m-charts.matthiaslettl.com';
const SITE_TITLE = 'm-charts — WebGL2 & WebGPU charts';
const PAGE_TITLES: Readonly<Record<string, string>> = {
  '/m-histogram': 'Histogram',
  '/m-histogram-fixture': 'Histogram fixture',
  '/m-parallel': 'Parallel coordinates',
  '/m-parallel-fixture': 'Parallel coordinates fixture',
  '/m-scatter': 'Scatter plot',
  '/m-scatter-fixture': 'Scatter plot fixture',
};

// Names each chart page in the tab and history and points the canonical link
// at the page without its query. Link previews use the static tags in index.html.
function DocumentMeta() {
  const { pathname } = useLocation();
  useEffect(() => {
    // Routes match case-insensitively and with a trailing slash.
    const path = pathname.toLowerCase().replace(/\/+$/u, '');
    const page = PAGE_TITLES[path];
    document.title = page === undefined ? SITE_TITLE : `${page} — m-charts`;
    document.querySelector('link[rel="canonical"]')
      ?.setAttribute('href', `${SITE_URL}${page === undefined ? '/' : path}`);
  }, [pathname]);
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

export default function App() {
  return (
    <>
      <ScrollToTopOnPageChange />
      <DocumentMeta />
      <Routes>
        <Route path="/" element={<OverviewPage />} />
        <Route path="/m-scatter" element={<MScatterPlotRoute />} />
        <Route path="/m-scatter-fixture" element={<MScatterPackageFixture />} />
        <Route path="/m-parallel" element={<MParallelPlotRoute />} />
        <Route path="/m-parallel-fixture" element={<MParallelPackageFixture />} />
        <Route path="/m-histogram" element={<MHistogramPlotRoute />} />
        <Route path="/m-histogram-fixture" element={<MHistogramPackageFixture />} />
        {/* Earlier releases had one route per renderer. Old links keep working. */}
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
      </Routes>
    </>
  );
}
