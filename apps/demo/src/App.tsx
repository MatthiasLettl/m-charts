import { useLayoutEffect, useRef } from 'react';
import { Route, Routes, useLocation, useNavigationType } from 'react-router-dom';
import { OverviewPage } from './routes/OverviewPage.tsx';
import { MParallelPlotRoute } from './routes/MParallelPlotRoute.tsx';
import { MParallelPackageFixture } from './routes/MParallelPackageFixture.tsx';
import { MScatterPackageFixture } from './routes/MScatterPackageFixture.tsx';
import { MScatterPlotRoute } from './routes/MScatterPlotRoute.tsx';
import { MScatterStreamingRoute } from './routes/MScatterStreamingRoute.tsx';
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

export default function App() {
  return (
    <>
      <ScrollToTopOnPageChange />
      <Routes>
        <Route path="/" element={<OverviewPage />} />
        <Route path="/m-scatter" element={<MScatterPlotRoute />} />
        <Route path="/m-scatter-fixture" element={<MScatterPackageFixture />} />
        <Route
          path="/m-scatter-webgpu"
          element={<MScatterPlotRoute rendererBackend="webgpu" />}
        />
        <Route
          path="/m-scatter-webgpu-fixture"
          element={<MScatterPackageFixture rendererBackend="webgpu" />}
        />
        <Route path="/m-scatter-webgpu-streaming" element={<MScatterStreamingRoute />} />
        <Route path="/m-parallel" element={<MParallelPlotRoute />} />
        <Route path="/m-parallel-fixture" element={<MParallelPackageFixture />} />
        <Route
          path="/m-parallel-webgpu"
          element={<MParallelPlotRoute rendererBackend="webgpu" />}
        />
        <Route
          path="/m-parallel-webgpu-fixture"
          element={<MParallelPackageFixture rendererBackend="webgpu" />}
        />
        <Route path="/m-histogram" element={<MHistogramPlotRoute />} />
        <Route
          path="/m-histogram-webgpu"
          element={<MHistogramPlotRoute rendererBackend="webgpu" />}
        />
        <Route path="/m-histogram-fixture" element={<MHistogramPackageFixture />} />
        <Route
          path="/m-histogram-webgpu-fixture"
          element={<MHistogramPackageFixture rendererBackend="webgpu" />}
        />
      </Routes>
    </>
  );
}
