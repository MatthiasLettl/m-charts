import {
  createDefaultHistogramAxes, createDefaultHistogramBindings, createDefaultHistogramViewport,
  createDefaultParallelAxes, createDefaultParallelBindings, createDefaultScatterAxes, createDefaultScatterBindings,
  createDefaultLineAxes, createDefaultLineBindings, createHistogramClientDataView, createHistogramPlot,
  createLineClientDataView, createLinePlot,
  createDefaultMapBindings, createMapClientDataView, createMapLibreBasemap, createMapPlot,
  createParallelClientDataView, createParallelDomBrushHitTest, createParallelPlot, createParallelPlotBuffers,
  createScatterClientDataView, createScatterPlot,
  type DefaultScatterAxesOptions, type DefaultScatterBindingsOptions,
  type HistogramPlotInstance, type LinePlotInstance, type MapPlotInstance, type MapViewport, type ParallelPlotInstance, type PlotLink, type ScatterPlotInstance, type SharedGpu, type TablePlotInstance,
} from '@matthiaslettl/m-charts';
import { categoryDomain, countMissing, findExtent, formatTick, formatValue, getCategoryColors, roundIntegerDomain, type ExplorerTable, type Range, type TableColumn } from '../../data/explorerTable.ts';
import type { ExplorerTexts } from '../../intl/texts/explorer.ts';
import type { DemoRenderer } from '../../state/demoRenderer.ts';
import type { ThemeMode } from '../../state/themeMode.ts';
import { trackZoom } from '../../state/zoomSteps.ts';
import { createHistogramRendererTheme, getFastScatterTheme, getLineTheme, getMapTheme, getParallelFastTheme } from '../../theme/plotTheme.ts';
import { createBasemapMap, showStyle } from '../map/basemaps.ts';
import { fitBarNames } from './barNames.ts';
import { createDragBoxes, type DragBoxes } from './dragBoxes.ts';
import { getHistogramOptions, getMapOptions, getParallelOptions, getScatterOptions, type Controls } from './gestures.ts';
import { isLassoKeyHeld, watchLassoKey } from './lassoKey.ts';
import { getBarWidths, getIntegerBarWidths, getPointScale, scale, STEPS, type Look, type StepRange } from './looks.ts';
import { getHistogramPlaces, getMapPlaces, getParallelPlaces, getScatterPlaces } from './places.ts';
import type { Selection } from './selection.ts';

/** What the pointer shows: single rows, or one bar. */
export type PlotDetails =
  | { readonly count: number; readonly row: number; readonly type: 'rows' }
  | { readonly column: TableColumn; readonly count: number; readonly range: string; readonly type: 'bar' };

export interface PlotSetup {
  readonly colors: Uint8Array | null;
  readonly controls: Controls;
  readonly id: string;
  readonly ids: readonly string[];
  readonly look: Look;
  readonly onBoxes: (boxes: DragBoxes) => void;
  readonly onDetails: (details: PlotDetails | null) => void;
  /** The wheel asks for the next larger or smaller size. */
  readonly onStep: (change: -1 | 1) => void;
  /** Whether the plot shows less than everything. */
  readonly onZoom: (zoomed: boolean) => void;
  readonly renderer: DemoRenderer;
  readonly selection: Selection;
  readonly sharedGpu: SharedGpu;
  readonly signal: AbortSignal;
  readonly t: ExplorerTexts;
  readonly table: ExplorerTable;
  readonly themeMode: ThemeMode;
}

export interface ExplorerPlot<View = unknown> {
  /** Hides what the filters of the page leave out. */
  connect(link: PlotLink): void;
  dispose(): void;
  /** The page closed the details. */
  forgetDetails(): void;
  /** What the visitor zoomed to. Undefined while everything is visible. */
  getView(): View | undefined;
  readonly instance: HistogramPlotInstance | LinePlotInstance | MapPlotInstance | ParallelPlotInstance | ScatterPlotInstance | TablePlotInstance;
  resetZoom(): void;
  setControls(controls: Controls): void;
  setLook(look: Look): void;
  setTheme(mode: ThemeMode): void;
  readonly steps: StepRange;
}

const base = ({ renderer, sharedGpu, signal }: PlotSetup) =>
  ({ renderer, sharedGpu: renderer === 'webgl2' ? undefined : sharedGpu, signal });
const withUnit = ({ label, unit }: TableColumn) => (unit === undefined ? label : `${label} (${unit})`);

/** Uses other bindings when the page changes what the pointer does. */
export function bindControls(controls: Controls, bind: (controls: Controls) => { dispose(): void }) {
  let current = controls;
  let bound = bind(controls);
  return (next: Controls) => {
    if (next.drag === current.drag && next.wheel === current.wheel) return;
    current = next;
    bound.dispose();
    bound = bind(next);
  };
}

/** Times reach from the first to the last one, whose points would be cut in half. */
function withMargin({ domain: { max, min }, kind }: TableColumn): Range {
  const margin = kind === 'time' ? (max - min) * 0.02 : 0;
  return { max: max + margin, min: min - margin };
}

/** `view` is what an earlier plot of the same columns showed, here and in the plots below. */
export type ScatterView = Parameters<ScatterPlotInstance['commands']['setViewport']>[0];
export type ParallelView = ReturnType<ParallelPlotInstance['commands']['getStateSnapshot']>['axisViewports'];

/** Everything that a scatter plot and lines share: the zoom, the boxes, the selection and the details. */
function finishXy(
  // TypeScript cannot call a union of both types.
  plot: ScatterPlotInstance, host: HTMLElement, { controls, id, onBoxes, onDetails, onZoom, selection, t }: PlotSetup,
  x: TableColumn, y: TableColumn, home: ScatterView, view: ScatterView | undefined,
  { createAxes, createBindings }: {
    createAxes: (options: DefaultScatterAxesOptions) => Parameters<ScatterPlotInstance['use']>[0];
    createBindings: (options: DefaultScatterBindingsOptions) => Parameters<ScatterPlotInstance['use']>[0];
  },
) {
  const zoom = trackZoom<ScatterView>(home, view ?? home, (next) => plot.commands.setViewport(next, 'programmatic'), onZoom);
  const boxes = createDragBoxes({ id, isLasso: isLassoKeyHeld, onChange: onBoxes, places: getScatterPlaces(plot, id, x, y), selection });
  plot.on('viewportchange', (event) => {
    zoom.change(event, event.viewport);
    boxes.move();
  });
  plot.on('viewportundorequest', zoom.undo);
  plot.on('layoutchange', boxes.move);
  followDrags(plot, boxes);
  const unmark = selection.show((rows) => plot.update({ selectedSourceIndices: rows }));
  const setXyControls = bindControls(controls, (next) => plot.use(createBindings(getScatterOptions(next))));
  let latest = controls;
  // A free shape selects, also while a drag zooms otherwise.
  const applyControls = () => setXyControls(isLassoKeyHeld() ? { ...latest, drag: 'select' } : latest);
  const stopLassoKey = watchLassoKey(host, applyControls);
  plot.use(createAxes({
    formatTick({ axis, value }) {
      const { x: xRange, yByPlot } = plot.commands.getStateSnapshot().viewport;
      return axis === 'x' ? formatTick(x, value, xRange, t.locale) : formatTick(y, value, yByPlot.y ?? home.yByPlot.y!, t.locale);
    },
    // The panel names it right above the axis.
    yTitle: false,
  }));
  plot.on('hoverchange', (hover) => {
    onDetails(hover === null ? null : { count: hover.aggregate?.count ?? 1, row: hover.point.sourceIndex, type: 'rows' });
  });
  return {
    connect: (link: PlotLink) => link.connect(id, plot),
    dispose() {
      stopLassoKey();
      unmark();
      boxes.dispose();
      plot.dispose();
    },
    forgetDetails: () => plot.commands.clearHover(),
    getView: zoom.get,
    instance: plot,
    resetZoom: zoom.reset,
    setControls(next: Controls) {
      latest = next;
      applyControls();
    },
    steps: STEPS,
  };
}

const getHome = (x: TableColumn, y: TableColumn): ScatterView => ({ x: withMargin(x), yByPlot: { y: withMargin(y) } });

/** Categories get one tick each. */
const describeAxes = (x: TableColumn, y: TableColumn) => Object.fromEntries(([['x', x], ['y', y]] as const).flatMap(([key, column]) =>
  (column.kind === 'category' ? [[key, describeCategories(key, column)]] : [])));

export async function createScatter(
  host: HTMLElement, setup: PlotSetup, x: TableColumn, y: TableColumn, view?: ScatterView,
): Promise<ExplorerPlot<ScatterView>> {
  const { colors, ids, onStep, table, themeMode } = setup;
  const home = getHome(x, y);
  const columns = {
    axisByColumn: describeAxes(x, y), ids, x: x.values, xKey: 'x', y: { y: y.values },
    ...(colors === null ? {} : { color: colors, colorFormat: 'rgba8' as const }),
  };
  const readLook = ({ mode, steps }: Look) => ({
    // Bubbles, cells and the density do not pile up like points.
    opacityScale: mode !== 'points' || (steps === 0 && table.rowCount > 1_000_000) ? 1 : table.rowCount > 20_000 ? 0.5 : 0.8,
    // The density of many points has no size. Another size shows a sample of the points instead.
    overviewMode: steps === 0 ? 'density' as const : 'points' as const,
    ...(mode === 'heatmap' ? { heatmapBinSizePx: scale(CELL_PX, steps) } : { pointSizeScale: scale(mode === 'points' ? getPointScale(table.rowCount) : 1, steps) }),
    // The page is about to replace this plot by lines or a map.
    visualizationMode: mode === 'line' || mode === 'map' ? 'points' as const : mode,
  });
  const plot = await createScatterPlot(host, {
    ...base(setup),
    axisMode: 'xy',
    clientView: { view: createScatterClientDataView({ columns }) },
    columns,
    mode: 'select',
    navigatorCssPx: 0,
    ...readLook(setup.look),
    spec: { plots: [{ id: 'y', label: withUnit(y), yKey: 'y' }], xLabel: withUnit(x) },
    theme: getScatterTheme(themeMode),
    viewport: view ?? home,
  });
  plot.on('pointsizeadjustrequest', ({ delta }) => onStep(delta < 0 ? -1 : 1));
  plot.on('heatmapbinsizeadjustrequest', ({ delta }) => onStep(delta < 0 ? -1 : 1));
  return {
    ...finishXy(plot, host, setup, x, y, home, view, { createAxes: createDefaultScatterAxes, createBindings: createDefaultScatterBindings }),
    setLook: (look) => void plot.update(readLook(look)),
    setTheme: (mode) => plot.update({ theme: getScatterTheme(mode) }),
  };
}

/** The rows of the scatter plot, connected in the order of X. Every category of `series` is a line of its own. */
export async function createLines(
  host: HTMLElement, setup: PlotSetup, x: TableColumn, y: TableColumn, series: TableColumn | null, view?: ScatterView,
): Promise<ExplorerPlot<ScatterView>> {
  const { colors, ids, onStep, t, themeMode } = setup;
  const home = getHome(x, y);
  const columns = {
    axisByColumn: describeAxes(x, y), ids, x: x.values, xKey: 'x', y: { y: y.values },
    ...(series !== null ? { series: series.values as Uint8Array }
      : colors !== null ? { color: colors, colorFormat: 'rgba8' as const } : {}),
  };
  const readLook = ({ steps }: Look) => ({ lineWidthScale: scale(1, steps) });
  const plot = await createLinePlot(host, {
    ...base(setup),
    axisMode: 'xy',
    clientView: { view: createLineClientDataView({ columns }) },
    columns,
    mode: 'select',
    navigatorCssPx: 0,
    ...readLook(setup.look),
    spec: {
      plots: [{ id: 'y', label: withUnit(y), yKey: 'y' }],
      ...(series === null ? {} : {
        series: getCategoryColors(series).map((color, index) => ({ color: [...color, 255] as const, label: series.categories?.[index] ?? t('missing') })),
      }),
      xLabel: withUnit(x),
    },
    theme: getExplorerLineTheme(themeMode),
    viewport: view ?? home,
  });
  plot.on('linewidthadjustrequest', ({ delta }) => onStep(delta < 0 ? -1 : 1));
  return {
    ...finishXy(plot as unknown as ScatterPlotInstance, host, setup, x, y, home, view, {
      createAxes: createDefaultLineAxes as unknown as typeof createDefaultScatterAxes,
      createBindings: createDefaultLineBindings as unknown as typeof createDefaultScatterBindings,
    }),
    instance: plot,
    setLook: (look) => void plot.update(readLook(look)),
    setTheme: (mode) => plot.update({ theme: getExplorerLineTheme(mode) }),
  };
}

/** The same area as in the other ways to draw the two columns, and how the visitor turned the map. */
export type MapView = ScatterView & { readonly map?: MapViewport };

/** Longitude and latitude on a basemap. */
export async function createMap(host: HTMLElement, setup: PlotSetup, x: TableColumn, y: TableColumn, view?: MapView): Promise<ExplorerPlot<MapView>> {
  const { colors, controls, id, ids, onBoxes, onDetails, onStep, onZoom, selection, signal, t, table, themeMode } = setup;
  const toDegrees = ({ origin = 0, values }: TableColumn) => (origin === 0 ? values : Float64Array.from(values, (value) => value + origin));
  const shift = ({ max, min }: Range, { origin = 0 }: TableColumn, limit: number, sign: -1 | 1) =>
    ({ max: Math.min(limit, max + origin * sign), min: Math.max(-limit, min + origin * sign) });
  const columns = {
    ids, x: toDegrees(x), xKey: 'x', y: { y: toDegrees(y) },
    ...(colors === null ? {} : { color: colors, colorFormat: 'rgba8' as const }),
  };
  const readLook = ({ steps }: Look) => ({
    opacityScale: table.rowCount > 500_000 ? 0.4 : table.rowCount > 20_000 ? 0.5 : 0.8, sizeScale: scale(getPointScale(table.rowCount) / 2, steps),
  });
  const getBasemap = (mode: ThemeMode) => ({ name: 'versatiles' as const, projection: 'mercator' as const, terrain: false, themeMode: mode });
  const start = view?.map ?? { center: { x: 0, y: 0 }, zoom: 0 };
  const map = await createBasemapMap(host, getBasemap(themeMode), start, signal);
  map.getCanvas().setAttribute('aria-label', t('Map'));
  let plot: MapPlotInstance;
  try {
    signal.throwIfAborted();
    plot = await createMapPlot(host, {
      ...base(setup),
      basemap: createMapLibreBasemap(map),
      clientView: { view: createMapClientDataView({ columns }) },
      columns,
      ...readLook(setup.look),
      spec: { layers: [{ color: mapPointColor(themeMode), type: 'point', yKey: 'y' }] },
      theme: getMapTheme(themeMode),
      viewport: start,
    });
  } catch (error) {
    map.remove();
    throw error;
  }
  const { commands } = plot;
  const home = commands.fitBounds() ?? start;
  if (view?.map !== undefined) commands.setViewport(view.map, 'programmatic');
  else if (view !== undefined) commands.fitBounds({ x: shift(view.x, x, 180, 1), y: shift(view.yByPlot.y!, y, 85, 1) }, { padding: 0 });
  const zoom = trackZoom<MapViewport>(
    home, view === undefined ? home : commands.getStateSnapshot().viewport,
    (next) => commands.setViewport(next, 'programmatic', 'commit', { durationMs: MAP_MOVE_MS }), onZoom,
  );
  const boxes = createDragBoxes({ id, isLasso: isLassoKeyHeld, onChange: onBoxes, places: getMapPlaces(plot, id, x, y), selection });
  plot.on('viewportchange', (event) => {
    zoom.change(event, event.viewport);
    boxes.move();
  });
  plot.on('viewportundorequest', zoom.undo);
  plot.on('layoutchange', boxes.move);
  plot.on('sizeadjustrequest', ({ delta }) => onStep(delta < 0 ? -1 : 1));
  plot.on('hoverchange', (hover) => {
    onDetails(hover === null ? null : { count: hover.stackCount, row: hover.point.sourceIndex, type: 'rows' });
  });
  followDrags(plot, boxes);
  const unmark = selection.show((rows) => plot.update({ selectedSourceIndices: rows }));
  const setMapControls = bindControls(controls, (next) => plot.use(createDefaultMapBindings(getMapOptions(next))));
  let latest = controls;
  const applyControls = () => setMapControls(isLassoKeyHeld() ? { ...latest, drag: 'select' } : latest);
  const stopLassoKey = watchLassoKey(host, applyControls);
  return {
    connect: (link) => link.connect(id, plot),
    dispose() {
      stopLassoKey();
      unmark();
      boxes.dispose();
      plot.dispose();
      map.remove();
    },
    forgetDetails: () => commands.clearHover(),
    getView() {
      const current = zoom.get();
      const bounds = current && commands.getVisibleBounds();
      return bounds ? { map: current, x: shift(bounds.x, x, 180, -1), yByPlot: { y: shift(bounds.y, y, 90, -1) } } : undefined;
    },
    instance: plot,
    resetZoom: zoom.reset,
    setControls(next) {
      latest = next;
      applyControls();
    },
    setLook: (look) => plot.update(readLook(look)),
    setTheme(mode) {
      showStyle(map, getBasemap(mode));
      plot.update({ spec: { layers: [{ color: mapPointColor(mode), type: 'point', yKey: 'y' }] }, theme: getMapTheme(mode) });
    },
    steps: STEPS,
  };
}

const MAP_MOVE_MS = 300;
/** Without a color column a map looks like the points. */
const mapPointColor = (mode: ThemeMode) => (mode === 'dark' ? [96, 165, 250, 255] as const : [37, 99, 235, 255] as const);

const describeCategories = (columnKey: string, { categories = [], domain, label }: TableColumn) => ({
  categories: categories.map((name, encoded) => ({ encoded, label: name, value: name })),
  columnKey, domain, kind: 'categorical' as const, parameterName: label, title: label,
});

const CELL_PX = 12;

/** Selected rows keep almost their size, so that a million of them still look like the data. */
const getScatterTheme = (mode: ThemeMode) => ({
  ...getFastScatterTheme(mode),
  bubbleColor: mode === 'dark' ? [148, 163, 184, 150] as const : [71, 85, 105, 130] as const,
  // Also the color of a full cell in the heat map.
  defaultPointColor: mode === 'dark' ? [96, 165, 250, 255] as const : [37, 99, 235, 255] as const,
  selectedPointGrowth: 0.25,
});

/** Without a color column a line looks like the points. */
const getExplorerLineTheme = (mode: ThemeMode) => ({
  ...getLineTheme(mode), lineColors: [mode === 'dark' ? [96, 165, 250, 255] as const : [37, 99, 235, 255] as const],
});

/** One neutral color, as a bar mixes the colors of its rows. */
const getHistogramTheme = (mode: ThemeMode) => ({
  ...createHistogramRendererTheme(mode), defaultBarColor: [0.47, 0.53, 0.62, 1] as const,
});

/** The height for all bars, rounded up so that the four steps of the axis are round numbers. A bar stands for `step` times its rows. */
function fitBars(plot: HistogramPlotInstance, step: number) {
  const max = createDefaultHistogramViewport(plot.commands.getStateSnapshot().aggregation).subplotById.x!.y.max * step;
  const unit = 10 ** Math.floor(Math.log10(Math.max(4, max) / 4));
  const tick = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((factor) => factor * unit)
    .find((value) => Number.isInteger(value) && value * 4 >= max)!;
  return { max: tick * 4 / step, min: 0 };
}

const MAX_INTEGER_BARS = 60;
const MAX_NAMED_INTEGERS = 13;

/** Bars of whole numbers hold equally many of them. Uneven bars would look like a pattern in the data. */
function fitIntegers(column: TableColumn, locale: string) {
  const { origin = 0 } = column;
  const { max, min } = findExtent(column);
  // Each of a few numbers gets a label below its bar.
  if (max - min < MAX_NAMED_INTEGERS) {
    const { max: right, min: left } = categoryDomain(max - min + 1);
    const categories = Array.from({ length: max - min + 1 }, (_, index) =>
      ({ encoded: min + index, label: String(origin + min + index), value: min + index }));
    return { binSize: 1, categories, domain: { max: min + right, min: min + left }, max };
  }
  const { max: end, min: start, steps } = roundIntegerDomain({ max: origin + max, min: origin + min });
  // Every step starts with a new bar.
  const step = (end - start) / steps;
  let bars = Math.floor(MAX_INTEGER_BARS / steps);
  while (step % bars !== 0) bars -= 1;
  // Long numbers need more room.
  const isLong = Math.max(...[start, end].map((value) => formatTick({ ...column, origin: 0 }, value, { max: end, min: start }, locale).length)) > 7;
  const ticks = !isLong ? steps + 1 : steps % 2 === 0 ? 3 : 2;
  return { binSize: step / bars, domain: { max: end - origin, min: start - origin }, max, step, ticks };
}

/** The counts of all rows, written like those that a histogram counts itself. */
const COUNTS = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1, notation: 'compact' });

/** The width of a tick label below a histogram. */
function createMeasure(host: HTMLElement): (text: string) => number {
  const context = document.createElement('canvas').getContext('2d')!;
  const { fontFamily } = getComputedStyle(host);
  return (text) => {
    context.font = `11px ${fontFamily}`;
    return context.measureText(text).width;
  };
}

export async function createHistogram(
  host: HTMLElement, setup: PlotSetup, column: TableColumn, view?: Range,
): Promise<ExplorerPlot<Range>> {
  const { controls, id, ids, look, onBoxes, onDetails, onStep, onZoom, selection, t, table: { step = 1 }, themeMode } = setup;
  const format = (value: number) => formatValue(column, value, t.locale) ?? t('missing');
  const integers = column.integer === true ? fitIntegers(column, t.locale) : null;
  const domain = integers?.domain ?? column.domain;
  const categories = column.kind === 'category' ? describeCategories('x', column).categories : integers?.categories;
  const parameters = [categories !== undefined
    ? { categories, domain, key: 'x', kind: 'categorical' as const, label: column.label }
    : { domain, key: 'x', kind: 'numeric' as const, label: column.label }];
  const columns = { ids, parameters, valuesByParameter: { x: column.values } };
  const plot = await createHistogramPlot(host, {
    ...base(setup),
    ...(integers?.ticks !== undefined ? { binSizes: [{ binSize: integers.binSize, mode: 'continuous' as const, parameterKey: 'x', subplotId: 'x' }] } : {}),
    clientView: { view: createHistogramClientDataView({ columns }) },
    columns,
    spec: { mode: 'histogram', parameters, subplots: [{ id: 'x', label: column.label, parameterKey: 'x' }] },
    theme: getHistogramTheme(themeMode),
  });
  const span = domain.max - domain.min;
  const firstBar = plot.commands.getStateSnapshot().aggregation.subplots[0]?.bins[0]?.descriptor;
  // A bar per category or number has only one width.
  const bars = categories !== undefined || firstBar === undefined ? null
    : integers?.step === undefined ? getBarWidths(span, firstBar.max - firstBar.min) : getIntegerBarWidths(span, integers.step, integers.binSize);
  const applyLook = ({ steps }: Look) => {
    if (bars === null) return;
    const binSize = bars.widths[Math.min(bars.widths.length - 1, Math.max(0, bars.start + steps))]!;
    plot.commands.setBinSizes({ binSizes: [{ binSize, mode: 'continuous', parameterKey: 'x', subplotId: 'x' }] });
  };
  applyLook(look);
  const show = (x: Range) => plot.commands.setViewport({ subplotById: { x: { x, y: fitBars(plot, step) } } }, 'programmatic');
  // The last bin can end after the axis, which would give it odd ticks.
  show(view ?? domain);
  const zoom = trackZoom<Range>(domain, view ?? domain, show, onZoom);
  const boxes = createDragBoxes({ id, onChange: onBoxes, places: getHistogramPlaces(plot, id, column), selection });
  plot.on('viewportchange', (event) => {
    zoom.change(event, event.viewport.subplotById.x!.x);
    boxes.move();
  });
  plot.on('viewportundorequest', zoom.undo);
  plot.on('binsizeadjustrequest', ({ delta }) => onStep(delta < 0 ? -1 : 1));
  followDrags(plot, boxes);
  const unmark = selection.show((rows) => plot.update({ selectedSourceIndices: rows }));
  const setControls = bindControls(controls, (next) => plot.use(createDefaultHistogramBindings(getHistogramOptions(next))));
  // As many labels as fit, between round steps.
  const fitTicks = () => {
    const { heightCssPx = 0, widthCssPx = 0 } = plot.commands.getLayout().plotRects[0] ?? {};
    return {
      // Dates are wide.
      xTickCount: column.kind === 'time' ? 3 : integers?.ticks ?? (widthCssPx < 336 ? 3 : 5),
      yTickCount: heightCssPx < 34 ? 2 : heightCssPx < 64 ? 3 : 5,
    };
  };
  const measure = createMeasure(host);
  let names: { labels: readonly string[]; place: string } = { labels: [], place: '' };
  const axes = createDefaultHistogramAxes({
    formatTick({ axis, label, rect, value }) {
      if (axis === 'y') return step === 1 ? t.label(label) : t.label(COUNTS.format(value * step));
      const range = plot.commands.getStateSnapshot().viewport.subplotById.x?.x ?? domain;
      if (categories === undefined) return formatTick(column, value, range, t.locale);
      const barWidth = rect.widthCssPx / (range.max - range.min);
      const start = (domain.min - range.min) * barWidth;
      const place = `${barWidth} ${start}`;
      if (names.place !== place) {
        const labels = categories.map((category) => category.label);
        // The panel ends a bit after the plot.
        const end = rect.widthCssPx + 6;
        names = { labels: fitBarNames(labels, { barWidth, canCut: integers === null, end, measure, start }), place };
      }
      return names.labels[Math.round(value - domain.min - 0.5)] ?? '';
    },
    ...fitTicks(),
    // The panel names each plot. A title along the axis would be squeezed.
    title: false,
  });
  plot.use(axes);
  plot.on('layoutchange', () => {
    axes.update(fitTicks());
    boxes.move();
  });
  plot.on('hoverchange', (hover) => {
    if (hover === null) {
      onDetails(null);
      return;
    }
    const { bin, count } = hover.bin;
    const [low, high] = integers === null ? [bin.min, bin.max] : [Math.ceil(bin.min), bin.max === domain.max && integers.max === domain.max ? bin.max : Math.ceil(bin.max) - 1];
    const range = column.kind === 'category' ? format(Math.round(bin.center))
      : integers !== null ? low === high ? format(low) : t('{$from} to {$to}', { from: format(low), to: format(high) })
        : `${t('{$from} to {$to}', { from: formatTick(column, low, bin, t.locale), to: formatTick(column, high, bin, t.locale) })}${column.unit === undefined ? '' : ` ${column.unit}`}`;
    onDetails({ column, count, range, type: 'bar' });
  });
  const fitHeight = () => show(plot.commands.getStateSnapshot().viewport.subplotById.x!.x);
  let unlink = () => {};
  return {
    connect(link) {
      link.connect(id, plot);
      // Filters can be on already. They change the counts, which should still fill the height.
      fitHeight();
      unlink = link.on('change', fitHeight);
    },
    dispose() {
      unlink();
      unmark();
      boxes.dispose();
      plot.dispose();
    },
    forgetDetails: () => plot.commands.clearHover(),
    getView: zoom.get,
    instance: plot,
    resetZoom: zoom.reset,
    setControls,
    setLook(next) {
      applyLook(next);
      fitHeight();
    },
    setTheme: (mode) => plot.update({ theme: getHistogramTheme(mode) }),
    steps: bars === null || bars.widths.length < 2 ? null : { max: bars.widths.length - 1 - bars.start, min: -bars.start },
  };
}

type Boxes = ReturnType<typeof createDragBoxes>;

function followDrags(plot: HistogramPlotInstance | MapPlotInstance | ScatterPlotInstance, boxes: Boxes): void {
  // Both plots have the same events, but TypeScript cannot call a union of their types.
  const events = plot as Pick<ScatterPlotInstance, 'on'>;
  for (const name of ['brushstart', 'brushpreview', 'brushcommit', 'brushcancel'] as const) events.on(name, boxes.zoom);
  events.on('gesture', boxes.select);
}

export async function createParallel(
  host: HTMLElement, setup: PlotSetup, axes: readonly TableColumn[], view?: ParallelView,
): Promise<ExplorerPlot<ParallelView>> {
  const { colors, controls, id, ids, look, onBoxes, onDetails, onStep, onZoom, selection, t, themeMode } = setup;
  const byKey = new Map(axes.map((column) => [column.key, column]));
  const buffers = createParallelPlotBuffers({
    axes: axes.map(({ categories, key, label }) => (categories === undefined
      ? { key, kind: 'numeric' as const, label }
      : { categories: categories.map((value) => ({ label: value, value })), key, kind: 'categorical' as const, label })),
    axisOrder: axes.map(({ key }) => key),
    ...(colors === null ? {} : { color: colors, colorFormat: 'rgba8' as const }),
    ids,
    valuesByAxis: Object.fromEntries(axes.map(({ key, values }) =>
      [key, values instanceof Float64Array ? Float32Array.from(values) : values])),
  }, {
    // The axes reach over round ranges instead of the smallest and largest value.
    preparedDomainsByAxis: Object.fromEntries(axes.map(({ domain, key }) => [key, { ...domain, span: domain.max - domain.min }])),
    preparedMissingValueCountByAxis: Object.fromEntries(axes.map((column) => [column.key, countMissing(column)])),
    trustedEncodedTypedColumns: true,
  });
  const plot = await createParallelPlot(host, {
    ...base(setup), buffers, clientView: { view: createParallelClientDataView({ buffers }) },
    lineOpacityScale: scale(1, look.steps), theme: getParallelFastTheme(themeMode),
  });
  const brushHitTest = createParallelDomBrushHitTest();
  const setControls = bindControls(controls, (next) =>
    plot.use(createDefaultParallelBindings({ ...getParallelOptions(next), brushHitTest })));
  plot.on('lineopacityadjustrequest', ({ adjustment }) => onStep(adjustment === 'decrease' ? -1 : 1));
  plot.use(createDefaultParallelAxes({
    // The demo has its own styles for these axes.
    defaultStyles: false,
    formatTick(value, key) {
      const column = byKey.get(key)!;
      const text = formatTick(column, value, column.domain, t.locale);
      return column.unit === undefined ? text : `${text} ${column.unit}`;
    },
    tickCount: 5,
  }));
  plot.on('inspectionchange', ({ inspection }) => {
    onDetails(inspection === null ? null
      : { count: inspection.sourceIndices?.length ?? 1, row: inspection.recordIndex, type: 'rows' });
  });
  // This plot keeps its zoom steps itself.
  const getView = () => {
    const { axisViewports } = plot.commands.getStateSnapshot();
    return Object.keys(axisViewports).length > 0 ? axisViewports : undefined;
  };
  const reportZoom = () => onZoom(getView() !== undefined);
  // Set afterwards, so that a double click can go back to everything.
  if (view !== undefined) plot.commands.setAxisViewports(view);
  reportZoom();
  // This plot draws the box of a zoom itself.
  const boxes = createDragBoxes({ id, onChange: onBoxes, places: getParallelPlaces(plot, host, id, axes), selection });
  plot.on('gesture', boxes.select);
  plot.on('axisviewportchange', () => {
    reportZoom();
    boxes.move();
  });
  plot.on('axisviewportpreview', boxes.move);
  plot.on('layoutchange', boxes.move);
  const unmark = selection.show((rows) => plot.update({ selectedSourceIndices: rows }));
  return {
    connect: (link) => link.connect(id, plot),
    dispose() {
      unmark();
      boxes.dispose();
      plot.dispose();
    },
    forgetDetails() {
      plot.commands.setHoverState({ dimBackground: false, sourceIndex: null });
      plot.commands.clearInspection();
    },
    getView,
    instance: plot,
    resetZoom: () => plot.commands.setAxisViewports({}, { phase: 'commit', reason: 'set', source: 'pointer' }),
    setControls,
    setLook: ({ steps }) => void plot.commands.updateLineOpacityScale(scale(1, steps)),
    setTheme: (mode) => plot.update({ theme: getParallelFastTheme(mode) }),
    steps: STEPS,
  };
}
