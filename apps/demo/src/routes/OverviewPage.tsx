import { ArrowRight, ChartColumnStacked, ChartScatter, ChartSpline, Sparkles } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';

// Screenshots of /explorer with 1M rides. Phones get the scatter plot only.
import explorerDark from '../assets/explorer-dark.webp';
import explorerLight from '../assets/explorer-light.webp';
import explorerPhoneDark from '../assets/explorer-phone-dark.webp';
import explorerPhoneLight from '../assets/explorer-phone-light.webp';
import { Button } from '../components/ui/button.tsx';
import { SegmentedControl, SegmentedControlItem } from '../components/ui/segmented-control.tsx';
import { cn, FOCUS_OUTLINE } from '../lib/utils.ts';
import { REPOSITORY_URL } from '../state/demoRouteMeta.ts';
import {
  getOverviewRendererChoices,
  setOverviewRendererChoice,
} from '../state/overviewRendererChoices.ts';
import { createThemeAwareTo } from '../state/themeMode.ts';
import {
  WEBGPU_AUTO_GENERATE_PARAM,
  WEBGPU_AUTO_GENERATE_VALUE,
} from '../state/webgpuAutoGenerate.ts';
import { useWebgpuSupport, type WebgpuSupport } from '../state/webgpuSupport.ts';
import { ThemeModeSwitch } from '../theme/ThemeModeSwitch.tsx';
import { useThemeMode } from '../theme/ThemeModeProvider.tsx';
import { BrandLink, GithubMark, RendererBadge } from './DemoRouteChrome.tsx';

type Renderer = 'webgpu' | 'webgl2';

interface ChartLink {
  label: string;
  to: string;
}

interface RendererOption {
  note: string;
  open: string;
  variants: readonly ChartLink[];
}

interface ChartFamily {
  description: string;
  icon: ReactNode;
  id: 'scatter' | 'histogram' | 'parallel';
  packageName: string;
  preview: (dense: boolean) => ReactNode;
  renderers: Record<Renderer, RendererOption>;
  title: string;
}

const WEBGPU_UNAVAILABLE = 'WebGPU is not available in this browser';
const WEBGPU_STATUS_LABEL: Readonly<Record<WebgpuSupport, string>> = {
  available: 'up to 25M',
  checking: 'checking…',
  unavailable: 'not available',
};
const AUTO_GENERATE = { [WEBGPU_AUTO_GENERATE_PARAM]: WEBGPU_AUTO_GENERATE_VALUE } as const;
const RENDERER_LABEL: Readonly<Record<Renderer, string>> = { webgl2: 'WebGL2', webgpu: 'WebGPU' };

/** Topic, what m-charts does, what stays with the application. */
const ROLES: readonly (readonly [string, string, string])[] = [
  ['Data', 'Bins, filters and transforms the rows you loaded', 'Where rows come from and which ones to load'],
  [
    'Drawing',
    'Draws your data on WebGPU or WebGL2, and can switch to samples or density when a view gets too dense',
    'The color and opacity of each row, and for points also size and shape',
  ],
  [
    'Interaction',
    'Zooms, pans, selects and shows what is under the pointer, with default gestures for mouse and touch',
    'What each gesture does: keep it, change it or handle it yourself',
  ],
  [
    'Selection',
    'Finds matching rows even when they are not drawn individually, can filter linked charts, and sends your code an event',
    'What happens next: update a table, save, start a query',
  ],
  [
    'Interface',
    'Optional axes, highlights, and the positions for your overlays',
    'Selection outlines, tooltips, legends and menus: your app draws them',
  ],
];

export function OverviewPage() {
  const location = useLocation();
  const { themeMode, themePreference } = useThemeMode();
  const webgpuSupport = useWebgpuSupport();
  const [choices, setChoices] = useState(getOverviewRendererChoices);
  const chooseRenderer = (chartId: string, value: Renderer) => {
    setChoices(setOverviewRendererChoice(chartId, value));
  };
  // Each card opens the chart's single route with the chosen renderer. The
  // larger WebGPU samples generate a missing dataset right away
  // (?generate=auto), so every link lands on a chart.
  const target = (
    path: string,
    renderer: Renderer,
    values: Readonly<Record<string, string>> = {},
  ) => createThemeAwareTo(
    path,
    appendSearchParams(location.search, { renderer, ...values }),
    themePreference,
    { preserveKeys: ['renderer', ...Object.keys(values)] },
  );
  const dark = themeMode === 'dark';
  const explorerTo = createThemeAwareTo('/explorer', location.search, themePreference, { preserveKeys: ['renderer'] });
  const largeSample = { points: '1000000', ...AUTO_GENERATE };
  const streamVariants = (path: string, renderer: Renderer): ChartLink[] => [
    {
      label: 'Streaming',
      to: target(path, renderer, { points: '1000000', webgpuData: 'stream-local' }),
    },
    {
      label: 'Server stream',
      to: target(path, renderer, { webgpuData: 'stream-function' }),
    },
  ];

  const families: readonly ChartFamily[] = [
    {
      description: 'Zoom, pan, lasso, and measure in point, bubble, and heat map views.',
      icon: <ChartScatter />,
      id: 'scatter',
      packageName: 'm-scatter',
      preview: (dense) => <ScatterPreview dense={dense} />,
      renderers: {
        webgpu: {
          note: 'Up to 25M points. In point mode, each subplot draws a sample above 1M visible points. Selections still use all rows.',
          open: target('/m-scatter', 'webgpu', largeSample),
          variants: [
            { label: 'Multiple tables', to: target('/m-scatter', 'webgpu', { ...largeSample, tables: 'multi' }) },
            ...streamVariants('/m-scatter', 'webgpu'),
          ],
        },
        webgl2: {
          note: 'Start with 1M points. Larger datasets depend on graphics memory and texture limits.',
          open: target('/m-scatter', 'webgl2'),
          variants: [
            { label: 'Multiple tables', to: target('/m-scatter', 'webgl2', { tables: 'multi' }) },
            ...streamVariants('/m-scatter', 'webgl2'),
          ],
        },
      },
      title: 'Scatter',
    },
    {
      description: 'Stacked distributions with bin-size control, selection, and pre-aggregated input.',
      icon: <ChartColumnStacked />,
      id: 'histogram',
      packageName: 'm-histogram',
      preview: (dense) => <HistogramPreview dense={dense} />,
      renderers: {
        webgpu: {
          note: 'Up to 25M records aggregated in Rust/WASM. The dataset is generated in your browser on first open.',
          open: target('/m-histogram', 'webgpu', { points: '1000000' }),
          variants: [
            { label: 'Multiple tables', to: target('/m-histogram', 'webgpu', { points: '1000000', tables: 'multi' }) },
            ...streamVariants('/m-histogram', 'webgpu'),
            { label: 'Pre-aggregated bars', to: target('/m-histogram', 'webgpu', { histMode: 'bar' }) },
          ],
        },
        webgl2: {
          note: 'Start with 1M records, choose a larger dataset or explore pre-aggregated bars.',
          open: target('/m-histogram', 'webgl2'),
          variants: [
            { label: 'Multiple tables', to: target('/m-histogram', 'webgl2', { tables: 'multi' }) },
            ...streamVariants('/m-histogram', 'webgl2'),
            { label: 'Pre-aggregated bars', to: target('/m-histogram', 'webgl2', { histMode: 'bar' }) },
          ],
        },
      },
      title: 'Histogram',
    },
    {
      description: 'Compare records across many axes with brushing, axis zoom, and hover inspection.',
      icon: <ChartSpline />,
      id: 'parallel',
      packageName: 'm-parallel',
      preview: (dense) => <ParallelPreview dense={dense} />,
      renderers: {
        webgpu: {
          note: 'View up to 25M rows as density. Your browser prepares 1M rows automatically and larger sizes on request.',
          open: target('/m-parallel', 'webgpu', largeSample),
          variants: [
            { label: 'Multiple tables', to: target('/m-parallel', 'webgpu', { ...largeSample, tables: 'multi' }) },
            ...streamVariants('/m-parallel', 'webgpu'),
          ],
        },
        webgl2: {
          note: 'Start with 1M rows, drawn as density. Larger datasets depend on graphics memory and texture limits.',
          open: target('/m-parallel', 'webgl2'),
          variants: [
            { label: 'Multiple tables', to: target('/m-parallel', 'webgl2', { tables: 'multi' }) },
            ...streamVariants('/m-parallel', 'webgl2'),
          ],
        },
      },
      title: 'Parallel coordinates',
    },
  ];

  return (
    <div className="overview-shell flex min-h-screen flex-col bg-background text-foreground">
      <header className="sticky top-0 z-30 border-b border-border bg-background/85 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6">
          <BrandLink to={createThemeAwareTo('/', location.search, themePreference)} />
          <nav aria-label="Site" className="flex items-center gap-1">
            <Button asChild size="sm" variant="ghost"><Link to={explorerTo}>Explorer</Link></Button>
            <Button asChild size="sm" variant="ghost">
              <a aria-label="m-charts on GitHub" href={REPOSITORY_URL} rel="noreferrer" target="_blank">
                <GithubMark />
                <span className="max-sm:hidden">GitHub</span>
              </a>
            </Button>
            <ThemeModeSwitch />
          </nav>
        </div>
      </header>

      <main aria-labelledby="overview-title" className="flex-1">
        <section className="relative isolate">
          <div
            aria-hidden="true"
            className="absolute inset-0 -z-10 bg-[radial-gradient(60%_100%_at_50%_0%,var(--brand-soft),transparent_70%)]"
          />
          <div className="mx-auto flex max-w-4xl flex-col items-center gap-4 px-4 pt-8 pb-8 text-center sm:px-6 sm:pt-10">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-muted-foreground shadow-xs">
              <Sparkles aria-hidden="true" className="size-3.5" />
              Open source · WebGL2 · WebGPU · Rust/WASM
            </span>
            <h1
              className="m-0 text-3xl leading-[1.08] font-bold tracking-tight text-balance sm:text-4xl lg:text-[2.5rem]"
              id="overview-title"
            >
              Explore millions of rows without giving up control
            </h1>
            <p className="m-0 max-w-[46rem] text-base leading-relaxed text-pretty text-muted-foreground">
              m-charts is a charting library that does the heavy work in the browser: drawing, binning, zooming,
              selecting and filtering. You style individual rows, assign gestures and decide how your app responds
              to events. It works with any framework or none.{' '}
              <span className="sm:block">
                Open source under the MIT license:{' '}
                <a
                  className={cn('font-medium text-foreground underline underline-offset-4', FOCUS_OUTLINE)}
                  href={REPOSITORY_URL}
                  rel="noreferrer"
                  target="_blank"
                >
                  MatthiasLettl/m-charts
                </a>
                .
              </span>
            </p>
            <div className="mt-1 grid w-full max-w-80 gap-2.5 sm:flex sm:w-auto sm:max-w-none">
              <Button asChild size="lg">
                <Link to={explorerTo}>
                  Open the explorer
                  <ArrowRight aria-hidden="true" />
                </Link>
              </Button>
              <Button asChild size="lg" variant="outline">
                <a href="#chart-gallery">Browse charts</a>
              </Button>
            </div>
          </div>
          <figure className="m-0 mx-auto max-w-6xl px-4 pb-12 sm:px-6">
            <Link
              className={cn('block overflow-hidden rounded-xl border border-border bg-background shadow-lg transition-shadow hover:shadow-xl', FOCUS_OUTLINE)}
              to={explorerTo}
            >
              <picture>
                <source height={1070} media="(max-width: 639px)" srcSet={dark ? explorerPhoneDark : explorerPhoneLight} width={902} />
                <img
                  alt="The explorer: linked charts of a million rides"
                  className="block h-auto w-full"
                  height={1210}
                  src={dark ? explorerDark : explorerLight}
                  width={2208}
                />
              </picture>
            </Link>
            <figcaption className="mt-3 text-center text-sm text-balance text-muted-foreground">
              The explorer: select in one chart and the others follow. It also opens your own CSV and Parquet files.
            </figcaption>
          </figure>
        </section>

        <section aria-labelledby="role-title" className="mx-auto max-w-6xl px-4 pt-2 pb-16 sm:px-6">
          <h2 className="m-0 text-center text-2xl font-semibold tracking-tight text-balance" id="role-title">What m-charts does, and what it leaves to you</h2>
          <p className="m-0 mx-auto mt-2 max-w-[46rem] text-center text-sm leading-relaxed text-balance text-muted-foreground">
            m-charts does the work that has to stay fast with millions of rows. The decisions that shape your product
            stay in your code. Default gestures and axes get you started, and you can replace them.
          </p>
          {/* Phones show the topic above both columns. The roles keep it a table there. */}
          <table
            className="mt-6 w-full table-fixed border-separate border-spacing-0 overflow-hidden rounded-xl border border-border bg-card text-left text-sm shadow-xs max-sm:block"
            role="table"
          >
            <thead className="max-sm:block" role="rowgroup">
              <tr className="bg-muted max-sm:grid max-sm:grid-cols-2" role="row">
                <th className="w-32 border-b border-border px-4 py-2.5 font-semibold max-sm:sr-only" role="columnheader" scope="col">Topic</th>
                <th className="border-b border-border px-4 py-2.5 font-semibold sm:border-l" role="columnheader" scope="col">m-charts</th>
                <th className="border-b border-l border-border px-4 py-2.5 font-semibold" role="columnheader" scope="col">You decide</th>
              </tr>
            </thead>
            <tbody className="max-sm:block" role="rowgroup">
              {ROLES.map(([topic, library, app]) => (
                <tr
                  className="max-sm:grid max-sm:grid-cols-2 max-sm:border-b max-sm:border-border max-sm:last:border-b-0 sm:[&:last-child>*]:border-b-0"
                  key={topic}
                  role="row"
                >
                  <th className="border-border px-4 py-2.5 align-top leading-snug font-semibold max-sm:col-span-2 max-sm:pb-0 sm:border-b" role="rowheader" scope="row">{topic}</th>
                  <td className="border-border px-4 py-2.5 align-top leading-snug max-sm:pt-1 sm:border-b sm:border-l" role="cell">{library}</td>
                  <td className="border-border px-4 py-2.5 align-top leading-snug max-sm:pt-1 sm:border-b sm:border-l" role="cell">{app}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="m-0 mx-auto mt-5 max-w-[46rem] text-center text-sm leading-relaxed text-balance text-muted-foreground">
            m-charts gives you fast building blocks, not a ready-made dashboard. Your coding agent can build the rest:
            the package includes{' '}
            <a
              className={cn('font-medium whitespace-nowrap text-foreground underline underline-offset-4', FOCUS_OUTLINE)}
              href={`${REPOSITORY_URL}/blob/main/packages/m-charts/llms.md`}
              rel="noreferrer"
              target="_blank"
            >
              an integration guide
            </a>{' '}
            written for agents and people.
          </p>
        </section>

        <section
          aria-labelledby="gallery-title"
          className="gallery mx-auto max-w-6xl scroll-mt-20 px-4 pb-14 sm:px-6"
          id="chart-gallery"
        >
          <div className="mb-6 text-center">
            <h2 className="m-0 text-2xl font-semibold tracking-tight" id="gallery-title">
              Chart gallery
            </h2>
            <p className="m-0 mt-2 text-sm leading-relaxed text-balance text-muted-foreground">
              {webgpuSupport === 'unavailable'
                ? `${WEBGPU_UNAVAILABLE}, so the cards open the WebGL2 versions.`
                : 'Every chart runs on WebGPU and WebGL2. Pick a renderer per card.'}
            </p>
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            {families.map((family) => (
              <ChartCard
                choice={choices[family.id] ?? null}
                family={family}
                key={family.id}
                onChoose={(value) => chooseRenderer(family.id, value)}
                webgpuSupport={webgpuSupport}
              />
            ))}
          </div>
        </section>
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-5 text-sm text-muted-foreground sm:px-6">
          <span>m-charts · MIT</span>
          <a className={cn('rounded-sm hover:text-foreground', FOCUS_OUTLINE)} href={REPOSITORY_URL} rel="noreferrer" target="_blank">
            Source on GitHub
          </a>
        </div>
      </footer>
    </div>
  );
}

function ChartCard({
  choice,
  family,
  onChoose: choose,
  webgpuSupport,
}: {
  choice: Renderer | null;
  onChoose: (value: Renderer) => void;
  family: ChartFamily;
  webgpuSupport: WebgpuSupport;
}) {
  const webgpuStatusId = useId();
  const webgl2StatusId = useId();
  // WebGPU leads once the browser confirms an adapter; until then (and when it
  // is unavailable) WebGL2 is selected. WebGL2 is always reachable.
  const renderer: Renderer =
    webgpuSupport === 'available' ? (choice ?? 'webgpu') : 'webgl2';
  const option = family.renderers[renderer];
  const titleId = `chart-card-${family.id}`;

  return (
    <article
      aria-labelledby={titleId}
      className="prototype-card group/card flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xs sm:max-lg:grid sm:max-lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]"
      data-chart={family.id}
      data-renderer={renderer}
    >
      <div
        className="relative aspect-[16/5.5] border-b border-border bg-plot sm:max-lg:aspect-auto sm:max-lg:border-r sm:max-lg:border-b-0"
        style={PREVIEW_GRID_STYLE}
      >
        {family.preview(renderer === 'webgpu')}
        <RendererBadge
          className="absolute top-3 left-3 bg-card/90 backdrop-blur-sm"
          renderer={renderer}
        />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-3 p-4 pb-4">
        <div className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className="grid size-8 shrink-0 place-items-center rounded-md border border-border bg-muted text-muted-foreground [&_svg]:size-4"
          >
            {family.icon}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <h3 className="prototype-card-title m-0 text-base font-semibold" id={titleId}>
                {family.title}
              </h3>
              <code className="bg-transparent p-0 text-xs text-muted-foreground">
                {family.packageName}
              </code>
            </div>
            <p className="m-0 mt-0.5 text-sm leading-snug text-muted-foreground">
              {family.description}
            </p>
          </div>
        </div>

        <SegmentedControl
          aria-label={`${family.title} renderer`}
          onValueChange={(value) => {
            if (value === 'webgpu' || value === 'webgl2') choose(value);
          }}
          value={renderer}
        >
          <SegmentedControlItem
            aria-describedby={webgpuStatusId}
            aria-label="WebGPU"
            disabled={webgpuSupport !== 'available'}
            // Clicking the preselected WebGPU fires no value change; record it
            // as an explicit choice so it is remembered.
            onClick={() => choose('webgpu')}
            title={webgpuSupport === 'unavailable' ? WEBGPU_UNAVAILABLE : undefined}
            value="webgpu"
          >
            <span className="text-[0.8125rem] font-semibold">WebGPU</span>
            <span id={webgpuStatusId}>{WEBGPU_STATUS_LABEL[webgpuSupport]}</span>
          </SegmentedControlItem>
          <SegmentedControlItem
            aria-describedby={webgl2StatusId}
            aria-label="WebGL2"
            // While the WebGPU check runs WebGL2 is already selected, so a
            // click fires no value change; record it as an explicit choice.
            onClick={() => choose('webgl2')}
            value="webgl2"
          >
            <span className="text-[0.8125rem] font-semibold">WebGL2</span>
            <span id={webgl2StatusId}>1M default</span>
          </SegmentedControlItem>
        </SegmentedControl>

        <p className="m-0 min-h-[2.75em] text-xs leading-snug text-pretty text-muted-foreground">
          {option.note}
        </p>

        {option.variants.length > 0 ? (
          <div
            aria-label={`${family.title} ${RENDERER_LABEL[renderer]} variants`}
            className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-1.5 text-xs lg:min-h-[2.75rem]"
            role="group"
          >
            <span className="font-medium text-muted-foreground">Variants</span>
            <span className="flex flex-wrap gap-x-1 gap-y-0.5">
              {option.variants.map((variant) => (
                <Link
                  className="rounded-sm px-1.5 py-0.5 font-medium text-foreground/80 underline decoration-foreground/30 underline-offset-4 transition-colors outline-hidden hover:bg-accent hover:text-foreground hover:decoration-foreground/40 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-foreground"
                  key={variant.label}
                  to={variant.to}
                >
                  {variant.label}
                  <span className="sr-only">
                    {' '}
                    ({family.title}, {RENDERER_LABEL[renderer]})
                  </span>
                </Link>
              ))}
            </span>
          </div>
        ) : null}

        <Button asChild className="mt-auto w-full" size="sm" variant="outline">
          <Link to={option.open}>
            Open {family.title.toLowerCase()}
            <span className="sr-only"> ({RENDERER_LABEL[renderer]})</span>
            <ArrowRight aria-hidden="true" />
          </Link>
        </Button>
      </div>
    </article>
  );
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
const PREVIEW_AXIS_STYLE = { stroke: 'var(--border-strong)', strokeWidth: 1 } as const;
const PREVIEW_STRONG_AXIS_STYLE = { stroke: 'var(--plot-axis)', strokeOpacity: 0.55, strokeWidth: 1 } as const;
const PREVIEW_GRID_STYLE = {
  backgroundImage:
    'linear-gradient(var(--plot-grid) 1px, transparent 1px), linear-gradient(90deg, var(--plot-grid) 1px, transparent 1px)',
  backgroundSize: '100% 25%, 12.5% 100%',
} as const;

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
      className="block size-full"
      focusable="false"
      preserveAspectRatio="none"
      viewBox={`0 0 ${PREVIEW_WIDTH} ${PREVIEW_HEIGHT}`}
    >
      <line style={PREVIEW_AXIS_STYLE} vectorEffect="non-scaling-stroke" x1="14" x2="14" y1="12" y2={PREVIEW_HEIGHT - 14} />
      <line
        style={PREVIEW_AXIS_STYLE}
        vectorEffect="non-scaling-stroke"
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
        // Zero-length round-capped lines with a non-scaling stroke stay round
        // even though the preview stretches to its card (preserveAspectRatio="none").
        <line
          key={index}
          opacity={dense ? 0.62 : 0.78}
          stroke={point.color}
          strokeLinecap="round"
          strokeWidth={point.r * 2.2}
          vectorEffect="non-scaling-stroke"
          x1={point.x}
          x2={point.x}
          y1={point.y}
          y2={point.y}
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
      className="block size-full"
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
        <line
          key={x}
          style={PREVIEW_STRONG_AXIS_STYLE}
          vectorEffect="non-scaling-stroke"
          x1={x}
          x2={x}
          y1="10"
          y2={PREVIEW_HEIGHT - 16}
        />
      ))}
    </svg>
  );
}
