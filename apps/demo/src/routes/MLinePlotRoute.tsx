import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  calculateLineDomain, createDefaultLineAxes, createDefaultLineBindings, createDefaultLineViewport, createLineClientDataView,
  createLinePlot, createLineStreamingPlot, getSelectedRowMask, stepLineWidthScale,
  type ClientDataField, type LineColumns, type LinePlotInstance, type LinePlotSpec, type LineViewport, type RowMask, type StreamingViewportController,
} from '@matthiaslettl/m-charts';

import { ClientViewControls } from '../components/ClientViewControls.tsx';
import { FormulaPanel } from '../components/FormulaPanel.tsx';
import { LastFrameNumbers } from '../components/LastFrameNumbers.tsx';
import { StreamingViewportControls } from '../components/StreamingViewportControls.tsx';
import { formatTick } from '../data/explorerTable.ts';
import { movesRows } from '../data/formulas/rules.ts';
import { createTurbineBatches, getMissingLines, loadCompactTurbineColumns, loadServerSource, loadTurbineColumns } from '../data/lineDemoData.ts';
import { getStreamingViewport } from '../data/streamingViewport.ts';
import {
  COMPACT_FORMATS, createCompactViewport, createTurbineSpec, createTurbineViewport, FLEET_SIZE, getCompactTimeFormat, TIME_FORMAT, TURBINE_FORMATS,
} from '../data/windTurbines.ts';
import { loadDemoClientFields, useDisposeClientView } from '../state/demoClientView.ts';
import { describeGpu, type DemoGpu } from '../state/demoGpu.ts';
import { useDemoRenderer, type ResolvedDemoRenderer } from '../state/demoRenderer.ts';
import { parseStreamKind } from '../state/demoRouteMeta.ts';
import { getDemoSizes, isLargeSize, loadLargeRows, parseDemoRows, ROWS_PARAM, useLargeSizes, withSize } from '../state/demoRows.ts';
import { createLastFrame } from '../state/lastFrame.ts';
import { noteDrawing } from '../state/liveNumbers.ts';
import { getFirstRows, listRows } from '../state/selectedRows.ts';
import { createThemeAwareTo, type ThemeMode } from '../state/themeMode.ts';
import { trackZoom } from '../state/zoomSteps.ts';
import { getLineTheme } from '../theme/plotTheme.ts';
import { useThemeMode } from '../theme/ThemeModeProvider.tsx';
import { DemoTopBar, InteractionCheatSheet } from './DemoRouteChrome.tsx';
import { LegendRow, LineOverlays, type LegendEntry } from './line/LineOverlays.tsx';
import { DEFAULT_LOOK, readLook, readView, withWindAxis, writeFocus, writeLook, writeView, type LineLook } from './line/lineUrl.ts';
import { Choice, Slider } from './RouteControls.tsx';
import { useTexts } from '../intl/LanguageProvider.tsx';
import { getLineTexts, type LineTexts } from '../intl/texts/line.ts';
import { translateAll } from '../intl/translateAll.ts';

type StreamKind = ReturnType<typeof parseStreamKind>;
type LineZoom = ReturnType<typeof trackZoom<LineViewport>>;

const MAX_EXPORT_ROWS = 5000;
/** Between the drags of a zoom, so that the address does not change with every frame. */
const URL_DELAY_MS = 250;

const SHORTCUT_GROUPS = [
  {
    items: [
      { action: 'Zoom into an area', keys: ['Left drag'] },
      { action: 'Zoom both axes', keys: ['Alt', 'Shift', 'Left drag'] },
      { action: 'Zoom in time', keys: ['Alt', 'Wheel'] },
      { action: 'Zoom the values', keys: ['Shift', 'Wheel'] },
      { action: 'Zoom both', keys: ['Ctrl', 'Wheel'] },
      { action: 'Pan', keys: ['Middle drag'] },
      { action: 'Undo a zoom', keys: ['Middle click'] },
    ],
    label: 'Viewport',
  },
  {
    items: [
      { action: 'Select rows', keys: ['Right drag'] },
      { action: 'Select with a lasso', keys: ['Space', 'Right drag'] },
      { action: 'Add to the selection', keys: ['Ctrl', 'Right drag'] },
      { action: 'Clear the selection', keys: ['Esc'] },
    ],
    label: 'Selection',
  },
  {
    items: [
      { action: 'Show the values', keys: ['Shift', 'Move'] },
      { action: 'Measure', keys: ['Shift', 'Right drag'] },
      { action: 'Mark a row', keys: ['Double click'] },
      { action: 'Line width', keys: ['Wheel'] },
    ],
    label: 'Explore',
  },
] as const;

const TOUCH_ITEM = {
  detail: 'Drag one finger to zoom into an area, or use two to zoom and pan. Tap for the values. Hold and drag to select. Double tap to undo a zoom.',
  label: 'Touch',
} as const;
const ONE_TURBINE_ITEMS = [
  {
    detail: 'Three single readings of the gearbox jump above 110 °C. They stay visible among all rows. Drag across one until you see the row.',
    label: 'Find a peak',
  },
  { detail: 'The charts share the time axis. Zoom in one, and the others follow.', label: 'Zoom together' },
  { detail: 'Hold Shift and move the mouse to read all lines at one moment.', label: 'Read the values' },
  { detail: 'From 11 October the turbine sent nothing for a day. A week later it stood still, although the wind blew.', label: 'Gaps and standstill' },
  TOUCH_ITEM,
] as const;
/** Compact columns have no gaps. */
const LARGE_ITEMS = ONE_TURBINE_ITEMS.filter(({ label }) => label !== 'Gaps and standstill');
const FLEET_ITEMS = [
  { detail: 'One column holds all turbines, and another one says whose row it is. Three of them behave differently.', label: 'Many lines' },
  { detail: 'Hold Shift and move the mouse to see which turbine a line belongs to.', label: 'Name a line' },
  { detail: 'The charts share the time axis. Zoom in one, and the others follow.', label: 'Zoom together' },
  TOUCH_ITEM,
] as const;

interface Request {
  /** Whether the columns are compact, for more rows than usual. */
  readonly isLarge: boolean;
  readonly rows: number;
  readonly streamKind: StreamKind;
  readonly turbines: number;
}
type Data = { readonly columns: LineColumns; readonly fields: Readonly<Record<string, ClientDataField>>; readonly request: Request } | null;
interface Mounted { readonly plot: LinePlotInstance; readonly renderer: ResolvedDemoRenderer }

const readKind = (params: URLSearchParams) => ({ streamKind: parseStreamKind(params), turbines: params.get('turbines') === String(FLEET_SIZE) ? FLEET_SIZE : 1 });
function readRequest(params: URLSearchParams, largeSizes: readonly number[]): Request {
  const rows = parseDemoRows(params, largeSizes);
  return { isLarge: isLargeSize(rows), rows, ...readKind(params) };
}

function createSpec(t: LineTexts, { isLarge, rows, turbines }: Request, themeMode: ThemeMode, hidden: ReadonlySet<string>, combined: boolean): LinePlotSpec {
  const { lineColors } = getLineTheme(themeMode);
  return createTurbineSpec(t, turbines, lineColors, themeMode === 'dark' ? [161, 161, 170, 255] : [82, 82, 91, 255], isLarge ? new Set([...getMissingLines(rows), ...hidden]) : hidden, combined);
}

const toPlotLook = ({ area, connectGaps, opacity, width }: LineLook) => ({
  connectGaps, lineWidthScale: width, opacityScale: opacity, visualizationMode: area ? 'area' as const : 'line' as const,
});

export function MLinePlotRoute() {
  const t = useTexts(getLineTexts);
  const [searchParams, setSearchParams] = useSearchParams();
  const [renderer] = useDemoRenderer();
  const { themeMode, themePreference } = useThemeMode();
  const { streamKind: kindNow, turbines: turbinesNow } = readKind(searchParams);
  const largeSizes = useLargeSizes(kindNow === null && turbinesNow === 1 && renderer !== 'webgl2');
  const [request] = useState(() => readRequest(searchParams, largeSizes));
  const { isLarge, rows, streamKind, turbines } = request;
  const isServerStream = streamKind === 'function';
  /** Other rows start the page anew, see `DataPage`. The look and the theme stay. */
  const openRequest = (change: (params: URLSearchParams) => void) => {
    const next = new URLSearchParams(window.location.search);
    for (const key of [...next.keys()]) if (key === 'x' || key === 'subplot' || key.startsWith('y.')) next.delete(key);
    change(next);
    setSearchParams(next);
  };

  const hostRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef<LineZoom | null>(null);
  const [data, setData] = useState<Data>(null);
  const [mounted, setMounted] = useState<Mounted | null>(null);
  const [gpu, setGpu] = useState<DemoGpu | null>(null);
  const [state, setState] = useState<{ message?: string; status: string }>({ status: 'loading' });
  const canCombine = streamKind === null && turbines === 1 && (!isLarge || !getMissingLines(rows).includes('power'));
  const [look, setLook] = useState(() => canCombine ? readLook(searchParams) : { ...readLook(searchParams), combined: false });
  const { combined } = look;
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [focus, setFocus] = useState(() => combined && searchParams.get('subplot') === 'wind' ? 'power' : searchParams.get('subplot'));
  const [selected, setSelected] = useState<RowMask | null>(null);
  const [selectedCount, setSelectedCount] = useState(0);
  const [isZoomed, setIsZoomed] = useState(false);
  /** The small preview below the charts does not know the formulas of the page. */
  const [isMoved, setIsMoved] = useState(false);
  const [loaded, setLoaded] = useState(0);
  const [share, setShare] = useState<number | null>(null);
  const [streaming, setStreaming] = useState<StreamingViewportController<unknown> | null>(null);
  const [lastFrame] = useState(createLastFrame);
  /** How many rows the visitor copied. */
  const [copied, setCopied] = useState<number | 'failed' | null>(null);
  /** A stream keeps the colors and names it starts with, so another language starts it again. */
  const [streamThemeMode, setStreamThemeMode] = useState(themeMode);
  const streamTexts = streamKind === null ? null : t;

  const spec = useMemo(() => createSpec(t, request, themeMode, hidden, combined), [combined, hidden, request, t, themeMode]);
  const theme = useMemo(() => getLineTheme(themeMode), [themeMode]);
  /** What the next plot starts with, for example after a change of the renderer. */
  const latest = useRef({ focus, look, selected, spec, theme, themeMode });
  useEffect(() => { latest.current = { focus, look, selected, spec, theme, themeMode }; });

  useEffect(() => {
    if (streamKind !== null) return;
    const loading = new AbortController();
    const { signal } = loading;
    const load = async (): Promise<Data> => {
      if (isLarge) {
        const columns = await loadLargeRows(rows, [], () => loadCompactTurbineColumns(rows, signal, setShare));
        // Formulas count with numbers, not with dates.
        return { columns, fields: { timeSteps: { kind: 'numeric', values: columns.x as Uint16Array | Uint32Array } }, request };
      }
      const [columns, fields] = await Promise.all([loadTurbineColumns({ rows, turbines }, signal), loadDemoClientFields(rows, signal)]);
      return { columns, fields, request };
    };
    load().then((next) => { if (!signal.aborted) setData(next); }, (error: unknown) => {
      if (!signal.aborted) setState({ message: isLarge && error instanceof Error ? error.message : String(error), status: 'error' });
    });
    return () => loading.abort();
  }, [isLarge, request, rows, streamKind, turbines]);

  const columns = data?.columns;
  const clientView = useMemo(() => (data === null ? undefined : {
    view: createLineClientDataView({ columns: data.columns, datasetKey: 'line-demo', fields: data.fields }),
  }), [data]);
  useDisposeClientView(clientView?.view);

  useEffect(() => {
    const host = hostRef.current;
    if (host === null || (streamKind === null && clientView === undefined)) return;
    const creation = new AbortController();
    const { signal } = creation;
    let plot: LinePlotInstance | null = null;
    let urlTimer = 0;
    const options = () => ({
      axisMode: 'xy' as const,
      focusedPlotId: latest.current.focus,
      mode: 'select' as const,
      renderer,
      selectedSourceIndices: listRows(latest.current.selected),
      signal,
      theme: latest.current.theme,
      ...toPlotLook(latest.current.look),
    });

    async function createPlot(): Promise<LinePlotInstance> {
      const { spec: startSpec, themeMode: startThemeMode } = latest.current;
      const params = new URLSearchParams(window.location.search);
      if (streamKind === null) {
        const home = getHome(clientView!.view, columns!, startSpec);
        return createLinePlot(host!, {
          ...options(), clientView, columns: columns!, dataDomain: home, spec: startSpec, viewport: readView(params, home) ?? home,
        });
      }
      setStreamThemeMode(startThemeMode);
      const source = isServerStream ? await loadServerSource(signal, streamTexts!)
        : { batches: createTurbineBatches({ rows, turbines }, signal), expectedCount: rows, spec: startSpec };
      return createLineStreamingPlot(host!, {
        ...options(),
        dataSource: source,
        onStreamProgress: ({ loadedCount }) => { if (!signal.aborted) setLoaded(loadedCount); },
        viewportPolicy: 'expand',
      });
    }

    createPlot().then((created) => {
      if (signal.aborted) {
        created.dispose();
        return;
      }
      plot = created;
      // Only on the plot itself, so that the buttons of the legend get their clicks.
      created.use(createDefaultLineBindings({ inputElement: host, suppressContextMenu: true }));
      const controller = getStreamingViewport(created);
      if (controller === null) {
        const home = getHome(clientView!.view, columns!, latest.current.spec);
        const start = created.commands.getStateSnapshot().viewport;
        const isHome = readView(new URLSearchParams(window.location.search), home) === null;
        zoomRef.current = trackZoom(home, isHome ? home : start, (view) => created.commands.setViewport(withWindAxis(view, latest.current.look.combined), 'programmatic'), setIsZoomed);
      } else {
        // Undo goes back to what the stream showed last. "Show all" follows the stream again.
        const start = created.commands.getStateSnapshot().viewport;
        zoomRef.current = trackZoom(start, start, (view) => created.commands.setViewport(view, 'programmatic'), setIsZoomed);
      }
      created.on('viewportchange', (event) => {
        zoomRef.current?.change(event, event.viewport);
        if (controller !== null || event.phase !== 'commit') return;
        window.clearTimeout(urlTimer);
        // A link does not hold the formulas, so it would open where nothing is.
        const isMoved = hasMovedRows(clientView!.view, columns!);
        urlTimer = window.setTimeout(() => writeView(isMoved ? null : zoomRef.current?.get() ?? null), URL_DELAY_MS);
      });
      created.on('viewportundorequest', () => zoomRef.current?.undo());
      created.on('selectionchange', (event) => {
        setSelectedCount(event.selectedCount);
        if (!isLarge) setSelected(getSelectedRowMask(event, getColumns(created, columns)!.x.length));
      });
      created.on('linewidthadjustrequest', ({ delta, lineWidthScale }) => {
        setLook((current) => ({ ...current, width: stepLineWidthScale(lineWidthScale, delta) }));
      });
      created.on('renderstatechange', ({ message, state: status }) => setState({ message, status }));
      created.on('metrics', (event) => {
        noteDrawing(event);
        if (event.phase === 'render') lastFrame.set(event);
      });
      setMounted({ plot: created, renderer: created.renderer });
      setGpu(created.getDiagnostics());
      setStreaming(controller);
      const { renderState, renderStateMessage } = created.commands.getRenderSnapshot();
      setState({ message: renderStateMessage, status: renderState });
    }, (error: unknown) => {
      if (signal.aborted) return;
      setState({ message: error instanceof Error ? error.message : String(error), status: 'error' });
    });
    return () => {
      creation.abort();
      window.clearTimeout(urlTimer);
      zoomRef.current = null;
      plot?.dispose();
      setMounted(null);
      setGpu(null);
      setStreaming(null);
      setLoaded(0);
      setState({ status: 'loading' });
    };
  }, [clientView, columns, isLarge, isServerStream, lastFrame, renderer, rows, streamKind, streamTexts, turbines]);

  const plot = mounted?.plot ?? null;
  const formats = isLarge ? COMPACT_FORMATS : TURBINE_FORMATS;
  const timeFormat = isLarge ? getCompactTimeFormat(rows) : TIME_FORMAT;
  useEffect(() => {
    const axes = plot?.use(createDefaultLineAxes({
      formatTick: ({ axis, columnKey, label, plotId, value, yAxisId }) => {
        if (isServerStream) return t.label(label);
        const { x, yByPlot, yByAxis } = plot.commands.getStateSnapshot().viewport;
        if (axis === 'x') return formatTick(timeFormat, value, x, t.locale);
        const range = yAxisId && yByAxis?.[plotId]?.[yAxisId] || yByPlot[plotId];
        return formatTick(formats[columnKey ?? plotId] ?? formats.wind!, value, range ?? { max: 1, min: 0 }, t.locale);
      },
    }));
    return () => axes?.dispose();
  }, [formats, isServerStream, plot, t, timeFormat]);
  // A stream keeps the spec it starts with.
  useEffect(() => {
    if (streamKind !== null || plot === null) return;
    const current = plot.commands.getStateSnapshot().viewport;
    const viewport = withWindAxis(current, combined);
    plot.update({ dataDomain: getHome(clientView!.view, columns!, spec), spec, ...(viewport !== current && { viewport }) });
  }, [clientView, columns, combined, plot, spec, streamKind]);
  useEffect(() => { plot?.update({ theme }); }, [plot, theme]);
  useEffect(() => {
    plot?.update(toPlotLook(look));
    // Browsers limit how often the address may change, and a slider moves in many steps.
    const timer = window.setTimeout(() => writeLook(look), URL_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [look, plot]);
  useEffect(() => {
    plot?.update({ focusedPlotId: focus });
    writeFocus(focus);
  }, [focus, plot]);

  const changeLook = (change: Partial<LineLook>) => setLook((current) => ({ ...current, ...change }));
  const showAll = useCallback(() => {
    if (streaming !== null) streaming.setViewportFollowing(true);
    else {
      zoomRef.current?.reset();
      writeView(null);
    }
    setIsZoomed(false);
  }, [streaming]);
  /** Everything after a formula, which is where the zoom starts and ends from then on. */
  const fitView = () => {
    if (plot === null || clientView === undefined || columns === undefined) return;
    const home = getHome(clientView.view, columns, spec);
    setIsMoved(hasMovedRows(clientView.view, columns));
    plot.update({ dataDomain: home });
    zoomRef.current = trackZoom(home, home, (view) => plot.commands.setViewport(withWindAxis(view, latest.current.look.combined), 'programmatic'), setIsZoomed);
    showAll();
  };
  const clearSelection = () => {
    plot?.commands.clearSelection();
    setSelected(null);
    setSelectedCount(0);
    setCopied(null);
  };
  const toggleLine = useCallback((key: string) => setHidden((current) => {
    const next = new Set(current);
    if (!next.delete(key)) next.add(key);
    return next;
  }), []);

  const overview = useMemo(() => (columns === undefined ? null : { path: createOverview(columns.y.wind!, turbines), x: timeFormat.domain }), [columns, timeFormat, turbines]);
  const legendThemeMode = streamKind === null ? themeMode : streamThemeMode;
  const legend = useMemo(() => createLegend(t, request, createSpec(t, request, legendThemeMode, new Set(), combined), hidden), [combined, hidden, legendThemeMode, request, t]);
  // The view of a stream fits its rows closely, which leaves no room on the chart.
  const legendRow = isServerStream ? null : streamKind !== null ? 'any' : turbines > 1 || combined ? 'narrow' : null;
  const copyRows = async () => {
    const source = getColumns(plot, columns);
    if (source === undefined || selected === null) return;
    const text = createCsv(source, getFirstRows(selected, MAX_EXPORT_ROWS));
    try {
      await navigator.clipboard.writeText(text);
      setCopied(selectedCount);
    } catch {
      setCopied('failed');
    }
  };
  const rowCount = streamKind === null ? columns?.x.length ?? 0 : loaded;
  const isBusy = state.status === 'loading' && state.message === undefined;
  const plots = createSpec(t, request, themeMode, new Set(), combined).plots;

  return (
    <main className="prototype-shell">
      <DemoTopBar
        gpu={gpu}
        overviewTo={createThemeAwareTo('/', searchParams, themePreference)}
        renderer={mounted?.renderer ?? null}
        rows={rowCount || null}
        title="m-line"
        variant={isServerStream ? t('Server stream') : streamKind !== null ? t('Streaming') : turbines > 1 ? t('{$count :number} series', { count: turbines }) : t('One table')}
      />
      <section className="workspace">
        <div className="workspace-grid histogram-fast-workspace-grid">
          <section aria-label={t('Line chart panel')} className="parallel-main-panel">
            <div className="chart-region">
              {legendRow === null ? null : <LegendRow legend={legend} onToggle={toggleLine} width={legendRow} />}
              <div className="histogram-fast-chart-shell">
                <div
                  aria-label={isServerStream ? t('Line chart of a signal from a server') : t('Line charts of wind, power and temperature over a month')}
                  className="histogram-fast-webgl-host"
                  data-record-count={rowCount}
                  data-render-state={state.status}
                  data-renderer={mounted === null ? undefined : `${mounted.renderer}-line`}
                  data-selected-count={selectedCount}
                  data-testid="line-route-host"
                  ref={hostRef}
                  role="img"
                  tabIndex={0}
                />
                {plot === null ? null : (
                  <LineOverlays
                    formats={isServerStream ? {} : formats}
                    legend={isServerStream ? [] : legend}
                    legendRow={legendRow}
                    onToggle={toggleLine}
                    overview={isMoved ? null : overview}
                    plot={plot}
                    xFormat={isServerStream ? null : timeFormat}
                  />
                )}
                {isBusy ? <div className="histogram-fast-render-status" role="status">{t('Loading {$count :number} rows', { count: isServerStream ? 5000 : rows })}{share === null ? null : ` · ${t.number(share, { maximumFractionDigits: 0, style: 'percent' })}`}</div> : null}
                {state.status === 'error' ? <div className="histogram-fast-render-error" role="alert">{state.message === undefined ? t('The chart could not start.') : t.known(state.message)}</div> : null}
              </div>
            </div>
          </section>
          <aside className="control-panel">
            <section className="control-section">
              <h2>{t('Dataset')}</h2>
              <Choice
                label={t('Dataset')}
                onChange={(value) => openRequest((params) => {
                  params.delete('turbines');
                  params.delete('webgpuData');
                  if (value === 'fleet') params.set('turbines', String(FLEET_SIZE));
                  if (value === 'stream') params.set('webgpuData', 'stream-local');
                })}
                options={[['one', t('One turbine')], ['fleet', t('{$count :number} turbines', { count: FLEET_SIZE })], ['stream', t('Streaming')]]}
                testId="line-dataset"
                value={streamKind !== null ? 'stream' : turbines > 1 ? 'fleet' : 'one'}
              />
              {streamKind === null ? null : (
                <Choice
                  label={t('Streaming source')}
                  onChange={(value) => openRequest((params) => params.set('webgpuData', `stream-${value}`))}
                  options={[['local', t('Browser local')], ['function', t('Server function')]]}
                  testId="line-stream-source"
                  value={streamKind}
                />
              )}
              {isServerStream ? <p className="compact-note">{t('The stream that also feeds the scatter plot. It has 5,000 records.')}</p> : (
                <Choice
                  label={t('Rows')}
                  onChange={(value) => openRequest((params) => params.set(ROWS_PARAM, value))}
                  options={withSize([...getDemoSizes(), ...largeSizes], rows).map((count) => [String(count), t.compact(count)])}
                  testId="line-rows"
                  value={String(rows)}
                />
              )}
              <dl className="metrics-grid">
                <div><dt>{t('Rows')}</dt><dd data-testid="line-row-count">{rowCount === 0 ? t('loading') : t.number(rowCount)}</dd></div>
                <div><dt>{t('Values')}</dt><dd>{rowCount === 0 ? t('loading') : t.number(rowCount * (isServerStream ? 1 : turbines > 1 ? 3 : columns === undefined ? 5 : Object.keys(columns.y).length))}</dd></div>
              </dl>
              <p className="compact-note">
                {isServerStream ? null : turbines > 1
                  ? t('Made-up measurements of a wind farm over one month.')
                  : t('Made-up measurements of a wind turbine over one month.')}
                {isLarge ? ` ${t('Compact columns: four bytes for the time and two for each value.')}` : null}
              </p>
            </section>
            {clientView === undefined ? null : <FormulaPanel chart="line" onMove={fitView} rows={rows} view={clientView.view} />}
            <section className="control-section">
              <h2>{t('Display')}</h2>
              <Choice
                label={t('Plot mode')}
                onChange={(value) => changeLook({ area: value === 'area' })}
                options={[['line', t('Lines')], ['area', t('Areas')]]}
                testId="line-mode"
                value={look.area ? 'area' : 'line'}
              />
              {canCombine && (
                <div className="route-viewport-group">
                  <span className="route-viewport-group-label">{t('Wind and power')}</span>
                  <Choice
                    label={t('Wind and power')}
                    onChange={(value) => {
                      if (value === 'dual' && focus === 'wind') setFocus('power');
                      changeLook({ combined: value === 'dual' });
                    }}
                    options={[['separate', t('Two charts')], ['dual', t('Two Y axes')]]}
                    testId="line-axes"
                    value={combined ? 'dual' : 'separate'}
                  />
                </div>
              )}
              <Slider
                // The lines of the fleet have different widths.
                format={(width) => turbines > 1 ? t.number(width, { style: 'percent' }) : `${t.number(width * 1.5, { maximumFractionDigits: 2 })} px`}
                label={t('Line width')} max={8} min={0.25} onChange={(width) => changeLook({ width })} step={0.25} value={look.width}
              />
              <Slider
                format={(opacity) => t.number(opacity, { style: 'percent' })}
                label={t('Opacity')} max={1} min={0.1} onChange={(opacity) => changeLook({ opacity })} step={0.05} value={look.opacity}
              />
              <label className="flex items-center gap-2 text-[0.8125rem] text-muted-foreground">
                <input checked={look.connectGaps} onChange={({ target }) => changeLook({ connectGaps: target.checked })} type="checkbox" />
                {t('Connect lines across gaps')}
              </label>
              <button className="secondary-link" disabled={Object.entries(DEFAULT_LOOK).every(([key, value]) => look[key as keyof LineLook] === value)} onClick={() => setLook(DEFAULT_LOOK)} type="button">{t('Reset display')}</button>
            </section>
            <section className="control-section">
              <h2>{t('Viewport')}</h2>
              <div className="route-viewport-controls">
                {isServerStream ? null : (
                  <div className="route-viewport-group">
                    <span className="route-viewport-group-label">{t('Subplot size')}</span>
                    <div aria-label={t('Subplot size')} className="route-focus-controls" role="group">
                      {[{ id: null, label: t('All') }, ...plots].map(({ id, label }) => (
                        <button aria-pressed={focus === id} className={focus === id ? 'is-active' : ''} key={label} onClick={() => setFocus(id)} type="button">
                          {label.replace(/ \(.*/u, '')}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <button
                  className="secondary-link route-reset-button" data-testid="line-reset-viewport"
                  disabled={plot === null || (streaming === null && !isZoomed)} onClick={showAll} type="button"
                >
                  {streaming === null ? t('Reset viewport') : t('Show all / Resume following')}
                </button>
              </div>
            </section>
            <StreamingViewportControls controller={streaming} />
            <InteractionCheatSheet groups={translateAll(SHORTCUT_GROUPS, t)} tryItems={translateAll(isServerStream ? [TOUCH_ITEM] : turbines > 1 ? FLEET_ITEMS : isLarge ? LARGE_ITEMS : ONE_TURBINE_ITEMS, t)} />
            <section className="control-section">
              <h2>{t('Current selection')}</h2>
              <dl className="selection-grid">
                <div><dt>{t('Selected rows')}</dt><dd data-testid="line-selected-count">{selectedCount === 0 ? t('none') : t.number(selectedCount)}</dd></div>
              </dl>
              {isLarge ? null : <button className="secondary-link" disabled={selectedCount === 0} onClick={() => void copyRows()} type="button">{t('Copy selected rows')}</button>}
              <button className="secondary-link" disabled={selectedCount === 0} onClick={clearSelection} type="button">{t('Clear selection')}</button>
              <p className="histogram-fast-export-status" role="status">
                {copied === null ? '' : copied === 'failed' ? t('The browser did not allow copying.')
                  : copied > MAX_EXPORT_ROWS ? t('Copied the first {$count :number} rows as CSV.', { count: MAX_EXPORT_ROWS })
                    : t('Copied {$count :number} rows as CSV.', { count: copied })}
              </p>
            </section>
            {clientView === undefined || isLarge ? null : (
              <ClientViewControls
                chart="line"
                onApplied={(action) => {
                  if (action === 'reset' || action === 'selection' || action === 'import') clearSelection();
                  // Formulas can move the values out of sight.
                  if (action === 'reset' || action === 'transformation' || action === 'import') fitView();
                }}
                selectedCount={selectedCount}
                selection={selected}
                view={clientView.view}
              />
            )}
            <section className="control-section">
              <details className="control-disclosure route-advanced-diagnostics">
                <summary><h2>{t('Advanced diagnostics')}</h2></summary>
                <div className="control-disclosure-body">
                  <dl className="diagnostic-list">
                    <div><dt>{t('Renderer')}</dt><dd>{mounted?.renderer ?? t('pending')}</dd></div>
                    <div><dt>{t('GPU')}</dt><dd>{describeGpu(gpu, t)}</dd></div>
                    <div><dt>{t('State')}</dt><dd>{t.known(state.status)}</dd></div>
                    <div><dt>{t('Lines')}</dt><dd>{plot === null ? t('pending') : t.number(plot.commands.getLines().length)}</dd></div>
                    <LastFrameNumbers frame={lastFrame} />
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

const hasMovedRows = (view: ReturnType<typeof createLineClientDataView>, { xKey = 'x', y }: LineColumns) => movesRows(view.getState(), [xKey, ...Object.keys(y)]);

/** The month of the turbines, or where the formulas of the page move it. */
function getHome(view: ReturnType<typeof createLineClientDataView>, columns: LineColumns, spec: LinePlotSpec) {
  // The axis of a compact column counts steps, so a formula cannot take its place.
  const combined = spec.plots.some((plot) => plot.yAxes);
  if ('axisByColumn' in columns) return withWindAxis(createCompactViewport(columns.x.length), combined);
  if (!hasMovedRows(view, columns)) return withWindAxis(createTurbineViewport(), combined);
  const { fields } = view.evaluate();
  const read = (key: string) => fields[key]!.values as Float64Array;
  const y = Object.fromEntries(Object.keys(columns.y).map((key) => [key, read(key)]));
  return createDefaultLineViewport(calculateLineDomain({ ...columns, x: read(columns.xKey ?? 'x'), y }, spec));
}

/** One entry per line that a visitor can turn off, or per color that stands for something. */
function createLegend(t: LineTexts, { streamKind, turbines }: Request, { plots, series }: LinePlotSpec, hidden: ReadonlySet<string>): readonly LegendEntry[] {
  if (turbines > 1) {
    const special = series!.slice(-3).map(({ color, label }) => ({ color: color!, dash: 'solid' as const, label: label!, plotId: plots[0]!.id }));
    return [...special, { color: series![0]!.color!, dash: 'solid', label: t('{$count :number} other turbines', { count: turbines - special.length }), plotId: plots[0]!.id }];
  }
  return plots.flatMap(({ id, lines = [] }) => lines.map(({ color, dash = 'solid', label, yAxisId, yKey }) => {
    const others = lines.filter((line) => line.yAxisId === yAxisId && line.yKey !== yKey && !hidden.has(line.yKey));
    return {
      color: color!, dash, hidden: hidden.has(yKey), label: label!, plotId: id,
      // The last visible line of each axis stays, and so do the lines of a stream.
      ...(streamKind === null && others.length > 0 ? { key: yKey } : {}),
    };
  }));
}

/** The wind of the first turbine over the whole month, as a path that is one unit wide and high. */
function createOverview(wind: LineColumns['y'][string], turbines: number): string {
  const count = 400;
  const steps = Math.floor(wind.length / turbines);
  const means = Array.from({ length: count }, (_, index) => {
    const start = Math.floor(index * steps / count);
    // A few rows of each part are enough for a preview.
    const values = Array.from({ length: 24 }, (__, part) => wind[(start + Math.floor(part * steps / count / 24)) * turbines]!);
    return values.reduce((sum, value) => sum + value, 0) / values.length;
  });
  const known = means.filter(Number.isFinite);
  const [low, high] = [Math.min(...known), Math.max(...known)];
  return means.map((value, index) => (Number.isNaN(value) ? '' : `${Number.isNaN(means[index - 1] ?? Number.NaN) ? 'M' : 'L'}${((index + 0.5) / count).toFixed(4)} ${(1 - (value - low) / (high - low || 1)).toFixed(3)}`)).join('');
}

/** Also the ones that a stream has loaded so far. */
function getColumns(plot: LinePlotInstance | null, columns: LineColumns | undefined): LineColumns | undefined {
  return columns ?? (plot !== null && 'streaming' in plot
    ? (plot as Awaited<ReturnType<typeof createLineStreamingPlot>>).streaming.getColumns() : undefined);
}

function createCsv({ ids, series, x, y }: LineColumns, rows: Uint32Array): string {
  const keys = Object.keys(y);
  const lines = Array.from(rows, (row) => [
    ids[row], x[row], ...(series === undefined ? [] : [series[row]]), ...keys.map((key) => y[key]![row]),
  ].join(','));
  return [['id', 'time', ...(series === undefined ? [] : ['turbine']), ...keys].join(','), ...lines].join('\n');
}
