import type { LineViewport } from '@matthiaslettl/m-charts';

export interface LineLook {
  readonly area: boolean;
  readonly combined: boolean;
  readonly connectGaps: boolean;
  readonly opacity: number;
  readonly width: number;
}

export const DEFAULT_LOOK: LineLook = { area: false, combined: false, connectGaps: false, opacity: 1, width: 1 };

const readNumber = (params: URLSearchParams, key: string, min: number, max: number, fallback: number) => {
  const value = Number(params.get(key) ?? Number.NaN);
  return value >= min && value <= max ? value : fallback;
};

export const readLook = (params: URLSearchParams): LineLook => ({
  area: params.get('viz') === 'area',
  combined: params.get('axes') === 'dual',
  connectGaps: params.get('gaps') === 'connect',
  opacity: readNumber(params, 'lineOpacity', 0.05, 1, 1),
  width: readNumber(params, 'lineWidth', 0.25, 8, 1),
});

const readRange = (params: URLSearchParams, key: string) => {
  const [min = Number.NaN, max = Number.NaN] = (params.get(key) ?? '').split(',').map((text) => Number.parseFloat(text));
  return max > min ? { max, min } : null;
};

/** Keep the same wind range across layouts, saved links and zoom history. */
export function withWindAxis(view: LineViewport, combined: boolean): LineViewport {
  const { x, yByPlot, yByAxis } = view;
  if (combined && yByPlot.wind) {
    const { wind, ...others } = yByPlot;
    return { x, yByPlot: others, yByAxis: { power: { wind } } };
  }
  if (!combined && yByAxis?.power?.wind) return { x, yByPlot: { ...yByPlot, wind: yByAxis.power.wind } };
  return view;
}

/** The view of the link, with the rest of `home` where it says nothing. Null when it says nothing at all. */
export function readView(params: URLSearchParams, home: LineViewport): LineViewport | null {
  const x = readRange(params, 'x');
  const { yByPlot } = withWindAxis(home, false);
  const entries = Object.keys(yByPlot).map((id) => [id, readRange(params, `y.${id}`)] as const);
  if (x === null && entries.every(([, range]) => range === null)) return null;
  return withWindAxis({ x: x ?? home.x, yByPlot: Object.fromEntries(entries.map(([id, range]) => [id, range ?? yByPlot[id]!])) }, !!home.yByAxis);
}

/** Without rendering the page again, and without a step in the history of the browser. */
export function writeUrl(change: (params: URLSearchParams) => void): void {
  const url = new URL(window.location.href);
  change(url.searchParams);
  window.history.replaceState(window.history.state, '', url);
}

const put = (params: URLSearchParams, key: string, value: string | null) => {
  if (value === null) params.delete(key);
  else params.set(key, value);
};

export const writeLook = ({ area, combined, connectGaps, opacity, width }: LineLook) => writeUrl((params) => {
  put(params, 'axes', combined ? 'dual' : null);
  put(params, 'viz', area ? 'area' : null);
  put(params, 'gaps', connectGaps ? 'connect' : null);
  put(params, 'lineOpacity', opacity === 1 ? null : String(opacity));
  put(params, 'lineWidth', width === 1 ? null : String(width));
});

export const writeView = (view: LineViewport | null) => writeUrl((params) => {
  for (const key of [...params.keys()]) if (key === 'x' || key.startsWith('y.')) params.delete(key);
  if (view === null) return;
  const format = ({ max, min }: { max: number; min: number }, digits: number) => `${min.toPrecision(digits)},${max.toPrecision(digits)}`;
  // Times need all digits.
  params.set('x', format(view.x, 16));
  for (const [id, range] of Object.entries(withWindAxis(view, false).yByPlot)) params.set(`y.${id}`, format(range, 6));
});

export const writeFocus = (id: string | null) => writeUrl((params) => put(params, 'subplot', id));
