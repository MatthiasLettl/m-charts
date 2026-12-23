import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  calculateLineDomain, createDefaultLineAxes, createDefaultLineBindings, createDefaultLineViewport, createLineClientDataView,
  createLinePlot, createLineStreamingPlot, stepLineWidthScale,
  type LineColumns, type LinePlotInstance, type LinePlotSpec, type LineViewport, type StreamingViewportController,
} from '@matthiaslettl/m-charts';

import { ClientViewControls } from '../components/ClientViewControls.tsx';
import { StreamingViewportControls } from '../components/StreamingViewportControls.tsx';
import { formatCount, formatTick } from '../data/explorerTable.ts';
import { createTurbineBatches, loadServerSource, loadTurbineColumns } from '../data/lineDemoData.ts';
import { SCATTER_WEBGPU_DEMO_POINT_COUNTS } from '../data/scatterWebgpuDatasetStore.ts';
import { getStreamingViewport } from '../data/streamingViewport.ts';
import { createTurbineSpec, createTurbineViewport, FLEET_SIZE, TIME_FORMAT, TURBINE_FORMATS } from '../data/windTurbines.ts';
import { createDemoAsyncEvaluator, demoClientFields, useDisposeClientView } from '../state/demoClientView.ts';
import { describeGpu, type DemoGpu } from '../state/demoGpu.ts';
import { useDemoRenderer, type ResolvedDemoRenderer } from '../state/demoRenderer.ts';
import { parseStreamKind } from '../state/demoRouteMeta.ts';
import { createThemeAwareTo, type ThemeMode } from '../state/themeMode.ts';
import { trackZoom } from '../state/zoomSteps.ts';
import { getLineTheme } from '../theme/plotTheme.ts';
import { useThemeMode } from '../theme/ThemeModeProvider.tsx';
import { DemoTopBar, InteractionCheatSheet } from './DemoRouteChrome.tsx';
import { LegendRow, LineOverlays, type LegendEntry } from './line/LineOverlays.tsx';
import { DEFAULT_LOOK, readLook, readView, writeFocus, writeLook, writeView, type LineLook } from './line/lineUrl.ts';

type StreamKind = ReturnType<typeof parseStreamKind>;
type LineZoom = ReturnType<typeof trackZoom<LineViewport>>;

const MAX_EXPORT_ROWS = 5000;
const NO_ROWS = new Uint32Array();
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
  { detail: 'All three charts share the time axis. Zoom in one, and the others follow.', label: 'Zoom together' },
  { detail: 'Hold Shift and move the mouse to read all lines at one moment.', label: 'Read the values' },
  { detail: 'From 11 October the turbine sent nothing for a day. A week later it stood still, although the wind blew.', label: 'Gaps and standstill' },
  TOUCH_ITEM,
] as const;
const FLEET_ITEMS = [
  { detail: 'One column holds all turbines, and another one says whose row it is. Three of them behave differently.', label: 'Many lines' },
  { detail: 'Hold Shift and move the mouse to see which turbine a line belongs to.', label: 'Name a line' },
  { detail: 'All three charts share the time axis. Zoom in one, and the others follow.', label: 'Zoom together' },
  TOUCH_ITEM,
] as const;

interface Request { readonly rows: number; readonly streamKind: StreamKind; readonly turbines: number }
type Data = { readonly columns: LineColumns; readonly request: Request } | null;
interface Mounted { readonly plot: LinePlotInstance; readonly renderer: ResolvedDemoRenderer }

function readRequest(params: URLSearchParams): Request {
  const points = Number(params.get('points'));
  return {
    rows: (SCATTER_WEBGPU_DEMO_POINT_COUNTS as readonly number[]).includes(points) ? points : SCATTER_WEBGPU_DEMO_POINT_COUNTS[0],
    streamKind: parseStreamKind(params),
    turbines: params.get('turbines') === String(FLEET_SIZE) ? FLEET_SIZE : 1,
  };
}

/** Another dataset is another page. The look and the theme stay. */
function openRequest(change: (params: URLSearchParams) => void) {
  const next = new URL(window.location.href);
  for (const key of [...next.searchParams.keys()]) if (key === 'x' || key === 'subplot' || key.startsWith('y.')) next.searchParams.delete(key);
  change(next.searchParams);
  window.location.assign(next.href);
}

function createSpec({ turbines }: Request, themeMode: ThemeMode, hidden: ReadonlySet<string>): LinePlotSpec {
  const { lineColors } = getLineTheme(themeMode);
  return createTurbineSpec(turbines, lineColors, themeMode === 'dark' ? [161, 161, 170, 255] : [82, 82, 91, 255], hidden);
}

const toPlotLook = ({ area, connectGaps, opacity, width }: LineLook) => ({
  connectGaps, lineWidthScale: width, opacityScale: opacity, visualizationMode: area ? 'area' as const : 'line' as const,
});

export function MLinePlotRoute() {
  const [searchParams] = useSearchParams();
  const [renderer] = useDemoRenderer();
  const { themeMode, themePreference } = useThemeMode();
  const [request] = useState(() => readRequest(searchParams));
  const { rows, streamKind, turbines } = request;
  const isServerStream = streamKind === 'function';

  const hostRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef<LineZoom | null>(null);
  const [data, setData] = useState<Data>(null);
  const [mounted, setMounted] = useState<Mounted | null>(null);
  const [gpu, setGpu] = useState<DemoGpu | null>(null);
  const [state, setState] = useState<{ message?: string; status: string }>({ status: 'loading' });
  const [look, setLook] = useState(() => readLook(searchParams));
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [focus, setFocus] = useState(() => searchParams.get('subplot'));
  const [selected, setSelected] = useState<Uint32Array>(NO_ROWS);
  const [isZoomed, setIsZoomed] = useState(false);
  /** The small preview below the charts does not know the formulas of the page. */
  const [isMoved, setIsMoved] = useState(false);
  const [loaded, setLoaded] = useState(0);
  const [streaming, setStreaming] = useState<StreamingViewportController<unknown> | null>(null);
  const [lastFrame, setLastFrame] = useState<{ detail?: string; drawCalls?: number; durationMs?: number } | null>(null);
  const [note, setNote] = useState('');

  const spec = useMemo(() => createSpec(request, themeMode, hidden), [hidden, request, themeMode]);
  const theme = useMemo(() => getLineTheme(themeMode), [themeMode]);
  /** What the next plot starts with, for example after a change of the renderer. */
  const latest = useRef({ focus, look, selected, spec, theme });
  useEffect(() => { latest.current = { focus, look, selected, spec, theme }; });

  useEffect(() => {
    if (streamKind !== null) return;
    const loading = new AbortController();
    loadTurbineColumns({ rows, turbines }, loading.signal).then((columns) => {
      if (!loading.signal.aborted) setData({ columns, request });
    }, (error: unknown) => {
      if (!loading.signal.aborted) setState({ message: String(error), status: 'error' });
    });
    return () => loading.abort();
  }, [request, rows, streamKind, turbines]);

  const columns = data?.columns;
  const clientView = useMemo(() => (columns === undefined ? undefined : {
    view: createLineClientDataView({
      asyncEvaluator: createDemoAsyncEvaluator(), columns, datasetKey: 'line-demo', fields: demoClientFields(columns.ids.length),
    }),
  }), [columns]);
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
      selectedSourceIndices: latest.current.selected,
      signal,
      theme: latest.current.theme,
      ...toPlotLook(latest.current.look),
    });

    async function createPlot(): Promise<LinePlotInstance> {
      const { spec: startSpec } = latest.current;
      const params = new URLSearchParams(window.location.search);
      if (streamKind === null) {
        const home = getHome(clientView!.view, columns!, startSpec);
        return createLinePlot(host!, {
          ...options(), clientView, columns: columns!, dataDomain: home, spec: startSpec, viewport: readView(params, home) ?? home,
        });
      }
      const source = isServerStream ? await loadServerSource(signal)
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
      created.use(createDefaultLineAxes({
        formatTick: ({ axis, label, plotId, value }) => {
          if (isServerStream) return label;
          const { x, yByPlot } = created.commands.getStateSnapshot().viewport;
          return axis === 'x' ? formatTick(TIME_FORMAT, value, x) : formatTick(TURBINE_FORMATS.wind!, value, yByPlot[plotId] ?? { max: 1, min: 0 });
        },
      }));
      const controller = getStreamingViewport(created);
      if (controller === null) {
        const home = getHome(clientView!.view, columns!, latest.current.spec);
        const start = created.commands.getStateSnapshot().viewport;
        const isHome = readView(new URLSearchParams(window.location.search), home) === null;
        zoomRef.current = trackZoom(home, isHome ? home : start, (view) => created.commands.setViewport(view, 'programmatic'), setIsZoomed);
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
        const isMoved = clientView!.view.getTransformations().length > 0;
        urlTimer = window.setTimeout(() => writeView(isMoved ? null : zoomRef.current?.get() ?? null), URL_DELAY_MS);
      });
      created.on('viewportundorequest', () => zoomRef.current?.undo());
      created.on('selectionchange', ({ sourceIndices }) => setSelected(sourceIndices));
      created.on('linewidthadjustrequest', ({ delta, lineWidthScale }) => {
        setLook((current) => ({ ...current, width: stepLineWidthScale(lineWidthScale, delta) }));
      });
      created.on('renderstatechange', ({ message, state: status }) => setState({ message, status }));
      created.on('metrics', (event) => { if (event.phase === 'render') setLastFrame(event); });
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
  }, [clientView, columns, isServerStream, renderer, rows, streamKind, turbines]);

  const plot = mounted?.plot ?? null;
  // A stream keeps the spec it starts with.
  useEffect(() => {
    if (streamKind === null && plot !== null) plot.update({ dataDomain: getHome(clientView!.view, columns!, spec), spec });
  }, [clientView, columns, plot, spec, streamKind]);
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
    setIsMoved(clientView.view.getTransformations().length > 0);
    plot.update({ dataDomain: home });
    zoomRef.current = trackZoom(home, home, (view) => plot.commands.setViewport(view, 'programmatic'), setIsZoomed);
    showAll();
  };
  const clearSelection = () => {
    plot?.commands.clearSelection();
    setSelected(NO_ROWS);
    setNote('');
  };
  const toggleLine = useCallback((key: string) => setHidden((current) => {
    const next = new Set(current);
    if (!next.delete(key)) next.add(key);
    return next;
  }), []);

  const overview = useMemo(() => (columns === undefined ? null : { path: createOverview(columns.y.wind!, turbines), x: TIME_FORMAT.domain }), [columns, turbines]);
  const [firstThemeMode] = useState(themeMode);
  const legendThemeMode = streamKind === null ? themeMode : firstThemeMode;
  const legend = useMemo(() => createLegend(request, createSpec(request, legendThemeMode, new Set()), hidden), [hidden, legendThemeMode, request]);
  // The view of a stream fits its rows closely, which leaves no room on the chart.
  const legendRow = isServerStream ? null : streamKind !== null ? 'any' : turbines > 1 ? 'narrow' : null;
  const getExportColumns = () => columns ?? (plot !== null && 'streaming' in plot
    ? (plot as Awaited<ReturnType<typeof createLineStreamingPlot>>).streaming.getColumns() : undefined);
  const copyRows = async () => {
    const source = getExportColumns();
    if (source === undefined) return;
    const text = createCsv(source, selected.subarray(0, MAX_EXPORT_ROWS));
    try {
      await navigator.clipboard.writeText(text);
      setNote(selected.length > MAX_EXPORT_ROWS ? `Copied the first ${formatCount(MAX_EXPORT_ROWS)} rows as CSV.` : `Copied ${formatCount(selected.length)} rows as CSV.`);
    } catch {
      setNote('The browser did not allow copying.');
    }
  };
  const rowCount = streamKind === null ? columns?.x.length ?? 0 : loaded;
  const isBusy = state.status === 'loading' && state.message === undefined;
  const plots = createSpec(request, themeMode, new Set()).plots;

  return (
    <main className="prototype-shell">
      <DemoTopBar
        gpu={gpu}
        overviewTo={createThemeAwareTo('/', searchParams, themePreference)}
        renderer={mounted?.renderer ?? null}
        title="m-line"
        variant={isServerStream ? 'Server stream' : streamKind !== null ? 'Streaming' : turbines > 1 ? `${turbines} series` : 'One table'}
      />
      <section className="workspace">
        <div className="workspace-grid histogram-fast-workspace-grid">
          <section aria-label="Line chart panel" className="parallel-main-panel">
            <div className="chart-region">
              {legendRow === null ? null : <LegendRow legend={legend} width={legendRow} />}
              <div className="histogram-fast-chart-shell">
                <div
                  aria-label={isServerStream ? 'Line chart of a signal from a server' : 'Line charts of wind, power and temperature over a month'}
                  className="histogram-fast-webgl-host"
                  data-record-count={rowCount}
                  data-render-state={state.status}
                  data-renderer={mounted === null ? undefined : `${mounted.renderer}-line`}
                  data-selected-count={selected.length}
                  data-testid="line-route-host"
                  ref={hostRef}
                  role="img"
                  tabIndex={0}
                />
                {plot === null ? null : (
                  <LineOverlays
                    formats={isServerStream ? {} : TURBINE_FORMATS}
                    legend={isServerStream ? [] : legend}
                    legendRow={legendRow}
                    onToggle={toggleLine}
                    overview={isMoved ? null : overview}
                    plot={plot}
                    xFormat={isServerStream ? null : TIME_FORMAT}
                  />
                )}
                {isBusy ? <div className="histogram-fast-render-status" role="status">{`Loading ${formatCount(isServerStream ? 5000 : rows)} rows`}</div> : null}
                {state.status === 'error' ? <div className="histogram-fast-render-error" role="alert">{state.message ?? 'The chart could not start.'}</div> : null}
              </div>
            </div>
          </section>
          <aside className="control-panel">
            <section className="control-section">
              <h2>Dataset</h2>
              <Choice
                label="Dataset"
                onChange={(value) => openRequest((params) => {
                  params.delete('turbines');
                  params.delete('webgpuData');
                  if (value === 'fleet') params.set('turbines', String(FLEET_SIZE));
                  if (value === 'stream') params.set('webgpuData', 'stream-local');
                })}
                options={[['one', 'One turbine'], ['fleet', `${FLEET_SIZE} turbines`], ['stream', 'Streaming']]}
                testId="line-dataset"
                value={streamKind !== null ? 'stream' : turbines > 1 ? 'fleet' : 'one'}
              />
              {streamKind === null ? null : (
                <Choice
                  label="Streaming source"
                  onChange={(value) => openRequest((params) => params.set('webgpuData', `stream-${value}`))}
                  options={[['local', 'Browser local'], ['function', 'Server function']]}
                  testId="line-stream-source"
                  value={streamKind}
                />
              )}
              {isServerStream ? <p className="compact-note">The stream that also feeds the scatter plot. It has 5,000 records.</p> : (
                <Choice
                  label="Rows"
                  onChange={(value) => openRequest((params) => params.set('points', value))}
                  options={SCATTER_WEBGPU_DEMO_POINT_COUNTS.map((count) => [String(count), `${count / 1_000_000}M`])}
                  testId="line-rows"
                  value={String(rows)}
                />
              )}
              <dl className="metrics-grid">
                <div><dt>Rows</dt><dd data-testid="line-row-count">{rowCount === 0 ? 'loading' : formatCount(rowCount)}</dd></div>
                <div><dt>Values</dt><dd>{rowCount === 0 ? 'loading' : formatCount(rowCount * (isServerStream ? 1 : turbines > 1 ? 3 : 5))}</dd></div>
              </dl>
              <p className="compact-note">
                {isServerStream ? null : turbines > 1
                  ? 'Made-up measurements of a wind farm over one month.'
                  : 'Made-up measurements of a wind turbine over one month.'}
              </p>
            </section>
            <section className="control-section">
              <h2>Display</h2>
              <Choice
                label="Plot mode"
                onChange={(value) => changeLook({ area: value === 'area' })}
                options={[['line', 'Lines'], ['area', 'Areas']]}
                testId="line-mode"
                value={look.area ? 'area' : 'line'}
              />
              <Slider
                // The lines of the fleet have different widths.
                format={(width) => turbines > 1 ? `${Math.round(width * 100)}%` : `${Number((width * 1.5).toFixed(2))} px`}
                label="Line width" max={8} min={0.25} onChange={(width) => changeLook({ width })} step={0.25} value={look.width}
              />
              <Slider
                format={(opacity) => `${Math.round(opacity * 100)}%`}
                label="Opacity" max={1} min={0.1} onChange={(opacity) => changeLook({ opacity })} step={0.05} value={look.opacity}
              />
              <label className="flex items-center gap-2 text-[0.8125rem] text-muted-foreground">
                <input checked={look.connectGaps} onChange={({ target }) => changeLook({ connectGaps: target.checked })} type="checkbox" />
                Connect lines across gaps
              </label>
              <button className="secondary-link" disabled={Object.entries(DEFAULT_LOOK).every(([key, value]) => look[key as keyof LineLook] === value)} onClick={() => setLook(DEFAULT_LOOK)} type="button">Reset display</button>
            </section>
            <section className="control-section">
              <h2>Viewport</h2>
              <div className="route-viewport-controls">
                {isServerStream ? null : (
                  <div className="route-viewport-group">
                    <span className="route-viewport-group-label">Subplot size</span>
                    <div aria-label="Subplot size" className="route-focus-controls" role="group">
                      {[{ id: null, label: 'All' }, ...plots].map(({ id, label }) => (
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
                  {streaming === null ? 'Reset viewport' : 'Show all / Resume following'}
                </button>
              </div>
            </section>
            <StreamingViewportControls controller={streaming} />
            <InteractionCheatSheet groups={SHORTCUT_GROUPS} tryItems={isServerStream ? [TOUCH_ITEM] : turbines > 1 ? FLEET_ITEMS : ONE_TURBINE_ITEMS} />
            <section className="control-section">
              <h2>Current selection</h2>
              <dl className="selection-grid">
                <div><dt>Selected rows</dt><dd data-testid="line-selected-count">{selected.length === 0 ? 'none' : formatCount(selected.length)}</dd></div>
              </dl>
              <button className="secondary-link" disabled={selected.length === 0} onClick={() => void copyRows()} type="button">Copy selected rows</button>
              <button className="secondary-link" disabled={selected.length === 0} onClick={clearSelection} type="button">Clear selection</button>
              <p className="histogram-fast-export-status" role="status">{note}</p>
            </section>
            {clientView === undefined ? null : (
              <ClientViewControls
                chart="line"
                onApplied={(action) => {
                  if (action === 'reset' || action === 'selection' || action === 'import') clearSelection();
                  // Formulas can move the values out of sight.
                  if (action === 'reset' || action === 'transformation' || action === 'import') fitView();
                }}
                selectedSourceIndices={selected}
                view={clientView.view}
              />
            )}
            <section className="control-section">
              <details className="control-disclosure route-advanced-diagnostics">
                <summary><h2>Advanced diagnostics</h2></summary>
                <div className="control-disclosure-body">
                  <dl className="diagnostic-list">
                    <div><dt>Renderer</dt><dd>{mounted?.renderer ?? 'pending'}</dd></div>
                    <div><dt>GPU</dt><dd>{describeGpu(gpu)}</dd></div>
                    <div><dt>State</dt><dd>{state.status}</dd></div>
                    <div><dt>Lines</dt><dd>{plot === null ? 'pending' : plot.commands.getLines().length}</dd></div>
                    <div><dt>Drawn points</dt><dd>{lastFrame?.detail === undefined ? 'pending' : formatCount((JSON.parse(lastFrame.detail) as { drawnPoints: number }).drawnPoints)}</dd></div>
                    <div><dt>Draw calls</dt><dd>{lastFrame?.drawCalls ?? 'pending'}</dd></div>
                    <div><dt>Time per frame on the CPU</dt><dd>{lastFrame?.durationMs === undefined ? 'pending' : `${lastFrame.durationMs.toFixed(1)} ms`}</dd></div>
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

/** The month of the turbines, or where the formulas of the page move it. */
function getHome(view: ReturnType<typeof createLineClientDataView>, columns: LineColumns, spec: LinePlotSpec) {
  if (view.getTransformations().length === 0) return createTurbineViewport();
  const { fields } = view.evaluate();
  const read = (key: string) => fields[key]!.values as Float64Array;
  const y = Object.fromEntries(Object.keys(columns.y).map((key) => [key, read(key)]));
  return createDefaultLineViewport(calculateLineDomain({ ...columns, x: read(columns.xKey ?? 'x'), y }, spec));
}

/** One entry per line that a visitor can turn off, or per color that stands for something. */
function createLegend({ streamKind, turbines }: Request, { plots, series }: LinePlotSpec, hidden: ReadonlySet<string>): readonly LegendEntry[] {
  if (turbines > 1) {
    const special = series!.slice(-3).map(({ color, label }) => ({ color: color!, dash: 'solid' as const, label: label!, plotId: plots[0]!.id }));
    return [...special, { color: series![0]!.color!, dash: 'solid', label: `${turbines - special.length} other turbines`, plotId: plots[0]!.id }];
  }
  return plots.flatMap(({ id, lines = [] }) => lines.map(({ color, dash = 'solid', label, yKey }) => {
    const others = lines.filter((line) => line.yKey !== yKey && !hidden.has(line.yKey));
    return {
      color: color!, dash, hidden: hidden.has(yKey), label: label!, plotId: id,
      // The last visible line of a chart stays, and so do the lines of a stream.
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

function createCsv({ ids, series, x, y }: LineColumns, rows: Uint32Array): string {
  const keys = Object.keys(y);
  const lines = Array.from(rows, (row) => [
    ids[row], x[row], ...(series === undefined ? [] : [series[row]]), ...keys.map((key) => y[key]![row]),
  ].join(','));
  return [['id', 'time', ...(series === undefined ? [] : ['turbine']), ...keys].join(','), ...lines].join('\n');
}

function Choice({ label, onChange, options, testId, value }: {
  label: string;
  onChange: (value: string) => void;
  options: readonly (readonly [value: string, label: string])[];
  testId: string;
  value: string;
}) {
  return (
    <div aria-label={label} className="segmented-control dataset-size-control" data-testid={testId} role="group">
      {options.map(([option, text]) => (
        <button
          aria-pressed={option === value} className={option === value ? 'is-active' : undefined} key={option}
          onClick={() => { if (option !== value) onChange(option); }} type="button"
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function Slider({ format, label, max, min, onChange, step, value }: {
  format: (value: number) => string;
  label: string;
  max: number;
  min: number;
  onChange: (value: number) => void;
  step: number;
  value: number;
}) {
  return (
    <label className="grid gap-1 text-[0.8125rem] text-muted-foreground">
      <span className="flex justify-between">{label}<span className="text-foreground tabular-nums">{format(value)}</span></span>
      <input
        aria-label={label} className="m-0 w-full accent-foreground pointer-coarse:h-9" max={max} min={min}
        onChange={({ target }) => onChange(Number(target.value))} step={step} type="range" value={value}
      />
    </label>
  );
}
