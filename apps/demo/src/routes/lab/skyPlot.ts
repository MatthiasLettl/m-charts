import { createDefaultScatterBindings, createScatterPlot, type DefaultScatterBindingsOptions, type ScatterPlotInstance, type ScatterPlotOptions } from '@matthiaslettl/m-charts';

import type { ThemeMode } from '../../state/themeMode.ts';
import { animate, easeInOut, fitSpan, getFarthestSpan, getFlightPlace, prefersReducedMotion, stayInSky, toPlace, toViewport, type Place } from './camera.ts';
import type { FrameMeter } from '../../state/frameMeter.ts';
import { reportLoss, type LabTools } from './useLabRun.ts';

/** Room that scatter plots keep free for their axes, in CSS pixels. */
export const AXES = { bottom: 48, left: 104, right: 12, top: 12 } as const;
/** Without axes the picture fills its frame, so their room lies outside of it. */
export const BLEED = { bottom: -AXES.bottom, left: -AXES.left, right: -AXES.right, top: -AXES.top } as const;

/** Night, or the paper that astronomers print their negatives on. */
export const SKY = { dark: [5, 6, 10], light: [251, 250, 246] } as const satisfies Record<ThemeMode, readonly [number, number, number]>;
export const toCssColor = ([red, green, blue]: readonly [number, number, number]) => `rgb(${red} ${green} ${blue})`;

type View = ReturnType<typeof toViewport>;

const ID = 'sky';
export const SKY_SPEC: ScatterPlotOptions['spec'] = { plots: [{ id: ID, label: '', yKey: 'y' }], xLabel: '' };
/** Farther out than anyone needs to go. */
const SKY_DOMAIN: View = { x: { max: 5, min: -5 }, yByPlot: { [ID]: { max: 2.5, min: -2.5 } } };

export function getSkyTheme(themeMode: ThemeMode): NonNullable<ScatterPlotOptions['theme']> {
  const [red, green, blue] = SKY[themeMode];
  const background = [red / 255, green / 255, blue / 255, 1] as const;
  return {
    backgroundColor: background,
    defaultPointColor: themeMode === 'dark' ? [235, 238, 255, 230] : [40, 40, 60, 235],
    selectedOverlayColor: themeMode === 'dark' ? [0.35, 1, 0.75, 1] : [0, 0.55, 0.35, 1],
    selectedPointGrowth: 0.2,
    subplotBackgroundColor: background,
  };
}

/** Its size on the screen, without the room for axes. */
const getRect = (host: HTMLElement) => ({
  heightCssPx: host.clientHeight - AXES.top - AXES.bottom, widthCssPx: host.clientWidth - AXES.left - AXES.right,
});

/** Whether one direction shows less than belongs to the place, as after a zoom into a flat box. */
const isStretched = ({ x, yByPlot }: View, { span }: Place, { heightCssPx, widthCssPx }: ReturnType<typeof getRect>) => (
  (yByPlot[ID]!.max - yByPlot[ID]!.min) / span < 0.999 || (x.max - x.min) * heightCssPx / widthCssPx / span < 0.999
);

/** Where the middle of the sky is in the columns of a chart, and how many of their steps make one unit of it. */
export interface SkyGrid { readonly middle: number; readonly steps: number }
const convert = ({ x, yByPlot }: View, change: (value: number) => number): View => {
  const convertRange = ({ max, min }: View['x']) => ({ max: change(max), min: change(min) });
  return { x: convertRange(x), yByPlot: Object.fromEntries(Object.entries(yByPlot).map(([id, y]) => [id, convertRange(y)])) };
};

/** A picture has no axis to zoom alone. */
export const ZOOM = { action: 'zoom', axisMode: 'xy' } as const;

export interface Sky {
  readonly dispose: () => void;
  /** Ends when someone else moves the picture. Without motion it is there at once. */
  readonly fly: (to: Place, durationMs: number) => Promise<boolean>;
  readonly getPlace: () => Place;
  readonly home: () => Place;
  readonly plot: ScatterPlotInstance;
  readonly plotId: string;
  readonly setGestures: (gestures: NonNullable<DefaultScatterBindingsOptions['gestures']>) => void;
  readonly show: (place: Place) => void;
  /** Like `show`, but never beyond the last stars. */
  readonly steer: (place: Place) => void;
  readonly stopFlight: () => void;
  /** What the chart shows at a place. */
  readonly toViewport: (place: Place) => View;
}

/** A picture of stars that anyone can move through, with the same scale in both directions. */
export async function createSky(host: HTMLElement, { fail, grid = { middle: 0, steps: 1 }, meter, radius, start, ...options }:
  Pick<ScatterPlotOptions, 'columns' | 'theme'> & Partial<ScatterPlotOptions>
  & { fail?: LabTools['fail']; grid?: SkyGrid; meter: FrameMeter; radius: number; start?: (home: Place, farthest: number) => Place },
): Promise<Sky> {
  const home = (): Place => ({ span: fitSpan(radius, getRect(host)), x: 0, y: 0 });
  let place = start?.(home(), getFarthestSpan(home().span, getRect(host))) ?? home();
  let size = getRect(host);
  const toChart = (view: View) => convert(view, (value) => grid.middle + value * grid.steps);
  const toChartView = (next: Place) => toChart(toViewport(next, size, ID));
  const plot = await createScatterPlot(host, {
    axisMode: 'xy', dataDomain: toChart(SKY_DOMAIN), mode: 'lasso', navigatorCssPx: 0, overviewMode: 'density', pointSizeScale: 0.5,
    requestTimestampQuery: true, spec: SKY_SPEC, viewport: toChartView(place), ...options,
  });
  // The library keeps the ranges when the page changes its size. A picture keeps its shape.
  const resizing = new ResizeObserver(() => {
    const next = getRect(host);
    if (next.widthCssPx <= 0 || next.heightCssPx <= 0 || (next.widthCssPx === size.widthCssPx && next.heightCssPx === size.heightCssPx)) return;
    const wasHome = Math.abs(place.span / fitSpan(radius, size) - 1) < 0.02;
    size = next;
    plot.commands.setViewport(toChartView(wasHome ? home() : stayInSky(place, home().span, size)), 'programmatic', 'commit');
  });
  resizing.observe(host);
  plot.on('viewportrender', meter.draw);
  plot.on('metrics', meter.metrics);
  if (fail !== undefined) reportLoss(plot, fail);
  const move = (next: Place, phase: 'commit' | 'preview' = 'commit') => plot.commands.setViewport(toChartView(next), 'programmatic', phase);
  let flight: AbortController | null = null;
  const stopFlight = () => {
    flight?.abort();
    flight = null;
  };
  plot.on('viewportchange', ({ phase, reason, viewport }) => {
    const last = place;
    const shown = convert(viewport as View, (value) => (value - grid.middle) / grid.steps);
    place = toPlace(shown, size, ID);
    if (reason === 'programmatic') return;
    // A turn of the wheel ends a moment later, when the next flight may have started already.
    if (phase === 'preview') stopFlight();
    const next = stayInSky(place, home().span, size);
    // At the end, a zoom around the pointer would go on to the side.
    if (place.span > next.span * 1.001) move(Math.abs(last.span / next.span - 1) < 0.001 ? last : next, phase);
    else if (Math.hypot(next.x - place.x, next.y - place.y) > 1e-9 || isStretched(shown, next, size)) move(next, phase);
  });
  // A shape that someone draws moves nothing yet.
  plot.on('brushstart', stopFlight);
  let binding: { dispose: () => void } | null = null;
  let isDisposed = false;
  return {
    dispose() {
      if (isDisposed) return;
      isDisposed = true;
      stopFlight();
      resizing.disconnect();
      plot.dispose();
    },
    async fly(to, durationMs) {
      stopFlight();
      const own = new AbortController();
      flight = own;
      const from = place;
      return animate(prefersReducedMotion() ? 0 : durationMs, own.signal, (share) => move(getFlightPlace(from, to, easeInOut(share))));
    },
    getPlace: () => place,
    home, plot, plotId: ID,
    setGestures(gestures) {
      binding?.dispose();
      binding = plot.use(createDefaultScatterBindings({ asyncSelection: true, easterEgg: false, gestures: { 'alt+wheel': ZOOM, 'shift+wheel': ZOOM, wheel: ZOOM, ...gestures }, inputElement: host, suppressContextMenu: true }));
    },
    show(next) {
      stopFlight();
      move(next);
    },
    steer(next) {
      stopFlight();
      move(stayInSky(next, home().span, size));
    },
    stopFlight,
    toViewport: toChartView,
  };
}
