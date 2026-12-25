import {
  createDefaultMapBindings, createDefaultMapOverlays, createDefaultScatterBindings, createMapClientDataView, createMapPlot, createPlotLink,
  createScatterClientDataView, createScatterPlot, type MapBasemap, type MapBasemapHandlers, type MapGesturePreset, type MapMarker, type MapPlotOptions, type MapPlotSpec,
  type MapProjection, type MapViewport, type ResolvedPlotRenderer,
} from '@matthiaslettl/m-charts/plots';

const host = document.querySelector<HTMLElement>('#host')!;
const settle = (ms = 60) => new Promise<void>((done) => setTimeout(done, ms));

/** Two ships that cross the North Sea, with a bearing and a distance in every fourth row. */
const count = 80;
const rows = Array.from({ length: count }, (_, index) => {
  const ship = index % 2;
  const step = index >> 1;
  return { bearing: index % 8 === 0 ? 40 + ship * 90 : Number.NaN, lat: 54 + step * 0.05 * (ship ? -1 : 1), lon: 2 + step * 0.1, ship };
});
export const createColumns = (): MapPlotOptions['columns'] => ({
  color: Uint32Array.from(rows, ({ ship }) => ship ? 0xff3060e0 : 0),
  ids: rows.map((_, index) => `r${index}`),
  series: Uint8Array.from(rows, ({ ship }) => ship),
  shape: Uint8Array.from(rows, (_, index) => index % 5),
  size: Float32Array.from(rows, (_, index) => 4 + index % 5),
  x: Float64Array.from(rows, ({ lon }) => lon),
  y: {
    bearing: Float32Array.from(rows, ({ bearing }) => bearing),
    lat: Float64Array.from(rows, ({ lat }) => lat),
    range: new Float32Array(count).fill(60_000),
    speed: Float32Array.from(rows, (_, index) => index),
  },
});
const spec: MapPlotSpec = {
  layers: [
    { dash: 'dashed', type: 'line', width: 3, yKey: 'lat' },
    { angleKey: 'bearing', lengthKey: 'range', type: 'ray', yKey: 'lat' },
    { type: 'point', yKey: 'lat' },
  ],
};
const start: MapViewport = { center: { x: 4, y: 54 }, zoom: 7 };

type Plot = Awaited<ReturnType<typeof createMapPlot>>;
let plot: Plot;
let log: string[] = [];
let others: { dispose(): void }[] = [];

export async function open(renderer: ResolvedPlotRenderer, options: Partial<MapPlotOptions> & { preset?: MapGesturePreset } = {}) {
  const { preset, ...rest } = options;
  plot = await createMapPlot(host, { columns: createColumns(), renderer, spec, viewport: start, ...rest });
  await plot.ready;
  plot.use(createDefaultMapBindings({ preset }));
  plot.use(createDefaultMapOverlays());
  log = [];
  plot.on('viewportchange', ({ phase, reason }) => log.push(`${reason} ${phase}`));
  plot.on('selectionchange', ({ filters, selectedCount }) => log.push(`select ${selectedCount} ${filters[0]?.shape ?? ''}`.trim()));
  plot.on('markerchange', ({ marker, phase, source }) => log.push(`marker ${phase} ${source} ${marker.x > 4}`));
  plot.on('sizeadjustrequest', ({ delta }) => log.push(`size ${delta}`));
  plot.on('viewportundorequest', () => log.push('undo'));
  plot.on('measurementchange', (measurement) => log.push(measurement === null ? 'measured' : 'measure'));
  await settle();
}

export async function read() {
  await settle();
  const events = log.filter((entry, index) => entry !== log[index - 1]);
  log = [];
  const { hoverSourceIndex, selectedSourceIndices, viewport } = plot.commands.getStateSnapshot();
  return { events, hoverSourceIndex, selected: [...selectedSourceIndices], viewport };
}

export const update = (options: Parameters<Plot['update']>[0]) => plot.update(options);
export const setMarkers = (markers: MapMarker[]) => plot.commands.setMarkers(markers);
export const placeOf = (row: number) => plot.commands.project({ x: rows[row]!.lon, y: rows[row]!.lat });
export async function view(viewport: MapViewport, projection: MapProjection = 'mercator') {
  plot.update({ projection });
  plot.commands.setViewport(viewport);
  await settle(120);
}

export async function selectBothWays(points: readonly { x: number; y: number }[]) {
  const blocking = plot.commands.selectLasso({ points });
  plot.commands.clearSelection();
  const later = await plot.commands.selectLassoAsync({ points });
  return [blocking, later].map((event) => [...event!.sourceIndices]);
}

/** A basemap with a camera of its own, like one that draws with another library. */
export async function openWithBasemap(renderer: ResolvedPlotRenderer) {
  const calls: string[] = [];
  let handlers: MapBasemapHandlers | null = null;
  let viewport = { bearing: 0, pitch: 0, ...start };
  const basemap: MapBasemap = {
    maxZoom: 9,
    attach(next) {
      handlers = next;
      return () => { handlers = null; };
    },
    getCamera: () => ({ projection: 'mercator', viewport }),
    setView(next) {
      viewport = next;
      handlers?.onViewChange('commit');
      requestAnimationFrame(() => handlers?.onFrame());
    },
  };
  await open(renderer, { basemap, viewport: undefined });
  plot.on('viewportrender', () => calls.push('drawn'));
  const first = plot.commands.getStateSnapshot().viewport.zoom;
  plot.commands.setViewport({ center: { x: 5, y: 53 }, zoom: 12 });
  await settle();
  const own = await read();
  // The basemap moves on its own, like with its own zoom button.
  viewport = { ...viewport, zoom: 6 };
  handlers!.onViewChange('commit');
  handlers!.onFrame();
  const moved = await read();
  const drawn = calls.length > 1;
  // New rows and a new view at once. The renderer knows a rectangle of the screen only in the view that it draws.
  const { lat: y, lon: x } = rows[20]!;
  plot.commands.togglePointMarker({ sourceIndex: 20 });
  plot.update({ columns: createColumns(), viewport: { center: { x, y }, zoom: 9 } });
  await settle(300);
  const { xCssPx, yCssPx } = placeOf(20);
  const marker = plot.commands.getStateSnapshot().overlays.find(({ kind }) => kind === 'point-marker');
  const marked = marker?.kind === 'point-marker' && Math.hypot(marker.point.xCssPx - xCssPx, marker.point.yCssPx - yCssPx) < 1;
  const updated = plot.commands.selectRectangle({ rect: { heightCssPx: 12, widthCssPx: 12, xCssPx: xCssPx - 6, yCssPx: yCssPx - 6 } })?.sourceIndices.includes(20);
  close();
  return { detached: handlers === null, drawn, first, marked, moved: [moved.events, moved.viewport.zoom], own: [own.events, own.viewport.zoom], updated };
}

/** Many selected rows outside of the view, in a host that shows up later. */
export async function openHidden(renderer: ResolvedPlotRenderer) {
  const total = 6000;
  const columns = { ids: [], x: Float64Array.from({ length: total }, (_, row) => row / total), y: { lat: new Float64Array(total) } };
  const { height } = host.style;
  host.style.height = '0';
  await open(renderer, { columns, selectedSourceIndices: Uint32Array.from({ length: total }, (_, row) => row), spec: { layers: [{ type: 'point', yKey: 'lat' }] }, viewport: undefined });
  const away: MapViewport = { center: { x: 40, y: 0 }, zoom: 5 };
  plot.update({ viewport: away });
  host.style.height = height;
  await settle(120);
  const { x } = plot.commands.getStateSnapshot().viewport.center;
  const hasArrows = () => plot.commands.getStateSnapshot().overlays.some(({ kind }) => kind === 'out-of-range-markers');
  const moved = { ...away, center: { x: 41, y: 0 } };
  plot.commands.setViewport(moved, 'drag', 'preview');
  await settle();
  const during = hasArrows();
  plot.commands.setViewport(moved, 'drag', 'commit');
  await settle();
  const after = hasArrows();
  close();
  return { after, during, x };
}

/** So many points that their order takes a while. With `isDirect` the application waits for it. */
export async function openLarge(renderer: ResolvedPlotRenderer, isDirect: boolean) {
  const total = 1_500_000;
  let state = 1;
  const random = () => (state = Math.imul(state ^ state >>> 15, 0x2c1b_3c6d) + 0x9e37_79b9 | 0, (state >>> 0) / 2 ** 32);
  const columns = {
    color: Uint32Array.from({ length: total }, (_, row) => (Math.imul(row >>> 16, 0x9e37_7900) | 0x60) >>> 0), ids: [],
    x: Float32Array.from({ length: total }, () => random() * random() * 8), y: { lat: Float32Array.from({ length: total }, () => 50 + random() * 6) },
  };
  const frames: { coarse: boolean; drawnPoints: number }[] = [];
  plot = await createMapPlot(host, {
    columns, onMetrics: ({ detail, phase }) => { if (phase === 'render') frames.push(JSON.parse(String(detail)) as typeof frames[number]); },
    renderer, spec: { layers: [{ size: 1.5, type: 'point', yKey: 'lat' }] },
  });
  if (isDirect) plot.commands.render();
  const find = () => ({
    hover: plot.commands.hoverAtPoint({ pointerCssX: 300, pointerCssY: 300, source: 'shift-hover' })?.sourcePointIndex,
    rows: plot.commands.selectRectangle({ bounds: { x: { max: 1, min: 0.98 }, y: { max: 52, min: 51 } } })?.selectedCount,
  });
  const early = find();
  while (frames.at(-1)?.coarse !== false) await settle(20);
  const late = find();
  plot.commands.clearSelection();
  plot.commands.setHoverSourceIndex(null);
  await settle();
  return { early, first: frames[0]!, last: frames.at(-1)!, late, total };
}

/** Marks near both poles in a small chart, which only a zoom below 0 shows together. */
export async function openFarAway(renderer: ResolvedPlotRenderer) {
  const { cssText } = host.style;
  host.style.width = '390px';
  host.style.height = '300px';
  await open(renderer, {
    columns: { ids: [], x: Float64Array.of(0, 10), y: { lat: Float64Array.of(-80, 80) } }, minZoom: -2,
    spec: { layers: [{ type: 'point', yKey: 'lat' }] }, viewport: undefined,
  });
  const { zoom } = plot.commands.getStateSnapshot().viewport;
  const heights = [-80, 80].map((y) => plot.commands.project({ x: 5, y }).yCssPx);
  close();
  host.style.cssText = cssText;
  return { heights, zoom };
}

/** A map and a scatter plot over the same rows with a filter. */
export async function openLinked(renderer: ResolvedPlotRenderer) {
  const second = document.createElement('div');
  second.style.cssText = 'position:relative;width:800px;height:200px';
  host.after(second);
  const columns = createColumns();
  const viewOf = createMapClientDataView({ columns });
  const link = createPlotLink({ rowCount: count });
  await open(renderer, { clientView: { view: viewOf }, columns });
  const points = { ids: columns.ids, x: columns.x, y: { speed: columns.y.speed! } };
  const scatter = await createScatterPlot(second, {
    axisMode: 'xy', clientView: { view: createScatterClientDataView({ columns: points }) }, columns: points, mode: 'select', renderer,
    spec: { plots: [{ id: 'speed', label: 'Speed', yKey: 'speed' }], xLabel: 'Longitude' },
    viewport: { x: { max: 6, min: 2 }, yByPlot: { speed: { max: 80, min: 0 } } },
  });
  scatter.use(createDefaultScatterBindings());
  link.connect('map', plot);
  link.connect('scatter', scatter);
  others = [scatter, { dispose: () => second.remove() }];
  // Half of the sea, from the map.
  plot.commands.selectRectangle({ bounds: { x: { max: 3.95, min: 1.95 }, y: { max: 57, min: 50 } } });
  await settle(150);
  const matches = link.getCount();
  // The first ship only, then the slower rows from the scatter plot.
  viewOf.addFilter({ id: 'ship', predicate: { field: 'series', op: 'eq', value: 1 } });
  await settle(150);
  const area = plot.commands.getDataBounds()!.y;
  plot.commands.clearSelection();
  scatter.commands.selectRectangle({ bounds: { x: { max: 7, min: 1 }, y: { max: 19.5, min: -1 }, yKey: 'speed' }, kind: 'replace', plotId: 'speed' });
  await settle(150);
  const shown = plot.commands.getDataBounds()!.x;
  return { area, matches, shown };
}

export function close() {
  for (const other of others) other.dispose();
  others = [];
  plot.dispose();
}
