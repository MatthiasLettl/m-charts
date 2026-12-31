import { ArrowRight } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { SegmentedControl, SegmentedControlItem } from '../../components/ui/segmented-control.tsx';
import { cn, FOCUS_OUTLINE } from '../../lib/utils.ts';
import { getDemoSizes, useLargeSizes } from '../../state/demoRows.ts';
import {
  getOverviewRendererChoice, setOverviewRendererChoice, type OverviewRenderer,
} from '../../state/overviewRendererChoice.ts';
import { createThemeAwareTo } from '../../state/themeMode.ts';
import { useWebgpuSupport, type WebgpuSupport } from '../../state/webgpuSupport.ts';
import { useThemeMode } from '../../theme/ThemeModeProvider.tsx';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getOverviewTexts } from '../../intl/texts/overview.ts';

// scripts/capture-start-page.ts takes these pictures from the running charts.
const PICTURES = import.meta.glob<string>('../../assets/card-*.webp', { eager: true, import: 'default' });

const RENDERER_LABEL: Readonly<Record<OverviewRenderer, string>> = { webgl2: 'WebGL2', webgpu: 'WebGPU' };
const WEBGPU_STATUS = {
  available: 'up to {$count} rows', checking: 'checking…', unavailable: 'not available',
} as const satisfies Record<WebgpuSupport, string>;

type Params = Readonly<Record<string, string>>;
type Variant<Label extends string = string> = readonly [label: Label, params: Params];
interface ChartFamily {
  readonly description: string;
  /** Whether a server can send its rows. */
  readonly hasServerStream?: false;
  /** Whether only the charts next to it use the renderer. */
  readonly hasRenderer?: false;
  readonly id: 'histogram' | 'line' | 'map' | 'parallel' | 'scatter' | 'table';
  readonly title: string;
  /** Several tables or lines of the same size. */
  readonly many: Variant;
  readonly other?: Variant;
}

const MILLION = { points: '1000000' };
const MULTIPLE_TABLES = ['Multiple tables', { tables: 'multi' }] as const;
const FAMILIES = [
  {
    description: 'Zoom, pan, lasso, and measure in point, bubble, and heat map views.',
    id: 'scatter', title: 'Scatter', many: MULTIPLE_TABLES,
  },
  {
    description: 'Follow values over time as lines or areas. Single peaks stay visible at every zoom.',
    id: 'line', title: 'Lines',
    many: ['50 turbines', { turbines: '50' }], other: ['Areas', { viz: 'area' }],
  },
  {
    description: 'Positions, paths, and directions on any map: flat, as a globe, or over mountains.',
    hasServerStream: false, id: 'map', title: 'Map',
    many: ['Globe', { projection: 'globe' }],
    other: ['Zurich in 3D', { basemap: 'satellite', heights: 'real', layers: 'paths,positions', map: '8.6,47.3,10,168,76', terrain: 'true' }],
  },
  {
    description: 'Stacked distributions with bin-size control, selection, and pre-aggregated input.',
    id: 'histogram', title: 'Histogram',
    many: MULTIPLE_TABLES, other: ['Pre-aggregated bars', { histMode: 'bar' }],
  },
  {
    description: 'Compare records across many axes with brushing, axis zoom, and hover inspection.',
    id: 'parallel', title: 'Parallel coordinates', many: MULTIPLE_TABLES,
  },
  {
    description: 'Scroll, sort, and select every row, or flatten the rows until all of them fit on the screen.',
    hasRenderer: false, hasServerStream: false, id: 'table', title: 'Table',
    many: ['All rows at a glance', { sort: 'fare.desc', view: 'overview' }], other: ['Search names', { table: 'people' }],
  },
] as const satisfies readonly ChartFamily[];

const OPEN = {
  histogram: 'Open histogram', line: 'Open lines', map: 'Open map', parallel: 'Open parallel coordinates', scatter: 'Open scatter',
  table: 'Open table',
} as const satisfies Record<ChartFamily['id'], string>;

/** The chart pages, all opened with the same renderer. */
export function ChartGallery() {
  const t = useTexts(getOverviewTexts);
  const { search } = useLocation();
  const { themeMode, themePreference } = useThemeMode();
  const support = useWebgpuSupport();
  const [choice, setChoice] = useState(getOverviewRendererChoice);
  // WebGPU leads once the browser confirms an adapter. WebGL2 always works.
  const renderer = support === 'available' ? (choice ?? 'webgpu') : 'webgl2';
  const choose = (value: OverviewRenderer) => {
    setOverviewRendererChoice(value);
    setChoice(value);
  };
  const isStrong = renderer === 'webgpu' && navigator.hardwareConcurrency > 4 && !matchMedia('(pointer: coarse)').matches;
  const createTarget = (id: string, values: Params) => {
    const params = new URLSearchParams(search);
    for (const [key, value] of Object.entries({ renderer, ...values })) params.set(key, value);
    return createThemeAwareTo(`/m-${id}`, `?${params}`, themePreference, { preserveKeys: ['renderer', ...Object.keys(values)] });
  };

  return (
    <section aria-labelledby="gallery-title" className="scroll-mt-20" id="chart-gallery">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-x-12 gap-y-6">
        <div className="max-w-xl">
          <h2 className="m-0 text-[1.75rem] leading-[1.15] font-semibold tracking-[-0.02em] sm:text-4xl" id="gallery-title">{t('Chart gallery')}</h2>
          <p className="m-0 mt-3 text-base leading-relaxed text-pretty text-muted-foreground">
            {support === 'unavailable'
              ? t('WebGPU is not available in this browser, so the cards open the WebGL2 versions.')
              : t('Every chart runs on WebGPU and WebGL2. Only the table needs neither. Pick a renderer.')}
          </p>
        </div>
        <RendererChoice onChoose={choose} renderer={renderer} support={support} />
      </div>
      <div className="grid gap-5 lg:grid-cols-3">
        {FAMILIES.map((family) => {
          const { description, id, many } = family;
          const title = t(family.title);
          const rows = renderer === 'webgpu' || 'hasRenderer' in family ? MILLION : {};
          const suffix = 'hasRenderer' in family ? null : RENDERER_LABEL[renderer];
          const variants: readonly Variant[] = [
            [t(many[0]), { ...rows, ...many[1] }],
            [t('Streaming'), { ...MILLION, webgpuData: 'stream-local' }],
            ...('hasServerStream' in family ? [] : [[t('Server stream'), { webgpuData: 'stream-function' }] as const]),
            ...('other' in family ? [[t(family.other[0]), family.other[1]] as const] : []),
            [t('Formulas'), { formulas: '1', points: isStrong ? '10000000' : MILLION.points }],
          ];
          return (
            <article
              aria-labelledby={`chart-card-${id}`}
              className="prototype-card group/card relative flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xs transition-[border-color,box-shadow] duration-200 hover:border-border-strong hover:shadow-lg sm:max-lg:grid sm:max-lg:grid-cols-[5fr_6fr]"
              data-chart={id}
              data-renderer={renderer}
              key={id}
            >
              <div className="aspect-video overflow-hidden border-b border-border bg-plot sm:max-lg:aspect-auto sm:max-lg:border-r sm:max-lg:border-b-0">
                <img
                  alt=""
                  className="block size-full object-cover transition-transform duration-500 ease-out group-hover/card:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover/card:scale-100"
                  height={450}
                  loading="lazy"
                  src={PICTURES[`../../assets/card-${id}-${themeMode}.webp`]}
                  width={800}
                />
              </div>
              <div className="flex min-w-0 flex-1 flex-col p-5">
                <h3 className="prototype-card-title m-0 text-lg leading-snug font-semibold tracking-tight" id={`chart-card-${id}`}>{title}</h3>
                <p className="m-0 mt-1 text-[0.9375rem] leading-normal text-pretty text-muted-foreground">{t(description)}</p>
                <div
                  aria-label={suffix === null ? t('{$chart} variants', { chart: title }) : t('{$chart} {$renderer} variants', { chart: title, renderer: suffix })}
                  className="relative z-1 mt-4 mb-5 flex flex-wrap gap-x-4 gap-y-1.5 self-start text-sm"
                  role="group"
                >
                  {variants.map(([label, values]) => (
                    <Link
                      className={cn(
                        'rounded-sm text-muted-foreground underline decoration-border-strong underline-offset-4 transition-colors hover:text-foreground hover:decoration-foreground pointer-coarse:py-1',
                        FOCUS_OUTLINE,
                      )}
                      key={label}
                      to={createTarget(id, values)}
                    >
                      {label}<span className="sr-only"> ({[title, suffix].filter(Boolean).join(', ')})</span>
                    </Link>
                  ))}
                </div>
                {/* This link covers the card below the other links. */}
                <Link
                  className={cn('mt-auto inline-flex items-center gap-1.5 self-start rounded-sm text-[0.9375rem] font-semibold text-foreground no-underline after:absolute after:inset-0', FOCUS_OUTLINE)}
                  to={createTarget(id, rows)}
                >
                  {t(OPEN[id])}{suffix === null ? null : <span className="sr-only"> ({suffix})</span>}
                  <ArrowRight aria-hidden="true" className="size-4 transition-transform duration-200 group-hover/card:translate-x-0.5 motion-reduce:transition-none" />
                </Link>
              </div>
            </article>
          );
        })}
      </div>
      <p className="m-0 mt-5 max-w-3xl text-sm leading-relaxed text-pretty text-muted-foreground">
        {t('Where many rows share a pixel, a chart leaves out what others cover, or shows the density instead. Selections still use all rows. Sources of the map picture:')}{' '}
        <SourceLink href="https://versatiles.org">VersaTiles</SourceLink>,{' '}
        <SourceLink href="https://www.openstreetmap.org/copyright">©&nbsp;OpenStreetMap contributors</SourceLink>,{' '}
        <SourceLink href="https://doi.org/10.5281/zenodo.7254221">ESA WorldCover 2021</SourceLink>{' '}
        (<SourceLink href="https://creativecommons.org/licenses/by/4.0/">CC&nbsp;BY&nbsp;4.0</SourceLink>), {t('modified')}.
      </p>
    </section>
  );
}

function SourceLink({ children, href }: { children: ReactNode; href: string }) {
  return <a className={cn('rounded-sm underline decoration-border-strong underline-offset-4 hover:text-foreground', FOCUS_OUTLINE)} href={href} rel="noreferrer" target="_blank">{children}</a>;
}

function RendererChoice({ onChoose, renderer, support }: {
  onChoose: (renderer: OverviewRenderer) => void;
  renderer: OverviewRenderer;
  support: WebgpuSupport;
}) {
  const t = useTexts(getOverviewTexts);
  const id = useId();
  const largeSizes = useLargeSizes(true);
  return (
    <SegmentedControl
      aria-label={t('Renderer')}
      className="w-full max-w-80"
      onValueChange={(value) => onChoose(value as OverviewRenderer)}
      value={renderer}
    >
      {(['webgpu', 'webgl2'] as const).map((value) => (
        <SegmentedControlItem
          aria-describedby={`${id}-${value}`}
          aria-label={RENDERER_LABEL[value]}
          disabled={value === 'webgpu' && support !== 'available'}
          key={value}
          // A click on what is selected already does not change the value, but still is a choice.
          onClick={() => onChoose(value)}
          value={value}
        >
          <span className="text-[0.8125rem] font-semibold">{RENDERER_LABEL[value]}</span>
          <span id={`${id}-${value}`}>{value === 'webgpu' ? t(WEBGPU_STATUS[support], { count: t.compact(largeSizes.at(-1) ?? getDemoSizes().at(-1)!) }) : t('in every browser')}</span>
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}
