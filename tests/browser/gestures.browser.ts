import {
  createDefaultHistogramBindings, createDefaultParallelAxes, createDefaultParallelBindings, createDefaultScatterBindings,
  createDefaultLineBindings, createDefaultMapBindings, createHistogramPlot, createLinePlot, createMapPlot, createParallelClientDataView,
  createParallelDomBrushHitTest, createParallelPlot,
  createParallelPlotBuffers, createScatterPlot,
  type HistogramGestureMap, type MapGestureMap, type ParallelGestureMap, type PlotGestureEvent, type ScatterGestureMap,
} from '@matthiaslettl/m-charts/plots';

const host = document.getElementById('host')!;
const count = 441;
const grid = Array.from({ length: count }, (_, index) => ({ x: (index % 21) / 20, y: Math.floor(index / 21) / 20 }));
const ids = grid.map((_, index) => `p${index}`);
const x = Float32Array.from(grid, (point) => point.x);
const y = Float32Array.from(grid, (point) => point.y);
const domain = { max: 1, min: 0 };

export type Kind = 'histogram' | 'line' | 'map' | 'parallel' | 'scatter';
interface Options {
  gestures?: HistogramGestureMap & ParallelGestureMap & ScatterGestureMap;
  pageScroll?: boolean;
  referenceLine?: number;
}
let log: string[] = [];
let view: () => Record<'x' | 'y', { max: number; min: number }>;
let dispose = () => {};
export let inspecting = () => false;
const report = ({ delta, gesture, phase, plotId, scale }: PlotGestureEvent) => {
  log.push([gesture, phase, plotId, scale && scale.toFixed(1), delta && delta.y].filter((part) => part != null).join(' '));
};

export async function open(kind: Kind, options: Options = {}): Promise<void> {
  log = [];
  const renderer = 'webgl2';
  if (kind === 'line' || kind === 'scatter') {
    // Both have the events that the tests read.
    const create = (kind === 'line' ? createLinePlot : createScatterPlot) as typeof createScatterPlot;
    const plot = await create(host, {
      axisMode: 'xy', columns: { ids, x, xKey: 'x', y: { y } }, mode: 'zoom', renderer,
      ...(options.referenceLine !== undefined && {
        referenceLines: [{ axis: 'x', draggable: true, id: 'line', value: options.referenceLine }],
      }),
      spec: { plots: [{ id: 'y', label: 'Y', yKey: 'y' }], xLabel: 'X' }, viewport: { x: domain, yByPlot: { y: domain } },
    });
    const createBindings = (kind === 'line' ? createDefaultLineBindings : createDefaultScatterBindings) as typeof createDefaultScatterBindings;
    plot.use(createBindings({ ...options, referenceLineGestures: options.referenceLine !== undefined && {} }));
    plot.on('gesture', report);
    plot.on('hoverchange', (hover) => log.push(hover === null ? 'hide' : 'show'));
    plot.on('selectionchange', ({ selectedCount }) => log.push(`select ${selectedCount > 0}`));
    plot.on('viewportundorequest', () => log.push('undo'));
    plot.on('brushcommit', ({ cssGeometry, defaultAction }) => {
      if (defaultAction === 'select') log.push(String(cssGeometry?.shape));
    });
    plot.on('viewportchange', ({ phase }) => log.push(`view ${phase}`));
    plot.on('brushcancel', () => log.push('cancel'));
    plot.on('referencelinechange', ({ phase, value }) => log.push(`line ${phase} ${value.toFixed(2)}`));
    plot.on('referencelinehoverchange', (hover) => log.push(hover?.detailsVisible ? 'line details' : 'line hide'));
    if (options.referenceLine !== undefined) {
      plot.on('cursorchange', ({ cursor }) => cursor === 'default' && log.push('cursor default'));
    }
    view = () => {
      const { viewport } = plot.commands.getStateSnapshot();
      return { x: viewport.x, y: viewport.yByPlot.y! };
    };
    dispose = () => plot.dispose();
  } else if (kind === 'histogram') {
    const plot = await createHistogramPlot(host, {
      binSizes: [], columns: { ids, sourceIndex: Uint32Array.from(ids.keys()), valuesByParameter: { x } }, renderer,
      spec: { mode: 'histogram', parameters: [{ domain, key: 'x', kind: 'numeric', label: 'X' }], subplots: [{ id: 'x', label: 'X', parameterKey: 'x' }] },
    });
    plot.use(createDefaultHistogramBindings(options));
    plot.on('gesture', report);
    plot.on('hoverchange', (hover) => log.push(hover === null ? 'hide' : 'show'));
    plot.on('selectionchange', ({ selectedBinCount }) => log.push(`select ${selectedBinCount > 0}`));
    plot.on('viewportundorequest', () => log.push('undo'));
    plot.on('brushcommit', ({ cssGeometry, defaultAction }) => {
      if (defaultAction === 'select') log.push(String(cssGeometry?.shape));
    });
    plot.on('viewportchange', ({ phase }) => log.push(`view ${phase}`));
    plot.on('brushcancel', () => log.push('cancel'));
    view = () => plot.commands.getStateSnapshot().viewport.subplotById.x!;
    dispose = () => plot.dispose();
  } else if (kind === 'map') {
    const plot = await createMapPlot(host, {
      columns: { ids, x, y: { y } }, renderer, spec: { layers: [{ type: 'point', yKey: 'y' }] }, viewport: { x: domain, y: domain },
    });
    plot.use(createDefaultMapBindings({ ...options, gestures: options.gestures as MapGestureMap }));
    plot.on('gesture', report);
    plot.on('hoverchange', (hover) => log.push(hover === null ? 'hide' : 'show'));
    plot.on('selectionchange', ({ selectedCount }) => log.push(`select ${selectedCount > 0}`));
    plot.on('viewportundorequest', () => log.push('undo'));
    plot.on('brushcommit', ({ cssGeometry, defaultAction }) => {
      if (defaultAction === 'select') log.push(String(cssGeometry?.shape));
    });
    plot.on('viewportchange', ({ phase }) => log.push(`view ${phase}`));
    plot.on('brushcancel', () => log.push('cancel'));
    view = () => plot.commands.getVisibleBounds()!;
    dispose = () => plot.dispose();
  } else {
    const buffers = createParallelPlotBuffers({ axisOrder: ['x', 'y'], ids, valuesByAxis: { x, y } });
    const plot = await createParallelPlot(host, {
      buffers, clientView: { view: createParallelClientDataView({ buffers }) }, renderer, selectedVisualUpdateDelayMs: 0,
    });
    plot.use(createDefaultParallelAxes());
    plot.use(createDefaultParallelBindings({ ...options, brushHitTest: createParallelDomBrushHitTest() }));
    plot.on('gesture', report);
    plot.on('inspectionchange', ({ inspection }) => log.push(inspection === null ? 'hide' : 'show'));
    plot.on('brushcommit', ({ activeBrushes }) => log.push(`select ${activeBrushes.length}`));
    plot.on('brushcancel', () => log.push('cancel'));
    plot.on('axisviewportpreview', () => log.push('view preview'));
    plot.on('axisviewportchange', ({ reason }) => log.push(reason === 'undo' ? 'undo' : 'view commit'));
    view = () => {
      const { axisViewports } = plot.commands.getStateSnapshot();
      return { x: axisViewports.x ?? domain, y: axisViewports.y ?? domain };
    };
    inspecting = () => plot.commands.getStateSnapshot().inspection !== null;
    dispose = () => plot.dispose();
  }
}

/** Events since the last call, previews only once in a row, and the visible ranges. */
export async function read() {
  await new Promise((resolve) => setTimeout(resolve, 60));
  const events = log.filter((entry, index) => entry !== log[index - 1] || !entry.includes('preview'));
  log = [];
  return { events, view: view() };
}

export function close(): void {
  dispose();
}
