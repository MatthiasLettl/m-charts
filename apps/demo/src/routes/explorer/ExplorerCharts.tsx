import { Columns3, Play } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPlotLink, createSharedGpu, type ClientDataPredicate, type RowMask } from '@matthiaslettl/m-charts';

import { Button } from '../../components/ui/button.tsx';
import { Popover } from '../../components/ui/popover.tsx';
import {
  createLegend, findPlaces, formatTick, MAX_AXES, type ChartColumns, type ExplorerTable, type Range, type TableColumn,
} from '../../data/explorerTable.ts';
import { createLazyIndexedArray } from '../../data/identity.ts';
import { areColorsSlow, createRowColors, loadRowColors } from '../../data/rowColors.ts';
import { cn } from '../../lib/utils.ts';
import type { DemoGpu } from '../../state/demoGpu.ts';
import type { DemoRenderer, ResolvedDemoRenderer } from '../../state/demoRenderer.ts';
import { ColumnSelect } from './ColumnSelect.tsx';
import { Controls } from './Controls.tsx';
import { Details } from './Details.tsx';
import { createDetailsStore } from './detailsStore.ts';
import type { Controls as PlotControls, DragMode } from './gestures.ts';
import { Filters } from './Filters.tsx';
import { getXySteps, getStepName, STEPS, type XyMode, type StepRange } from './looks.ts';
import { ModeSwitch } from './ModeSwitch.tsx';
import { PlotHost, type CreatePlot, type KeptView, type PlotGroup, type PlotState } from './PlotHost.tsx';
import { createRowFinder, findWindowColumn } from './rowFinder.ts';
import { createSelection, findAreas, type Area } from './selection.ts';
import { createRowsTable, type RowsView } from './rowsTable.ts';
import { RowsSwitch, type RowsMode } from './RowsSwitch.tsx';
import { SelectionBar } from './SelectionBar.tsx';
import { SizeControl } from './SizeControl.tsx';
import { TimeWindow, type WindowState } from './TimeWindow.tsx';
import { usePageScrolls } from './usePageScrolls.ts';
import { createHistogram, createLines, createMap, createParallel, createScatter, type ExplorerPlot, type MapView } from './plots.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getExplorerTexts } from '../../intl/texts/explorer.ts';

/** A filter that belongs to the page. The link hides the other rows in all charts. */
export interface QuickFilter {
  readonly id: string;
  readonly label: string;
  readonly predicate: ClientDataPredicate;
}

/** The filter that "Show only these" makes of a selection. */
const LIMIT = 'selected';
/** A trackpad reports a movement in many small parts. */
const STEP_PAUSE_MS = 45;
/** On a phone, selects next to each other share the row instead of taking one each. */
const FILL_PHONE = 'max-sm:w-auto max-sm:min-w-20 max-sm:max-w-none max-sm:flex-1';
const ALT = /Mac/u.test(navigator.userAgent) ? '⌥' : 'Alt';

/** What somebody did with the charts of a file. The charts of more of its rows go on with it. */
interface ChartsState {
  readonly areas: readonly Area[];
  readonly dragMode: DragMode;
  readonly hasWindow: boolean;
  /** What each use of "Show only these" kept. */
  readonly limits: readonly (readonly Area[])[];
  readonly rowsMode: RowsMode;
  readonly steps: Readonly<Record<string, number>>;
  readonly views: readonly (readonly [string, KeptView | null])[];
  readonly window: WindowState | null;
}
/** Under one key, the function that reads the charts on top. */
export type ChartsKeeper = Map<'charts', () => ChartsState>;

export interface DrawnBy { readonly gpu: DemoGpu; readonly renderer: ResolvedDemoRenderer }

function createQueue() {
  let last = Promise.resolve();
  return (job: () => Promise<void>) => {
    // The pause lets the browser show each plot before the next one starts.
    last = last.then(job).then(() => new Promise((done) => setTimeout(done)));
  };
}

/** All charts of one table. The link keeps their rows in step, the page decides which columns they show. */
export function ExplorerCharts({ charts, isOnTop = true, keeper, notice, onChartsChange, onDrawn, onModeChange, onReady, quickFilters, renderer, size, startMode, status, table }: {
  charts: ChartColumns;
  /** Whether nobody sees the charts yet. */
  isOnTop?: boolean;
  keeper?: ChartsKeeper;
  /** Messages above the charts. */
  notice: ReactNode;
  onChartsChange: (charts: ChartColumns) => void;
  onDrawn: (by: DrawnBy | null) => void;
  onModeChange?: ((mode: XyMode) => void) | undefined;
  /** All charts show their rows, or could not start. */
  onReady?: (() => void) | undefined;
  quickFilters: readonly QuickFilter[];
  renderer: DemoRenderer;
  /** Picks the number of rows, in place of the text that names it. */
  size: ReactNode;
  /** How the first chart draws at first. */
  startMode: XyMode;
  /** Replaces the count while the table does not have all rows yet. */
  status: string | null;
  table: ExplorerTable;
}) {
  const t = useTexts(getExplorerTexts);
  const { columns, rowCount, rowsLabel } = table;
  const [before] = useState(() => keeper?.get('charts')?.() ?? null);
  const limitsRef = useRef(before?.limits ?? []);
  const windowRef = useRef(before?.window ?? null);
  const [{ findRows, link, selection }] = useState(() => {
    const link = createPlotLink({ rowCount });
    const findRows = createRowFinder(columns, rowCount);
    const selection = createSelection({ findRows, link, rowCount });
    if (before !== null) {
      const limits = before.limits.map((areas) => findAreas(areas, findRows, rowCount));
      if (limits.length > 0) link.setSelection(LIMIT, { mask: limits.reduce((a, b) => a.map((word, index) => word & b[index]!)) }, { keepEmpty: true });
      selection.restore(before.areas);
    }
    return { findRows, link, selection };
  });
  // The number changes with every step of a drag, and only the bar shows it.
  const hasSelection = useSyncExternalStore(selection.subscribe, () => selection.get().count !== null);
  const [details] = useState(createDetailsStore);
  const [dragMode, setDragMode] = useState<DragMode>(before?.dragMode ?? 'zoom');
  const pageScrolls = usePageScrolls();
  const controls = useMemo<PlotControls>(() => ({ drag: dragMode, wheel: !pageScrolls }), [dragMode, pageScrolls]);
  const [chosenMode, setMode] = useState(startMode);
  const [rowsMode, setRowsMode] = useState<RowsMode>(before?.rowsMode ?? 'axes');
  const places = useMemo(() => findPlaces(columns), [columns]);
  const isOnPlaces = places !== null && charts.x === places.x && charts.y === places.y;
  // Other columns have no place on a map.
  const mode = chosenMode === 'map' && !isOnPlaces ? 'points' : chosenMode;
  // By chart and by what the size means there.
  const [steps, setSteps] = useState<Readonly<Record<string, number>>>(before?.steps ?? {});
  const [ranges, setRanges] = useState<Readonly<Record<string, StepRange>>>({});
  const steppedAt = useRef(0);
  const selectionBarRef = useRef<HTMLDivElement>(null);
  const [resetSlot, setResetSlot] = useState<HTMLElement | null>(null);
  const [states, setStates] = useState<Readonly<Record<string, PlotState | null>>>({});
  const [matches, setMatches] = useState(() => link.getCount());
  // The link would list all rows of a filter to tell whether it is on.
  const [active, setActive] = useState<ReadonlySet<string>>(() => new Set(before === null || before.limits.length === 0 ? [] : [LIMIT]));
  const setFilter = (id: string, mask: RowMask | null) => {
    if (mask === null) link.clear(id);
    else link.setSelection(id, { mask }, { keepEmpty: true });
    setActive((current) => new Set(mask === null ? [...current].filter((other) => other !== id) : [...current, id]));
  };
  const [hasWindow, setHasWindow] = useState(before?.hasWindow ?? false);
  const [group] = useState<PlotGroup>(() => ({
    details,
    link,
    queue: createQueue(),
    report(id, state, plot?: ExplorerPlot) {
      setStates((current) => ({ ...current, [id]: state }));
      if (plot === undefined) return;
      setRanges((current) => ({ ...current, [id]: plot.steps }));
      // The table draws its text without WebGPU and WebGL2.
      if (plot.instance.renderer !== 'canvas2d') onDrawn({ gpu: plot.instance.getDiagnostics() as DemoGpu, renderer: plot.instance.renderer });
    },
    setup: { ids: createLazyIndexedArray(rowCount, String), renderer, selection, sharedGpu: createSharedGpu(), table },
    views: new Map(before?.views.map(([id, view]) => [id, () => view])),
  }));
  useEffect(() => {
    if (!isOnTop || keeper === undefined) return;
    keeper.set('charts', () => ({
      areas: selection.get().areas, dragMode, hasWindow, limits: active.has(LIMIT) ? limitsRef.current : [], rowsMode, steps,
      views: [...group.views].map(([id, read]) => [id, read()]), window: windowRef.current,
    }));
  }, [active, dragMode, group, hasWindow, isOnTop, keeper, rowsMode, selection, steps]);

  const plotIds = ['scatter', ...charts.histograms.map((_, index) => `histogram-${index}`), 'parallel'];
  useEffect(() => link.on('change', () => {
    details.clear();
    setMatches(link.getCount());
  }), [details, link]);

  useEffect(() => {
    const clear = (event: KeyboardEvent) => {
      // Escape first closes what is open.
      if (event.key === 'Escape' && !event.defaultPrevented && document.querySelector(':popover-open') === null) selection.clear();
    };
    window.addEventListener('keydown', clear, true);
    return () => window.removeEventListener('keydown', clear, true);
  }, [selection]);

  const byKey = useMemo(() => new Map(columns.map((column) => [column.key, column])), [columns]);
  const x = byKey.get(charts.x)!;
  const y = byKey.get(charts.y)!;
  const color = charts.color === null ? null : byKey.get(charts.color)!;
  const axes = useMemo(() => charts.axes.map((key) => byKey.get(key)!), [byKey, charts.axes]);
  const colors = useRowColors(color);
  // Points, bubbles and cells are one plot. Lines and maps are others, with the same columns, zoom and selection.
  const isLine = mode === 'line';
  const isMap = mode === 'map';
  const series = isLine && color?.kind === 'category' ? color : null;
  const createXyPlot = useCallback<CreatePlot<MapView>>((host, setup, kept) => {
    if (isMap) return createMap(host, { ...setup, t }, x, y, kept);
    const view = kept && { x: kept.x, yByPlot: kept.yByPlot };
    return isLine ? createLines(host, { ...setup, t }, x, y, series, view) : createScatter(host, { ...setup, t }, x, y, view);
  }, [isLine, isMap, series, t, x, y]);
  const isTable = rowsMode === 'table';
  const createRows = useCallback<CreatePlot<RowsView>>(async (host, setup, kept) => {
    if (isTable) return createRowsTable(host, { ...setup, t }, kept);
    const plot = await createParallel(host, { ...setup, t }, axes, kept?.parallel);
    return { ...plot, getView: () => ({ ...kept, parallel: plot.getView() }) };
  }, [axes, isTable, t]);
  const shown = [...new Set([y, x, ...(color === null ? [] : [color]), ...axes, ...charts.histograms.map((key) => byKey.get(key)!)])];

  const toggleQuickFilter = ({ id, predicate }: QuickFilter) => setFilter(id, active.has(id) ? null : findRows(predicate));

  const showOnlySelected = () => {
    const mask = selection.getRows();
    if (mask === null) return;
    limitsRef.current = [...(active.has(LIMIT) ? limitsRef.current : []), selection.get().areas];
    // In this order nobody marks the rows once more.
    selection.clear();
    setFilter(LIMIT, mask);
  };

  const getSize = (id: string, column = '') => {
    const key = `${id} ${id === 'scatter' ? mode : column}`;
    const range = id === 'scatter' ? getXySteps(mode, rowCount) : ranges[id] === undefined ? STEPS : ranges[id];
    const current = steps[key] ?? 0;
    const change = (next: number) => {
      if (range !== null) setSteps((before) => ({ ...before, [key]: Math.min(range.max, Math.max(range.min, next)) }));
    };
    return {
      control: (
        <SizeControl
          hint={pageScrolls ? t('{$key} + wheel on the chart does the same.', { key: ALT }) : t('The wheel on the chart does the same.')}
          name={t(getStepName(id, mode))}
          onChange={change}
          range={range}
          steps={current}
        />
      ),
      onStep(step: -1 | 1) {
        if (performance.now() - steppedAt.current < STEP_PAUSE_MS) return;
        steppedAt.current = performance.now();
        change(current + step);
      },
      steps: current,
    };
  };
  const scatterSize = getSize('scatter');
  const parallelSize = getSize('parallel');

  const isEmpty = rowCount === 0;
  const ready = !isEmpty && plotIds.every((id) => states[id] === 'ready');
  const settled = !isEmpty && plotIds.every((id) => states[id] != null);
  useEffect(() => { if (settled) onReady?.(); }, [onReady, settled]);
  // Bubbles and the heat map show counts instead of the color column, so only the last chart has a legend then.
  const showsColor = mode === 'points' || isLine || isMap;
  const colorChoice = (
    // Phones show the legend below everything else.
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground max-sm:contents">
      {color === null ? null : <div className="max-sm:order-1"><Legend column={color} /></div>}
      <ColumnSelect<string | null>
        // Next to the legend when there is no room for a name in the row above.
        className={cn(FILL_PHONE, 'max-sm:min-w-36')}
        columns={columns}
        label={t('Color')}
        noneLabel={t('No color')}
        onChange={(key) => onChartsChange({ ...charts, color: key })}
        value={charts.color}
      />
    </div>
  );
  return (
    <main
      // The selection bar must not cover the end of the page.
      className={cn('flex min-h-0 flex-1 flex-col gap-3 p-3 sm:p-4', hasSelection && 'max-lg:pb-20!')}
      data-charts={ready ? 'ready' : 'pending'}
    >
      <h1 className="sr-only">{t('Explore data with m-charts')}</h1>
      <div className="max-md:contents md:flex md:flex-wrap md:items-center md:gap-x-3 md:gap-y-2.5">
        <div className="flex items-baseline gap-x-1.5 text-lg tracking-tight max-md:text-base">
          {/* The hidden line keeps the room of the longest count, so that nothing next to it moves. */}
          <p
            aria-live="polite"
            className="m-0 shrink-0 text-right whitespace-nowrap tabular-nums after:invisible after:block after:h-0 after:overflow-hidden after:font-semibold after:content-[attr(data-widest)]"
            data-testid="linked-count"
            data-widest={status === null ? `${t.number(rowCount)} ${t('of')}` : ''}
          >
            {status !== null ? <span className="text-muted-foreground">{status}</span> : (
              <>
                <strong className="font-semibold">{t.number(matches)}</strong>
                <span className="text-muted-foreground"> {t('of')}</span>
                <span className={size === null ? 'text-muted-foreground' : 'sr-only'}> {t.number(rowCount)} {rowsLabel}</span>
              </>
            )}
          </p>
          {size}
        </div>
        {/* Stays in reach while a phone scrolls through the charts. */}
        <div className="flex items-center justify-between gap-2 max-md:sticky max-md:top-0 max-md:z-20 max-md:-mx-3 max-md:-my-1 max-md:border-b max-md:border-border max-md:bg-background/95 max-md:px-3 max-md:py-2 max-md:backdrop-blur md:contents">
          <Controls dragMode={dragMode} onDragModeChange={setDragMode} wheelIsFree={!pageScrolls}>
            {findWindowColumn(columns) === undefined ? null : (
              <Button
                aria-pressed={hasWindow} className="aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground" data-testid="explorer-play"
                disabled={isEmpty} onClick={() => setHasWindow(!hasWindow)} size="sm" title={t('Shows a part of the rows after the other in all charts.')} variant="outline"
              >
                <Play aria-hidden="true" />
                {/* Narrow phones have no room next to the other buttons. */}
                <span className="max-[430px]:sr-only">{t('Play through')}</span>
              </Button>
            )}
          </Controls>
          <Filters
            canClear={active.size > 0 || hasWindow || hasSelection}
            disabled={isEmpty}
            filters={quickFilters.map((filter) => ({
              id: filter.id, isOn: active.has(filter.id), label: filter.label, toggle: () => toggleQuickFilter(filter),
            }))}
            isLimited={active.has(LIMIT)}
            onClear={() => {
              setHasWindow(false);
              selection.clear();
              link.clear();
              setActive(new Set());
            }}
            onUnlimit={() => setFilter(LIMIT, null)}
          />
        </div>
      </div>
      {notice}
      {hasWindow && !isEmpty ? <TimeWindow columns={columns} findRows={findRows} kept={windowRef} link={link} onClose={() => setHasWindow(false)} /> : null}
      <div
        className="relative grid min-h-0 flex-1 gap-3 max-lg:content-start lg:grid-cols-[3fr_2fr] lg:grid-rows-[3fr_2fr]"
        onPointerDownCapture={(event) => trackPointer(event, details.moveTo)}
        onPointerMoveCapture={(event) => trackPointer(event, details.moveTo)}
      >
        <Panel
          header={(
            <>
              <div className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground max-sm:w-full">
                <ColumnSelect className={FILL_PHONE} columns={columns} label={t('Vertical axis')} onChange={(key) => onChartsChange({ ...charts, y: key })} value={charts.y} />
                {t('by')}
                <ColumnSelect className={FILL_PHONE} columns={columns} label={t('Horizontal axis')} onChange={(key) => onChartsChange({ ...charts, x: key })} value={charts.x} />
              </div>
              <div className="flex items-center gap-1">
                <ModeSwitch
                  hasPlaces={places !== null}
                  mode={mode}
                  onChange={(next) => {
                    setMode(next);
                    onModeChange?.(next);
                    if (next === 'map') onChartsChange({ ...charts, ...places });
                  }}
                />
                {scatterSize.control}
              </div>
              {showsColor ? colorChoice : null}
            </>
          )}
          label={t('{$y} by {$x}', { x: x.label, y: y.label })}
        >
          {isEmpty ? null : (
            <div
              className={cn('flex h-96 lg:h-full', isMap ? 'pt-1' : 'pr-2 pb-2')}
              style={isMap ? undefined : { marginLeft: -getSpareRoom(y, t.locale) }}
            >
              <PlotHost
                colors={colors}
                columnsKey={`${charts.x} ${charts.y}`}
                controls={controls}
                create={createXyPlot}
                group={group}
                id="scatter"
                mode={mode}
                onStep={scatterSize.onStep}
                steps={scatterSize.steps}
              />
            </div>
          )}
        </Panel>
        <Panel label={t('Distributions')}>
          <div className="flex h-[30rem] flex-col gap-1 pt-2 pr-2 pb-2 lg:h-full">
            {charts.histograms.map((key, index) => (
              <Histogram
                column={byKey.get(key)!}
                columns={columns}
                controls={controls}
                group={isEmpty ? null : group}
                id={`histogram-${index}`}
                // The place in the panel stays the same plot.
                key={index}
                onChange={(next) => onChartsChange({ ...charts, histograms: charts.histograms.map((old, at) => (at === index ? next : old)) })}
                size={getSize(`histogram-${index}`, key)}
              />
            ))}
          </div>
        </Panel>
        <Panel
          className="lg:col-span-2"
          header={(
            <>
              <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 max-sm:gap-x-2">
                <h2 className="m-0 text-sm font-semibold">{t('All values of a row')}</h2>
                <RowsSwitch mode={rowsMode} onChange={setRowsMode} />
                {showsColor ? null : colorChoice}
              </div>
              <SelectionBar onLimit={showOnlySelected} ref={selectionBarRef} selection={selection} />
              <div className="flex items-center gap-1 max-sm:ml-auto">
                <span className="contents" ref={setResetSlot} />
                {isTable ? null : (
                  <>
                    {parallelSize.control}
                    <Popover
                      className="h-7 pointer-coarse:h-9"
                      content={<AxisChoice axes={charts.axes} columns={columns} onChange={(next) => onChartsChange({ ...charts, axes: next })} />}
                      size="sm"
                      variant="outline"
                    >
                      <Columns3 aria-hidden="true" />
                      {t('Columns')}
                    </Popover>
                  </>
                )}
              </div>
              {dragMode === 'zoom' || isTable ? null : (
                // Here a drag scrolls the page.
                <p className="m-0 hidden w-full text-xs text-muted-foreground max-sm:order-1 pointer-coarse:block">
                  {t('Hold an axis, then drag along it to select.')}
                </p>
              )}
            </>
          )}
          label={t('All values of a row')}
        >
          {isEmpty ? null : (
            <div className={isTable ? 'flex h-96 border-t border-border lg:h-full' : cn(
              'flex h-96 px-5 pt-3 pb-8 lg:h-full [&_.parallel-fast-axis-viewport-box]:border-zoom! [&_.parallel-fast-axis-viewport-box]:bg-zoom/18! [&_.parallel-fast-axis-label]:-bottom-5! [&_.parallel-fast-axis-value-min]:bottom-[calc(var(--parallel-fast-normal-axis-bottom,8%)+0.4rem)]!',
              // The buttons above the axes must not cover the text about them.
              dragMode === 'select' && 'pointer-coarse:pt-6',
            )}>
              <PlotHost
                colors={colors}
                columnsKey={charts.axes.join(' ')}
                controls={controls}
                create={createRows}
                cursor={isTable ? 'cursor-default' : undefined}
                group={group}
                id="parallel"
                onStep={parallelSize.onStep}
                resetSlot={resetSlot}
                steps={parallelSize.steps}
              />
            </div>
          )}
        </Panel>
        <Details columns={shown} selectionBarRef={selectionBarRef} store={details} table={table} />
      </div>
    </main>
  );
}

/** Scatter plots keep room for long names next to the vertical axis. Short numbers can give most of it to the plot. */
function getSpareRoom(column: TableColumn, locale: string): number {
  if (column.kind === 'category' || column.kind === 'time') return 0;
  const { domain } = column;
  // Two more digits appear when zooming in.
  const digits = 2 + Math.max(...[domain.min, domain.max].map((value) => formatTick(column, value, domain, locale).length));
  return Math.min(48, Math.max(0, 88 - 7 * digits));
}

function trackPointer(event: React.PointerEvent<HTMLElement>, moveTo: (x: number, y: number) => void) {
  const { left, top } = event.currentTarget.getBoundingClientRect();
  moveTo(event.clientX - left, event.clientY - top);
}

function Panel({ children, className, header, label }: {
  children: ReactNode;
  className?: string;
  header?: ReactNode;
  label: string;
}) {
  return (
    <section
      aria-label={label}
      className={cn('flex min-h-0 min-w-0 flex-col overflow-clip rounded-xl border border-border bg-card shadow-xs', className)}
    >
      {header === undefined ? null : (
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 px-3 pt-2.5 pb-1">{header}</div>
      )}
      <div className="min-h-0 flex-1 max-lg:flex-none">{children}</div>
    </section>
  );
}

function Histogram({ column, columns, controls, group, id, onChange, size }: {
  column: TableColumn;
  columns: readonly TableColumn[];
  controls: PlotControls;
  /** Null while there are no rows. */
  group: PlotGroup | null;
  id: string;
  onChange: (key: string) => void;
  size: { readonly control: ReactNode; readonly onStep: (step: -1 | 1) => void; readonly steps: number };
}) {
  const t = useTexts(getExplorerTexts);
  const [resetSlot, setResetSlot] = useState<HTMLElement | null>(null);
  const create = useCallback<CreatePlot<Range>>((host, setup, kept) => createHistogram(host, { ...setup, t }, column, kept), [column, t]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative z-1 flex items-center gap-1 px-3">
        <ColumnSelect columns={columns} label={t('Distribution {$number}', { number: String(Number(id.at(-1)) + 1) })} onChange={onChange} value={column.key} />
        {size.control}
        <span className="ml-auto flex" ref={setResetSlot} />
      </div>
      {group === null ? null : (
        // The plot keeps more room free around its bars than the short labels here need.
        <div className="-mt-0.5 -mb-3.5 -ml-10 flex min-h-0 flex-1">
          <PlotHost
            colors={null}
            columnsKey={column.key}
            controls={controls}
            create={create}
            group={group}
            id={id}
            onStep={size.onStep}
            resetSlot={resetSlot}
            steps={size.steps}
          />
        </div>
      )}
    </div>
  );
}

function Legend({ column }: { column: TableColumn }) {
  const t = useTexts(getExplorerTexts);
  const items = createLegend(column, t.locale, (count) => t('{$count :number} more', { count }));
  if (column.kind !== 'category') {
    const [low, high] = items;
    return (
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
        {low!.label}
        <span aria-hidden="true" className="h-2 w-16 rounded-full" style={{ background: `linear-gradient(90deg, ${low!.color}, ${high!.color})` }} />
        {high!.label}
      </span>
    );
  }
  return (
    <ul className="m-0 flex list-none flex-wrap gap-x-2 gap-y-0.5 p-0 text-xs text-muted-foreground">
      {items.map(({ color, label }) => (
        <li className="flex items-center gap-1" key={label}>
          <span aria-hidden="true" className="size-2 rounded-full" style={{ background: color }} />
          <span className="max-w-32 truncate" title={label}>{label}</span>
        </li>
      ))}
    </ul>
  );
}

function AxisChoice({ axes, columns, onChange }: {
  axes: readonly string[];
  columns: readonly TableColumn[];
  onChange: (axes: readonly string[]) => void;
}) {
  const t = useTexts(getExplorerTexts);
  return (
    <fieldset className="m-0 flex min-w-44 flex-col gap-0.5 border-0 p-0">
      <legend className="mb-1.5 p-0 text-xs text-muted-foreground">{t('Two to {$count} columns', { count: String(MAX_AXES) })}</legend>
      {columns.map(({ key, label }) => {
        const checked = axes.includes(key);
        return (
          <label className="flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-accent has-disabled:opacity-50 pointer-coarse:py-2" key={key}>
            <input
              checked={checked}
              disabled={checked ? axes.length <= 2 : axes.length >= MAX_AXES}
              // The axes keep the order of the table.
              onChange={() => onChange(columns.map((column) => column.key)
                .filter((candidate) => (candidate === key ? !checked : axes.includes(candidate))))}
              type="checkbox"
            />
            <span className="max-w-64 truncate">{label}</span>
          </label>
        );
      })}
    </fieldset>
  );
}

/** The colors of all rows. The ones before stay until the workers have made new ones. */
function useRowColors(column: TableColumn | null): Uint8Array | null | undefined {
  const isSlow = column !== null && areColorsSlow(column);
  const quick = useMemo(() => (column === null || isSlow ? null : createRowColors(column)), [column, isSlow]);
  const [made, setMade] = useState<{ readonly colors: Uint8Array; readonly column: TableColumn } | null>(null);
  useEffect(() => {
    if (!isSlow) return;
    const making = new AbortController();
    loadRowColors(column!, making.signal).then((colors) => setMade({ colors, column: column! }), (error: unknown) => {
      if (making.signal.aborted) return;
      console.error(error);
      setMade({ colors: createRowColors(column!), column: column! });
    });
    return () => {
      making.abort();
      setMade(null);
    };
  }, [column, isSlow]);
  const colors = !isSlow ? quick : made?.column === column ? made!.colors : undefined;
  const [shown, setShown] = useState(colors);
  if (colors !== undefined && colors !== shown) setShown(colors);
  return colors ?? shown;
}
