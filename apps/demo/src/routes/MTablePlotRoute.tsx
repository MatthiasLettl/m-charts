import { X } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  countRowMask, createDefaultTableBindings, createPlotLink, createSharedGpu, createTablePlot, createTableStreamingPlot, getSelectedRowMask, TABLE_CELL_GESTURES,
  type ClientDataViewInstance, type RowMask, type StreamingViewportController, type TableCell, type TableColumnState, type TableGesturePreset, type TablePlotInstance, type TableViewport,
} from '@matthiaslettl/m-charts';

import { ClientViewControls, type ClientPipelineAction } from '../components/ClientViewControls.tsx';
import { FormulaLimit, FormulaPanel } from '../components/FormulaPanel.tsx';
import { LastFrameTime } from '../components/LastFrameNumbers.tsx';
import { StreamingViewportControls } from '../components/StreamingViewportControls.tsx';
import { Button } from '../components/ui/button.tsx';
import { MAX_ROWS_WITH_DRIVERS, RIDE_ZONES, type RideRows } from '../data/rideTable.ts';
import { getStreamingViewport } from '../data/streamingViewport.ts';
import { createRideBatches, createRideColumns, createRideSpec, loadRides } from '../data/tableDemoData.ts';
import { useTexts } from '../intl/LanguageProvider.tsx';
import { getTableTexts } from '../intl/texts/table.ts';
import { translateAll } from '../intl/translateAll.ts';
import { describeGpu, type DemoGpu } from '../state/demoGpu.ts';
import { useDemoRenderer, type ResolvedDemoRenderer } from '../state/demoRenderer.ts';
import { getDemoSizes, isLargeSize, loadLargeRows, parseDemoRows, useLargeSizes } from '../state/demoRows.ts';
import { getRuleId } from '../state/ruleIds.ts';
import { listRows, narrowRows } from '../state/selectedRows.ts';
import { createLastFrame } from '../state/lastFrame.ts';
import { noteDrawing } from '../state/liveNumbers.ts';
import { createThemeAwareTo } from '../state/themeMode.ts';
import { trackZoom } from '../state/zoomSteps.ts';
import { useThemeMode } from '../theme/ThemeModeProvider.tsx';
import { DemoTopBar, InteractionCheatSheet, RendererSwitch } from './DemoRouteChrome.tsx';
import { Choice } from './RouteControls.tsx';
import { CellMenu } from './table/CellMenu.tsx';
import { HeaderFilters } from './table/HeaderFilters.tsx';
import { HISTOGRAMS, NO_FILTERS, type RideFilters } from './table/rideFilters.ts';
import { RideHistogram, type HistogramGroup } from './table/RideHistograms.tsx';
import { RideInfo } from './table/RideInfo.tsx';
import { createInfoRenderer, type RideInfoTarget, type RideNumbers } from './table/rideInfoButton.ts';
import { createRideView } from './table/rideView.ts';
import { CELL_SHORTCUTS, SHORTCUT_GROUPS } from './table/shortcuts.ts';
import { TableDatasetChoices } from './table/TableDataset.tsx';
import {
  readCellGestures, readCheckboxes, readColumns, readGestures, readIsOverview, readRowColor, readSort, readTableDataset, ROW_COLORS,
  writeCellGestures, writeCheckboxes, writeColumns, writeGestures, writeIsOverview, writeRowColor, writeSort,
  type RowColorChoice,
} from './table/tableUrl.ts';

const ROW_HEIGHT = 28;
/** Bars that mark the selected rows count all rows again. With more of them, a click would have to wait for that. */
const MAX_MARKED_ROWS = 1_000_000;
const HOME: TableViewport = { left: 0, rowHeight: ROW_HEIGHT, rows: null, top: 0 };
/** Below this the table draws bars and colors instead of text. */
const TEXT_ROW_HEIGHT = 14;
const URL_DELAY_MS = 250;

const ROW_COLOR_LABELS = { background: 'Background', mark: 'Stripe', none: 'Off', text: 'Text' } as const;
const ZONE_COLORS = {
  fill: { Airport: '#00b894', City: '#257de0', Suburbs: '#f47230' },
  // Colored text needs more contrast than areas.
  textOnDark: { Airport: '#2dd4a7', City: '#7cb8ff', Suburbs: '#ff9a62' },
  textOnLight: { Airport: '#00705a', City: '#1d62b4', Suburbs: '#b4430f' },
};

const OVERVIEW_ITEM = {
  detail: 'Hold Ctrl and turn the wheel until the rows become lines. Then every column shows its values as bars or colors. Sort one, and patterns of the others appear.',
  label: 'See all rows at once',
} as const;
const TOUCH_ITEM = {
  detail: 'Swipe to scroll. Pinch for flatter rows. Hold and drag to select. Double tap to undo a zoom.', label: 'Touch',
} as const;
const CELL_ITEM = {
  label: 'Copy selected cells',
  detail: 'Drag across a few fares and distances. Hold Ctrl or ⌘ and drag again to add a block. Press Ctrl+C or ⌘C to copy.',
} as const;
const ZOOM_ITEM = {
  label: 'Look closer',
  detail: 'Drag over some rows with the left button. They fill the height, and the others stay above and below. A middle click goes back.',
} as const;
const SHIFT_ZOOM_ITEM = {
  label: 'Look closer',
  detail: 'Hold Shift and drag over rows with the left button to zoom in. A middle click goes back.',
} as const;
const FILTER_ITEM = {
  label: 'Filter with the bars',
  detail: 'Drag over the bars above the table with the left button to keep only these rides, or with the right button to select them.',
} as const;
const LIVE_ITEMS = [
  { detail: 'New rides arrive at the end. Scroll away and the table stays where you are until you resume.', label: 'Follow the newest rows' },
  OVERVIEW_ITEM,
  TOUCH_ITEM,
] as const;

/** The page draws again with every frame of the table, and the panel need not. */
const DataPanel = memo(ClientViewControls);

/** The colors of more rows would need an array that is too large for browsers, for formulas as well. */
const MAX_COLORED_ROWS = 250_000_000;
interface Request { readonly isLarge: boolean; readonly isLive: boolean; readonly rows: number }

const isLiveRequest = (params: URLSearchParams) => readTableDataset(params) === 'live';

function readRequest(params: URLSearchParams, largeSizes: readonly number[]): Request {
  const rows = parseDemoRows(params, largeSizes);
  return { isLarge: isLargeSize(rows), isLive: isLiveRequest(params), rows };
}

type ZoneColors = Readonly<Record<string, unknown>>;
const hasSameColors = (one: ZoneColors, other: ZoneColors = {}) =>
  Object.keys(one).length === Object.keys(other).length && Object.entries(one).every(([zone, color]) => other[zone] === color);
/** An imported rule can have the id `zone`, so the style then gets a number. */
const findZoneStyle = (view: ClientDataViewInstance) => view.getStyles().find(({ channels: { color }, id }) => (
  id === 'zone' ? color !== undefined : /^zone-\d+$/u.test(id) && color?.op === 'categorical' && color.field === 'zone'
));
const hasZoneColors = (view: ClientDataViewInstance) => {
  const style = findZoneStyle(view);
  return style !== undefined && style.enabled !== false;
};

export function MTablePlotRoute() {
  const t = useTexts(getTableTexts);
  // The rules of the panel belong to the view of the data and outlive a change of the language.
  const [firstTexts] = useState(() => t);
  const [searchParams] = useSearchParams();
  const [renderer] = useDemoRenderer();
  const { themeMode, themePreference } = useThemeMode();
  const largeSizes = useLargeSizes(!isLiveRequest(searchParams) && renderer !== 'webgl2');
  const [{ isLarge, isLive, rows }] = useState(() => readRequest(searchParams, largeSizes));
  const canColor = rows <= MAX_COLORED_ROWS;

  const hostRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef<ReturnType<typeof trackZoom<TableViewport>> | null>(null);
  const [rides, setRides] = useState<RideRows | null>(null);
  const [share, setShare] = useState<number | null>(null);
  const [table, setTable] = useState<TablePlotInstance | null>(null);
  const [drawnBy, setDrawnBy] = useState<{ gpu: DemoGpu; renderer: ResolvedDemoRenderer } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gestures, setGestures] = useState<TableGesturePreset>(() => readGestures(searchParams));
  const [cellGestures, setCellGestures] = useState(() => readCellGestures(searchParams));
  const [blocks, setBlocks] = useState(0);
  const [checkboxes, setCheckboxes] = useState(() => readCheckboxes(searchParams));
  const [rowColor, setRowColor] = useState<RowColorChoice>(() => (canColor ? readRowColor(searchParams) : 'none'));
  const [info, setInfo] = useState<{ numbers: RideNumbers; target: RideInfoTarget } | null>(null);
  const [filters, setFilters] = useState<RideFilters>(NO_FILTERS);
  /** What the button "Only selected rows" keeps. */
  const [keptRows, setKeptRows] = useState<RowMask | null>(null);
  const [selected, setSelected] = useState<RowMask | null>(null);
  const [selectedCount, setSelectedCount] = useState(0);
  const [visibleCount, setVisibleCount] = useState(0);
  const [rowHeight, setRowHeight] = useState(ROW_HEIGHT);
  const [isZoomed, setIsZoomed] = useState(false);
  const [isSorting, setIsSorting] = useState(false);
  const [isFiltered, setIsFiltered] = useState(false);
  const [hasOwnColumns, setHasOwnColumns] = useState(() => searchParams.has('columns'));
  const [menu, setMenu] = useState<TableCell | null>(null);
  const [loaded, setLoaded] = useState(0);
  const [streaming, setStreaming] = useState<StreamingViewportController<unknown> | null>(null);
  const [lastFrame] = useState(createLastFrame);
  const [lastOrder] = useState(createLastFrame);
  const [goTo, setGoTo] = useState('');
  const [isMissing, setIsMissing] = useState(false);
  const [copied, setCopied] = useState<{ count: number; truncated: boolean } | 'failed' | 'hidden' | null>(null);
  const isNarrow = useIsNarrow();

  useEffect(() => {
    if (isLive) return;
    const loading = new AbortController();
    const { signal } = loading;
    (isLarge ? loadLargeRows(rows, [], () => loadRides({ isCompact: true, rows }, signal, setShare)) : loadRides({ rows }, signal)).then((next) => {
      if (!signal.aborted) setRides(next);
    }, (reason: unknown) => {
      if (!signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => loading.abort();
  }, [isLarge, isLive, rows]);

  /** The link hides rows in the table and the bars. What is selected in the table only gets marked. */
  const group = useMemo<HistogramGroup | null>(() => (rides === null ? null : {
    link: createPlotLink({ rowCount: rides.pickup.length }), renderer, rides, sharedGpu: createSharedGpu(),
  }), [renderer, rides]);
  const rideView = useMemo(() => (rides === null ? null : createRideView(createRideColumns(rides, firstTexts))), [firstTexts, rides]);
  const view = rideView?.view ?? null;
  // An import can bring the colors of the other theme or of another choice.
  const [importCount, setImportCount] = useState(0);
  const lastColor = useRef<RowColorChoice>(rowColor === 'none' ? 'mark' : rowColor);
  const latest = useRef({ checkboxes, rowColor, selected, themeMode });
  useEffect(() => { latest.current = { checkboxes, rowColor, selected, themeMode }; });

  useEffect(() => {
    const host = hostRef.current;
    if (host === null || (!isLive && (rides === null || view === null))) return;
    const creation = new AbortController();
    const { signal } = creation;
    let plot: TablePlotInstance | null = null;
    let urlTimer = 0;
    const params = new URLSearchParams(window.location.search);
    const getRides = () => rides ?? (plot as Awaited<ReturnType<typeof createTableStreamingPlot>>).streaming.getColumns().values as unknown as RideRows;
    const showInfo = (target: RideInfoTarget | null) => {
      if (target === null) {
        setInfo(null);
        return;
      }
      const values = getRides();
      // The numbers of the table, with the transformations of the panel.
      const fields = view?.evaluate().fields;
      const read = (key: keyof RideNumbers) => Number((fields?.[key]?.values ?? values[key]!)[target.row]);
      setInfo({ numbers: { distance: read('distance'), duration: read('duration'), fare: read('fare') }, target });
    };
    const spec = createRideSpec(t, createInfoRenderer(t, showInfo), () => (latest.current.themeMode === 'dark' ? '#94a3b8' : '#64748b'), rides);
    const columnIds = spec.columns.map(({ id, key }) => id ?? key!);
    const options = {
      checkboxes: latest.current.checkboxes, columnLayout: readColumns(params, columnIds), label: t('Table of taxi rides'), locale: t.locale,
      selectAllLabel: t('Select all rows'), selectedSourceIndices: listRows(latest.current.selected),
      signal, sort: readSort(params, columnIds),
    };
    const create = (): Promise<TablePlotInstance> => {
      if (isLive) {
        return createTableStreamingPlot(host, {
          ...options, dataSource: { batches: createRideBatches({ rows }, signal, t), initialCapacity: rows + 20_000, spec },
          onStreamProgress: ({ loadedCount }) => { if (!signal.aborted) setLoaded(loadedCount); }, viewportPolicy: 'expand',
        });
      }
      const columns = createRideColumns(rides!, t);
      return createTablePlot(host, { ...options, clientView: { view: view! }, columns, spec });
    };
    create().then((created) => {
      if (signal.aborted) {
        created.dispose();
        return;
      }
      plot = created;
      const { commands } = created;
      zoomRef.current = trackZoom(HOME, HOME, (view) => commands.setViewport(view), setIsZoomed);
      created.on('viewportchange', (event) => {
        zoomRef.current?.change(event, event.viewport);
        setRowHeight(event.viewport.rowHeight);
        if (event.phase === 'commit') writeIsOverview(event.viewport.rowHeight < TEXT_ROW_HEIGHT);
        setMenu(null);
        setInfo(null);
      });
      created.on('viewportundorequest', () => zoomRef.current?.undo());
      created.on('cellselectionchange', ({ ranges }) => {
        setBlocks(ranges.length);
        setCopied(null);
      });
      created.on('selectionchange', (event) => {
        setSelectedCount(event.selectedCount);
        if (!isLarge) setSelected(getSelectedRowMask(event, getRides().pickup.length));
        setCopied(null);
      });
      created.on('sortchange', ({ sort }) => {
        writeSort(sort);
        setIsSorting(true);
      });
      created.on('rowschange', ({ rowCount }) => {
        setVisibleCount(rowCount);
        setIsSorting(false);
      });
      const keepColumns = (layout: readonly TableColumnState[]) => {
        window.clearTimeout(urlTimer);
        urlTimer = window.setTimeout(() => writeColumns(layout), URL_DELAY_MS);
        setHasOwnColumns(true);
      };
      created.on('columnlayoutchange', ({ layout }) => keepColumns(layout));
      created.on('copy', (event) => setCopied(event.copied ? { count: event.rowCount, truncated: event.truncated } : event.rowCount === 0 ? 'hidden' : 'failed'));
      created.on('gesture', ({ gesture, point }) => {
        if (gesture === 'right-click' && point !== undefined) setMenu(commands.getCellAtPoint(point));
      });
      created.on('metrics', (event) => {
        const { durationMs, phase } = event;
        noteDrawing(event, 'table');
        if (durationMs === undefined) return;
        if (phase === 'render') lastFrame.set({ durationMs });
        if (phase === 'order') lastOrder.set({ durationMs });
      });
      group?.link.connect('table', created, { filters: false });
      setVisibleCount(commands.getLayout().rowCount);
      setIsSorting(commands.getStateSnapshot().isOrdering);
      setStreaming(getStreamingViewport(created));
      setTable(created);
      if (readIsOverview(params)) commands.showOverview();
    }, (reason: unknown) => {
      if (!signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => {
      creation.abort();
      window.clearTimeout(urlTimer);
      zoomRef.current = null;
      plot?.dispose();
      setTable(null);
      setBlocks(0);
      setStreaming(null);
      setMenu(null);
      setInfo(null);
      setLoaded(0);
      // Nobody kept the selection of so many rows.
      if (isLarge) setSelectedCount(0);
    };
  }, [group, isLarge, isLive, lastFrame, lastOrder, rides, rows, t, view]);

  useEffect(() => {
    const bindings = table?.use(createDefaultTableBindings({
      gestures: { ...(cellGestures && TABLE_CELL_GESTURES), 'right-click': 'event' }, preset: gestures,
    }));
    if (!cellGestures) table?.commands.clearCellSelection();
    writeCellGestures(cellGestures);
    writeGestures(gestures);
    return () => bindings?.dispose();
  }, [cellGestures, gestures, table]);

  useEffect(() => {
    table?.update({ checkboxes });
    writeCheckboxes(checkboxes);
  }, [checkboxes, table]);
  // The colors belong to the view of the data, so every chart with this view would show them.
  useEffect(() => {
    writeRowColor(rowColor);
    if (view === null) return;
    if (rowColor === 'none') {
      if (hasZoneColors(view)) void view.batchAsync(() => view.removeStyle(findZoneStyle(view)!.id));
      return;
    }
    const values = ZONE_COLORS[rowColor !== 'text' ? 'fill' : themeMode === 'dark' ? 'textOnDark' : 'textOnLight'];
    const color = { field: 'zone', op: 'categorical', values } as const;
    const existing = findZoneStyle(view);
    if (existing === undefined) {
      void view.batchAsync(() => view.addStyle({ channels: { color }, id: getRuleId(view, 'zone') }));
    } else {
      // Everything else that an import brings stays: its own colors, conditions and other channels.
      const before = existing.channels.color;
      const isOwn = before?.op === 'categorical' && Object.values(ZONE_COLORS).some((colors) => hasSameColors(colors, before.values));
      const hasOtherColors = isOwn && !hasSameColors(values, before.values);
      if (hasOtherColors || existing.enabled === false) {
        const channels = hasOtherColors ? { ...existing.channels, color: { ...before, values } } : existing.channels;
        void view.batchAsync(() => view.updateStyle(existing.id, { ...existing, channels, enabled: true }));
      }
    }
    lastColor.current = rowColor;
    table?.update({ rowColor });
  }, [importCount, rowColor, table, themeMode, view]);
  // The panel can remove the colors, switch them off or bring them back.
  useEffect(() => view?.on('change', () => {
    const isColored = hasZoneColors(view);
    setRowColor((before) => (!isColored ? 'none' : before === 'none' ? lastColor.current : before));
  }), [view]);

  // Filters of this page join the ones of the bars.
  const { driver, zones } = filters;
  useEffect(() => {
    if (group === null || rideView === null) return;
    group.link.setSelection('zone', zones.length === RIDE_ZONES.length ? null : {
      mask: rideView.findRows({ field: 'zone', op: 'in', values: zones.map((code) => RIDE_ZONES[code]!) }),
    }, { keepEmpty: true });
  }, [group, rideView, zones]);
  useEffect(() => {
    if (group === null || rideView === null) return;
    const value = driver.trim();
    group.link.setSelection('driver', value === '' ? null : { mask: rideView.findRows({ caseSensitive: false, field: 'driver', op: 'contains', value }) }, { keepEmpty: true });
  }, [driver, group, rideView]);
  useEffect(() => { group?.link.setSelection('rows', keptRows === null ? null : { mask: keptRows }, { keepEmpty: true }); }, [group, keptRows]);
  // The bars know nothing about the filters of the panel, so they join the link too.
  useEffect(() => {
    if (group === null || rideView === null) return;
    let isShared = false;
    const share = () => {
      const mask = rideView.getFilteredRows();
      if (mask !== null || isShared) group.link.setSelection('panel', mask === null ? null : { mask }, { keepEmpty: true });
      isShared = mask !== null;
    };
    share();
    // The link itself only replaces the rows. Everything else changes the state as a whole.
    return rideView.view.on('change', ({ target }) => { if (target === 'state') share(); });
  }, [group, rideView]);
  useEffect(() => group?.link.on('change', () => setIsFiltered(group.link.getRowMask() !== null)), [group]);

  const selectRange = useCallback((field: string, { max, min }: { readonly max: number; readonly min: number }, isAppended: boolean) => {
    if (table === null || group === null || rideView === null) return;
    const visible = group.link.getRowMask();
    const found = rideView.findRows({ field, max, min, op: 'between' });
    const mask = visible === null ? found : found.map((bits, word) => bits & visible[word]!);
    table.commands.selectRows({ kind: isAppended ? 'append' : 'replace', rows: { count: countRowMask(mask), mask } });
  }, [group, rideView, table]);

  const clearFilters = () => {
    for (const { key } of HISTOGRAMS) group?.link.clear(key);
    setFilters(NO_FILTERS);
    setKeptRows(null);
    if (view !== null && view.getFilters().length > 0) void view.replaceStateAsync({ ...view.exportState(), filters: [] });
  };
  const showAll = () => {
    // Unlike other changes of the view, this one does not stop following new rows.
    table?.commands.setViewport(HOME, 'fit');
    streaming?.setViewportFollowing(true);
  };
  const clearSelection = useCallback(() => {
    table?.commands.clearSelection();
    setCopied(null);
  }, [table]);
  const finishRule = useCallback((action: ClientPipelineAction) => {
    if (action === 'reset' || action === 'selection' || action === 'import') clearSelection();
    if (action === 'import') setImportCount((count) => count + 1);
  }, [clearSelection]);
  const keepSelected = useCallback((rows: RowMask, isInside: boolean) => {
    if (rides !== null) setKeptRows((before) => narrowRows(before, rows, rides.pickup.length, isInside));
  }, [rides]);
  const homeColumns = createRideSpec(t, () => undefined, () => '', rides).columns;
  const rowCount = isLive ? loaded : rides?.pickup.length ?? 0;
  const isOverview = rowHeight < TEXT_ROW_HEIGHT;
  const groups = (cellGestures ? CELL_SHORTCUTS : SHORTCUT_GROUPS)[gestures];
  const zoomItem = gestures === 'tables' ? SHIFT_ZOOM_ITEM : cellGestures ? null : ZOOM_ITEM;
  const tryItems = isLive ? LIVE_ITEMS : [OVERVIEW_ITEM, ...(zoomItem ? [zoomItem] : []), FILTER_ITEM, TOUCH_ITEM];
  const shownHistograms = (isNarrow ? HISTOGRAMS.slice(2) : HISTOGRAMS).filter(({ key }) => !isLarge || key !== 'duration');

  return (
    <main className="prototype-shell">
      <DemoTopBar
        gpu={drawnBy?.gpu.software === true ? drawnBy.gpu : null}
        overviewTo={createThemeAwareTo('/', searchParams, themePreference)}
        renderer="canvas2d"
        rows={rowCount || null}
        title="m-table"
        variant={isLive ? t('Streaming') : t('One table')}
      />
      <section className="workspace">
        <div className="workspace-grid histogram-fast-workspace-grid">
          <section aria-label={t('Table panel')} className="parallel-main-panel">
            <div className="chart-region gap-2!">
              {isLive ? null : (
                <div className="grid shrink-0 auto-cols-fr gap-2 min-[701px]:grid-flow-col">
                  {shownHistograms.map((column) => (group === null ? <div className="h-32 rounded-lg border border-border bg-card" key={column.key} /> : (
                    <RideHistogram
                      column={column} group={group} key={column.key}
                      onReady={(plot) => setDrawnBy({ gpu: plot.getDiagnostics(), renderer: plot.renderer })}
                      onSelect={selectRange} selected={rowCount <= MAX_MARKED_ROWS ? selected : null}
                    />
                  )))}
                </div>
              )}
              <div className="flex min-h-8 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem]">
                <p aria-live="polite" className="m-0 tabular-nums" data-testid="table-visible-count">
                  {rowCount === 0 ? `${t('Loading {$count :number} rows', { count: rows })}${share === null ? '' : ` · ${t.number(share, { maximumFractionDigits: 0, style: 'percent' })}`}` : t('{$count :number} of {$total :number} rides', { count: visibleCount, total: rowCount })}
                </p>
                {isSorting ? <span className="text-muted-foreground" role="status">{t('Sorting…')}</span> : null}
                {isLive || isLarge ? null : (
                  <Button
                    className="h-7 px-2.5" disabled={selectedCount === 0}
                    onClick={() => {
                      setKeptRows(selected);
                      clearSelection();
                    }}
                    size="sm" variant="outline"
                  >
                    {t('Only selected rows')}
                  </Button>
                )}
                {keptRows === null ? null : (
                  <Button className="h-7 gap-1 bg-muted px-2" onClick={() => setKeptRows(null)} size="sm" title={t('Remove filter')} variant="ghost">
                    {t('Rows you picked')}<X aria-hidden="true" />
                  </Button>
                )}
                {isFiltered ? <Button className="h-7 px-2" onClick={clearFilters} size="sm" variant="ghost">{t('Clear all filters')}</Button> : null}
                <Button
                  aria-pressed={isOverview} className="h-7 px-2.5 aria-pressed:border-primary sm:ml-auto" disabled={table === null}
                  onClick={() => (isOverview ? table?.commands.setViewport({ rowHeight: ROW_HEIGHT }, 'zoom') : table?.commands.showOverview())}
                  size="sm" variant="outline"
                >
                  {isOverview ? t('Rows with text') : t('All rows at a glance')}
                </Button>
              </div>
              <div className="histogram-fast-chart-shell">
                <div
                  className="histogram-fast-webgl-host"
                  data-record-count={rowCount}
                  data-render-state={error !== null ? 'error' : table === null ? 'loading' : 'ready'}
                  data-selected-count={selectedCount}
                  data-testid="table-route-host"
                  ref={hostRef}
                />
                {table === null || isLive ? null : (
                  <HeaderFilters filters={filters} onChange={(change) => setFilters((before) => ({ ...before, ...change }))} table={table} />
                )}
                {menu === null ? null : (
                  <CellMenu
                    cell={menu}
                    onClose={() => setMenu(null)}
                    onOnly={isLive ? null : menu.columnId === 'zone' ? () => setFilters((before) => ({ ...before, zones: [RIDE_ZONES.findIndex((zone) => zone === menu.value)] }))
                      : menu.columnId === 'driver' ? () => setFilters((before) => ({ ...before, driver: String(menu.value) })) : null}
                  />
                )}
                {info === null ? null : <RideInfo numbers={info.numbers} target={info.target} />}
                {table === null && error === null ? <div className="histogram-fast-render-status" role="status">{t('Loading {$count :number} rows', { count: rows })}</div> : null}
                {error === null ? null : <div className="histogram-fast-render-error" role="alert">{t('The table could not start.')} {t.known(error)}</div>}
              </div>
            </div>
          </section>
          <aside className="control-panel">
            <section className="control-section">
              <h2>{t('Dataset')}</h2>
              <TableDatasetChoices rows={rows} sizes={[...getDemoSizes(), ...largeSizes]} />
              <dl className="metrics-grid">
                <div><dt>{t('Rows')}</dt><dd data-testid="table-row-count">{rowCount === 0 ? t('loading') : t.number(rowCount)}</dd></div>
                <div><dt>{t('Visible')}</dt><dd>{rowCount === 0 ? t('loading') : t.number(visibleCount)}</dd></div>
              </dl>
              <p className="compact-note">{t('Made-up taxi rides of one month.')} {isLive ? t('The stored rides arrive first, then a few new ones at a time.') : null}{isLarge ? t('Compact columns: {$bytes :number} bytes per ride, with the pickup in whole minutes.', { bytes: rows <= MAX_ROWS_WITH_DRIVERS ? 8 : 7 }) : null}</p>
            </section>
            {!canColor ? <FormulaLimit rows={MAX_COLORED_ROWS} /> : view === null ? null : <FormulaPanel chart="table" rows={rows} view={view} />}
            <section className="control-section">
              <h2>{t('Mouse and keys')}</h2>
              <Choice
                label={t('Mouse and keys')} onChange={(value) => setGestures(value as TableGesturePreset)}
                options={[['charts', t('Like the charts')], ['tables', t('Like usual tables')]]} rows={2} testId="table-gestures" value={gestures}
              />
              <label className="flex items-center gap-2 text-[0.8125rem]">
                <input checked={cellGestures} data-testid="table-cell-gestures" onChange={({ target }) => setCellGestures(target.checked)} type="checkbox" />
                {t('Select cells')}
              </label>
              {cellGestures && <p className="compact-note">{t('Drag with the left button for cells or the right button for rows. On touch, hold and drag to select cells.')}</p>}
            </section>
            <section className="control-section">
              <h2>{t('Rows')}</h2>
              <label className="flex items-center gap-2 text-[0.8125rem]">
                <input checked={checkboxes} data-testid="table-checkboxes" onChange={({ target }) => setCheckboxes(target.checked)} type="checkbox" />
                {t('Checkboxes')}
              </label>
              {isLive || !canColor ? null : (
                <div className="grid gap-1.5">
                  <span className="text-[0.8125rem] text-muted-foreground">{t('Color by zone')}</span>
                  <Choice
                    label={t('Color by zone')} onChange={(value) => setRowColor(value as RowColorChoice)}
                    options={ROW_COLORS.map((color) => [color, t(ROW_COLOR_LABELS[color])])} rows={2} testId="table-row-color" value={rowColor}
                  />
                </div>
              )}
            </section>
            {isLive ? null : (
              <section className="control-section">
                <h2>{t('Histograms')}</h2>
                <RendererSwitch className="gap-1 p-1" resolved={drawnBy?.renderer ?? null} />
                <p className="compact-note">{t('Only for the histograms. The table itself always draws with Canvas 2D.')}</p>
              </section>
            )}
            <section className="control-section">
              <h2>{t('Viewport')}</h2>
              <form
                className="grid gap-1 text-[0.8125rem]"
                onSubmit={(event) => {
                  event.preventDefault();
                  setIsMissing(table?.commands.scrollToRow({ align: 'center', sourceIndex: Number(goTo) - 1 }) !== true);
                }}
              >
                <label className="text-muted-foreground" htmlFor="table-go-to">{t('Go to ride')}</label>
                <span className="flex gap-2">
                  <input
                    className="min-w-0 flex-1" id="table-go-to" inputMode="numeric" min={1}
                    onChange={({ target }) => { setGoTo(target.value); setIsMissing(false); }}
                    placeholder={t('Number of a ride')} type="number" value={goTo}
                  />
                  <Button disabled={table === null || goTo === ''} type="submit" variant="outline">{t('Go')}</Button>
                </span>
                <p className="m-0 text-xs text-muted-foreground" role="status">{isMissing ? t('This ride is hidden by a filter, or it does not exist.') : null}</p>
              </form>
              <button
                className="secondary-link route-reset-button" data-testid="table-reset-viewport"
                disabled={table === null || (streaming === null && !isZoomed)} onClick={showAll} type="button"
              >
                {streaming === null ? t('Reset viewport') : t('Show all / Resume following')}
              </button>
              <button
                className="secondary-link" disabled={table === null || !hasOwnColumns}
                onClick={() => {
                  table?.commands.setColumnLayout(homeColumns.map(({ id, key, pinned = false, width }) => ({ hidden: false, id: id ?? key!, pinned, ...(width !== undefined && { width }) })));
                  for (const { id, key, width } of homeColumns) if (width === undefined) table?.commands.fitColumn(id ?? key);
                  window.setTimeout(() => {
                    writeColumns(null);
                    setHasOwnColumns(false);
                  }, URL_DELAY_MS + 50);
                }}
                type="button"
              >
                {t('Reset columns')}
              </button>
            </section>
            <StreamingViewportControls controller={streaming} />
            <InteractionCheatSheet
              groups={translateAll(groups, t)}
              tryItems={translateAll(cellGestures ? [CELL_ITEM, ...tryItems] : tryItems, t)}
            />
            <section className="control-section">
              <h2>{t('Current selection')}</h2>
              <dl className="selection-grid">
                <div><dt>{t('Selected rows')}</dt><dd data-testid="table-selected-count">{selectedCount === 0 ? t('none') : t.number(selectedCount)}</dd></div>
                {cellGestures && <div><dt>{t('Cell blocks')}</dt><dd data-testid="table-block-count">{blocks ? t.number(blocks) : t('none')}</dd></div>}
              </dl>
              {cellGestures && (
                <>
                  <button className="secondary-link" disabled={!blocks} onClick={() => void table?.commands.copySelection({ target: 'cells' })} type="button">{t('Copy selected cells')}</button>
                  <button className="secondary-link" disabled={!blocks} onClick={() => table?.commands.clearCellSelection()} type="button">{t('Deselect cells')}</button>
                </>
              )}
              <button className="secondary-link" disabled={selectedCount === 0} onClick={() => void table?.commands.copySelection({ headers: true, target: 'rows' })} type="button">{t('Copy selected rows')}</button>
              <button className="secondary-link" disabled={selectedCount === 0} onClick={clearSelection} type="button">{cellGestures ? t('Deselect rows') : t('Clear selection')}</button>
              <p className="histogram-fast-export-status" role="status">
                {copied === null ? '' : copied === 'failed' ? t('The browser did not allow copying.')
                  : copied === 'hidden' ? t('No selected values are visible.')
                  : copied.truncated ? t('Copied the first {$count :number} rows.', { count: copied.count })
                    : t('Copied {$count :number} rows. Paste them into a spreadsheet.', { count: copied.count })}
              </p>
            </section>
            {view === null || isLarge ? null : <DataPanel chart="table" onApplied={finishRule} onKeepRows={keepSelected} selectedCount={selectedCount} selection={selected} view={view} />}
            <section className="control-section">
              <details className="control-disclosure route-advanced-diagnostics">
                <summary><h2>{t('Advanced diagnostics')}</h2></summary>
                <div className="control-disclosure-body">
                  <dl className="diagnostic-list">
                    <div><dt>{t('Table drawn with')}</dt><dd>{table === null ? t('pending') : 'Canvas 2D'}</dd></div>
                    {isLive ? null : (
                      <>
                        <div><dt>{t('Histograms drawn with')}</dt><dd>{drawnBy === null ? t('pending') : drawnBy.renderer === 'webgpu' ? 'WebGPU' : 'WebGL2'}</dd></div>
                        <div><dt>{t('GPU')}</dt><dd>{describeGpu(drawnBy?.gpu ?? null, t)}</dd></div>
                      </>
                    )}
                    <div><dt>{t('Row height')}</dt><dd>{`${t.number(rowHeight, { maximumSignificantDigits: 3 })} px`}</dd></div>
                    <LastFrameTime frame={lastFrame} label={t('Time per frame')} testId="table-render-ms" />
                    <LastFrameTime digits={0} frame={lastOrder} label={t('Time for the last order')} testId="table-order-ms" />
                  </dl>
                </div>
              </details>
            </section>
          </aside>
        </div>
      </section>
    </main>
  );
}

const NARROW = '(max-width: 700px)';
/** Three charts next to each other need room. */
function useIsNarrow(): boolean {
  const [isNarrow, setIsNarrow] = useState(() => window.matchMedia(NARROW).matches);
  useEffect(() => {
    const query = window.matchMedia(NARROW);
    const read = () => setIsNarrow(query.matches);
    query.addEventListener('change', read);
    return () => query.removeEventListener('change', read);
  }, []);
  return isNarrow;
}
