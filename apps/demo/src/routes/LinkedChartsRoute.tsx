import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';

import {
  createDefaultHistogramAxes, createDefaultHistogramBindings, createDefaultHistogramViewport,
  createDefaultParallelAxes, createDefaultParallelBindings, createDefaultScatterAxes, createDefaultScatterBindings,
  createHistogramClientDataView, createHistogramPlot,
  createParallelClientDataView, createParallelDomBrushHitTest, createParallelPlot, createParallelPlotBuffers,
  createPlotLink, createScatterClientDataView, createScatterPlot, createSharedGpu,
  type HistogramPlotInstance, type ParallelPlotInstance, type PlotLink, type ScatterPlotInstance,
} from '@matthiaslettl/m-charts';
import { Button } from '../components/ui/button.tsx';
import { SegmentedControl, SegmentedControlItem } from '../components/ui/segmented-control.tsx';
import { createTaxiRides, TAXI_ZONES, type TaxiRides } from '../data/taxiRides.ts';
import type { DemoGpu } from '../state/demoGpu.ts';
import { useDemoRenderer, type DemoRenderer, type ResolvedDemoRenderer } from '../state/demoRenderer.ts';
import { createThemeAwareTo, type ThemeMode } from '../state/themeMode.ts';
import {
  createHistogramRendererTheme, getFastScatterTheme, getParallelFastTheme,
} from '../theme/plotTheme.ts';
import { useThemeMode } from '../theme/ThemeModeProvider.tsx';
import { DemoTopBar } from './DemoRouteChrome.tsx';

const ROW_COUNTS = [1_000_000, 5_000_000] as const;
const AXES = [
  { domain: { max: 24, min: 0 }, key: 'hour', label: 'Hour', unit: 'h' },
  { domain: { max: 40, min: 0 }, key: 'distance', label: 'Distance', unit: 'km' },
  { domain: { max: 100, min: 0 }, key: 'duration', label: 'Duration', unit: 'min' },
  { domain: { max: 120, min: 0 }, key: 'fare', label: 'Fare', unit: '€' },
  { domain: { max: 40, min: 0 }, key: 'tip', label: 'Tip', unit: '%' },
] as const;

/** Filters that belong to the page, not to a chart. The link treats them like any other selection. */
const QUICK_FILTERS: readonly { id: string; label: string; test: (rides: TaxiRides, ride: number) => boolean }[] = [
  { id: 'night', label: 'Night rides', test: ({ hour }, ride) => hour[ride]! >= 22 || hour[ride]! < 5 },
  { id: 'long', label: 'Over 20 km', test: ({ distance }, ride) => distance[ride]! > 20 },
  { id: 'no-tip', label: 'No tip', test: ({ tip }, ride) => tip[ride] === 0 },
];

interface LinkedCharts {
  dispose(): void;
  readonly gpu: DemoGpu;
  readonly link: PlotLink;
  readonly renderer: ResolvedDemoRenderer;
  readonly rides: TaxiRides;
  setTheme(mode: ThemeMode): void;
}

const HISTOGRAMS = ['hour', 'duration', 'tip'] as const;
const HISTOGRAM_CAPTIONS = Object.fromEntries(AXES.map(({ key, label, unit }) => [key, `${label} (${unit})`]));

type Hosts = Record<'parallel' | 'scatter' | (typeof HISTOGRAMS)[number], HTMLElement>;

export function LinkedChartsRoute() {
  const { search } = useLocation();
  const { themeMode } = useThemeMode();
  const [renderer] = useDemoRenderer();
  const [searchParams, setSearchParams] = useSearchParams();
  const points = Number(searchParams.get('points'));
  const rowCount = Number.isInteger(points) && points > 0 && points <= ROW_COUNTS[1] ? points : ROW_COUNTS[0];
  const hostsRef = useRef({} as Hosts);
  const [charts, setCharts] = useState<LinkedCharts | null>(null);
  const [failed, setFailed] = useState(false);
  const [matches, setMatches] = useState<number>(rowCount);
  const [active, setActive] = useState<ReadonlySet<string>>(new Set());
  const themeRef = useRef(themeMode);

  useEffect(() => {
    themeRef.current = themeMode;
    charts?.setTheme(themeMode);
  }, [charts, themeMode]);

  useEffect(() => {
    const creation = new AbortController();
    let created: LinkedCharts | null = null;
    const start = async () => {
      // Shows the loading text before the rides are generated.
      await new Promise((done) => setTimeout(done, 30));
      if (creation.signal.aborted) return;
      const hosts = hostsRef.current;
      created = await createLinkedCharts(hosts, createTaxiRides(rowCount), renderer, themeRef.current, creation.signal);
      if (creation.signal.aborted) {
        created.dispose();
        return;
      }
      const { link } = created;
      setMatches(link.getCount());
      link.on('change', () => {
        setMatches(link.getCount());
        setActive(new Set([...QUICK_FILTERS, ...Object.keys(hosts).map((id) => ({ id }))]
          .flatMap(({ id }) => link.getSelection(id) === null ? [] : [id])));
      });
      setCharts(created);
    };
    start().catch((error: unknown) => {
      if (creation.signal.aborted) return;
      console.error(error);
      setFailed(true);
    });
    return () => {
      creation.abort();
      created?.dispose();
      setCharts(null);
      setFailed(false);
      setActive(new Set());
    };
  }, [renderer, rowCount]);

  const toggleQuickFilter = ({ id, test }: (typeof QUICK_FILTERS)[number]) => {
    if (charts === null) return;
    const { link, rides } = charts;
    if (active.has(id)) {
      link.clear(id);
      return;
    }
    const mask = new Uint32Array(Math.ceil(rides.count / 32));
    for (let ride = 0; ride < rides.count; ride += 1) {
      if (test(rides, ride)) mask[ride >>> 5]! |= 1 << (ride & 31);
    }
    link.setSelection(id, { mask });
  };
  const status = failed ? 'The charts could not start in this browser.'
    : charts === null ? `Preparing ${formatCount(rowCount)} rides…` : null;

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground lg:h-dvh lg:min-h-[44rem]">
      <DemoTopBar
        gpu={charts?.gpu ?? null}
        overviewTo={createThemeAwareTo('/', search, themeMode)}
        renderer={charts?.renderer ?? null}
        title="Linked"
      />
      <main className="flex min-h-0 flex-1 flex-col gap-3 p-3 sm:p-4" data-charts={charts === null ? 'pending' : 'ready'}>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <p aria-live="polite" className="m-0 text-lg font-semibold tracking-tight tabular-nums" data-testid="linked-count">
              {formatCount(charts?.rides.count === rowCount ? matches : rowCount)}
              <span className="font-normal text-muted-foreground"> of {formatCount(rowCount)} rides match</span>
            </p>
            <p className="m-0 mt-0.5 text-sm text-muted-foreground">
              <span className="pointer-coarse:hidden">
                Drag with the right mouse button in any chart, or hold a finger and drag. The others follow, and only rides that match all selections stay.
              </span>
              <span className="hidden pointer-coarse:inline">Filter all charts at once. To select inside a chart, use a mouse.</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div aria-label="Quick filters" className="flex flex-wrap gap-2" role="group">
              {QUICK_FILTERS.map((filter) => (
                <Button
                  aria-pressed={active.has(filter.id)}
                  className="aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                  disabled={charts === null}
                  key={filter.id}
                  onClick={() => toggleQuickFilter(filter)}
                  size="sm"
                  variant="outline"
                >
                  {filter.label}
                </Button>
              ))}
            </div>
            <Button
              className="text-foreground"
              disabled={active.size === 0}
              onClick={() => charts?.link.clear()}
              size="sm"
              variant="ghost"
            >
              Clear all
            </Button>
            <SegmentedControl
              aria-label="Number of rides"
              className="gap-0.5 p-0.5"
              onValueChange={(value) => setSearchParams((params) => {
                if (value === String(ROW_COUNTS[0])) params.delete('points');
                else params.set('points', value);
                return params;
              })}
              value={String(rowCount)}
            >
              {ROW_COUNTS.map((count) => (
                <SegmentedControlItem className="py-1 pr-5 font-medium" key={count} value={String(count)}>
                  {count / 1e6}M
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </div>
        </div>
        <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[3fr_2fr] lg:grid-rows-[3fr_2fr]">
          <ChartPanel
            hostIds={['scatter']}
            hostsRef={hostsRef}
            legend={(
              <ul className="m-0 flex list-none gap-3 p-0 text-xs text-muted-foreground">
                {TAXI_ZONES.map(({ color, label }) => (
                  <li className="flex items-center gap-1.5" key={label}>
                    <span aria-hidden="true" className="size-2 rounded-full" style={{ background: `rgb(${color.join(' ')})` }} />
                    {label}
                  </li>
                ))}
              </ul>
            )}
            status={status}
            title="Fare by distance"
          />
          <ChartPanel captions={HISTOGRAM_CAPTIONS} hostIds={HISTOGRAMS} hostsRef={hostsRef} status={status} title="Hour, duration and tip" />
          <ChartPanel
            className="lg:col-span-2"
            hostIds={['parallel']}
            hostsRef={hostsRef}
            plotClassName="px-5 pt-3 pb-6 [&_.parallel-fast-axis-label]:-bottom-3! [&_.parallel-fast-axis-value-min]:bottom-[calc(var(--parallel-fast-normal-axis-bottom,8%)+0.4rem)]!"
            status={status}
            title="All values of a ride"
          />
        </div>
      </main>
    </div>
  );
}

function ChartPanel({ captions, className = '', hostIds, hostsRef, legend, plotClassName = 'pr-2 pb-2', status, title }: {
  /** Names the hosts of a panel with several plots. */
  captions?: Partial<Record<keyof Hosts, string>>;
  className?: string;
  hostIds: readonly (keyof Hosts)[];
  hostsRef: RefObject<Hosts>;
  legend?: ReactNode;
  /** Room around the plot, such as for axis titles outside of it. */
  plotClassName?: string;
  status: string | null;
  title: string;
}) {
  return (
    <section aria-label={title} className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xs ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 pt-3 pb-1">
        <h2 className="m-0 text-sm font-semibold">{title}</h2>
        {legend}
      </div>
      <div className={`relative min-h-0 flex-1 max-lg:h-96 max-lg:flex-none ${plotClassName}`}>
        <div className="flex size-full flex-col">
          {hostIds.map((id) => (
            <div className="flex min-h-0 flex-1 flex-col" key={id}>
              {captions?.[id] === undefined ? null : (
                <p className="m-0 px-4 text-xs text-muted-foreground">{captions[id]}</p>
              )}
              <div className="relative min-h-0 w-full flex-1" ref={(host) => { if (host !== null) hostsRef.current[id] = host; }} />
            </div>
          ))}
        </div>
        {status === null ? null : (
          <p className="absolute inset-0 m-0 grid place-items-center p-4 text-center text-sm text-muted-foreground">{status}</p>
        )}
      </div>
    </section>
  );
}

/** One neutral color, as the bars mix the zones. */
const getHistogramTheme = (mode: ThemeMode) => ({
  ...createHistogramRendererTheme(mode), defaultBarColor: [0.47, 0.53, 0.62, 1] as const,
});
const formatCount = (count: number) => count.toLocaleString('en-US');
/** Without trailing zeros, and with more digits for a narrow range. */
const formatValue = (value: number, range?: { readonly max: number; readonly min: number }) =>
  String(Number(value.toFixed(range === undefined || range.max - range.min > 8 ? 1 : 2)));

/** The height for all bars, rounded up so that the four steps of the axis are round numbers. */
function fitBars(histogram: HistogramPlotInstance, id: string) {
  const { max } = createDefaultHistogramViewport(histogram.commands.getStateSnapshot().aggregation).subplotById[id]!.y;
  const unit = 10 ** Math.floor(Math.log10(Math.max(4, max) / 4));
  const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((factor) => factor * unit)
    .find((value) => Number.isInteger(value) && value * 4 >= max)!;
  return { max: step * 4, min: 0 };
}

/** Five plots of the same rides. The link keeps their rows in step, the page only reads the count. */
async function createLinkedCharts(
  hosts: Hosts, rides: TaxiRides, renderer: DemoRenderer, themeMode: ThemeMode, signal: AbortSignal,
): Promise<LinkedCharts> {
  const { color, distance, duration, fare, hour, ids, tip } = rides;
  const style = { color, colorFormat: 'rgba8' as const, ids };
  const values = { distance, duration, fare, hour, tip };
  const parameters = AXES.map((axis) => ({ ...axis, kind: 'numeric' as const }));
  const common = { renderer, sharedGpu: renderer === 'webgl2' ? undefined : createSharedGpu(), signal };

  const scatterColumns = { ...style, x: distance, y: { fare } };
  const buffers = createParallelPlotBuffers({
    ...style, axes: parameters, axisOrder: AXES.map(({ key }) => key), valuesByAxis: values,
  }, {
    // The axes reach over round ranges instead of the smallest and largest value.
    preparedDomainsByAxis: Object.fromEntries(
      AXES.map(({ domain, key }) => [key, { ...domain, span: domain.max - domain.min }]),
    ),
  });
  const results = await Promise.allSettled([
    createScatterPlot(hosts.scatter, {
      ...common,
      axisMode: 'xy',
      clientView: { view: createScatterClientDataView({ columns: scatterColumns }) },
      columns: scatterColumns,
      mode: 'select',
      navigatorCssPx: 0,
      opacityScale: rides.count > 1_000_000 ? 1 : 0.5,
      overviewMode: 'density',
      pointSizeScale: 0.4,
      spec: { plots: [{ id: 'fare', label: 'Fare (€)', yKey: 'fare' }], xLabel: 'Distance (km)' },
      theme: getFastScatterTheme(themeMode),
      viewport: { x: { max: 40, min: 0 }, yByPlot: { fare: { max: 120, min: 0 } } },
    }),
    createParallelPlot(hosts.parallel, {
      ...common,
      buffers,
      clientView: { view: createParallelClientDataView({ buffers }) },
      theme: getParallelFastTheme(themeMode),
    }),
    // One plot per value, so that a selection in one also filters the other two.
    ...HISTOGRAMS.map((key) => {
      const parameter = parameters.find((candidate) => candidate.key === key)!;
      const columns = { ids, parameters: [parameter], valuesByParameter: { [key]: values[key] } };
      return createHistogramPlot(hosts[key], {
        ...common,
        clientView: { view: createHistogramClientDataView({ columns }) },
        columns,
        spec: {
          mode: 'histogram',
          parameters: columns.parameters,
          subplots: [{ id: key, label: parameter.label, parameterKey: key }],
        },
        theme: getHistogramTheme(themeMode),
      });
    }),
  ]);
  const failure = results.find((result) => result.status === 'rejected');
  if (failure !== undefined) {
    for (const result of results) if (result.status === 'fulfilled') result.value.dispose();
    throw failure.reason;
  }
  const [scatter, parallel, ...histograms] = results.map((result) => (result as PromiseFulfilledResult<unknown>).value) as
    [ScatterPlotInstance, ParallelPlotInstance, ...HistogramPlotInstance[]];

  // On a phone the charts fill the page, which must still scroll.
  const pageScroll = true;
  scatter.use(createDefaultScatterBindings({ asyncSelection: true, pageScroll }));
  scatter.use(createDefaultScatterAxes({
    formatTick({ axis, value }) {
      const { x, yByPlot } = scatter.commands.getStateSnapshot().viewport;
      return formatValue(value, axis === 'x' ? x : yByPlot.fare);
    },
  }));
  for (const [index, histogram] of histograms.entries()) {
    const key = HISTOGRAMS[index]!;
    // The last bin can end after the axis, which would give it odd ticks.
    const { domain } = AXES.find((axis) => axis.key === key)!;
    histogram.commands.setViewport({ subplotById: { [key]: { x: domain, y: fitBars(histogram, key) } } });
    histogram.use(createDefaultHistogramBindings({ pageScroll }));
    histogram.use(createDefaultHistogramAxes({
      formatTick({ axis, label, subplotId, value }) {
        return axis === 'x'
          ? formatValue(value, histogram.commands.getStateSnapshot().viewport.subplotById[subplotId]?.x)
          : label;
      },
      // The panel names each plot. A title along the axis would be squeezed.
      title: false,
    }));
  }
  parallel.use(createDefaultParallelBindings({ brushHitTest: createParallelDomBrushHitTest(), pageScroll }));
  parallel.use(createDefaultParallelAxes({
    // The demo has its own styles for these axes.
    defaultStyles: false,
    tickCount: 5,
    formatTick: (value, _, axis) => `${Math.round(value)} ${axis?.unit ?? ''}`.trim(),
  }));

  const link = createPlotLink({ rowCount: rides.count });
  link.connect('scatter', scatter);
  link.connect('parallel', parallel);
  histograms.forEach((histogram, index) => link.connect(HISTOGRAMS[index]!, histogram));
  // Bars keep their scale during a drag. Afterwards the counts fill the height again.
  link.on('change', () => {
    for (const [index, histogram] of histograms.entries()) {
      const key = HISTOGRAMS[index]!;
      const { x } = histogram.commands.getStateSnapshot().viewport.subplotById[key]!;
      histogram.commands.setViewport({ subplotById: { [key]: { x, y: fitBars(histogram, key) } } });
    }
  });
  return {
    dispose() {
      link.dispose();
      for (const plot of [scatter, parallel, ...histograms]) plot.dispose();
    },
    link,
    gpu: scatter.getDiagnostics(),
    renderer: scatter.renderer,
    rides,
    setTheme(mode) {
      scatter.update({ theme: getFastScatterTheme(mode) });
      for (const histogram of histograms) histogram.update({ theme: getHistogramTheme(mode) });
      parallel.update({ theme: getParallelFastTheme(mode) });
    },
  };
}
