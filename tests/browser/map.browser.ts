import {
  createDefaultMapBindings, createDefaultMapOverlays, createDefaultScatterBindings, createMapClientDataView, createMapPlot, createPlotLink,
  createScatterClientDataView, createScatterPlot, type MapBasemap, type MapBasemapHandlers, type MapGesturePreset, type MapMarker, type MapPlotOptions, type MapPlotSpec,
  type MapProjection, type MapViewport, type ResolvedPlotRenderer,
} from '@matthiaslettl/m-charts/plots';
import { MapWebglRenderer } from '../../packages/m-charts/src/m-map/core/webglRenderer.js';
import { MapWebgpuRenderer } from '../../packages/m-charts/src/m-map-webgpu/core/renderer.js';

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
let link: ReturnType<typeof createPlotLink>;
let linkedView: ReturnType<typeof createScatterClientDataView>;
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

/** What the canvas shows on a white page, read in the same task as the frame. */
function readCanvas() {
  const { height, width } = host.querySelector('canvas')!;
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.drawImage(host.querySelector('canvas')!, 0, 0);
  return context.getImageData(0, 0, width, height).data;
}

function compare(left: ArrayLike<number>, right: ArrayLike<number>) {
  let largest = 0;
  let different = 0;
  for (let index = 0; index < left.length; index += 1) {
    const distance = Math.abs(left[index]! - right[index]!);
    largest = Math.max(largest, distance);
    different += Number(distance > 2);
  }
  return { different: different / left.length, largest };
}

/**
 * More visible points than one frame can draw. All of them have the same
 * translucent color, so their order makes no difference and a simple reference
 * can add up every single one. `isColorful` has looks and a selection instead.
 */
export async function openFull(renderer: ResolvedPlotRenderer, isColorful: boolean) {
  const total = 3_300_000;
  let state = 1;
  const random = () => (state = Math.imul(state ^ state >>> 15, 0x2c1b_3c6d) + 0x9e37_79b9 | 0, (state >>> 0) / 2 ** 32);
  // Dense places that hide most of their marks, and lone marks around them.
  const x = Float64Array.from({ length: total }, (_, row) => (row % 200 === 0 ? 2 + random() * 4 : 2 + row % 3 * 1.5 + random() * random() * 0.8));
  const lat = Float64Array.from({ length: total }, (_, row) => (row % 200 === 0 ? 53.4 + random() * 1.2 : 53.5 + row % 2 * 0.6 + random() * 0.3));
  const size = Float32Array.from({ length: total }, () => 0.5 + Math.floor(random() * 40) / 16);
  const color = [30, 90, 160] as const;
  const frames: { coarse: boolean; drawnPoints: number; kind: string }[] = [];
  let kind = 'start';
  let picture = new Uint8ClampedArray(0);
  plot = await createMapPlot(host, {
    columns: {
      ids: [], size, x, y: { lat },
      ...(isColorful && { color: Uint32Array.from(x, (_, row) => (Math.imul(row, 0x9e37_7900) | 0x40 | row % 191) >>> 0), shape: Uint8Array.from(x, (_, row) => row % 5) }),
    },
    onMetrics: ({ detail, phase }) => {
      if (phase !== 'render') return;
      frames.push({ ...JSON.parse(String(detail)) as { coarse: boolean; drawnPoints: number }, kind });
      if (!frames.at(-1)!.coarse) picture = readCanvas();
    },
    renderer, ...(isColorful && { selectedSourceIndices: Uint32Array.from({ length: total / 2 }, (_, index) => index * 2) }),
    spec: { layers: [{ color: [...color, 255], opacity: 0.2, type: 'point', yKey: 'lat' }] }, viewport: start,
  });
  const finish = async () => {
    await settle(20);
    while (frames.at(-1)?.coarse !== false) await settle(20);
    return picture;
  };
  const stepwise = await finish();
  kind = 'gesture';
  for (let step = 0; step < 6; step += 1) {
    plot.commands.setViewport({ ...start, center: { x: 4 + step * 0.1, y: 54 } }, 'drag', 'preview');
    // The third one has time to start with all rows, which the next one stops.
    await settle(step === 2 ? 60 : 16);
  }
  plot.commands.setViewport(start, 'drag', 'commit');
  kind = 'rest';
  const again = await finish();
  // Every row before the command returns.
  kind = 'command';
  plot.commands.setViewport({ ...start, zoom: 6.9 }, 'drag', 'commit');
  plot.commands.setViewport(start, 'drag', 'commit');
  plot.commands.render();
  const atOnce = picture;
  const { coarse } = frames.at(-1)!;

  let reference: Uint8ClampedArray | null = null;
  if (!isColorful) {
    const { height, width } = host.querySelector('canvas')!;
    const through = new Float64Array(width * height).fill(1);
    const world = 512 * 2 ** start.zoom;
    const mercator = (value: number) => 0.5 - Math.asinh(Math.tan(value * Math.PI / 180)) / (2 * Math.PI);
    for (let row = 0; row < total; row += 1) {
      const centerX = (x[row]! - 4) / 360 * world + width / 2;
      const centerY = (mercator(lat[row]!) - mercator(54)) * world + height / 2;
      const radius = Math.max(1, size[row]!);
      for (let py = Math.max(0, Math.floor(centerY - radius - 1)); py <= Math.min(height - 1, centerY + radius + 1); py += 1) {
        for (let px = Math.max(0, Math.floor(centerX - radius - 1)); px <= Math.min(width - 1, centerX + radius + 1); px += 1) {
          const inside = Math.min(1, Math.max(0, 0.5 + radius - Math.hypot(px + 0.5 - centerX, py + 0.5 - centerY)));
          through[py * width + px]! *= 1 - inside * 0.2;
        }
      }
    }
    reference = Uint8ClampedArray.from({ length: width * height * 4 }, (_, index) => {
      const channel = index % 4;
      return channel === 3 ? 255 : color[channel as 0 | 1 | 2] + (255 - color[channel as 0 | 1 | 2]) * through[index >>> 2]!;
    });
  }
  return {
    again: compare(stepwise, again), atOnce: compare(stepwise, atOnce), coarse, frames,
    reference: reference && compare(stepwise, reference), total,
  };
}

/** Marks near both poles in a small chart, which only a zoom below 0 shows together. */
/** A gesture on a GPU that seems to need long for every frame, next to one that draws each frame anew. */
export async function moveSlowly(renderer: ResolvedPlotRenderer) {
  const [width, height] = [480, 320];
  // Where both ships start.
  const viewport: MapViewport = { center: { x: 2.4, y: 54 }, zoom: 7 };
  const mount = async (delayMs: number) => {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = `width:${width}px;height:${height}px`;
    host.replaceChildren(canvas);
    let isCoarse = false;
    const options = {
      camera: { viewport }, canvas, columns: createColumns(),
      onMetrics: ({ detail, phase }: { detail?: unknown; phase: string }) => {
        if (phase === 'render') ({ coarse: isCoarse } = JSON.parse(String(detail)) as { coarse: boolean });
      },
      spec,
    };
    const own = renderer === 'webgpu' ? new MapWebgpuRenderer(options) : new MapWebglRenderer(options);
    const wait = own.waitForGpu.bind(own);
    own.waitForGpu = () => wait().then(() => settle(delayMs));
    own.resize(width, height, 1);
    if ('ready' in own) await own.ready;
    const show = (next: MapViewport, isPreview = true) => {
      own.setCamera({ viewport: next }, { isImmediate: true, isPreview });
      return { isCoarse, picture: readCanvas() };
    };
    return { own, show };
  };
  /** Without the edges, where a moved image can end. */
  const compareMiddle = (left: ArrayLike<number>, right: ArrayLike<number>) => {
    const middle = (data: ArrayLike<number>) => Uint8Array.from({ length: (width - 160) * (height - 160) * 4 }, (_, index) => {
      const row = Math.floor(index / 4 / (width - 160)) + 80;
      return data[(row * width + Math.floor(index / 4) % (width - 160) + 80) * 4 + index % 4]!;
    });
    return compare(middle(left), middle(right));
  };
  const slow = await mount(70);
  // The view at rest tells that the GPU is slow, and becomes the first image.
  await settle(1500);
  const { camera } = slow.own.scene;
  const panned = { ...viewport, center: camera.unprojectPosition(width / 2 + 31, height / 2 - 17)! };
  const turned = { ...panned, bearing: 20, pitch: 45, zoom: 7.3 };
  const moved = slow.show(panned);
  slow.show(turned);
  // The gesture goes on without a change until the next images are there.
  for (let step = 0; step < 20; step += 1) {
    await settle(80);
    slow.show(turned);
  }
  const followed = slow.show(turned);
  const rest = slow.show(turned, false);
  slow.own.dispose();
  const fast = await mount(0);
  const [pan, turn] = [fast.show(panned), fast.show(turned)];
  fast.own.dispose();
  host.replaceChildren();
  return {
    coarse: [moved.isCoarse, followed.isCoarse, rest.isCoarse, pan.isCoarse],
    followed: compareMiddle(followed.picture, turn.picture), moved: compareMiddle(moved.picture, pan.picture),
    other: compareMiddle(pan.picture, turn.picture), rest: compare(rest.picture, turn.picture),
  };
}

/** Tracks that a stream adds to, next to the same rows from the start. */
export async function openLive(renderer: ResolvedPlotRenderer) {
  const [total, first, batch, tracks] = [120_000, 90_000, 1500, 30];
  const columns = { ids: [], series: new Uint8Array(total), x: new Float64Array(total), y: { lat: new Float64Array(total) } };
  for (let row = 0; row < total; row += 1) {
    const [track, step] = [row % tracks, Math.floor(row / tracks)];
    columns.series[row] = track;
    columns.x[row] = 4 + Math.cos(track * 2 + step * 0.004) * (1 + track * 0.02) + Math.sin(step * 0.9 + track) * 0.02;
    columns.y.lat[row] = 54 + Math.sin(track * 3 + step * 0.005) * (0.6 + track * 0.01) + Math.cos(step * 1.3) * 0.02;
  }
  const cut = (count: number) => ({ ids: [], series: columns.series.subarray(0, count), x: columns.x.subarray(0, count), y: { lat: columns.y.lat.subarray(0, count) } });
  const mount = async (count: number) => {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:480px;height:320px';
    host.replaceChildren(canvas);
    const options = {
      camera: { viewport: { center: { x: 4, y: 54 }, zoom: 6.5 } }, canvas, columns: cut(count),
      spec: { layers: [{ opacity: 0.7, type: 'line', width: 2, yKey: 'lat' }] } satisfies MapPlotSpec,
    };
    const own = renderer === 'webgpu' ? new MapWebgpuRenderer(options) : new MapWebglRenderer(options);
    own.resize(480, 320, 1);
    if ('ready' in own) await own.ready;
    own.render();
    return own;
  };
  const read = async (own: Awaited<ReturnType<typeof mount>>) => {
    own.render();
    const picture = readCanvas();
    await settle();
    return picture;
  };
  const getPartCount = (own: Awaited<ReturnType<typeof mount>>) => own.scene.getLayers()[0]!.path!.parts.length;
  const live = await mount(first);
  let mostParts = 0;
  for (let count = first + batch; count <= total; count += batch) {
    live.appendData({ columns: cut(count), startPoint: count - batch });
    await new Promise(requestAnimationFrame);
    mostParts = Math.max(mostParts, getPartCount(live));
  }
  const during = await read(live);
  // Nobody tells that the stream has a pause.
  for (let waits = 0; getPartCount(live) > 1 && waits < 100; waits += 1) await settle(100);
  const after = await read(live);
  const partCount = getPartCount(live);
  live.dispose();
  const fresh = await mount(total);
  const all = await read(fresh);
  fresh.dispose();
  host.replaceChildren();
  /** Whether something is drawn there, in any color. */
  const cover = (picture: ArrayLike<number>) => Uint8Array.from({ length: picture.length / 4 }, (_, index) => [0, 1, 2].some((channel) => picture[index * 4 + channel]! < 240) ? 255 : 0);
  return { after: compare(after, all), covered: compare(cover(during), cover(all)), during: compare(during, all), mostParts, partCount };
}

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
  link = createPlotLink({ rowCount: count });
  await open(renderer, { clientView: { view: viewOf }, columns });
  const points = { ids: columns.ids, x: columns.x, y: { speed: columns.y.speed! } };
  linkedView = createScatterClientDataView({ columns: points });
  const scatter = await createScatterPlot(second, {
    axisMode: 'xy', clientView: { view: linkedView }, columns: points, mode: 'select', renderer,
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

/** How many rows the scatter plot of `openLinked` shows at the moment, and whether the map has a selection. */
export async function readLinked() {
  await settle(200);
  return { hasSelection: link.hasSelection('map'), shown: linkedView.evaluate().metrics.activeRowCount };
}

/** A track that crosses the view with every row, and first only shows the rows on one side. The filter goes while a selection looks for them. */
export async function selectWhileFiltering(renderer: ResolvedPlotRenderer) {
  const length = 1_000_000;
  const columns = {
    ids: [], series: new Uint8Array(length), x: Float64Array.from({ length }, (_, row) => row % 2 ? 5 : 3),
    y: { lat: Float64Array.from({ length }, (_, row) => 53 + row / length * 2), side: Uint8Array.from({ length }, (_, row) => row % 2) },
  };
  const viewOf = createMapClientDataView({ columns });
  viewOf.addFilter({ id: 'side', predicate: { field: 'side', op: 'eq', value: 0 } });
  await open(renderer, { clientView: { view: viewOf }, columns, spec: { layers: [{ type: 'line', yKey: 'lat' }] } });
  await settle(500);
  const request = { bounds: { x: { max: 4.1, min: 3.9 }, y: { max: 55, min: 53 } } };
  const before = plot.commands.selectRectangle(request)!.selectedCount;
  const { now } = performance;
  let time = now.call(performance);
  // The selection stops after each step.
  performance.now = () => time += 10;
  const selected = plot.commands.selectRectangleAsync(request);
  viewOf.removeFilter('side');
  const during = (await selected)!.selectedCount;
  performance.now = now;
  await settle(500);
  const after = plot.commands.selectRectangle(request)!.selectedCount;
  close();
  return { after, before, during };
}

export function close() {
  for (const other of others) other.dispose();
  others = [];
  plot.dispose();
}
