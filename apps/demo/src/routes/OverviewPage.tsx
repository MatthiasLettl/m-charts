import {
  ArrowRight,
  ChartColumnStacked,
  ChartScatter,
  ChartSpline,
  Sparkles,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { createThemeAwareTo } from '../state/themeMode.ts';
import { ThemeModeSwitch } from '../theme/ThemeModeSwitch.tsx';
import { useThemeMode } from '../theme/ThemeModeProvider.tsx';
import { REPOSITORY_URL } from '../state/demoRouteMeta.ts';
import { BrandLink, GithubMark } from './DemoRouteChrome.tsx';

export function OverviewPage() {
  const location = useLocation();
  const { themeMode } = useThemeMode();
  const mScatterTarget = createThemeAwareTo(
    '/m-scatter',
    location.search,
    themeMode,
  );
  const mScatterMultiTarget = createThemeAwareTo(
    '/m-scatter',
    appendSearchParam(location.search, 'tables', 'multi'),
    themeMode,
    { preserveKeys: ['tables'] },
  );
  const mScatterWebgpuTarget = createThemeAwareTo(
    '/m-scatter-webgpu',
    appendSearchParam(location.search, 'points', '1000000'),
    themeMode,
    { preserveKeys: ['points'] },
  );
  const mScatterWebgpuMultiTarget = createThemeAwareTo(
    '/m-scatter-webgpu',
    appendSearchParams(location.search, {
      points: '1000000',
      tables: 'multi',
    }),
    themeMode,
    { preserveKeys: ['points', 'tables'] },
  );
  const mScatterWebgpuStreamingTarget = createThemeAwareTo(
    '/m-scatter-webgpu',
    appendSearchParams(location.search, {
      points: '1000000',
      webgpuData: 'stream-local',
    }),
    themeMode,
    { preserveKeys: ['points', 'webgpuData'] },
  );
  const mScatterWebgpuServerStreamTarget = createThemeAwareTo(
    '/m-scatter-webgpu',
    appendSearchParam(location.search, 'webgpuData', 'stream-function'),
    themeMode,
    { preserveKeys: ['webgpuData'] },
  );
  const mParallelTarget = createThemeAwareTo(
    '/m-parallel',
    location.search,
    themeMode,
  );
  const mParallelMultiTarget = createThemeAwareTo(
    '/m-parallel',
    appendSearchParam(location.search, 'tables', 'multi'),
    themeMode,
    { preserveKeys: ['tables'] },
  );
  const mParallelWebgpuTarget = createThemeAwareTo(
    '/m-parallel-webgpu',
    appendSearchParam(location.search, 'points', '1000000'),
    themeMode,
    { preserveKeys: ['points'] },
  );
  const mParallelWebgpuMultiTarget = createThemeAwareTo(
    '/m-parallel-webgpu',
    appendSearchParams(location.search, {
      points: '1000000',
      tables: 'multi',
    }),
    themeMode,
    { preserveKeys: ['points', 'tables'] },
  );
  const mParallelWebgpuStreamingTarget = createThemeAwareTo(
    '/m-parallel-webgpu',
    appendSearchParams(location.search, {
      points: '1000000',
      webgpuData: 'stream-local',
    }),
    themeMode,
    { preserveKeys: ['points', 'webgpuData'] },
  );
  const mParallelWebgpuServerStreamTarget = createThemeAwareTo(
    '/m-parallel-webgpu',
    appendSearchParam(location.search, 'webgpuData', 'stream-function'),
    themeMode,
    { preserveKeys: ['webgpuData'] },
  );
  const mHistogramTarget = createThemeAwareTo(
    '/m-histogram',
    location.search,
    themeMode,
  );
  const mHistogramMultiTarget = createThemeAwareTo(
    '/m-histogram',
    appendSearchParam(location.search, 'tables', 'multi'),
    themeMode,
    { preserveKeys: ['tables'] },
  );
  const mHistogramBarTarget = createThemeAwareTo(
    '/m-histogram',
    appendSearchParam(location.search, 'histMode', 'bar'),
    themeMode,
    { preserveKeys: ['histMode'] },
  );
  const mHistogramWebgpuTarget = createThemeAwareTo(
    '/m-histogram-webgpu',
    appendSearchParam(location.search, 'points', '1000000'),
    themeMode,
    { preserveKeys: ['points'] },
  );
  const mHistogramWebgpuMultiTarget = createThemeAwareTo(
    '/m-histogram-webgpu',
    appendSearchParams(location.search, { points: '1000000', tables: 'multi' }),
    themeMode,
    { preserveKeys: ['points', 'tables'] },
  );
  const mHistogramWebgpuStreamingTarget = createThemeAwareTo(
    '/m-histogram-webgpu',
    appendSearchParams(location.search, {
      points: '1000000',
      webgpuData: 'stream-local',
    }),
    themeMode,
    { preserveKeys: ['points', 'webgpuData'] },
  );
  const mHistogramWebgpuServerStreamTarget = createThemeAwareTo(
    '/m-histogram-webgpu',
    appendSearchParam(location.search, 'webgpuData', 'stream-function'),
    themeMode,
    { preserveKeys: ['webgpuData'] },
  );
  const mHistogramWebgpuBarTarget = createThemeAwareTo(
    '/m-histogram-webgpu',
    appendSearchParam(location.search, 'histMode', 'bar'),
    themeMode,
    { preserveKeys: ['histMode'] },
  );

  return (
    <div className="overview-shell">
      <header className="site-header">
        <div className="site-header-inner">
          <BrandLink to={createThemeAwareTo('/', location.search, themeMode)} />
          <nav aria-label="Site" className="site-header-actions">
            <a
              aria-label="m-charts on GitHub"
              className="btn btn-ghost btn-sm"
              href={REPOSITORY_URL}
              rel="noreferrer"
              target="_blank"
            >
              <GithubMark />
              <span className="site-header-github-label">GitHub</span>
            </a>
            <ThemeModeSwitch />
          </nav>
        </div>
      </header>
      <main className="overview-main" aria-labelledby="overview-title">
        <section className="hero">
          <span className="badge">
            <Sparkles aria-hidden="true" size={14} />
            Open source · WebGL2 · WebGPU · Rust/WASM
          </span>
          <h1 id="overview-title">
            WebGL2 and WebGPU charts for fast, interactive exploration of large datasets.
          </h1>
          <div className="hero-lead">
            <p>
              m-charts combines WebGL2 and WebGPU rendering with Rust/WASM
              aggregation for high-performance data exploration in the browser.
              This demo covers scatter plots, histograms, and parallel coordinates
              across datasets of up to 25 million records, with responsive zoom,
              pan, brushing, selection, measurement, and inspection.
            </p>
            <p>
              The library is open source under the MIT license. Repository:{' '}
              <a href={REPOSITORY_URL} rel="noreferrer" target="_blank">
                MatthiasLettl/m-charts
              </a>
              .
            </p>
          </div>
          <div className="hero-actions">
            <Link className="btn btn-primary" to={mScatterTarget}>
              Explore a million points
              <ArrowRight aria-hidden="true" />
            </Link>
            <a className="btn btn-outline" href="#chart-gallery">
              Browse all charts
            </a>
          </div>
          <dl className="hero-stats">
            <div>
              <dt>Records per chart</dt>
              <dd>Up to 25M</dd>
            </div>
            <div>
              <dt>Chart types</dt>
              <dd>3</dd>
            </div>
            <div>
              <dt>Renderers</dt>
              <dd>WebGL2 · WebGPU</dd>
            </div>
            <div>
              <dt>Aggregation</dt>
              <dd>Rust/WASM</dd>
            </div>
          </dl>
        </section>

        <section aria-labelledby="gallery-title" className="gallery" id="chart-gallery">
          <div className="gallery-heading">
            <h2 id="gallery-title">Chart gallery</h2>
            <p>
              Every chart ships with a WebGL2 and a WebGPU renderer that share the
              same interactions. Pick a dataset variant to open it.
            </p>
          </div>

          <section aria-labelledby="family-scatter" className="chart-family">
            <div className="chart-family-header">
              <span aria-hidden="true" className="chart-family-icon">
                <ChartScatter />
              </span>
              <div>
                <h3 id="family-scatter">Scatter</h3>
                <p>Zoom, pan, lasso, measure, and switch between points, bubbles, and heat maps.</p>
              </div>
            </div>
            <div className="prototype-card-grid">
              <ChartCard
                copy="Explore million-point scatter plots with zoom, pan, lasso, measurement, point, bubble, and heat-map views."
                links={[
                  { label: 'One table', to: mScatterTarget },
                  { label: 'Multiple tables', to: mScatterMultiTarget },
                ]}
                preview={<ScatterPreview />}
                renderer="webgl2"
                title="m-scatter WebGL2"
              />
              <ChartCard
                copy="Explore up to 25 million points with WebGL2-compatible interactions. Dense views render up to one million representatives per subplot, while selection stays exact and zoom restores full detail."
                links={[
                  { label: 'One table', to: mScatterWebgpuTarget },
                  { label: 'Multiple tables', to: mScatterWebgpuMultiTarget },
                  { label: 'Streaming', to: mScatterWebgpuStreamingTarget },
                  { label: 'Server stream', to: mScatterWebgpuServerStreamTarget },
                ]}
                preview={<ScatterPreview dense />}
                renderer="webgpu"
                title="m-scatter WebGPU"
              />
            </div>
          </section>

          <section aria-labelledby="family-histogram" className="chart-family">
            <div className="chart-family-header">
              <span aria-hidden="true" className="chart-family-icon">
                <ChartColumnStacked />
              </span>
              <div>
                <h3 id="family-histogram">Histogram</h3>
                <p>Stacked distributions with bin-size control, selection, and pre-aggregated input.</p>
              </div>
            </div>
            <div className="prototype-card-grid">
              <ChartCard
                copy="Inspect distributions from raw records, multiple tables, or pre-aggregated bars with selection and bin-size controls."
                links={[
                  { label: 'One table', to: mHistogramTarget },
                  { label: 'Multiple tables', to: mHistogramMultiTarget },
                  { label: 'Pre-aggregated bars', to: mHistogramBarTarget },
                ]}
                preview={<HistogramPreview />}
                renderer="webgl2"
                title="m-histogram WebGL2"
              />
              <ChartCard
                copy="Explore distributions across up to 25 million records with WebGL2-compatible interactions. Rust/WASM aggregates every record by default, while WebGPU renders every resulting bin without sampling."
                links={[
                  { label: 'One table', to: mHistogramWebgpuTarget },
                  { label: 'Multiple tables', to: mHistogramWebgpuMultiTarget },
                  { label: 'Streaming', to: mHistogramWebgpuStreamingTarget },
                  { label: 'Server stream', to: mHistogramWebgpuServerStreamTarget },
                  { label: 'Pre-aggregated bars', to: mHistogramWebgpuBarTarget },
                ]}
                preview={<HistogramPreview dense />}
                renderer="webgpu"
                title="m-histogram WebGPU"
              />
            </div>
          </section>

          <section aria-labelledby="family-parallel" className="chart-family">
            <div className="chart-family-header">
              <span aria-hidden="true" className="chart-family-icon">
                <ChartSpline />
              </span>
              <div>
                <h3 id="family-parallel">Parallel coordinates</h3>
                <p>Compare records across many axes with brushing, axis zoom, and hover inspection.</p>
              </div>
            </div>
            <div className="prototype-card-grid">
              <ChartCard
                copy="Compare many records across axes with brushing, hover inspection, selection export, and adjustable line density."
                links={[
                  { label: 'One table', to: mParallelTarget },
                  { label: 'Multiple tables', to: mParallelMultiTarget },
                ]}
                preview={<ParallelPreview />}
                renderer="webgl2"
                title="m-parallel WebGL2"
              />
              <ChartCard
                copy="Explore up to 25 million rows with WebGL2-compatible interactions. WebGPU computes pairwise density over every record, while Rust/WASM-backed selection stays exact and axis zoom restores raw-detail lines."
                links={[
                  { label: 'One table', to: mParallelWebgpuTarget },
                  { label: 'Multiple tables', to: mParallelWebgpuMultiTarget },
                  { label: 'Streaming', to: mParallelWebgpuStreamingTarget },
                  { label: 'Server stream', to: mParallelWebgpuServerStreamTarget },
                ]}
                preview={<ParallelPreview dense />}
                renderer="webgpu"
                title="m-parallel WebGPU"
              />
            </div>
          </section>
        </section>
      </main>
      <footer className="site-footer">
        <div className="site-footer-inner">
          <span>m-charts · MIT</span>
          <a href={REPOSITORY_URL} rel="noreferrer" target="_blank">
            Source on GitHub
          </a>
        </div>
      </footer>
    </div>
  );
}

interface ChartCardLink {
  label: string;
  to: string;
}

function ChartCard({
  copy,
  links,
  preview,
  renderer,
  title,
}: {
  copy: string;
  links: readonly ChartCardLink[];
  preview: ReactNode;
  renderer: 'webgl2' | 'webgpu';
  title: string;
}) {
  const [primary, ...secondary] = links;

  return (
    <article className="prototype-card" data-renderer={renderer}>
      <div className="prototype-card-preview">
        {preview}
        <span className="renderer-badge" data-renderer={renderer}>
          {renderer === 'webgpu' ? 'WebGPU' : 'WebGL2'}
        </span>
      </div>
      <div className="prototype-card-body">
        <h4 className="prototype-card-title">{title}</h4>
        <p className="prototype-card-copy">{copy}</p>
        <div className="prototype-card-actions">
          {primary === undefined ? null : (
            <Link className="btn btn-primary btn-sm" to={primary.to}>
              {primary.label}
              <ArrowRight aria-hidden="true" />
            </Link>
          )}
          {secondary.map((link) => (
            <Link className="btn btn-outline btn-sm" key={link.label} to={link.to}>
              {link.label}
            </Link>
          ))}
        </div>
      </div>
    </article>
  );
}

function appendSearchParam(search: string, key: string, value: string): string {
  return appendSearchParams(search, { [key]: value });
}

function appendSearchParams(
  search: string,
  values: Readonly<Record<string, string>>,
): string {
  const params = new URLSearchParams(search);
  for (const [key, value] of Object.entries(values)) {
    params.set(key, value);
  }
  const serialized = params.toString();
  return serialized === '' ? '' : `?${serialized}`;
}


const PREVIEW_PALETTE = ['#64748b', '#2563eb', '#059669', '#7c3aed'] as const;
const PREVIEW_ACCENT = '#ea580c';
const PREVIEW_WIDTH = 320;
const PREVIEW_HEIGHT = 140;

// Deterministic pseudo-random sequence so previews render identically on
// every visit and in screenshots.
function previewRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

interface PreviewPoint {
  color: string;
  r: number;
  x: number;
  y: number;
}

function createScatterPoints(dense: boolean): readonly PreviewPoint[] {
  const random = previewRandom(dense ? 7 : 3);
  const count = dense ? 520 : 220;
  const points: PreviewPoint[] = [];
  for (let index = 0; index < count; index += 1) {
    const t = index / (count - 1);
    const x = 18 + t * (PREVIEW_WIDTH - 36);
    const phase = Math.min(3, Math.floor(t * 4));
    const wave = Math.sin(t * Math.PI * 7) * 15;
    const isAccent = index % 2 === 0;
    const baseline = isAccent ? 52 - t * 16 : 96 - t * 22;
    const spread = dense ? 9 : 7;
    points.push({
      color: isAccent ? PREVIEW_ACCENT : PREVIEW_PALETTE[phase]!,
      r: dense ? 1.35 : 1.9,
      x,
      y: baseline + wave + (random() - 0.5) * spread,
    });
  }
  return points;
}

const SCATTER_POINTS = {
  dense: createScatterPoints(true),
  sparse: createScatterPoints(false),
};

function PreviewFrame({ children }: { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      className="preview"
      focusable="false"
      preserveAspectRatio="none"
      viewBox={`0 0 ${PREVIEW_WIDTH} ${PREVIEW_HEIGHT}`}
    >
      <line className="preview-axis" x1="14" x2="14" y1="12" y2={PREVIEW_HEIGHT - 14} />
      <line
        className="preview-axis"
        x1="14"
        x2={PREVIEW_WIDTH - 10}
        y1={PREVIEW_HEIGHT - 14}
        y2={PREVIEW_HEIGHT - 14}
      />
      {children}
    </svg>
  );
}

function ScatterPreview({ dense = false }: { dense?: boolean }) {
  const points = dense ? SCATTER_POINTS.dense : SCATTER_POINTS.sparse;
  return (
    <PreviewFrame>
      {points.map((point, index) => (
        <circle
          cx={point.x}
          cy={point.y}
          fill={point.color}
          key={index}
          opacity={dense ? 0.62 : 0.78}
          r={point.r}
        />
      ))}
    </PreviewFrame>
  );
}

const HISTOGRAM_BINS = Array.from({ length: 22 }, (_, index) => {
  const center = (index - 10.5) / 4.6;
  const height = Math.exp(-center * center * 0.75);
  const shift = index / 21;
  return {
    height,
    shares: [0.32 * (1 - shift), 0.3, 0.26 + shift * 0.32, 0.12] as const,
  };
});

function HistogramPreview({ dense = false }: { dense?: boolean }) {
  const plotLeft = 22;
  const plotWidth = PREVIEW_WIDTH - 40;
  const plotBottom = PREVIEW_HEIGHT - 15;
  const plotHeight = PREVIEW_HEIGHT - 34;
  const binWidth = plotWidth / HISTOGRAM_BINS.length;
  const gap = dense ? 1 : 2;
  return (
    <PreviewFrame>
      {HISTOGRAM_BINS.flatMap((bin, index) => {
        let offset = 0;
        const total = bin.shares.reduce((sum, share) => sum + share, 0);
        return bin.shares.map((share, stack) => {
          const segment = (bin.height * plotHeight * share) / total;
          const y = plotBottom - offset - segment;
          offset += segment;
          return (
            <rect
              fill={stack === 3 ? PREVIEW_ACCENT : PREVIEW_PALETTE[stack + 1]!}
              height={Math.max(0, segment)}
              key={`${index}-${stack}`}
              opacity={0.86}
              width={binWidth - gap}
              x={plotLeft + index * binWidth}
              y={y}
            />
          );
        });
      })}
    </PreviewFrame>
  );
}

const PARALLEL_AXES = [26, 94, 162, 230, 298] as const;

function createParallelLines(dense: boolean) {
  const random = previewRandom(dense ? 11 : 5);
  const count = dense ? 90 : 34;
  return Array.from({ length: count }, (_, index) => {
    const group = index % 4;
    const anchor = [0.25, 0.45, 0.62, 0.8][group]!;
    const points = PARALLEL_AXES.map((x, axis) => {
      const drift = Math.sin((axis + 1) * (group + 1.3)) * 0.22;
      const value = Math.min(0.96, Math.max(0.04, anchor + drift + (random() - 0.5) * 0.28));
      return `${x},${12 + value * (PREVIEW_HEIGHT - 30)}`;
    }).join(' ');
    return { color: PREVIEW_PALETTE[group]!, points };
  });
}

const PARALLEL_LINES = {
  dense: createParallelLines(true),
  sparse: createParallelLines(false),
};

function ParallelPreview({ dense = false }: { dense?: boolean }) {
  const lines = dense ? PARALLEL_LINES.dense : PARALLEL_LINES.sparse;
  return (
    <svg
      aria-hidden="true"
      className="preview"
      focusable="false"
      preserveAspectRatio="none"
      viewBox={`0 0 ${PREVIEW_WIDTH} ${PREVIEW_HEIGHT}`}
    >
      {lines.map((line, index) => (
        <polyline
          fill="none"
          key={index}
          opacity={dense ? 0.32 : 0.55}
          points={line.points}
          stroke={line.color}
          strokeLinejoin="round"
          strokeWidth={dense ? 1 : 1.4}
          vectorEffect="non-scaling-stroke"
        />
      ))}
      {PARALLEL_AXES.map((x) => (
        <line className="preview-axis preview-axis-strong" key={x} x1={x} x2={x} y1="10" y2={PREVIEW_HEIGHT - 16} />
      ))}
    </svg>
  );
}
