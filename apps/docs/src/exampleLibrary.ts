// What the examples import as `@matthiaslettl/m-charts`: the library, plus what
// they need within a page of the documentation. That is its light or dark mode,
// scrolling with one finger, and the box while someone drags.
import { drawOverlays } from './examples/parts/drawOverlays.ts';
import * as library from '../../../packages/m-charts/src/index.ts';

export * from '../../../packages/m-charts/src/index.ts';

const background = [0.067, 0.067, 0.075, 1] as const;
const subplotBackground = [0.082, 0.082, 0.094, 1] as const;
const selection = [1, 0.75, 0.36, 0.87] as const;
const DARK = {
  histogram: {
    backgroundColor: background, defaultBarColor: [0.38, 0.65, 0.98, 0.85], gridLineColor: [0.63, 0.63, 0.67, 0.2],
    selectedOverlayColor: selection, subplotBackgroundColor: subplotBackground,
  },
  line: {
    backgroundColor: background, hoverGuideColor: [0.83, 0.83, 0.85, 0.55], lineColors: library.DEFAULT_LINE_COLORS_DARK,
    selectedOverlayColor: selection, subplotBackgroundColor: subplotBackground,
  },
  map: { hoverColor: [1, 1, 1, 0.95], layerColors: library.DEFAULT_MAP_COLORS_DARK, selectedOverlayColor: selection },
  parallel: {
    backgroundColor: background, lineColor: [0.47, 0.65, 1, 0.3], preselectedColor: selection, selectedColor: selection,
  },
  scatter: {
    alphaScaleMultiplier: 2, backgroundColor: background, bubbleColor: [125, 211, 252, 225],
    defaultPointColor: [125, 185, 255, 255], selectedOverlayColor: selection, subplotBackgroundColor: subplotBackground,
  },
} as const;

// A theme replaces the one before, so light pages need all fields as well.
const LIGHT = {
  histogram: {}, line: {}, map: {},
  parallel: {
    backgroundColor: [1, 1, 1, 1], lineColor: [0.1, 0.37, 0.67, 1], preselectedColor: [0.92, 0.7, 0.03, 0.7],
    selectedColor: [0.98, 0.72, 0.08, 0.95],
  },
  scatter: {
    backgroundColor: [1, 1, 1, 1], defaultPointColor: [0, 0, 0, 255], selectedOverlayColor: [0.98, 0.72, 0.08, 0.95],
    subplotBackgroundColor: [0.965, 0.975, 0.988, 1],
  },
} as const;

type Plot = { dispose(): void; update(options: never): unknown };
type Factory = (host: HTMLElement, options: never) => Promise<Plot>;

const isDark = () => document.documentElement.dataset.theme === 'dark';

function withTheme<T extends Factory>(create: T, chart: keyof typeof DARK, drawsOverlays = false): T {
  return (async (host: HTMLElement, options: { theme?: object }) => {
    const theme = () => isDark() ? DARK[chart] : LIGHT[chart];
    const plot = await create(host, { theme: theme(), ...options } as never);
    if (!options.theme) document.addEventListener('themechange', () => plot.update({ theme: theme() } as never));
    // The page of the example says where this function comes from.
    if (drawsOverlays && document.body.dataset.example !== 'overlays') drawOverlays(plot as unknown as library.ScatterPlotInstance);
    return plot;
  }) as unknown as T;
}

export const createHistogramPlot = withTheme(library.createHistogramPlot, 'histogram', true);
export const createLinePlot = withTheme(library.createLinePlot, 'line', true);
export const createLineStreamingPlot = withTheme(library.createLineStreamingPlot, 'line', true);
export const createMapPlot = withTheme(library.createMapPlot, 'map');
export const createParallelPlot = withTheme(library.createParallelPlot, 'parallel');
export const createScatterPlot = withTheme(library.createScatterPlot, 'scatter', true);

/** One finger scrolls the page past an example, and drags sideways or after a hold. */
const withPageScroll = <Options extends object, Binding>(create: (options?: Options) => Binding) =>
  (options?: Options) => create({ pageScroll: true, ...options } as unknown as Options);

export const createDefaultHistogramBindings = withPageScroll(library.createDefaultHistogramBindings);
export const createDefaultLineBindings = withPageScroll(library.createDefaultLineBindings);
export const createDefaultMapBindings = withPageScroll(library.createDefaultMapBindings);
export const createDefaultParallelBindings = withPageScroll(library.createDefaultParallelBindings);
export const createDefaultScatterBindings = withPageScroll(library.createDefaultScatterBindings);
