import { createParallelWebgpuBuffers } from '../../packages/m-charts/src/m-parallel/core/index.js';
import {
  createHistogramPlot, createLinePlot, createMapPlot, createParallelPlot, createScatterPlot, createTablePlot, type PlotRenderer,
} from '../../packages/m-charts/src/plots/index.js';

export interface InteractionRequest {
  /** Number of axes of parallel coordinates. */
  axes?: number;
  chart: 'histogram' | 'line' | 'map' | 'parallel' | 'scatter' | 'table';
  /** Side length of the drag path relative to the data. */
  distance?: number;
  /** Number of series that a line chart or a map shares the rows between. A map with 0 draws points. */
  lines?: number;
  /**
   * What a table shows: only text, also a color for each row, also a column with buttons, or all rows at once.
   * What a scatter plot shows: points, how many there are in each pixel, a heatmap or bubbles.
   */
  look?: 'bubble' | 'colors' | 'density' | 'elements' | 'heatmap' | 'overview' | 'points' | 'text';
  /** A drag only moves the view, a zoom also changes its scale. Only scatter plots, lines and maps know both. */
  motion?: 'drag' | 'zoom';
  renderer: PlotRenderer;
  rows: number;
  seconds?: number;
}

const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
const unit = { max: 1, min: 0 };
const range = (min: number, size: number) => ({ max: min + size, min });

function createColumns(rows: number) {
  const x = new Float32Array(rows);
  const y = new Float32Array(rows);
  let seed = 1;
  const random = () => {
    seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b_3c6d) + 0x9e37_79b9 | 0;
    return (seed >>> 0) / 2 ** 32;
  };
  for (let row = 0; row < rows; row += 1) {
    x[row] = row / rows;
    y[row] = 0.5 + 0.3 * Math.sin(row / rows * 20) + (random() + random() - 1) * 0.15;
  }
  return { x, y };
}

/** Tracks that slowly turn, each from another place and with its rows in a row. */
function createTracks(rows: number, tracks: number) {
  const { x, y } = createColumns(rows);
  const length = Math.ceil(rows / tracks);
  const series = new Uint32Array(rows);
  let [longitude, latitude, direction, seed] = [0, 0, 0, 1];
  for (let row = 0; row < rows; row += 1) {
    const track = Math.floor(row / length);
    series[row] = track;
    if (row % length === 0) {
      seed = Math.imul(seed, 0x2c1b_3c6d) + 0x9e37_79b9 | 0;
      [longitude, latitude] = [(seed & 1023) / 1024 * 60 - 30, (seed >>> 10 & 1023) / 1024 * 40 - 20];
      direction = seed >>> 20;
    }
    direction += (y[row]! - 0.5) * 0.3;
    longitude += Math.cos(direction) * 40 / length;
    latitude += Math.sin(direction) * 40 / length;
    x[row] = longitude;
    y[row] = Math.max(-80, Math.min(80, latitude));
  }
  return { series, x, y };
}

/** Columns that follow each other loosely, between 0 and 1. */
function createAxes(x: Float32Array, y: Float32Array, axes: number, ids: string[]) {
  const axisOrder = Array.from({ length: axes }, (_, axis) => (axis === 0 ? 'x' : axis === 1 ? 'y' : `y${axis}`));
  const valuesByAxis: Record<string, Float32Array> = { x, y };
  for (let axis = 2; axis < axes; axis += 1) {
    const shift = Math.floor(x.length * axis / axes);
    valuesByAxis[axisOrder[axis]!] = y.map((value, row) => (value + y[(row * 31 + shift) % y.length]!) / 2);
  }
  return { axisOrder, ids, valuesByAxis };
}

const ZONES = ['City', 'Suburbs', 'Airport'];

/** Eight columns with numbers, bars, times and names, which scroll or change the height of their rows. */
async function mountTable(host: HTMLElement, { x, y }: { x: Float32Array; y: Float32Array }, rows: number, look: InteractionRequest['look'], shown: number[]) {
  const id = Uint32Array.from({ length: rows }, (_, row) => row);
  const zone = Uint8Array.from({ length: rows }, (_, row) => row * 7 % 3);
  const color = look === 'colors' ? Uint32Array.from({ length: rows }, (_, row) => [0xffe07d25, 0xff3072f4, 0xff94b800][row % 3]!) : undefined;
  const startedAt = performance.now();
  const plot = await createTablePlot(host, {
    checkboxes: true, rowColor: 'background',
    columns: {
      axisByColumn: {
        time: {
          columnKey: 'time', datetimeOriginNs: '1767225600000000000', datetimeOriginNsBigInt: 1_767_225_600_000_000_000n, domain: { max: rows, min: 0 },
          encodedScaleMs: 1000, epochNsValues: [], kind: 'datetime-ns', parameterName: 'time', title: 'Time',
        },
        zone: {
          categories: ZONES.map((value, encoded) => ({ encoded, label: value, value })), columnKey: 'zone', domain: { max: 2.5, min: -0.5 },
          kind: 'categorical', parameterName: 'zone', title: 'Zone',
        },
      },
      color, values: { a: y, b: x, c: y, d: x, id, time: id, zone },
    },
    spec: {
      columns: [
        { key: 'id', pinned: true },
        ...(look === 'elements' ? [{
          id: 'more', width: 60,
          render(element: HTMLElement, { sourceIndex }: { sourceIndex: number }) {
            const button = element.querySelector('button') ?? element.appendChild(document.createElement('button'));
            button.textContent = String(sourceIndex % 100);
          },
        }] : []),
        { key: 'time' }, { key: 'zone', width: 140 },
        ...['a', 'b', 'c', 'd'].map((key) => ({ bar: true, key, width: 140 })),
      ],
    },
  });
  const startupMs = performance.now() - startedAt;
  if (look === 'overview') plot.commands.showOverview();
  plot.on('metrics', ({ phase }) => { if (phase === 'render') shown.push(performance.now()); });
  const { rowHeight } = plot.commands.getLayout().viewport;
  const visible = 760 / rowHeight;
  // Up to 2,000 rows a second when it scrolls, and from all rows to a third of them in the overview.
  const view = (offset: number) => (look === 'overview'
    ? { rowHeight: rowHeight * (1 + offset * 10), top: rows * offset } : { top: Math.min(rows - visible, 7000 * offset) });
  return {
    commit: (offset: number) => plot.commands.setViewport(view(offset), 'scroll', 'commit'),
    move: (offset: number) => plot.commands.setViewport(view(offset), 'scroll', 'preview'),
    plot,
    startupMs,
    async sort() {
      const before = performance.now();
      await plot.commands.setSort([{ columnId: 'a', direction: 'descending' }]);
      return Math.round(performance.now() - before);
    },
  };
}

/** Moves a view like a drag for some seconds and counts the frames that appear. */
export async function measureInteraction({
  axes = 2, chart, distance = 0.2, lines = 1, look = chart === 'scatter' ? 'points' : 'text', motion = 'drag', renderer, rows, seconds = 3,
}: InteractionRequest) {
  const host = document.querySelector<HTMLElement>('#host')!;
  const { x, y, series } = { series: undefined, ...(chart === 'map' ? createTracks(rows, lines || 10_000) : createColumns(rows)) };
  // A table needs no names, and collecting garbage among so many values would take time.
  const ids = chart === 'table' ? [] : rows <= 25_000_000 ? new Array<string>(rows).fill('row')
    : new Proxy([] as string[], { get: (target, key) => (key === 'length' ? rows : typeof key === 'string' && /^\d+$/u.test(key) ? 'row' : Reflect.get(target, key)) });
  const shown: number[] = [];
  // Pictures that a scatter plot drew anew. In between it can move the last one.
  let drawn = 0;
  const mount = async () => {
    if (chart === 'table') return mountTable(host, { x, y }, rows, look, shown);
    if (chart === 'line' || chart === 'scatter') {
      const create = (chart === 'line' ? createLinePlot : createScatterPlot) as typeof createScatterPlot;
      const plot = await create(host, {
        axisMode: 'xy', mode: 'select', renderer, ...(chart === 'scatter' && look !== 'points' ? look === 'density' ? { overviewMode: look } : { visualizationMode: look as 'bubble' | 'heatmap' } : {}),
        onMetrics: ({ detail, phase }) => {
          // WebGPU reports a picture again once it knows how long the GPU took.
          if (phase === 'render' && !/"(?:cachedInteractionFrame|profileOnly)":true/u.test(detail ?? '')) drawn += 1;
        },
        columns: { ids, x, y: { y }, ...(lines > 1 ? { series: Uint16Array.from({ length: rows }, (_, row) => row % lines) } : {}) },
        spec: { plots: [{ id: 'y', label: 'Y', yKey: 'y' }], xLabel: 'X' },
        viewport: { x: range(0.1, 0.6), yByPlot: { y: unit } },
      });
      plot.on('viewportrender', () => shown.push(performance.now()));
      const view = (offset: number) => {
        const scale = motion === 'zoom' ? 1 - offset * 3 : 1;
        return { x: range(0.1 + offset, 0.6 * scale), yByPlot: { y: range(offset / 2, scale) } };
      };
      return {
        commit: (offset: number) => plot.commands.setViewport(view(offset), 'drag', 'commit'),
        move: (offset: number) => plot.commands.setViewport(view(offset), 'drag', 'preview'),
        plot,
      };
    }
    if (chart === 'map') {
      const layer = { opacity: 0.5, yKey: 'y' };
      const view = (offset: number) => ({ bearing: 0, center: { x: offset * 60, y: offset * 20 }, pitch: 0, zoom: motion === 'zoom' ? 4 + offset * 5 : 4 });
      const plot = await createMapPlot(host, {
        columns: { ids, series, x, y: { y } }, renderer, viewport: view(0),
        spec: { layers: [lines === 0 ? { ...layer, size: 1.5, type: 'point' } : { ...layer, type: 'line', width: 1 }] },
      });
      plot.on('viewportrender', () => shown.push(performance.now()));
      return {
        commit: (offset: number) => plot.commands.setViewport(view(offset), 'drag', 'commit'),
        move: (offset: number) => plot.commands.setViewport(view(offset), 'drag', 'preview'),
        plot,
      };
    }
    const metrics = (metric: object) => {
      if (('phase' in metric && metric.phase === 'render') || 'rendererRedrawMs' in metric) shown.push(performance.now());
    };
    if (chart === 'histogram') {
      const plot = await createHistogramPlot(host, {
        columns: { ids, valuesByParameter: { y } }, onMetrics: metrics, renderer,
        spec: {
          mode: 'histogram', parameters: [{ domain: unit, key: 'y', kind: 'numeric', label: 'Y' }],
          subplots: [{ id: 'y', label: 'Y', parameterKey: 'y' }],
        },
      });
      const axis = plot.commands.getDataViewport().subplotById.y!.y;
      const move = (offset: number) =>
        plot.commands.setViewport({ subplotById: { y: { x: range(0.1 + offset, 0.6), y: axis } } });
      return { commit: move, move, plot };
    }
    const plot = await createParallelPlot(host, {
      buffers: createParallelWebgpuBuffers(axes === 2 ? { axisOrder: ['x', 'y'], ids, valuesByAxis: { x, y } } : createAxes(x, y, axes, ids)), onMetrics: metrics, renderer,
    });
    const move = (phase: 'commit' | 'preview') => (offset: number) => plot.commands.setAxisViewports({ y: range(0.1 + offset, 0.6) }, { phase });
    return { commit: move('commit'), move: move('preview'), plot };
  };

  const startedAt = performance.now();
  const mounted = await mount();
  const { commit, move, plot } = mounted;
  if ('ready' in plot) await plot.ready;
  const startupMs = 'startupMs' in mounted ? mounted.startupMs : performance.now() - startedAt;
  const drain = async () => {
    const before = performance.now();
    if ('waitForGpuIdle' in plot) await (plot.waitForGpuIdle as () => Promise<void>)();
    for (const canvas of host.querySelectorAll('canvas')) {
      const gl = 'renderer' in plot && plot.renderer === 'webgl2' ? canvas.getContext('webgl2') : null;
      gl?.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    }
    return performance.now() - before;
  };
  try {
    await frame();
    await drain();
    shown.length = 0;
    drawn = 0;
    const from = performance.now();
    let ticks = 0;
    // Several drawings before the next frame of the screen are one picture.
    const pictures: number[] = [];
    while (performance.now() - from < seconds * 1000) {
      await frame();
      ticks += 1;
      if (shown.length > 0) pictures.push(shown.at(-1)!);
      shown.length = 0;
      move(distance * (0.5 - 0.5 * Math.cos((performance.now() - from) / 1000 * Math.PI)));
    }
    const drainMs = await drain();
    const elapsed = performance.now() - from;
    const drawnPerSecond = Math.round(drawn / elapsed * 1000);
    const gaps = pictures.slice(1).map((time, index) => time - pictures[index]!).sort((a, b) => a - b);
    const committedAt = performance.now();
    commit(0);
    await frame();
    await frame();
    await drain();
    return {
      chart, renderer: 'renderer' in plot ? plot.renderer : 'canvas2d', rows, ...(chart === 'table' || chart === 'scatter' ? { look } : {}),
      ...(chart === 'line' || chart === 'map' ? { lines } : {}), ...(chart === 'parallel' ? { axes } : {}), ...(motion === 'zoom' ? { motion } : {}),
      framesPerSecond: Math.round(pictures.length / elapsed * 1000),
      ...(chart === 'scatter' ? { drawnPerSecond } : {}),
      browserFramesPerSecond: Math.round(ticks / elapsed * 1000),
      gapP95Ms: Math.round(gaps[Math.floor(gaps.length * 0.95)] ?? elapsed),
      drainMs: Math.round(drainMs),
      endMs: Math.round(performance.now() - committedAt),
      startupMs: Math.round(startupMs),
      ...('sort' in mounted ? { sortMs: await mounted.sort() } : {}),
      ...('fallbackReason' in plot && plot.fallbackReason !== undefined ? { fallbackReason: plot.fallbackReason } : {}),
      ...('getDiagnostics' in plot ? { diagnostics: plot.getDiagnostics() } : {}),
    };
  } finally {
    plot.dispose();
  }
}
