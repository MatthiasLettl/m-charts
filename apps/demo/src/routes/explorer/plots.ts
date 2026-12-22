import {
  createDefaultHistogramAxes, createDefaultHistogramBindings, createDefaultHistogramViewport,
  createDefaultParallelAxes, createDefaultParallelBindings, createDefaultScatterAxes, createDefaultScatterBindings,
  createHistogramClientDataView, createHistogramPlot,
  createParallelClientDataView, createParallelDomBrushHitTest, createParallelPlot, createParallelPlotBuffers,
  createScatterClientDataView, createScatterPlot,
  type HistogramPlotInstance, type ParallelPlotInstance, type PlotLink, type ScatterPlotInstance, type SharedGpu,
} from '@matthiaslettl/m-charts';
import { categoryDomain, formatTick, formatValue, roundIntegerDomain, type ExplorerTable, type Range, type TableColumn } from '../../data/explorerTable.ts';
import type { DemoRenderer } from '../../state/demoRenderer.ts';
import type { ThemeMode } from '../../state/themeMode.ts';
import { createHistogramRendererTheme, getFastScatterTheme, getParallelFastTheme } from '../../theme/plotTheme.ts';
import { fitBarNames } from './barNames.ts';

/** What the pointer shows: single rows, or one bar. */
export type PlotDetails =
  | { readonly count: number; readonly row: number; readonly type: 'rows' }
  | { readonly column: TableColumn; readonly count: number; readonly range: string; readonly type: 'bar' };

export interface PlotSetup {
  readonly colors: Uint8Array | null;
  readonly ids: readonly string[];
  readonly onDetails: (details: PlotDetails | null) => void;
  /** Whether the plot shows less than everything. */
  readonly onZoom: (zoomed: boolean) => void;
  readonly renderer: DemoRenderer;
  readonly sharedGpu: SharedGpu;
  readonly signal: AbortSignal;
  readonly table: ExplorerTable;
  readonly themeMode: ThemeMode;
}

export interface ExplorerPlot<View = unknown> {
  /** Links the plot with the others. */
  connect(id: string, link: PlotLink): void;
  dispose(): void;
  /** What the visitor zoomed to. */
  getView(): View | undefined;
  readonly instance: HistogramPlotInstance | ParallelPlotInstance | ScatterPlotInstance;
  resetZoom(): void;
  setTheme(mode: ThemeMode): void;
}

// On a phone the charts fill the page, which must still scroll. A double click goes back one zoom step.
const bindings = { gestures: { 'double-click': 'undo' }, pageScroll: true } as const;
const base = ({ renderer, sharedGpu, signal }: PlotSetup) =>
  ({ renderer, sharedGpu: renderer === 'webgl2' ? undefined : sharedGpu, signal });
const withUnit = ({ label, unit }: TableColumn) => (unit === undefined ? label : `${label} (${unit})`);

/** Scatter plots and histograms report every zoom, and the page keeps the steps. */
function trackZoom<View>(home: View, start: View, show: (view: View) => void, onZoom: (zoomed: boolean) => void) {
  const steps: View[] = start === home ? [] : [home];
  let current = start;
  onZoom(steps.length > 0);
  let wheelAt = -Infinity;
  return {
    /** Undefined while everything is visible. */
    get: () => (steps.length > 0 ? current : undefined),
    change({ phase, reason }: { phase: string; reason: string }, view: View) {
      if (phase !== 'commit' || !['drag', 'navigator', 'rectangle-zoom', 'wheel'].includes(reason)) return;
      // Turning the wheel is one step, not one per notch.
      const goesOn = reason === 'wheel' && performance.now() - wheelAt < 500;
      wheelAt = reason === 'wheel' ? performance.now() : -Infinity;
      if (!goesOn) steps.push(current);
      current = view;
      onZoom(true);
    },
    reset() {
      steps.length = 0;
      current = home;
      show(home);
      onZoom(false);
    },
    undo() {
      const view = steps.pop();
      if (view === undefined) return;
      current = view;
      show(view);
      onZoom(steps.length > 0);
    },
  };
}

/** Times reach from the first to the last one, whose points would be cut in half. */
function withMargin({ domain: { max, min }, kind }: TableColumn): Range {
  const margin = kind === 'time' ? (max - min) * 0.02 : 0;
  return { max: max + margin, min: min - margin };
}

export type ScatterView = Parameters<ScatterPlotInstance['commands']['setViewport']>[0];
export type ParallelView = ReturnType<ParallelPlotInstance['commands']['getStateSnapshot']>['axisViewports'];

/** `view` is what an earlier plot of the same columns showed, here and in the plots below. */
export async function createScatter(
  host: HTMLElement, setup: PlotSetup, x: TableColumn, y: TableColumn, view?: ScatterView,
): Promise<ExplorerPlot<ScatterView>> {
  const { colors, ids, onDetails, onZoom, table, themeMode } = setup;
  const home: ScatterView = { x: withMargin(x), yByPlot: { y: withMargin(y) } };
  const columns = {
    ids, x: x.values, y: { y: y.values }, ...(colors === null ? {} : { color: colors, colorFormat: 'rgba8' as const }),
    // Categories get one tick each.
    axisByColumn: Object.fromEntries(([['x', x], ['y', y]] as const).flatMap(([key, column]) =>
      column.kind === 'category' ? [[key, describeCategories(key, column)]] : [])),
    xKey: 'x',
  };
  const plot = await createScatterPlot(host, {
    ...base(setup),
    axisMode: 'xy',
    clientView: { view: createScatterClientDataView({ columns }) },
    columns,
    mode: 'select',
    navigatorCssPx: 0,
    opacityScale: table.rowCount > 1_000_000 ? 1 : table.rowCount > 20_000 ? 0.5 : 0.8,
    overviewMode: 'density',
    pointSizeScale: table.rowCount > 100_000 ? 0.4 : table.rowCount > 5000 ? 0.7 : 1.2,
    spec: { plots: [{ id: 'y', label: withUnit(y), yKey: 'y' }], xLabel: withUnit(x) },
    theme: getFastScatterTheme(themeMode),
    viewport: view ?? home,
  });
  const zoom = trackZoom<ScatterView>(home, view ?? home, (next) => plot.commands.setViewport(next, 'programmatic'), onZoom);
  plot.on('viewportchange', (event) => zoom.change(event, event.viewport));
  plot.on('viewportundorequest', zoom.undo);
  plot.use(createDefaultScatterBindings({ ...bindings, asyncSelection: true }));
  plot.use(createDefaultScatterAxes({
    formatTick({ axis, value }) {
      const { x: xRange, yByPlot } = plot.commands.getStateSnapshot().viewport;
      return axis === 'x' ? formatTick(x, value, xRange) : formatTick(y, value, yByPlot.y ?? home.yByPlot.y!);
    },
  }));
  plot.on('hoverchange', (hover) => {
    onDetails(hover === null ? null : { count: 1, row: hover.point.sourceIndex, type: 'rows' });
  });
  return {
    connect: (id, link) => link.connect(id, plot),
    dispose: () => plot.dispose(),
    getView: zoom.get,
    instance: plot,
    resetZoom: zoom.reset,
    setTheme: (mode) => plot.update({ theme: getFastScatterTheme(mode) }),
  };
}

const describeCategories = (columnKey: string, { categories = [], domain, label }: TableColumn) => ({
  categories: categories.map((name, encoded) => ({ encoded, label: name, value: name })),
  columnKey, domain, kind: 'categorical' as const, parameterName: label, title: label,
});

/** One neutral color, as a bar mixes the colors of its rows. */
const getHistogramTheme = (mode: ThemeMode) => ({
  ...createHistogramRendererTheme(mode), defaultBarColor: [0.47, 0.53, 0.62, 1] as const,
});

/** The height for all bars, rounded up so that the four steps of the axis are round numbers. */
function fitBars(plot: HistogramPlotInstance) {
  const { max } = createDefaultHistogramViewport(plot.commands.getStateSnapshot().aggregation).subplotById.x!.y;
  const unit = 10 ** Math.floor(Math.log10(Math.max(4, max) / 4));
  const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((factor) => factor * unit)
    .find((value) => Number.isInteger(value) && value * 4 >= max)!;
  return { max: step * 4, min: 0 };
}

const MAX_INTEGER_BARS = 60;
const MAX_NAMED_INTEGERS = 13;

/** Bars of whole numbers hold equally many of them. Uneven bars would look like a pattern in the data. */
function fitIntegers(column: TableColumn) {
  const { origin = 0, values } = column;
  let [min, max] = [Infinity, -Infinity];
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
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
  const isLong = Math.max(...[start, end].map((value) => formatTick({ ...column, origin: 0 }, value, { max: end, min: start }).length)) > 7;
  const ticks = !isLong ? steps + 1 : steps % 2 === 0 ? 3 : 2;
  return { binSize: step / bars, domain: { max: end - origin, min: start - origin }, max, ticks };
}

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
  const { ids, onDetails, onZoom, themeMode } = setup;
  const integers = column.integer === true ? fitIntegers(column) : null;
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
  const show = (x: Range) => plot.commands.setViewport({ subplotById: { x: { x, y: fitBars(plot) } } }, 'programmatic');
  // The last bin can end after the axis, which would give it odd ticks.
  show(view ?? domain);
  const zoom = trackZoom<Range>(domain, view ?? domain, show, onZoom);
  plot.on('viewportchange', (event) => zoom.change(event, event.viewport.subplotById.x!.x));
  plot.on('viewportundorequest', zoom.undo);
  plot.use(createDefaultHistogramBindings(bindings));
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
      if (axis === 'y') return label;
      const range = plot.commands.getStateSnapshot().viewport.subplotById.x?.x ?? domain;
      if (categories === undefined) return formatTick(column, value, range);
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
  plot.on('layoutchange', () => axes.update(fitTicks()));
  plot.on('hoverchange', (hover) => {
    if (hover === null) {
      onDetails(null);
      return;
    }
    const { bin, count } = hover.bin;
    const [low, high] = integers === null ? [bin.min, bin.max] : [Math.ceil(bin.min), bin.max === domain.max && integers.max === domain.max ? bin.max : Math.ceil(bin.max) - 1];
    const range = column.kind === 'category' ? formatValue(column, Math.round(bin.center))
      : integers !== null ? low === high ? formatValue(column, low) : `${formatValue(column, low)} to ${formatValue(column, high)}`
        : `${formatTick(column, low, bin)} to ${formatTick(column, high, bin)}${column.unit === undefined ? '' : ` ${column.unit}`}`;
    onDetails({ column, count, range, type: 'bar' });
  });
  const fitHeight = () => show(plot.commands.getStateSnapshot().viewport.subplotById.x!.x);
  let unlink = () => {};
  return {
    connect(id, link) {
      link.connect(id, plot);
      // The other charts can have selections already.
      fitHeight();
      // Bars keep their scale during a drag. Afterwards the counts fill the height again.
      unlink = link.on('change', fitHeight);
    },
    dispose() {
      unlink();
      plot.dispose();
    },
    getView: zoom.get,
    instance: plot,
    resetZoom: zoom.reset,
    setTheme: (mode) => plot.update({ theme: getHistogramTheme(mode) }),
  };
}

export async function createParallel(
  host: HTMLElement, setup: PlotSetup, axes: readonly TableColumn[], view?: ParallelView,
): Promise<ExplorerPlot<ParallelView>> {
  const { colors, ids, onDetails, onZoom, themeMode } = setup;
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
    preparedMissingValueCountByAxis: Object.fromEntries(axes.map(({ key, values }) => [key, countMissing(values)])),
    trustedEncodedTypedColumns: true,
  });
  const plot = await createParallelPlot(host, {
    ...base(setup), buffers, clientView: { view: createParallelClientDataView({ buffers }) }, theme: getParallelFastTheme(themeMode),
  });
  plot.use(createDefaultParallelBindings({ ...bindings, brushHitTest: createParallelDomBrushHitTest() }));
  plot.use(createDefaultParallelAxes({
    // The demo has its own styles for these axes.
    defaultStyles: false,
    formatTick(value, key) {
      const column = byKey.get(key)!;
      const text = formatTick(column, value, column.domain);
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
  plot.on('axisviewportchange', reportZoom);
  return {
    connect: (id, link) => link.connect(id, plot),
    dispose: () => plot.dispose(),
    getView,
    instance: plot,
    resetZoom: () => plot.commands.setAxisViewports({}, { phase: 'commit', reason: 'set', source: 'pointer' }),
    setTheme: (mode) => plot.update({ theme: getParallelFastTheme(mode) }),
  };
}

function countMissing(values: TableColumn['values']): number {
  let missing = 0;
  if (!(values instanceof Uint8Array)) for (const value of values) if (Number.isNaN(value)) missing += 1;
  return missing;
}
