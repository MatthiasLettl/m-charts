import {
  createDefaultHistogramBindings, createDefaultScatterBindings, createHistogramClientDataView, createHistogramPlot, createPlotLink,
  createScatterClientDataView, createScatterPlot, createSharedGpu,
  type ClientStyleRule, type HistogramPlotInstance, type PlotLink, type ScatterPlotInstance, type SharedGpu,
} from '@matthiaslettl/m-charts';

import { createLazyIndexedArray } from '../../data/identity.ts';
import { createRangeMask, findRow, RIDE_DOMAINS, type RideColumn, type Rides } from '../../data/lab/rides.ts';
import type { ThemeMode } from '../../state/themeMode.ts';
import { createHistogramRendererTheme, getFastScatterTheme } from '../../theme/plotTheme.ts';
import type { DrawMetrics, FrameMeter } from '../../state/frameMeter.ts';
import { reportLoss, type LabTools } from './useLabRun.ts';

/** One chart of the wall: bars of one column, or two columns against each other. */
export interface Tile { readonly id: string; readonly look: 'bars' | 'heatmap' | 'map' | 'points'; readonly x: RideColumn; readonly y: RideColumn | null }

const BARS = ['hour', 'distance', 'fare', 'duration', 'tip', 'speed', 'wait', 'price'] as const satisfies readonly RideColumn[];
const MAPS: readonly Tile[] = [
  { id: 'pickup', look: 'map', x: 'pickupX', y: 'pickupY' }, { id: 'dropoff', look: 'map', x: 'dropoffX', y: 'dropoffY' },
];
/** Those that show a pattern of their own come first. */
const BEST = [
  'distance-fare', 'distance-speed', 'hour-speed', 'distance-tip', 'distance-price', 'hour-wait', 'fare-duration', 'fare-tip', 'hour-distance',
  'duration-speed', 'speed-wait', 'distance-duration', 'fare-price', 'tip-speed',
];
const rank = ({ id }: Tile) => { const place = BEST.indexOf(id); return place === -1 ? BEST.length : place; };

/** The most telling charts first. No two are the same. */
export function getTiles(count: number): readonly Tile[] {
  const bars = BARS.map((x): Tile => ({ id: x, look: 'bars', x, y: null }));
  const pairs = BARS.flatMap((x, index) => BARS.slice(index + 1).map((y): Tile => ({ id: `${x}-${y}`, look: 'points', x, y })))
    // The hour shows only a stripe while the day runs.
    .filter((tile) => tile.x !== 'hour' || rank(tile) < BEST.length).sort((a, b) => rank(a) - rank(b));
  const cells = pairs.filter(({ x }) => x !== 'hour').map(({ id, x, y }): Tile => ({ id: `${id}-cells`, look: 'heatmap', x: y!, y: x }));
  const barCount = Math.min(bars.length, Math.round(count / 3));
  return [...MAPS, ...bars.slice(0, barCount), ...pairs, ...cells].slice(0, count);
}

/** As many columns as keep the charts a bit wider than high, without a gap in the last row. */
export function getColumns(count: number, width: number, height: number): number {
  let best = 1;
  let bestScore = Infinity;
  for (let columns = 1; columns <= count; columns += 1) {
    if (count % columns !== 0) continue;
    const score = Math.abs(Math.log(width / columns / (height / (count / columns)) / 1.5));
    if (score < bestScore) [best, bestScore] = [columns, score];
  }
  return best;
}

const ZONE_COLORS = {
  dark: [[96, 150, 255], [52, 211, 153], [255, 146, 72]], light: [[37, 99, 235], [5, 150, 105], [234, 88, 12]],
} as const satisfies Record<ThemeMode, readonly (readonly [number, number, number])[]>;
export const getZoneColors = (themeMode: ThemeMode) => ZONE_COLORS[themeMode].map((color) => `rgb(${color.join(' ')})`);

/** Gray, as the colors of the points name the zones. */
const BAR_COLORS = { dark: [0.64, 0.66, 0.74, 1], light: [0.44, 0.46, 0.55, 1] } as const satisfies Record<ThemeMode, readonly number[]>;

/** Room for axes that these small charts do without. It lies outside of their frames. */
export const TILE_BLEED = {
  bars: { bottom: -42, left: -96, right: -12, top: -4 }, xy: { bottom: -48, left: -104, right: -12, top: -12 },
} as const;

type WallPlot = HistogramPlotInstance | ScatterPlotInstance;

export interface Wall {
  readonly dispose: () => void;
  readonly link: PlotLink;
  readonly plots: ReadonlyMap<string, WallPlot>;
  /** Shows only the rides between two hours, or all of them with null. */
  readonly showHours: (hours: { readonly from: number; readonly to: number } | null) => void;
}

const DAY = 'day';

export async function createWall(hosts: ReadonlyMap<string, HTMLElement>, tiles: readonly Tile[], rides: Rides, { fail, meter, onProgress, renderer, signal, themeMode }: {
  fail: LabTools['fail']; meter: FrameMeter; onProgress: (share: number) => void; renderer: 'webgl2' | 'webgpu'; signal: AbortSignal; themeMode: ThemeMode;
}): Promise<Wall> {
  const rowCount = rides.hour.length;
  const ids = createLazyIndexedArray(rowCount, String);
  const alpha = rowCount > 200_000 ? 150 : 200;
  const byZone: ClientStyleRule = {
    channels: { color: { field: 'zone', op: 'categorical', values: Object.fromEntries(ZONE_COLORS[themeMode].map(([red, green, blue], zone) => [zone, (red << 24 | green << 16 | blue << 8 | alpha) >>> 0])) } },
    id: 'zone',
  };
  const sharedGpu: SharedGpu | undefined = renderer === 'webgpu' ? createSharedGpu() : undefined;
  const link = createPlotLink({ rowCount });
  const plots = new Map<string, WallPlot>();
  const dispose = () => {
    link.dispose();
    for (const plot of plots.values()) plot.dispose();
  };
  /** From the first picture on, which comes before the chart is ready. */
  const report = (id: string) => (event: DrawMetrics) => { if (!signal.aborted) meter.metrics(event, id); };
  const createBars = async (host: HTMLElement, { id, x }: Tile) => {
    const domain = RIDE_DOMAINS[x];
    const parameters = [{ domain, key: x, kind: 'numeric' as const, label: x }];
    const columns = { ids, parameters, valuesByParameter: { [x]: rides[x] } };
    const plot = await createHistogramPlot(host, {
      canvasLabel: '',
      binSizes: [{ binSize: (domain.max - domain.min) / 48, mode: 'continuous', parameterKey: x, subplotId: id }],
      clientView: { view: createHistogramClientDataView({ columns }) }, columns, onMetrics: report(id), renderer, requestTimestampQuery: false, sharedGpu, signal,
      spec: { mode: 'histogram', parameters, subplots: [{ id, label: '', parameterKey: x }] }, theme: { ...createHistogramRendererTheme(themeMode), defaultBarColor: BAR_COLORS[themeMode] },
    });
    plot.use(createDefaultHistogramBindings({ gestures: { ...GESTURES, 'touch-pinch': false }, inputElement: host, pageScroll: true }));
    let shown = 0;
    // The bars always fill the height, also when only a few rides are left.
    const fit = () => {
      const { bins = [] } = plot.commands.getStateSnapshot().aggregation.subplots[0] ?? {};
      const top = bins.reduce((most, { totalCount }) => Math.max(most, totalCount), 1);
      if (top === shown) return;
      shown = top;
      plot.commands.setViewport({ subplotById: { [id]: { x: domain, y: { max: top * 1.12, min: 0 } } } }, 'programmatic');
    };
    // Every other count draws the bars again.
    plot.on('metrics', fit);
    return plot;
  };
  const createPoints = async (host: HTMLElement, { id, look, x, y }: Tile) => {
    const domain = { x: RIDE_DOMAINS[x], yByPlot: { [id]: RIDE_DOMAINS[y!] } };
    // With known ranges the chart does not look for them again whenever other rows show.
    const describe = (key: 'x' | 'y', column: RideColumn) => ({ columnKey: key, domain: RIDE_DOMAINS[column], kind: 'numeric' as const, parameterName: column, title: '' });
    const columns = { axisByColumn: { x: describe('x', x), y: describe('y', y!) }, ids, x: rides[x], xKey: 'x', y: { y: rides[y!] } };
    const plot = await createScatterPlot(host, {
      axisMode: 'xy', canvasLabel: '', clientView: { view: createScatterClientDataView({ columns, fields: { zone: { kind: 'numeric', values: rides.zone } }, state: { styles: [byZone] } }) }, columns, dataDomain: domain, heatmapBinSizePx: 5, mode: 'select', navigatorCssPx: 0, onMetrics: report(id),
      opacityScale: 1, overviewMode: rowCount > 200_000 ? 'density' : 'points', pointSizeScale: rowCount > 200_000 ? 0.28 : 0.4, renderer, requestTimestampQuery: false, sharedGpu, signal,
      spec: { plots: [{ id, label: '', yKey: 'y' }], xLabel: '' }, theme: getFastScatterTheme(themeMode), viewport: domain, visualizationMode: look === 'heatmap' ? 'heatmap' : 'points',
    });
    plot.use(createDefaultScatterBindings({ easterEgg: false, gestures: { ...GESTURES, 'touch-pinch': false }, inputElement: host, pageScroll: true }));
    return plot;
  };
  try {
    // One after the other, so that the wall fills up and the page stays usable.
    for (const [index, tile] of tiles.entries()) {
      signal.throwIfAborted();
      const host = hosts.get(tile.id)!;
      const plot = tile.look === 'bars' ? await createBars(host, tile) : await createPoints(host, tile);
      reportLoss(plot, fail);
      plots.set(tile.id, plot);
      link.connect(tile.id, plot);
      onProgress((index + 1) / tiles.length);
    }
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    dispose, link, plots,
    showHours(hours) {
      if (hours === null) {
        link.clear(DAY);
        return;
      }
      link.setSelection(DAY, { mask: createRangeMask(rowCount, findRow(rides.hour, hours.from), findRow(rides.hour, hours.to)) });
    },
  };
}

/** Dragging selects in every chart, and nothing else can go wrong. */
const GESTURES = {
  'alt+shift+drag': false, 'alt+wheel': false, click: false, 'ctrl+wheel': false, 'double-click': false, drag: 'select', 'key:escape': false, 'meta+wheel': false,
  'middle-drag': false, move: false, 'shift+wheel': false, 'touch-drag': 'select', wheel: false,
} as const;
