import assert from 'node:assert/strict';

import { createFastScatterClientDataView } from '../../packages/m-charts/src/m-scatter/core/clientView.ts';
import { withScatterXOrder } from '../../packages/m-charts/src/m-scatter/core/xOrder.ts';
import { createFastScatterPlot } from '../../packages/m-charts/src/m-scatter/engine/index.ts';
import { createFastScatterEngine } from '../../packages/m-charts/src/m-scatter/engine/createScatterEngine.ts';
import { appendXyEngineData } from '../../packages/m-charts/src/xy-plot/engine/createXyEngine.ts';
import type {
  FastScatterEngineRendererLifecycleHandlers,
  FastScatterPlotOptions,
  FastScatterRendererFactory,
  FastScatterRendererLike,
} from '../../packages/m-charts/src/m-scatter/engine/index.ts';
import type {
  FastScatterEasterEggPlaybackOptions,
  FastScatterAggregationSet,
  FastScatterMetricsEvent,
  FastScatterViewport,
} from '../../packages/m-charts/src/m-scatter/core/index.ts';
import {
  FAST_SCATTER_SHAPE_CODES,
  axisToPixel,
  buildFastScatterBubbleAggregation,
  buildFastScatterHeatmapAggregation,
} from '../../packages/m-charts/src/m-scatter/core/index.ts';

interface ListenerRecord {
  listener: EventListener;
  type: string;
}

class FakeClassList {
  constructor(private readonly element: FakeElement) {}

  add(...tokens: string[]): void {
    const current = new Set(this.element.className.split(/\s+/).filter(Boolean));
    for (const token of tokens) {
      current.add(token);
    }
    this.element.className = [...current].join(' ');
  }
}

class FakeElement {
  readonly children: FakeElement[] = [];
  readonly classList = new FakeClassList(this);
  readonly dataset: Record<string, string> = {};
  readonly listeners: ListenerRecord[] = [];
  readonly ownerDocument: FakeDocument;
  readonly style: Record<string, string> = {};
  className = '';
  parentElement: FakeElement | null = null;
  private rect = { height: 0, width: 0 };

  constructor(ownerDocument: FakeDocument) {
    this.ownerDocument = ownerDocument;
  }

  addEventListener(type: string, listener: EventListener): void {
    this.listeners.push({ listener, type });
  }

  append(...children: FakeElement[]): void {
    for (const child of children) {
      child.parentElement = this;
      this.children.push(child);
    }
  }

  dispatchEvent(event: Event): boolean {
    for (const record of this.listeners.filter((item) => item.type === event.type)) {
      record.listener(event);
    }
    return !event.defaultPrevented;
  }

  getBoundingClientRect(): DOMRect {
    return {
      bottom: this.rect.height,
      height: this.rect.height,
      left: 0,
      right: this.rect.width,
      top: 0,
      width: this.rect.width,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    };
  }

  remove(): void {
    if (this.parentElement === null) {
      return;
    }
    const index = this.parentElement.children.indexOf(this);
    if (index >= 0) {
      this.parentElement.children.splice(index, 1);
    }
    this.parentElement = null;
  }

  removeEventListener(type: string, listener: EventListener): void {
    const index = this.listeners.findIndex(
      (record) => record.type === type && record.listener === listener,
    );
    if (index >= 0) {
      this.listeners.splice(index, 1);
    }
  }

  setAttribute(name: string, value: string): void {
    if (name === 'aria-label') {
      this.dataset.ariaLabel = value;
    }
  }

  setRect(width: number, height: number): void {
    this.rect = { height, width };
  }
}

class FakeCanvasElement extends FakeElement {
  height = 0;
  width = 0;
}

class FakeDocument {
  createElement(tagName: string): FakeElement {
    return tagName === 'canvas'
      ? new FakeCanvasElement(this)
      : new FakeElement(this);
  }
}

class MockRenderer implements FastScatterRendererLike {
  aggregation: FastScatterAggregationSet | null = null;
  readonly metrics: FastScatterMetricsEvent[] = [];
  readonly easterEggRequests: FastScatterEasterEggPlaybackOptions[] = [];
  readonly resizes: Array<{ dpr: number; height: number; width: number }> = [];
  readonly updates: unknown[] = [];
  disposed = false;
  renderedPointIndices: ReadonlySet<number> | null = null;
  renderCount = 0;

  constructor(private readonly emitMetrics: (metrics: FastScatterMetricsEvent) => void) {}

  dispose(): void {
    this.disposed = true;
    this.emitMetrics({ at: performance.now(), phase: 'dispose' });
  }

  getAggregation(): FastScatterAggregationSet | null {
    return this.aggregation;
  }

  isPointRendered(pointIndex: number): boolean {
    return this.renderedPointIndices?.has(pointIndex) ?? true;
  }

  playEasterEgg(options: FastScatterEasterEggPlaybackOptions = {}): boolean {
    if (this.disposed) {
      return false;
    }
    this.easterEggRequests.push(options);
    return true;
  }

  render(): void {
    if (this.disposed) {
      return;
    }
    this.renderCount += 1;
    const metrics: FastScatterMetricsEvent = {
      at: performance.now(),
      drawCalls: 1,
      phase: 'render',
    };
    this.metrics.push(metrics);
    this.emitMetrics(metrics);
  }

  resize(width: number, height: number, dpr: number): void {
    if (this.disposed) {
      return;
    }
    this.resizes.push({ dpr, height, width });
  }

  update(options: unknown): void {
    if (this.disposed) {
      return;
    }
    this.updates.push(options);
  }
}

function installDomGlobals(): FakeDocument {
  const document = new FakeDocument();
  Object.assign(globalThis, {
    devicePixelRatio: 2,
    document,
    window: {
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  });
  return document;
}

function createOptions(
  rendererFactory: FastScatterRendererFactory,
): FastScatterPlotOptions {
  return {
    axisMode: 'xy',
    columns: {
      axisByColumn: {
        x: {
          columnKey: 'x',
          kind: 'numeric',
          parameterName: 'x',
          source: { fieldKey: 'x_ms', tableKey: 'samples' },
          title: 'X',
        },
        y: {
          categories: [
            { encoded: 2, label: 'Two', value: 'two' },
            { encoded: 3, label: 'Three', value: 'three' },
          ],
          columnKey: 'y',
          kind: 'categorical',
          parameterName: 'y',
          source: { datasetKey: 'demo', fieldKey: 'phase', tableKey: 'samples' },
          title: 'Y',
        },
      },
      ids: ['a', 'b'],
      recordIdentityBySourceIndex: [
        { id: 'a', sourceIndex: 0, table: 'samples-a', tableKey: 'samples-a' },
        { id: 'b', sourceIndex: 1, table: 'samples-b', tableKey: 'samples-b' },
      ],
      tableBySourceIndex: ['samples-a', 'samples-b'],
      x: new Float32Array([0, 1]),
      xKey: 'x',
      y: { y: new Float32Array([2, 3]) },
    },
    mode: 'zoom',
    rendererFactory,
    spec: {
      plots: [{ id: 'plot-y', label: 'Y', yKey: 'y' }],
      xLabel: 'X',
    },
    viewport: createViewport(0, 1),
  };
}

function createViewport(min: number, max: number): FastScatterViewport {
  return {
    x: { max, min },
    yByPlot: { 'plot-y': { max, min } },
  };
}

const document = installDomGlobals();
const host = new FakeElement(document);
host.style.position = '';
host.setRect(320, 180);
const renderers: MockRenderer[] = [];
const rendererFactory: FastScatterRendererFactory = (rendererOptions) => {
  const renderer = new MockRenderer(rendererOptions.onMetrics ?? (() => {}));
  renderers.push(renderer);
  return renderer;
};

const plot = createFastScatterPlot(
  host as unknown as HTMLElement,
  createOptions(rendererFactory),
);

assert.equal(host.children.length, 2);
assert.equal(host.style.position, 'relative');
assert.equal(plot.canvas, host.children[0] as unknown as HTMLCanvasElement);
assert.equal(plot.overlayElement, host.children[1] as unknown as HTMLDivElement);
assert.equal(renderers.length, 1);
assert.deepEqual(renderers[0]!.resizes, [{ dpr: 2, height: 180, width: 320 }]);

const renderStates: string[] = [];
const metricsPhases: string[] = [];
plot.on('renderstate', (event) => renderStates.push(event.state));
plot.on('metrics', (event) => metricsPhases.push(event.phase));

plot.commands.render();
assert.equal(renderers[0]!.renderCount, 1);
assert.deepEqual(renderStates, []);
assert.deepEqual(metricsPhases, ['render']);

const nextViewport = createViewport(0.25, 0.75);
let viewportEventReason = '';
let viewportEventPhase = '';
plot.on('viewportchange', (event) => {
  viewportEventPhase = event.phase;
  viewportEventReason = event.reason;
  assert.deepEqual(event.viewport, nextViewport);
});
plot.commands.setViewport(nextViewport);
assert.equal(viewportEventReason, 'programmatic');
assert.equal(viewportEventPhase, 'commit');
assert.deepEqual(renderers[0]!.updates.at(-1), { viewport: nextViewport });
assert.deepEqual(plot.commands.getStateSnapshot().viewport, nextViewport);

plot.commands.setHoverSourceIndex(1);
assert.deepEqual(renderers[0]!.updates.at(-1), { hoverSourceIndex: 1 });
assert.equal(plot.commands.getStateSnapshot().hoverSourceIndex, 1);
const hoverEvents: Array<number | null> = [];
const hoverSources: Array<string | null> = [];
const hoverTables: Array<string | null> = [];
let lastHoverEvent: Parameters<NonNullable<FastScatterPlotOptions['onHoverChange']>>[0] | null = null;
plot.on('hoverchange', (hover) => {
  lastHoverEvent = hover;
  hoverEvents.push(hover?.point.sourceIndex ?? null);
  hoverSources.push(hover?.source ?? null);
  hoverTables.push(hover?.point.record?.table ?? null);
});
plot.update({ hoverSourceIndex: 0 });
assert.equal(renderers[0]!.updates.at(-1)?.hoverSourceIndex, 0);
assert.equal(plot.commands.getStateSnapshot().hoverSourceIndex, 0);
assert.deepEqual(hoverEvents, []);
plot.commands.clearHover();
assert.deepEqual(renderers[0]!.updates.at(-1), { hoverSourceIndex: null });
assert.equal(plot.commands.getStateSnapshot().hoverSourceIndex, null);
assert.deepEqual(hoverEvents, [null]);
plot.commands.setHoverSourceIndex(1);
assert.deepEqual(renderers[0]!.updates.at(-1), { hoverSourceIndex: 1 });
assert.equal(plot.commands.getStateSnapshot().hoverSourceIndex, 1);
assert.deepEqual(hoverEvents, [null, 1]);
assert.deepEqual(hoverSources, [null, 'programmatic']);
assert.deepEqual(hoverTables, [null, 'samples-b']);
assert.equal(plot.commands.playEasterEgg({ holdDurationMs: 12, word: 'Future' }), true);
assert.deepEqual(renderers[0]!.easterEggRequests, [{ holdDurationMs: 12, word: 'Future' }]);
const measurementReference = lastHoverEvent;
assert.equal(measurementReference?.point.record?.tableKey, 'samples-b');
plot.commands.setMeasurement(
  measurementReference === null
    ? null
    : {
        current: {
          ...measurementReference.point,
          canvasPoint: measurementReference.canvasPoint,
        },
        reference: {
          ...measurementReference.point,
          canvasPoint: measurementReference.canvasPoint,
        },
      },
);
assert.equal(
  plot.commands.getStateSnapshot().measurement?.reference.record?.table,
  'samples-b',
);
plot.commands.setMeasurement(null);
plot.commands.setHoverSourceIndex(1);
assert.deepEqual(hoverEvents, [null, 1]);
plot.commands.setHoverSourceIndex(100);
assert.deepEqual(renderers[0]!.updates.at(-1), { hoverSourceIndex: null });
assert.equal(plot.commands.getStateSnapshot().hoverSourceIndex, null);
assert.deepEqual(hoverEvents, [null, 1, null]);
assert.equal(plot.commands.getStateSnapshot().selectedSourceIndices.length, 0);
const selectedSourceIndices = new Uint32Array([1]);
plot.update({ selectedSourceIndices });
assert.equal(plot.commands.getStateSnapshot().selectedSourceIndices, selectedSourceIndices);
assert.deepEqual(plot.commands.getStateSnapshot().selectionFilters, []);
plot.commands.clearSelection();
assert.equal(plot.commands.getStateSnapshot().selectedSourceIndices.length, 0);
const rectangleFilterSelection = plot.commands.selectRectangle({
  bounds: {
    x: { max: 0.25, min: 0 },
    y: { max: 2.25, min: 1.75 },
    yKey: 'y',
  },
  plotId: 'plot-y',
});
assert.equal(rectangleFilterSelection?.filters.length, 1);
plot.update({ selectedSourceIndices: rectangleFilterSelection!.sourceIndices });
assert.equal(plot.commands.getStateSnapshot().selectionFilters.length, 1);
assert.deepEqual(rectangleFilterSelection?.filters[0], {
  dimensions: [
    {
      axis: 'x',
      parameterKey: 'x',
      range: { max: 0.25, min: 0 },
      source: { fieldKey: 'x_ms', tableKey: 'samples' },
      valueType: 'numeric',
    },
    {
      axis: 'y',
      parameterKey: 'y',
      range: { max: 2.25, min: 1.75 },
      source: { datasetKey: 'demo', fieldKey: 'phase', tableKey: 'samples' },
      valueType: 'categorical',
      values: [{ encoded: 2, label: 'Two', value: 'two' }],
    },
  ],
  parameterKey: 'y',
  plotId: 'plot-y',
  ranges: {
    parameter: { max: 2.25, min: 1.75 },
    x: { max: 0.25, min: 0 },
    y: { max: 2.25, min: 1.75 },
  },
  shape: 'rectangle',
  source: { datasetKey: 'demo', fieldKey: 'phase', tableKey: 'samples' },
  yKey: 'y',
});
const appendedRectangleFilterSelection = plot.commands.selectRectangle({
  bounds: {
    x: { max: 1, min: 0.75 },
    y: { max: 3.25, min: 2.75 },
    yKey: 'y',
  },
  kind: 'append',
  plotId: 'plot-y',
});
assert.equal(appendedRectangleFilterSelection?.filters.length, 2);
assert.deepEqual(appendedRectangleFilterSelection?.filters.map((filter) => filter.ranges.x), [
  { max: 0.25, min: 0 },
  { max: 1, min: 0.75 },
]);
assert.equal(plot.commands.getStateSnapshot().selectionFilters.length, 2);
plot.update({ selectedSourceIndices: appendedRectangleFilterSelection!.sourceIndices });
assert.equal(plot.commands.getStateSnapshot().selectionFilters.length, 2);
plot.update({ selectedSourceIndices: new Uint32Array([0]) });
assert.deepEqual(plot.commands.getStateSnapshot().selectionFilters, []);
plot.commands.clearSelection();

const aggregateHost = new FakeElement(document);
aggregateHost.setRect(240, 200);
const aggregateRenderers: MockRenderer[] = [];
const aggregateRendererFactory: FastScatterRendererFactory = (rendererOptions) => {
  const renderer = new MockRenderer(rendererOptions.onMetrics ?? (() => {}));
  aggregateRenderers.push(renderer);
  return renderer;
};
const aggregateOptions: FastScatterPlotOptions = {
  ...createOptions(aggregateRendererFactory),
  columns: {
    ids: ['agg-0', 'agg-1'],
    x: new Float64Array([0.5, 0.5]),
    y: { y: new Float64Array([0.5, 0.5]) },
  },
  mode: 'hover',
  viewport: createViewport(0, 1),
  visualizationMode: 'bubble',
};
const aggregatePlot = createFastScatterPlot(
  aggregateHost as unknown as HTMLElement,
  aggregateOptions,
);
const aggregatePlotRect = aggregatePlot.commands.getPlotRectAtPoint(120, 80);
assert.notEqual(aggregatePlotRect, null);
const aggregatePointer = {
  xCssPx: aggregatePlotRect!.xCssPx + aggregatePlotRect!.widthCssPx / 2,
  yCssPx: aggregatePlotRect!.yCssPx + aggregatePlotRect!.heightCssPx / 2,
};
const aggregateHoverEvents: Array<ReturnType<typeof aggregatePlot.commands.hoverAtPoint>> = [];
aggregatePlot.on('hoverchange', (hover) => {
  aggregateHoverEvents.push(hover);
});

aggregateRenderers[0]!.aggregation = null;
aggregateRenderers[0]!.renderedPointIndices = new Set([1]);
const sampledPointHover = aggregatePlot.commands.hoverAtPoint({
  pointerCssX: aggregatePointer.xCssPx,
  pointerCssY: aggregatePointer.yCssPx,
  source: 'shift-hover',
});
assert.equal(sampledPointHover?.point.sourceIndex, 1);
aggregateRenderers[0]!.renderedPointIndices = null;
const pointHover = aggregatePlot.commands.hoverAtPoint({
  pointerCssX: aggregatePointer.xCssPx,
  pointerCssY: aggregatePointer.yCssPx,
  source: 'shift-hover',
});
assert.equal(pointHover?.point.sourceIndex, 0);
assert.equal(pointHover?.aggregate, undefined);

aggregateRenderers[0]!.aggregation = buildFastScatterBubbleAggregation(
  aggregateOptions.columns,
  {
    mode: 'bubble',
    subplots: [
      {
        plotHeightPx: aggregatePlotRect!.heightCssPx,
        plotId: 'plot-y',
        plotWidthPx: aggregatePlotRect!.widthCssPx,
        yKey: 'y',
        yRange: aggregateOptions.viewport.yByPlot['plot-y']!,
      },
    ],
    xRange: aggregateOptions.viewport.x,
  },
);
const bubbleHover = aggregatePlot.commands.hoverAtPoint({
  pointerCssX: aggregatePointer.xCssPx,
  pointerCssY: aggregatePointer.yCssPx,
  source: 'shift-hover',
});

assert.equal(bubbleHover?.point.sourceIndex, pointHover?.point.sourceIndex);
assert.equal(bubbleHover?.aggregate?.kind, 'bubble');
assert.equal(bubbleHover?.aggregate?.count, 2);
assert.equal(aggregateHoverEvents.length, 3);
assert.equal(aggregateHoverEvents.at(-1)?.aggregate?.kind, 'bubble');
assert.equal(aggregateHoverEvents.at(-1)?.aggregate?.count, 2);
assert.deepEqual(aggregateRenderers[0]!.updates.at(-1), { hoverSourceIndex: 0 });

// A renderer can keep the counts of the last heat map. While points or bubbles show, a shape selects points and not cells.
{
  const unit = { max: 1, min: 0 };
  const rows = { ids: ['0', '1'], x: Float64Array.of(0.1, 0.4), y: { y: Float64Array.of(0.1, 0.4) } };
  const heatmap = buildFastScatterHeatmapAggregation(rows, {
    heatBinPx: 100, mode: 'heatmap', subplots: [{ plotHeightPx: 100, plotId: 'plot-y', plotWidthPx: 100, yKey: 'y', yRange: unit }], xRange: unit,
  });
  const modeRenderer: MockRenderer & { completeAggregation?: () => void } = new MockRenderer(() => {});
  const modePlot = createFastScatterPlot(aggregateHost as unknown as HTMLElement, {
    ...aggregateOptions, columns: rows, mode: 'select', visualizationMode: 'heatmap',
    rendererFactory: () => Object.assign(modeRenderer, { aggregation: heatmap }),
  });
  const select = (max: number) => [...modePlot.commands.selectRectangle({ bounds: { x: { max, min: 0 }, y: unit }, plotId: 'plot-y' })!.sourceIndices];
  assert.deepEqual([select(0.2), select(0.6)], [[], [0, 1]]);
  for (const visualizationMode of ['points', 'bubble'] as const) {
    modePlot.update({ visualizationMode });
    assert.deepEqual([select(0.2), modePlot.commands.getAggregation(), modePlot.commands.getRenderSnapshot().aggregation], [[0], null, null]);
  }
  // A shape does not wait for counts that belong to an earlier filter.
  modePlot.update({ visualizationMode: 'heatmap' });
  modeRenderer.completeAggregation = () => {
    modeRenderer.aggregation = buildFastScatterHeatmapAggregation({ ...rows, activeMask: Uint32Array.of(0b10) }, {
      heatBinPx: 100, mode: 'heatmap', subplots: [{ plotHeightPx: 100, plotId: 'plot-y', plotWidthPx: 100, yKey: 'y', yRange: unit }], xRange: unit,
    });
  };
  assert.deepEqual(select(0.6), [1]);
  modePlot.dispose();
}

aggregatePlot.update({ visualizationMode: 'points' });
const pointModeHover = aggregatePlot.commands.hoverAtPoint({
  pointerCssX: aggregatePointer.xCssPx,
  pointerCssY: aggregatePointer.yCssPx,
  source: 'shift-hover',
});
assert.equal(pointModeHover?.point.sourceIndex, pointHover?.point.sourceIndex);
assert.equal(pointModeHover?.aggregate, undefined);
assert.equal(aggregateHoverEvents.length, 4);
assert.equal(aggregateHoverEvents.at(-1)?.aggregate, undefined);

aggregatePlot.dispose();

const activePlotEvents: Array<{ next: string | null; previous: string | null; reason: string }> =
  [];
plot.commands.setActivePlot(null);
plot.on('activeplotchange', (event) => {
  activePlotEvents.push({
    next: event.plotId,
    previous: event.previousPlotId,
    reason: event.reason,
  });
});
plot.commands.setActivePlot('plot-y', 'pointer');
plot.commands.setActivePlot('plot-y', 'pointer');
assert.deepEqual(activePlotEvents, [
  { next: 'plot-y', previous: null, reason: 'pointer' },
]);

const cursorEvents: Array<{ cursor: string; previous: string; reason: string }> = [];
plot.on('cursorchange', (event) => {
  cursorEvents.push({
    cursor: event.cursor,
    previous: event.previousCursor,
    reason: event.reason,
  });
});
plot.commands.setCursorState('crosshair', 'binding');
plot.commands.setCursorState('crosshair', 'binding');
assert.deepEqual(cursorEvents, [
  { cursor: 'crosshair', previous: 'default', reason: 'binding' },
]);

const overlayEvents: Array<{ count: number; reason: string }> = [];
plot.on('overlaychange', (event) => {
  overlayEvents.push({ count: event.overlays.length, reason: event.reason });
});
plot.commands.setOverlays([
  {
    id: 'zoom-preview',
    kind: 'rectangle-zoom',
    plotId: 'plot-y',
    rect: { heightCssPx: 40, widthCssPx: 50, xCssPx: 10, yCssPx: 20 },
  },
  {
    anchor: { xCssPx: 32, yCssPx: 48 },
    id: 'tooltip',
    kind: 'cursor-tooltip',
    sourceIndex: 1,
  },
]);
assert.equal(plot.commands.getOverlays().length, 3);
plot.commands.clearOverlays('rectangle-zoom');
assert.equal(plot.commands.getOverlays().length, 2);
plot.commands.clearOverlays();
assert.equal(plot.commands.getOverlays().length, 0);
assert.deepEqual(overlayEvents, [
  { count: 3, reason: 'set' },
  { count: 2, reason: 'clear' },
  { count: 0, reason: 'clear' },
]);

const adjustEvents: string[] = [];
plot.on('pointsizeadjustrequest', (event) => {
  adjustEvents.push(`point:${event.delta}:${event.mode}:${event.source}`);
});
plot.on('heatmapbinsizeadjustrequest', (event) => {
  adjustEvents.push(`heatmap:${event.delta}:${event.heatmapBinSizePx}:${event.source}`);
});
plot.on('viewportundorequest', (event) => {
  adjustEvents.push(`undo:${event.source}`);
});
plot.commands.requestPointSizeAdjust({ delta: 1, source: 'wheel' });
plot.commands.requestHeatmapBinSizeAdjust({ delta: -2, heatmapBinSizePx: 16 });
plot.commands.requestViewportUndo('keyboard');
assert.deepEqual(adjustEvents, [
  'point:1:points:wheel',
  'heatmap:-2:16:command',
  'undo:keyboard',
]);

const snapshot = plot.commands.getStateSnapshot();
assert.equal(snapshot.activePlotId, 'plot-y');
assert.equal(snapshot.cursor, 'crosshair');
assert.equal(snapshot.render.renderState, 'ready');

const markerHost = new FakeElement(document);
markerHost.setRect(360, 240);
const markerColumns = {
  ids: ['marker-0', 'marker-1'],
  x: new Float64Array([0.25, 0.75]),
  rotation: new Float32Array([0, (Math.PI * 3) / 2]),
  shape: new Uint8Array([
    FAST_SCATTER_SHAPE_CODES.circle,
    FAST_SCATTER_SHAPE_CODES.pin,
  ]),
  size: new Float32Array([4, 10]),
  sourceIndex: new Uint32Array([1, 0]),
  y: {
    y: new Float64Array([0.5, 0.75]),
    z: new Float64Array([0.25, Number.NaN]),
  },
};
const markerPlot = createFastScatterPlot(
  markerHost as unknown as HTMLElement,
  {
    ...createOptions((rendererOptions) => new MockRenderer(rendererOptions.onMetrics ?? (() => {}))),
    columns: markerColumns,
    spec: {
      plots: [
        { id: 'plot-y', label: 'Y', yKey: 'y' },
        { id: 'plot-z', label: 'Z', yKey: 'z' },
      ],
      xLabel: 'X',
    },
    viewport: {
      x: { max: 1, min: 0 },
      yByPlot: {
        'plot-y': { max: 1, min: 0 },
        'plot-z': { max: 1, min: 0 },
      },
    },
    visualizationMode: 'points',
  },
);
assert.equal(markerPlot.commands.togglePointMarker({ sourceIndex: 0 }), true);
assert.deepEqual(markerPlot.commands.getStateSnapshot().pointMarkerSourceIndices, [0]);
assert.equal(
  markerPlot.commands.getOverlays().filter((overlay) => overlay.kind === 'point-marker').length,
  1,
);
const firstMarker = markerPlot.commands
  .getOverlays()
  .find((overlay) => overlay.kind === 'point-marker');
assert.equal(firstMarker?.sourceIndex, 0);
assert.equal(firstMarker?.plotId, 'plot-y');
assert.equal(firstMarker?.label, '0.75');
const markerPlotRect = markerPlot.commands.getPlotRectAtPoint(
  firstMarker?.line.xCssPx ?? 0,
  firstMarker?.point.yCssPx ?? 0,
);
assert.notEqual(markerPlotRect, null);
const markerDataX = axisToPixel(
  0.75,
  markerPlot.commands.getStateSnapshot().viewport.x,
  markerPlotRect!.xCssPx,
  markerPlotRect!.xCssPx + markerPlotRect!.widthCssPx,
);
assert.ok(
  firstMarker !== undefined && firstMarker.line.xCssPx > markerDataX,
  'pin marker should align to the visual center to the right of the data anchor',
);
const firstMarkerX = firstMarker?.line.xCssPx;
// Both names of the rotation place the marker.
const { rotation: markerRotation, ...unrotatedColumns } = markerColumns;
markerPlot.update({ columns: { ...unrotatedColumns, rotationRadians: markerRotation } });
assert.equal(markerPlot.commands.getOverlays().find((overlay) => overlay.kind === 'point-marker')?.line.xCssPx, firstMarkerX);
markerPlot.commands.setViewport(
  {
    x: { max: 0.5, min: 0 },
    yByPlot: {
      'plot-y': { max: 1, min: 0 },
      'plot-z': { max: 1, min: 0 },
    },
  },
  'programmatic',
);
const movedMarker = markerPlot.commands
  .getOverlays()
  .find((overlay) => overlay.kind === 'point-marker');
assert.notEqual(movedMarker?.line.xCssPx, firstMarkerX);
assert.equal(markerPlot.commands.togglePointMarker({ sourceIndex: 0 }), false);
assert.deepEqual(markerPlot.commands.getStateSnapshot().pointMarkerSourceIndices, []);
assert.equal(
  markerPlot.commands.getOverlays().some((overlay) => overlay.kind === 'point-marker'),
  false,
);
markerPlot.update({ visualizationMode: 'heatmap' });
assert.equal(markerPlot.commands.togglePointMarker({ sourceIndex: 1 }), false);
assert.deepEqual(markerPlot.commands.getStateSnapshot().pointMarkerSourceIndices, []);
markerPlot.dispose();

const referenceHost = new FakeElement(document);
referenceHost.setRect(480, 280);
let referenceRenderer: MockRenderer | null = null;
const referencePlot = createFastScatterPlot(
  referenceHost as unknown as HTMLElement,
  {
    ...createOptions((rendererOptions) => {
      referenceRenderer = new MockRenderer(rendererOptions.onMetrics ?? (() => {}));
      return referenceRenderer;
    }),
    referenceLines: [
      {
        axis: 'x',
        draggable: true,
        id: 'threshold',
        label: 'Threshold',
        style: { color: '#ef4444', dash: [6, 4], widthCssPx: 2 },
        value: 0,
      },
      {
        axis: 'x',
        id: 'scoped',
        plotIds: ['plot-y'],
        value: 0.5,
      },
    ],
  },
);
assert.equal(referencePlot.commands.getReferenceLines().length, 2);
const referenceOverlays = referencePlot.commands.getOverlays().filter(
  (overlay) => overlay.kind === 'reference-line',
);
assert.equal(referenceOverlays.length, 2);
assert.equal(referenceOverlays[0]?.segments.length, 1);
assert.equal(referenceOverlays[1]?.segments.length, 1);
assert.deepEqual(referenceOverlays[0]?.style, {
  color: '#ef4444',
  dash: [6, 4],
  widthCssPx: 2,
});
const referenceSegment = referenceOverlays[0]?.segments[0];
assert.notEqual(referenceSegment, undefined);
const referenceHit = referencePlot.commands.getReferenceLineAtPoint({
  draggableOnly: true,
  pointerCssX: referenceSegment!.xCssPx + 3,
  pointerCssY: (referenceSegment!.y1CssPx + referenceSegment!.y2CssPx) / 2,
});
assert.equal(referenceHit?.id, 'threshold');
assert.equal(referenceHit?.distanceCssPx, 3);
const referenceRendererUpdateCount = referenceRenderer!.updates.length;
const referenceChangePhases: string[] = [];
referencePlot.on('referencelinechange', (event) => {
  referenceChangePhases.push(`${event.phase}:${event.previousValue}:${event.value}`);
});
assert.equal(referencePlot.commands.setReferenceLineValue({
  id: 'threshold',
  value: 0.25,
}), true);
assert.equal(referenceRenderer!.updates.length, referenceRendererUpdateCount);
assert.deepEqual(referenceChangePhases, []);
assert.equal(referencePlot.commands.setReferenceLineValue({
  emit: true,
  id: 'threshold',
  phase: 'commit',
  previousValue: 0,
  source: 'pointer',
  value: 0.4,
}), true);
assert.deepEqual(referenceChangePhases, ['commit:0:0.4']);
assert.equal(referenceRenderer!.updates.length, referenceRendererUpdateCount);
const createRequests: number[] = [];
referencePlot.on('referencelinecreaterequest', (event) => createRequests.push(event.value));
const createRect = referencePlot.commands.getPlotRectAtPoint(
  referenceSegment!.xCssPx,
  (referenceSegment!.y1CssPx + referenceSegment!.y2CssPx) / 2,
);
assert.notEqual(createRect, null);
const createRequest = referencePlot.commands.requestReferenceLineCreate({
  pointerCssX: createRect!.xCssPx + createRect!.widthCssPx * 0.75,
  pointerCssY: createRect!.yCssPx + createRect!.heightCssPx / 2,
  source: 'pointer',
});
assert.equal(createRequest?.value, 0.75);
assert.deepEqual(createRequests, [0.75]);
const referenceHoverEvents: Array<string | null> = [];
referencePlot.on('referencelinehoverchange', (event) => {
  referenceHoverEvents.push(event === null ? null : `${event.id}:${event.detailsVisible}`);
});
referencePlot.commands.setReferenceLineHover({
  detailsVisible: false,
  hit: referenceHit!,
  pointerCssX: referenceSegment!.xCssPx,
  pointerCssY: referenceSegment!.y1CssPx + 4,
});
referencePlot.commands.setReferenceLineHover(null);
assert.deepEqual(referenceHoverEvents, ['threshold:false', null]);
const currentReferenceOverlay = referencePlot.commands.getOverlays().find(
  (overlay) => overlay.kind === 'reference-line' && overlay.referenceLineId === 'threshold',
);
const currentReferenceSegment = currentReferenceOverlay?.segments[0];
assert.notEqual(currentReferenceSegment, undefined);
const currentReferenceHit = referencePlot.commands.getReferenceLineAtPoint({
  pointerCssX: currentReferenceSegment!.xCssPx,
  pointerCssY: (currentReferenceSegment!.y1CssPx + currentReferenceSegment!.y2CssPx) / 2,
});
assert.notEqual(currentReferenceHit, null);
referencePlot.commands.setReferenceLineHover({
  hit: currentReferenceHit!,
  pointerCssX: currentReferenceSegment!.xCssPx,
  pointerCssY: currentReferenceSegment!.y1CssPx + 4,
});
referencePlot.commands.setReferenceLines([
  {
    axis: 'x',
    draggable: true,
    id: 'threshold',
    label: 'Renamed threshold',
    value: 0.5,
  },
]);
assert.equal(referencePlot.commands.getStateSnapshot().referenceLineHover?.line.label, 'Renamed threshold');
assert.equal(referencePlot.commands.getStateSnapshot().referenceLineHover?.value, 0.5);
assert.equal(referenceHoverEvents.at(-1), 'threshold:true');
referencePlot.update({
  referenceLines: [{ axis: 'x', draggable: true, id: 'threshold', value: 0.6 }],
});
assert.equal(referencePlot.commands.getStateSnapshot().referenceLineHover?.value, 0.6);
referencePlot.update({ referenceLines: [] });
assert.equal(referencePlot.commands.getStateSnapshot().referenceLineHover, null);
assert.equal(referenceHoverEvents.at(-1), null);
referencePlot.update({
  referenceLines: [{ axis: 'x', draggable: true, id: 'threshold', value: 0.6 }],
});
const readdedReferenceOverlay = referencePlot.commands.getOverlays().find(
  (overlay) => overlay.kind === 'reference-line',
);
assert.equal(
  readdedReferenceOverlay?.dragging,
  false,
);
const readdedReferenceSegment = readdedReferenceOverlay?.segments[0];
assert.notEqual(readdedReferenceSegment, undefined);
const readdedReferenceHit = referencePlot.commands.getReferenceLineAtPoint({
  pointerCssX: readdedReferenceSegment!.xCssPx,
  pointerCssY: (readdedReferenceSegment!.y1CssPx + readdedReferenceSegment!.y2CssPx) / 2,
});
referencePlot.commands.setReferenceLineHover({
  hit: readdedReferenceHit!,
  pointerCssX: readdedReferenceSegment!.xCssPx,
  pointerCssY: readdedReferenceSegment!.y1CssPx + 4,
});
referencePlot.commands.setViewport({
  ...referencePlot.commands.getStateSnapshot().viewport,
  x: { max: 2, min: 1 },
});
assert.equal(referencePlot.commands.getStateSnapshot().referenceLineHover, null);
assert.equal(
  referencePlot.commands.getOverlays().some((overlay) => overlay.kind === 'reference-line'),
  false,
);
assert.throws(
  () => referencePlot.commands.setReferenceLines([
    { axis: 'x', id: 'duplicate', value: 1 },
    { axis: 'x', id: 'duplicate', value: 2 },
  ]),
  /Duplicate fast scatter reference line ID/,
);
referencePlot.dispose();

plot.update({ pointSizeScale: 2 });
assert.equal(
  (renderers[0]!.updates.at(-1) as { pointSizeScale?: number }).pointSizeScale,
  2,
);

plot.update({ focusedPlotId: null });
assert.deepEqual(activePlotEvents, [
  { next: 'plot-y', previous: null, reason: 'pointer' },
]);

// An explicit `focusedPlotId: undefined` clears the focus everywhere: the
// renderers ignore `undefined`, so the engine forwards the clear as `null`.
const lastRendererUpdate = () =>
  renderers[0]!.updates.at(-1) as { focusedPlotId?: string | null; navigatorCssPx?: number };
plot.update({ focusedPlotId: 'plot-y' });
assert.equal(lastRendererUpdate().focusedPlotId, 'plot-y');
assert.equal(plot.commands.getLayout().focusedPlotId, 'plot-y');
plot.update({ focusedPlotId: undefined });
assert.equal(lastRendererUpdate().focusedPlotId, null);
assert.equal(plot.commands.getLayout().focusedPlotId, null);

// The navigator height reaches the renderers at creation and on update, so
// they lay out the same plot rects as the engine.
const defaultPlotHeight = plot.commands.getLayout().plotRects[0]!.heightCssPx;
const navigatorLayouts: number[] = [];
const stopNavigatorLayouts = plot.on('layoutchange', ({ layout }) => {
  navigatorLayouts.push(layout.plotRects[0]!.heightCssPx);
});
plot.update({ navigatorCssPx: 0 });
assert.equal(lastRendererUpdate().navigatorCssPx, 0);
assert.equal(plot.commands.getLayout().plotRects[0]!.heightCssPx, defaultPlotHeight + 36);
plot.update({ navigatorCssPx: undefined });
assert.ok('navigatorCssPx' in lastRendererUpdate());
assert.equal(lastRendererUpdate().navigatorCssPx, undefined);
assert.equal(plot.commands.getLayout().plotRects[0]!.heightCssPx, defaultPlotHeight);
assert.deepEqual(navigatorLayouts, [defaultPlotHeight + 36, defaultPlotHeight]);
stopNavigatorLayouts();
const navigatorHost = new FakeElement(document);
navigatorHost.setRect(320, 180);
let createdNavigatorCssPx: number | undefined;
const navigatorPlot = createFastScatterPlot(navigatorHost as unknown as HTMLElement, {
  ...createOptions((rendererOptions) => {
    createdNavigatorCssPx = rendererOptions.navigatorCssPx;
    return new MockRenderer(() => {});
  }),
  navigatorCssPx: 0,
});
assert.equal(createdNavigatorCssPx, 0);
navigatorPlot.dispose();

host.setRect(640, 240);
plot.commands.resize();
assert.deepEqual(renderers[0]!.resizes.at(-1), { dpr: 2, height: 240, width: 640 });

let bindingDisposed = false;
const binding = plot.use(() => () => {
  bindingDisposed = true;
});
binding.dispose();
assert.equal(bindingDisposed, true);

const contextLost = new Event('webglcontextlost', { cancelable: true });
plot.canvas.dispatchEvent(contextLost);
assert.equal(contextLost.defaultPrevented, true);
assert.equal(renderers[0]!.disposed, true);
assert.deepEqual(metricsPhases.slice(-2), ['context-lost', 'dispose']);

plot.canvas.dispatchEvent(new Event('webglcontextrestored'));
assert.equal(renderers.length, 2);
assert.equal(metricsPhases.at(-1), 'context-restored');

const overlayEventsBeforeDispose = overlayEvents.length;
plot.dispose();
assert.equal(host.children.length, 0);
assert.equal(host.style.position, '');
assert.equal(renderers[1]!.disposed, true);

plot.update({ pointSizeScale: 3 });
plot.commands.render();
plot.commands.resize();
plot.commands.setViewport(createViewport(0, 2));
plot.commands.setActivePlot('plot-y');
plot.commands.setCursorState('grabbing');
plot.commands.setOverlays([
  {
    id: 'disposed-overlay',
    kind: 'hover-guide',
    anchor: { xCssPx: 1, yCssPx: 2 },
  },
]);
plot.commands.clearOverlays();
plot.commands.requestPointSizeAdjust({ delta: 4 });
plot.commands.requestHeatmapBinSizeAdjust({ delta: 4 });
plot.commands.requestViewportUndo();
plot.use(() => {
  throw new Error('disposed plot should not attach bindings');
});
assert.equal(renderers[1]!.renderCount, 0);
assert.equal(renderers[1]!.updates.length, 0);
assert.equal(adjustEvents.length, 3);
assert.equal(overlayEvents.length, overlayEventsBeforeDispose);
assert.equal(cursorEvents.length, 1);

const positionedHost = new FakeElement(document);
positionedHost.style.position = 'absolute';
positionedHost.setRect(320, 180);
const positionedPlot = createFastScatterPlot(
  positionedHost as unknown as HTMLElement,
  createOptions((rendererOptions) => new MockRenderer(rendererOptions.onMetrics ?? (() => {}))),
);
assert.equal(positionedHost.style.position, 'absolute');
positionedPlot.dispose();
assert.equal(positionedHost.style.position, 'absolute');

const asynchronousHost = new FakeElement(document);
asynchronousHost.setRect(320, 180);
let asynchronousLifecycle: FastScatterEngineRendererLifecycleHandlers | null = null;
const asynchronousMetrics: string[] = [];
const asynchronousEvents: string[] = [];
const asynchronousPlot = createFastScatterEngine(
  asynchronousHost as unknown as HTMLElement,
  createOptions(rendererFactory),
  {
    asynchronousReady: true,
    canvasClassName: 'scatter-fast-engine-canvas scatter-fast-webgpu-canvas',
    canvasLabel: 'Asynchronous renderer canvas',
    canvasRenderer: 'test-async',
    createRenderer(rendererOptions, _plotOptions, lifecycle) {
      asynchronousLifecycle = lifecycle;
      return new MockRenderer(rendererOptions.onMetrics ?? (() => {}));
    },
    hostClassName: 'scatter-fast-engine-host scatter-fast-webgpu-host',
  },
);
asynchronousPlot.on('contextlost', () => asynchronousEvents.push('lost'));
asynchronousPlot.on('contextrestored', () => asynchronousEvents.push('restored'));
asynchronousPlot.on('metrics', (event) => asynchronousMetrics.push(event.phase));
assert.equal(asynchronousPlot.commands.getRenderSnapshot().renderState, 'rendering');
assert.equal(
  asynchronousPlot.canvas.className,
  'scatter-fast-engine-canvas scatter-fast-webgpu-canvas',
);
assert.equal(
  asynchronousHost.className,
  'scatter-fast-engine-host scatter-fast-webgpu-host',
);

assert.notEqual(asynchronousLifecycle, null);
const activeAsynchronousLifecycle = asynchronousLifecycle as unknown as FastScatterEngineRendererLifecycleHandlers;
activeAsynchronousLifecycle.onReady();
assert.equal(asynchronousPlot.commands.getRenderSnapshot().renderState, 'ready');
activeAsynchronousLifecycle.onContextLost();
assert.equal(asynchronousPlot.commands.getRenderSnapshot().renderState, 'rendering');
activeAsynchronousLifecycle.onContextRestored();
assert.equal(asynchronousPlot.commands.getRenderSnapshot().renderState, 'ready');
assert.deepEqual(asynchronousEvents, ['lost', 'restored']);
assert.deepEqual(asynchronousMetrics, ['context-lost', 'context-restored']);
activeAsynchronousLifecycle.onError(new Error('asynchronous renderer failed'));
assert.equal(asynchronousPlot.commands.getRenderSnapshot().renderState, 'error');
assert.equal(
  asynchronousPlot.commands.getRenderSnapshot().renderStateMessage,
  'asynchronous renderer failed',
);
asynchronousPlot.dispose();

// Concurrent views share one X lookup. After the last one unmounts, the
// application is free to refill the arrays before mounting a new view.
const sharedColumns = { ids: ['a', 'b'], x: Float64Array.of(1, 0), y: { y: Float32Array.of(2, 3) } };
const mountShared = () => {
  const host = new FakeElement(document);
  host.setRect(320, 180);
  const view = createFastScatterClientDataView({ columns: sharedColumns });
  const shared = createFastScatterPlot(host as unknown as HTMLElement, {
    ...createOptions(rendererFactory), columns: { ...sharedColumns }, clientView: { view },
  });
  return () => { shared.dispose(); view.dispose(); };
};
const order = () => withScatterXOrder({ x: sharedColumns.x, xOrder: undefined }).xOrder;
const closeFirst = mountShared();
const cached = order();
assert.deepEqual(cached, Uint32Array.of(1, 0));
const closeSecond = mountShared();
assert.equal(order(), cached);
closeFirst();
const closeThird = mountShared();
assert.equal(order(), cached);
closeSecond();
closeThird();
sharedColumns.x.set([0, 1]);
const closeLast = mountShared();
assert.equal(order(), undefined);
closeLast();

// A selection stays a mask of rows, and lists them only for those who read the list.
{
  const count = 5000;
  const at = (row: number, step: number) => (row * step % 1009) / 1009;
  const x = Float32Array.from({ length: count }, (_, row) => row % 97 === 0 ? Number.NaN : at(row, 389));
  const y = Float32Array.from({ length: count }, (_, row) => at(row, 631));
  const activeMask = Uint32Array.from({ length: Math.ceil(count / 32) }, (_, word) => word === count >> 5 ? 0xff : 0xffff_0f0f);
  const isActive = (row: number) => (activeMask[row >>> 5]! >>> (row & 31) & 1) === 1;
  const inside = (bounds: { x: { max: number; min: number }; y: { max: number; min: number } }) =>
    Uint32Array.from({ length: count }, (_, row) => row).filter((row) => isActive(row) &&
      x[row]! >= bounds.x.min && x[row]! <= bounds.x.max && y[row]! >= bounds.y.min && y[row]! <= bounds.y.max);
  const isLazy = (source: object | undefined, key: string) => Object.getOwnPropertyDescriptor(source ?? {}, key)?.get !== undefined;
  const maskHost = new FakeElement(document);
  maskHost.setRect(320, 180);
  const base = createOptions(rendererFactory);
  const masked = createFastScatterPlot(maskHost as unknown as HTMLElement, {
    ...base, columns: { activeMask, ids: Array.from({ length: count }, (_, row) => `row ${row}`), x, y: { y } },
  });
  const drawn = renderers.at(-1)!;
  const [first, second] = [
    { x: { max: 0.6, min: 0.2 }, y: { max: 0.9, min: 0.1 } }, { x: { max: 0.9, min: 0.5 }, y: { max: 0.4, min: 0 } },
  ];
  const plotId = base.spec.plots[0]!.id;
  const event = masked.commands.selectRectangle({ bounds: { ...first, yKey: 'y' }, plotId })!;
  const update = drawn.updates.at(-1)!;
  assert.ok(isLazy(event, 'sourceIndices') && isLazy(update, 'selectedSourceIndices'));
  assert.ok(isLazy(masked.commands.getStateSnapshot(), 'selectedSourceIndices'));
  const expected = inside(first);
  assert.equal(event.selectedCount, expected.length);
  assert.deepEqual(event.sampleIds, [...expected.subarray(0, 5)].map((row) => `row ${row}`));
  // Changes of anything else leave the selection as it is.
  masked.commands.setViewport(createViewport(0, 0.5));
  masked.update({ mode: 'pan' });
  assert.ok(isLazy(masked.commands.getStateSnapshot(), 'selectedSourceIndices'));
  assert.deepEqual(event.sourceIndices, expected);
  assert.equal(event.sourceIndices, event.sourceIndices);
  assert.equal(masked.commands.getStateSnapshot().selectedSourceIndices, event.sourceIndices);
  assert.equal(update.selectedSourceIndices, event.sourceIndices);
  // An app that keeps the selection itself gives the same list back.
  masked.update({ selectedSourceIndices: event.sourceIndices });
  assert.equal(masked.commands.getStateSnapshot().selectionFilters.length, 1);
  assert.ok(isLazy(drawn.updates.at(-1), 'selectedSourceIndices'));

  const union = Uint32Array.from(new Set([...expected, ...inside(second)])).sort();
  const more = masked.commands.selectRectangle({ bounds: { ...second, yKey: 'y' }, kind: 'append', plotId })!;
  assert.equal(more.selectedCount, union.length);
  assert.deepEqual(more.sourceIndices, union);
  // Rows from the app, some of which are not there yet.
  masked.update({ selectedSourceIndices: Uint32Array.of(3, 1, count + 7) });
  assert.equal(masked.commands.getStateSnapshot().selectionFilters.length, 0);
  const mixed = masked.commands.selectRectangle({ bounds: { ...first, yKey: 'y' }, kind: 'append', plotId })!;
  assert.deepEqual(mixed.sourceIndices, Uint32Array.from(new Set([1, 3, count + 7, ...expected])).sort());
  const corners = [[0.1, 0.1], [0.8, 0.2], [0.4, 0.9]].map(([left, top]) => ({ x: left!, y: top! }));
  const lasso = masked.commands.selectLasso({ plotId, points: corners })!;
  const sameLasso = (await masked.commands.selectLassoAsync({ plotId, points: corners }))!;
  assert.ok(lasso.selectedCount > 0);
  assert.deepEqual(sameLasso.sourceIndices, lasso.sourceIndices);
  assert.equal(masked.commands.clearSelection()?.selectedCount, 0);
  assert.equal(masked.commands.getStateSnapshot().selectedSourceIndices.length, 0);
  masked.dispose();
}

// The domain of many rows is measured in slices, so their navigator comes later.
{
  const manyHost = new FakeElement(document);
  manyHost.setRect(320, 180);
  const count = 2 ** 22 + 1;
  const createColumns = (last: number) => {
    const x = new Float32Array(count);
    x[count - 1] = last;
    return { ids: [], x, xKey: 'x', y: { y: new Float32Array(count) } };
  };
  const many = createFastScatterPlot(manyHost as unknown as HTMLElement, {
    ...createOptions(() => new MockRenderer(() => {})), columns: createColumns(5),
  });
  const largest: number[] = [];
  let wake = () => {};
  many.on('overlaychange', ({ overlays }) => {
    const navigator = overlays.find(({ kind }) => kind === 'navigator');
    if (navigator?.kind !== 'navigator') return;
    largest.push(Math.round(navigator.domain.max));
    wake();
  });
  const appears = () => new Promise<void>((resolve) => { wake = resolve; });
  // Rows that were replaced meanwhile must not leave their domain behind.
  many.update({ columns: createColumns(90) });
  await appears();
  assert.deepEqual(largest, [95]);
  // The old one stays until the new one is there.
  many.update({ columns: createColumns(20) });
  assert.equal(largest.at(-1), 95);
  await appears();
  assert.equal(largest.at(-1), 21);
  // Nor may values that the app replaced in the same array.
  const refilled = createColumns(40);
  many.update({ columns: refilled });
  refilled.x[count - 1] = 10;
  many.update({ columns: { ...refilled } });
  await appears();
  assert.equal(largest.at(-1), 11);
  // Nor the range of an axis that the app replaced for the same array.
  const described = createColumns(10);
  many.update({ columns: described });
  many.update({ columns: { ...described, axisByColumn: { x: { domain: { max: 100, min: 0 }, encodedScale: 1, kind: 'numeric' } } } as typeof described });
  await appears();
  assert.equal(largest.at(-1), 105);
  many.update({ columns: createColumns(4) });
  many.dispose();
}

// A filter that changes while the GPU still takes the new rows of a stream stays.
{
  const getColumns = (count: number, mask: number) => ({
    activeMask: Uint32Array.of(mask), ids: [], x: new Float64Array(count).fill(0.5), y: { y: new Float64Array(count).fill(0.5) },
  });
  let finish = () => {};
  const createRenderer: FastScatterRendererFactory = () => Object.assign(new MockRenderer(() => {}), {
    appendData: () => new Promise<void>((resolve) => { finish = resolve; }),
  });
  const stream = createFastScatterPlot(host as unknown as HTMLElement, { ...createOptions(createRenderer), columns: getColumns(2, 0b11) });
  const added = appendXyEngineData(stream, () => ({
    capacity: 4, columns: getColumns(4, 0b1111), dataDomain: { x: { max: 1, min: 0 }, yByPlot: {} }, startPoint: 2,
  }));
  await Promise.resolve();
  stream.update({ columns: getColumns(4, 0b1010) });
  finish();
  await added;
  const bounds = { x: { max: 1, min: 0 }, y: { max: 1, min: 0 }, yKey: 'y' };
  assert.deepEqual([...stream.commands.selectRectangle({ bounds, plotId: 'plot-y' })!.sourceIndices], [1, 3]);
  stream.dispose();
}

console.log('scatter-fast engine lifecycle tests passed');
