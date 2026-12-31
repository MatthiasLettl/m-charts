import { createDefaultMapBindings, createMapPlot, createSharedGpu, type MapPlotInstance, type MapViewport } from '@matthiaslettl/m-charts';

import { createLazyIndexedArray } from '../../data/identity.ts';
import { type EarthRows, type Route, travel } from '../../data/lab/earth.ts';
import { createRandom } from '../../data/lab/random.ts';
import type { ThemeMode } from '../../state/themeMode.ts';
import { prefersReducedMotion } from './camera.ts';
import type { FrameMeter } from '../../state/frameMeter.ts';
import type { Steering } from './steering.ts';
import { reportLoss, type LabTools, type PlotInfo } from './useLabRun.ts';

/** The radius of the globe at zoom 0, in CSS pixels. */
const RADIUS_PX = 512 / 2 / Math.PI;
/** Share of the smaller side of the picture that the globe fills. */
const FILL = 0.37;
const DEGREES_PER_SECOND = 5;
/** Seconds that a plane needs for a route halfway around the world. */
const LONGEST_SECONDS = 70;

/** What moves by itself: the globe and its planes, only the planes, or nothing. */
export type Motion = 'all' | 'none' | 'planes';

export interface Globe {
  readonly dispose: () => void;
  readonly info: PlotInfo;
  readonly plot: MapPlotInstance;
  readonly reset: () => void;
  readonly setMotion: (motion: Motion) => void;
  readonly setPlanes: (count: number) => void;
  readonly steering: Steering;
}

export async function createGlobe({ earthHost, planeHost, ball }: { ball: HTMLElement; earthHost: HTMLElement; planeHost: HTMLElement }, { routes, rows }: { readonly routes: readonly Route[]; readonly rows: EarthRows }, {
  fail, maxPlanes, meter, onSteer, renderer, signal, themeMode,
}: { fail: LabTools['fail']; maxPlanes: number; meter: FrameMeter; onSteer: () => void; renderer: 'auto' | 'webgl2' | 'webgpu'; signal: AbortSignal; themeMode: ThemeMode }): Promise<Globe> {
  const isDark = themeMode === 'dark';
  const count = rows.longitude.length;
  /** The same zoom shows a larger globe closer to the poles. This is the zoom that keeps its size. */
  const keepSize = (zoom: number, from: number, to: number) => zoom + Math.log2(Math.cos(to * Math.PI / 180) / Math.cos(from * Math.PI / 180));
  const getHome = (): MapViewport => ({
    center: { x: 12, y: 28 }, zoom: Math.log2(Math.min(earthHost.clientWidth, earthHost.clientHeight) * FILL / RADIUS_PX),
  });
  const shared = { projection: 'globe' as const, renderer, requestTimestampQuery: false, sharedGpu: renderer === 'webgl2' ? undefined : createSharedGpu(), signal };
  const plot = await createMapPlot(earthHost, {
    ...shared, canvasLabel: '',
    columns: {
      color: rows.color, colorFormat: 'rgba32', ids: createLazyIndexedArray(count, String), series: rows.route, size: rows.size, x: rows.longitude,
      y: { altitude: rows.altitude, lights: rows.lightLatitude, routes: rows.routeLatitude },
    },
    spec: { layers: [
      { size: count > 2_000_000 ? 0.7 : count > 600_000 ? 0.9 : 1.3, type: 'point', yKey: 'lights' },
      { altitudeKey: 'altitude', opacity: isDark ? 0.22 : 0.3, type: 'line', width: 1, yKey: 'routes' },
    ] },
    viewport: getHome(),
  });
  // Planes move all the time. On a chart of their own the lights below them stay where they are.
  const planes = await createMapPlot(planeHost, {
    ...shared, canvasLabel: '', columns: { ids: [], x: new Float32Array(0), y: { altitude: new Float32Array(0), latitude: new Float32Array(0) } },
    spec: { layers: [{ altitudeKey: 'altitude', color: isDark ? [214, 246, 255, 255] : [0, 84, 148, 255], size: 1.8, type: 'point', yKey: 'latitude' }] }, viewport: getHome(),
  }).catch((error: unknown) => {
    plot.dispose();
    throw error;
  });
  for (const chart of [plot, planes]) reportLoss(chart, fail);
  const random = createRandom(9);
  const [starts, ways] = [new Float32Array(maxPlanes), new Uint16Array(maxPlanes)];
  for (let plane = 0; plane < maxPlanes; plane += 1) [starts[plane], ways[plane]] = [random(), Math.floor(random() * routes.length)];
  const rest = routes.map(({ angle }) => angle / Math.PI * LONGEST_SECONDS);
  let ids: readonly string[] = [];
  let [frame, last, seconds] = [0, performance.now(), 0];
  let planeCount = 0;
  let motion: Motion = 'none';
  const place = new Float64Array(3);

  /** The library draws rows only. The ball below them is as large as what the rows cover. */
  const fitBall = () => {
    const { center } = plot.commands.getStateSnapshot().viewport;
    const middle = plot.commands.project(center);
    let [near, far] = [40, 95];
    for (let step = 0; step < 12; step += 1) {
      const angle = (near + far) / 2;
      const latitude = center.y > 0 ? center.y - angle : center.y + angle;
      if (Math.abs(latitude) <= 90 && plot.commands.project({ x: center.x, y: latitude }).visible) near = angle;
      else far = angle;
    }
    const edge = plot.commands.project({ x: center.x, y: center.y > 0 ? center.y - near : center.y + near });
    const radius = Math.hypot(edge.xCssPx - middle.xCssPx, edge.yCssPx - middle.yCssPx);
    Object.assign(ball.style, { height: `${radius * 2}px`, left: `${middle.xCssPx - radius}px`, opacity: radius > 4000 ? '0' : '1', top: `${middle.yCssPx - radius}px`, width: `${radius * 2}px` });
  };
  const follow = () => {
    planes.commands.setViewport(plot.commands.getStateSnapshot().viewport, 'programmatic');
    fitBall();
  };
  const movePlanes = () => {
    if (ids.length !== planeCount) ids = createLazyIndexedArray(planeCount, String);
    const [x, latitude, altitude] = [new Float32Array(planeCount), new Float32Array(planeCount), new Float32Array(planeCount)];
    for (let plane = 0; plane < planeCount; plane += 1) {
      const way = ways[plane]!;
      const share = (starts[plane]! + seconds / rest[way]!) % 1;
      travel(routes[way]!, share, place);
      [x[plane], latitude[plane], altitude[plane]] = [place[0]!, place[1]!, place[2]!];
    }
    planes.update({ columns: { ids, x, y: { altitude, latitude } } });
  };
  /** On the way back to the size it started with. While the globe turns, every picture does a part of it. */
  let isGoingHome = false;
  /** Then the chart draws only as many lights as it has time for. */
  let isTurning = false;
  /** The chart prepares the routes while it rests, so the globe turns once its first picture has everything. */
  let isComplete = false;
  plot.on('metrics', ({ detail, phase }) => {
    if (phase === 'render') isComplete ||= (JSON.parse(detail!) as { coarse: boolean }).coarse === false;
  });
  const isMoving = () => motion === 'all' || (motion === 'planes' && planeCount > 0);
  /** The zoom that shows the size it started with, wherever it was turned to. */
  const getHomeZoom = ({ center }: MapViewport) => keepSize(home.zoom, home.center.y, center.y);
  const step = (now: number) => {
    const passed = Math.min(100, now - last) / 1000;
    last = now;
    if (motion === 'all' && isComplete) {
      const { viewport } = plot.commands.getStateSnapshot();
      const x = viewport.center.x - DEGREES_PER_SECOND * passed;
      const homeZoom = getHomeZoom(viewport);
      const missing = isGoingHome ? (homeZoom - viewport.zoom) * Math.exp(-passed * 7) : 0;
      const zoom = isGoingHome ? homeZoom - (Math.abs(missing) < 0.005 ? 0 : missing) : viewport.zoom;
      isGoingHome &&= missing !== 0 && zoom !== homeZoom;
      plot.commands.setViewport({ ...viewport, center: { ...viewport.center, x: x < -180 ? x + 360 : x }, zoom }, 'programmatic', 'preview');
      isTurning = true;
    }
    seconds += passed;
    if (planeCount > 0) movePlanes();
    frame = isMoving() ? requestAnimationFrame(step) : 0;
  };
  const wake = () => {
    if (frame !== 0 || !isMoving()) return;
    last = performance.now();
    frame = requestAnimationFrame(step);
  };
  plot.on('metrics', (event) => meter.metrics(event, 'earth'));
  planes.on('metrics', (event) => meter.metrics(event, 'planes'));
  plot.on('viewportchange', ({ phase, reason }) => {
    follow();
    // A turn of the wheel ends a moment later, when the globe may be on its way home already.
    if (reason === 'programmatic' || phase !== 'preview') return;
    isGoingHome = false;
    onSteer();
  });
  plot.use(createDefaultMapBindings({ gestures: { click: false, move: false, 'right-drag': false, 'shift+drag': false, 'touch-hold-drag': false, 'touch-tap': false }, inputElement: earthHost.parentElement!, preset: 'maps', suppressContextMenu: true }));
  // Whoever touches the globe holds it. Otherwise its turning would end a double click before the zoom starts.
  const hold = () => {
    if (motion !== 'all') return;
    motion = 'planes';
    isGoingHome = false;
    onSteer();
  };
  earthHost.parentElement!.addEventListener('pointerdown', hold, true);
  let home = getHome();
  let size = `${earthHost.clientWidth}x${earthHost.clientHeight}`;
  const resizing = new ResizeObserver(() => {
    const next = `${earthHost.clientWidth}x${earthHost.clientHeight}`;
    if (next === size || earthHost.clientWidth === 0) return;
    size = next;
    const { viewport } = plot.commands.getStateSnapshot();
    const isHome = Math.abs(viewport.zoom - getHomeZoom(viewport)) < 0.02;
    home = getHome();
    plot.commands.setViewport(isHome ? { ...viewport, zoom: getHomeZoom(viewport) } : viewport, 'programmatic');
  });
  resizing.observe(earthHost);
  follow();
  const reset = () => {
    const isStill = prefersReducedMotion();
    isGoingHome = !isStill;
    const { viewport } = plot.commands.getStateSnapshot();
    plot.commands.setViewport({ center: viewport.center, zoom: getHomeZoom(viewport) }, 'programmatic', 'commit', { durationMs: isStill ? 0 : 600 });
  };
  const steer = (change: (viewport: MapViewport) => MapViewport) => {
    isGoingHome = false;
    onSteer();
    plot.commands.setViewport(change(plot.commands.getStateSnapshot().viewport), 'programmatic');
  };
  return {
    dispose() {
      cancelAnimationFrame(frame);
      resizing.disconnect();
      earthHost.parentElement?.removeEventListener('pointerdown', hold, true);
      planes.dispose();
      plot.dispose();
    },
    info: plot.getDiagnostics(), plot,
    reset,
    setMotion(next) {
      motion = next;
      if (isTurning && next !== 'all') {
        isTurning = false;
        plot.commands.setViewport(plot.commands.getStateSnapshot().viewport, 'programmatic');
      }
      wake();
    },
    setPlanes(next) {
      planeCount = next;
      movePlanes();
      wake();
    },
    steering: {
      home: reset,
      pan: (right, up) => steer((viewport) => {
        // A globe that fills the picture turns half around over its whole width.
        const degrees = 180 * 2 ** (getHomeZoom(viewport) - viewport.zoom);
        const x = viewport.center.x + right * degrees;
        const y = Math.max(-85, Math.min(85, viewport.center.y + up * degrees));
        return { ...viewport, center: { x: (x + 540) % 360 - 180, y }, zoom: keepSize(viewport.zoom, viewport.center.y, y) };
      }),
      zoom: (factor) => steer((viewport) => ({ ...viewport, zoom: Math.max(getHomeZoom(viewport) - 1, Math.min(16, viewport.zoom - Math.log2(factor))) })),
    },
  };
}
