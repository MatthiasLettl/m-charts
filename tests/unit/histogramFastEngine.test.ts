import assert from 'node:assert/strict';
import { HistogramWebgpuAggregationProvider } from '../../packages/m-charts/src/m-histogram-webgpu/core/aggregation.ts';

import { getPendingCounts, isEstimate } from '../../packages/m-charts/src/m-histogram/core/aggregation.ts';
import { createHistogramPlot } from '../../packages/m-charts/src/m-histogram/engine/index.ts';
import { createHistogramEngine } from '../../packages/m-charts/src/m-histogram/engine/createHistogramEngine.ts';
import type {
  HistogramPlotOptions,
  HistogramRendererFactory,
  HistogramRendererLike,
} from '../../packages/m-charts/src/m-histogram/engine/index.ts';
import {
  buildHistogramAggregation,
  buildHistogramRendererBuffers,
  histogramAxisToPixel,
  normalizeHistogramBarSeries,
  prepareHistogramAggregationState,
  type HistogramBinSizeState,
  type HistogramColumns,
  type HistogramMetricsEvent,
  type HistogramPlotSpec,
  type HistogramRendererRenderMetrics,
  type HistogramRendererUpdate,
  type HistogramViewport,
  type HistogramWebglRendererOptions,
} from '../../packages/m-charts/src/m-histogram/core/index.ts';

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
    this.dataset[name] = value;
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

class MockRenderer implements HistogramRendererLike {
  readonly renders: HistogramRendererRenderMetrics[] = [];
  readonly updates: HistogramRendererUpdate[] = [];
  disposed = false;

  constructor(private readonly options: HistogramWebglRendererOptions) {}

  dispose(): void {
    this.disposed = true;
    this.options.onMetrics?.({ at: performance.now(), phase: 'dispose' });
  }

  render(): HistogramRendererRenderMetrics | null {
    if (this.disposed) {
      return null;
    }
    const metrics = {
      drawCalls: 1,
      durationMs: 2,
      gpuTimerSupported: false,
      instanceCount: 3,
      uploadBytes: 4,
      visibleBinCount: 2,
    };
    this.renders.push(metrics);
    this.options.onMetrics?.({
      at: performance.now(),
      drawCalls: metrics.drawCalls,
      durationMs: metrics.durationMs,
      phase: 'render',
      uploadBytes: metrics.uploadBytes,
      visibleBinCount: metrics.visibleBinCount,
    });
    return metrics;
  }

  update(update: HistogramRendererUpdate): void {
    if (this.disposed) {
      return;
    }
    this.updates.push(update);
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

const spec = {
  mode: 'histogram',
  parameters: [
    {
      domain: { max: 10, min: 0 },
      key: 'temperature',
      kind: 'numeric',
      label: 'Temperature',
      source: { datasetKey: 'demo', fieldKey: 'temperature_c', tableKey: 'samples' },
    },
    {
      categories: [
        { encoded: 0, label: 'Off', value: false },
        { encoded: 1, label: 'On', value: true },
      ],
      key: 'active',
      kind: 'boolean',
      label: 'Active',
      source: { fieldKey: 'is_active', tableKey: 'samples' },
    },
  ],
  subplots: [
    { id: 'temperature', label: 'Temperature', parameterKey: 'temperature' },
    { id: 'active', label: 'Active', parameterKey: 'active' },
  ],
} as const satisfies HistogramPlotSpec;

const columns: HistogramColumns = {
  ids: ['row-0', 'row-1', 'row-2', 'row-3'],
  sourceIndex: new Uint32Array([0, 1, 2, 3]),
  valuesByParameter: {
    active: [true, false, true, true],
    temperature: [1, 1.5, 5, 9],
  },
};

const binSizes: readonly HistogramBinSizeState[] = [
  {
    binSize: 2,
    mode: 'continuous',
    parameterKey: 'temperature',
    subplotId: 'temperature',
  },
];

function createOptions(rendererFactory: HistogramRendererFactory): HistogramPlotOptions {
  return {
    binSizes,
    columns,
    rendererFactory,
    spec,
  };
}

function pointInTemperatureBin(plot: ReturnType<typeof createHistogramPlot>): {
  x: number;
  y: number;
} {
  const snapshot = plot.commands.getStateSnapshot();
  const rect = snapshot.render.layout.plotRects.find((item) => item.id === 'temperature');
  const viewport = snapshot.viewport.subplotById.temperature;
  assert.ok(rect);
  assert.ok(viewport);
  return {
    x: histogramAxisToPixel(
      1,
      viewport.x,
      rect.xCssPx,
      rect.xCssPx + rect.widthCssPx,
    ),
    y: histogramAxisToPixel(
      1,
      viewport.y,
      rect.yCssPx + rect.heightCssPx,
      rect.yCssPx,
    ),
  };
}

const document = installDomGlobals();
const host = new FakeElement(document);
host.style.position = '';
host.setRect(420, 260);
const renderers: MockRenderer[] = [];
const metricsPhases: Array<HistogramMetricsEvent['phase']> = [];
const rendererFactory: HistogramRendererFactory = (rendererOptions) => {
  const renderer = new MockRenderer(rendererOptions);
  renderers.push(renderer);
  return renderer;
};

const plot = createHistogramPlot(
  host as unknown as HTMLElement,
  createOptions(rendererFactory),
);

assert.equal(host.children.length, 2);
assert.equal(host.style.position, 'relative');
assert.equal(plot.canvas, host.children[0] as unknown as HTMLCanvasElement);
assert.equal(plot.overlayElement, host.children[1] as unknown as HTMLDivElement);
assert.equal(renderers.length, 1);
assert.equal(plot.commands.getStateSnapshot().render.renderState, 'ready');

plot.on('metrics', (event) => metricsPhases.push(event.phase));
const renderMetrics = plot.commands.render();
assert.equal(renderMetrics?.drawCalls, 1);
assert.deepEqual(metricsPhases, ['render']);

const viewportEvents: Array<{ phase: string; reason: string; viewport: HistogramViewport }> = [];
plot.on('viewportchange', (event) => {
  viewportEvents.push(event);
});
const previewViewport: HistogramViewport = {
  subplotById: {
    active: {
      x: { max: 1.5, min: -0.5 },
      y: { max: 4, min: 0 },
    },
    temperature: {
      x: { max: 7, min: 1 },
      y: { max: 3, min: 0 },
    },
  },
};
const aggregationBeforePreview = plot.commands.getStateSnapshot().aggregation;
const renderCountBeforePreview = renderers[0]?.renders.length ?? 0;
plot.commands.setViewport(previewViewport, 'drag', 'preview');
assert.equal(viewportEvents.length, 1);
assert.equal(viewportEvents[0]?.reason, 'drag');
assert.equal(viewportEvents[0]?.phase, 'preview');
assert.equal(plot.commands.getStateSnapshot().aggregation, aggregationBeforePreview);
assert.equal(renderers[0]?.renders.length, renderCountBeforePreview + 1);
plot.commands.setViewport(previewViewport, 'drag', 'commit');
assert.equal(viewportEvents.length, 2);
assert.equal(viewportEvents[1]?.reason, 'drag');
assert.equal(viewportEvents[1]?.phase, 'commit');
assert.notEqual(plot.commands.getStateSnapshot().aggregation, aggregationBeforePreview);
const nextViewport: HistogramViewport = {
  subplotById: {
    active: {
      x: { max: 1.5, min: -0.5 },
      y: { max: 4, min: 0 },
    },
    temperature: {
      x: { max: 8, min: 0 },
      y: { max: 3, min: 0 },
    },
  },
};
plot.commands.setViewport(nextViewport);
assert.equal(viewportEvents.length, 3);
assert.equal(viewportEvents[2]?.reason, 'programmatic');
assert.equal(viewportEvents[2]?.phase, 'commit');
assert.deepEqual(renderers[0]?.updates.at(-1)?.viewport, nextViewport);

const aggregationBeforeYOnlyViewport = plot.commands.getStateSnapshot().aggregation;
plot.commands.setViewport({
  subplotById: {
    ...nextViewport.subplotById,
    temperature: {
      ...nextViewport.subplotById.temperature,
      y: { max: 4, min: 1 },
    },
  },
});
assert.equal(plot.commands.getStateSnapshot().aggregation, aggregationBeforeYOnlyViewport);

const silentViewport: HistogramViewport = {
  subplotById: {
    active: nextViewport.subplotById.active!,
    temperature: {
      x: { max: 10, min: 2 },
      y: { max: 3, min: 0 },
    },
  },
};
plot.update({ viewport: silentViewport });
assert.equal(viewportEvents.length, 4);
assert.deepEqual(plot.commands.getStateSnapshot().viewport, silentViewport);

const aggregationBeforeThemeUpdate = plot.commands.getStateSnapshot().aggregation;
plot.update({
  theme: {
    backgroundColor: [1, 1, 1, 1],
    gridLineColor: [0.8, 0.8, 0.8, 1],
    selectedOverlayColor: [0.2, 0.4, 0.9, 1],
  },
});
assert.equal(plot.commands.getStateSnapshot().aggregation, aggregationBeforeThemeUpdate);
assert.deepEqual(plot.commands.getStateSnapshot().viewport, silentViewport);
plot.update({ axisMode: 'y' });
assert.equal(plot.commands.getStateSnapshot().aggregation, aggregationBeforeThemeUpdate);
assert.deepEqual(plot.commands.getStateSnapshot().viewport, silentViewport);

const hoverEvents: Array<HistogramMetricsEvent['phase'] | 'hover-event'> = [];
plot.on('hoverchange', (event) => {
  hoverEvents.push(event === null ? 'hover-event' : 'hover-event');
});
plot.commands.setViewport(nextViewport);
const pointer = pointInTemperatureBin(plot);
const hover = plot.commands.hoverAtPoint({
  pointerCssX: pointer.x,
  pointerCssY: pointer.y,
  source: 'shift-hover',
});
assert.equal(hover?.bin.bin.subplotId, 'temperature');
assert.deepEqual(hover?.bin.source, {
  datasetKey: 'demo',
  fieldKey: 'temperature_c',
  tableKey: 'samples',
});
assert.equal(plot.commands.getStateSnapshot().hover?.bin.bin.subplotId, 'temperature');
assert.deepEqual(renderers[0]?.updates.at(-1)?.hoverBin, {
  binIndex: 0,
  subplotId: 'temperature',
});
plot.commands.clearHover();
assert.equal(plot.commands.getStateSnapshot().hover, null);
assert.equal(renderers[0]?.updates.at(-1)?.hoverBin, null);
assert.equal(hoverEvents.length, 2);

const selectionEvents: number[] = [];
plot.on('selectionchange', (event) => {
  selectionEvents.push(event.selectedSourceCount);
});
const selection = plot.commands.selectBins({
  binIndices: [0],
  subplotId: 'temperature',
});
assert.deepEqual(Array.from(selection?.sourceIndices ?? []), [0, 1]);
assert.equal(selection?.filters.length, 1);
assert.equal(selection?.filters[0]?.shape, 'programmatic');
assert.equal(selection?.filters[0]?.parameterKey, 'temperature');
assert.deepEqual(selection?.filters[0]?.ranges.value, {
  max: selection?.binDescriptors[0]?.max,
  min: selection?.binDescriptors[0]?.min,
});
assert.equal(plot.commands.getStateSnapshot().selectedSourceIndices.length, 2);
assert.equal(plot.commands.getStateSnapshot().selectionFilters.length, 1);
plot.update({ selectedSourceIndices: selection!.sourceIndices });
assert.equal(plot.commands.getStateSnapshot().selectionFilters.length, 1);
assert.equal(selectionEvents.at(-1), 2);
assert.equal(
  renderers[0]?.updates.at(-1)?.aggregation?.metrics.totalCount,
  plot.commands.getStateSnapshot().aggregation.metrics.totalCount,
);
plot.commands.clearSelection();
assert.equal(selectionEvents.at(-1), 0);
assert.equal(plot.commands.getStateSnapshot().selectedSourceIndices.length, 0);

const booleanSelection = plot.commands.selectBins({
  binIndices: [1],
  subplotId: 'active',
});
assert.equal(booleanSelection?.filters[0]?.dimensions[0]?.valueType, 'boolean');
assert.deepEqual(booleanSelection?.filters[0]?.source, {
  fieldKey: 'is_active',
  tableKey: 'samples',
});
assert.deepEqual(booleanSelection?.filters[0]?.dimensions[0]?.source, {
  fieldKey: 'is_active',
  tableKey: 'samples',
});
assert.deepEqual(booleanSelection?.filters[0]?.dimensions[0]?.values, [
  { encoded: 1, label: 'On', value: true },
]);
plot.commands.clearSelection();

const rectangle = {
  bounds: {
    maxX: pointer.x + 24,
    maxY: pointer.y + 18,
    minX: pointer.x - 24,
    minY: pointer.y - 18,
  },
  subplotId: 'temperature',
};
const rectangleSelection = plot.commands.selectRectangle(rectangle);
assert.equal(rectangleSelection?.sourceIndicesAvailable, false);
assert.equal(rectangleSelection?.sourceIndicesStatus, 'pending');
assert.equal(rectangleSelection?.filters.length, 1);
assert.equal(rectangleSelection?.filters[0]?.shape, 'rectangle');
assert.equal(rectangleSelection?.filters[0]?.parameterKey, 'temperature');
assert.notEqual(rectangleSelection?.filters[0]?.ranges.y, undefined);
assert.equal(plot.commands.getStateSnapshot().selectedSourceIndices.length, 0);
const materializedRectangleSelection = plot.commands.materializeSelectionSourceIndices();
assert.equal(materializedRectangleSelection?.sourceIndicesAvailable, true);
assert.equal(materializedRectangleSelection?.sourceIndicesStatus, 'available');
assert.deepEqual(
  Array.from(materializedRectangleSelection?.sourceIndices ?? []),
  [0, 1],
);
plot.commands.clearSelection();

// The event of a shape without bars does not contradict itself.
for (const select of [
  () => plot.commands.selectRectangle({ ...rectangle, bounds: { maxX: Number.NaN, maxY: Number.NaN, minX: Number.NaN, minY: Number.NaN } }),
  () => plot.commands.selectRectangle({ ...rectangle, bounds: { maxX: -10, maxY: -10, minX: -20, minY: -20 } }),
  () => plot.commands.selectLasso({ points: [{ x: -20, y: -20 }, { x: -10, y: -20 }, { x: -10, y: -10 }], subplotId: 'temperature' }),
]) {
  const { selectedSourceCount, sourceIndices, sourceIndicesAvailable, sourceIndicesStatus } = select()!;
  assert.deepEqual([selectedSourceCount, sourceIndices.length, sourceIndicesAvailable], [0, 0, sourceIndicesStatus === 'available']);
}
plot.commands.clearSelection();

// Appending across deferred gestures and explicit row IDs must keep both sets.
// Resolving an earlier rectangle internally must not emit a second change.
plot.commands.selectRectangle(rectangle);
const beforeAppend = selectionEvents.length;
const union = plot.commands.selectBins({ kind: 'append', sourceIndices: [1, 3] });
assert.deepEqual(Array.from(union!.sourceIndices), [0, 1, 3]);
assert.equal(selectionEvents.length, beforeAppend + 1);
assert.equal(union?.sourceIndicesStatus, 'available');
assert.equal(union?.selectedSourceCount, 3);
assert.deepEqual(union?.sampleIds, ['row-0', 'row-1', 'row-3']);
plot.commands.selectBins({ sourceIndices: [3] });
plot.commands.selectRectangle({ ...rectangle, kind: 'append' });
assert.deepEqual(Array.from(plot.commands.materializeSelectionSourceIndices()!.sourceIndices), [0, 1, 3]);
plot.commands.clearSelection();

// A deferred selection belongs to its original bins, even when the new
// viewport contains none of those rows or just clips the same bin.
const away = { subplotById: {
  ...nextViewport.subplotById,
  temperature: { x: { min: 6, max: 10 }, y: { min: 0, max: 3 } },
} };
const widerBins = [{ ...binSizes[0]!, binSize: 4 }];
for (const change of [
  () => plot.commands.setViewport(away, 'wheel'),
  () => plot.commands.setViewport(previewViewport, 'drag', 'preview'),
  () => plot.commands.setBinSizes({ binSizes: widerBins, materializeMembership: false }),
  () => plot.update({ binSizes: widerBins }),
  () => plot.update({ viewport: away }),
  () => plot.update({ viewport: { subplotById: {
    ...away.subplotById, temperature: { x: { min: 1.25, max: 8 }, y: { min: 0, max: 3 } },
  } } }),
]) {
  plot.update({ viewport: nextViewport, binSizes });
  assert.equal(plot.commands.selectRectangle(rectangle)?.selectedSourceCount, 2);
  const events = selectionEvents.length;
  change();
  const after = plot.commands.getStateSnapshot().viewport;
  const combined = plot.commands.selectBins({ kind: 'append', sourceIndices: [3] })!;
  assert.deepEqual([...combined.sourceIndices], [0, 1, 3]);
  assert.deepEqual(combined.sampleIds, ['row-0', 'row-1', 'row-3']);
  assert.equal(combined.sourceIndicesStatus, 'available');
  assert.equal(selectionEvents.length, events + 1);
  assert.deepEqual(plot.commands.getStateSnapshot().viewport, after);
  plot.commands.clearSelection();
}
plot.update({ viewport: nextViewport, binSizes });
plot.commands.selectRectangle(rectangle);
plot.commands.setViewport(away, 'wheel');
assert.deepEqual([...plot.commands.materializeSelectionSourceIndices()!.sourceIndices], [0, 1]);
assert.deepEqual(plot.commands.getStateSnapshot().viewport, away);
plot.commands.clearSelection();
plot.commands.setViewport(nextViewport, 'wheel');
const queried = plot.commands.selectBins({ subplotId: 'temperature', binIndices: [0] })!;
assert.deepEqual([...queried.sourceIndices], [0, 1]);
assert.equal(queried.sourceIndicesStatus, 'available');
plot.commands.clearSelection();

const appendSelection = plot.commands.selectBins({
  binIndices: [0],
  subplotId: 'temperature',
});
assert.deepEqual(Array.from(appendSelection?.sourceIndices ?? []), [0, 1]);
plot.update({ selectedSourceIndices: appendSelection!.sourceIndices });
assert.equal(plot.commands.getStateSnapshot().selectionFilters.length, 1);
const appendedSelection = plot.commands.selectBins({
  binIndices: [1],
  kind: 'append',
  sourceIndices: [2],
  subplotId: 'temperature',
});
assert.equal(appendedSelection?.kind, 'append');
assert.deepEqual(Array.from(appendedSelection?.sourceIndices ?? []), [0, 1, 2]);
assert.equal(appendedSelection?.filters.length, 2);
assert.deepEqual(appendedSelection?.filters.map((filter) => filter.shape), [
  'programmatic',
  'programmatic',
]);
plot.update({ selectedSourceIndices: appendedSelection!.sourceIndices });
assert.equal(plot.commands.getStateSnapshot().selectionFilters.length, 2);
plot.update({ selectedSourceIndices: new Uint32Array([0]) });
assert.deepEqual(plot.commands.getStateSnapshot().selectionFilters, []);
plot.commands.clearSelection();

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
plot.commands.setActivePlot('temperature', 'pointer');
plot.commands.setActivePlot('temperature', 'pointer');
assert.deepEqual(activePlotEvents, [
  { next: 'temperature', previous: null, reason: 'pointer' },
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
    rect: { heightCssPx: 40, widthCssPx: 50, xCssPx: 10, yCssPx: 20 },
    subplotId: 'temperature',
  },
  {
    anchor: { xCssPx: 32, yCssPx: 48 },
    id: 'tooltip',
    kind: 'cursor-tooltip',
  },
]);
assert.equal(plot.commands.getOverlays().length, 2);
plot.commands.clearOverlays('rectangle-zoom');
assert.equal(plot.commands.getOverlays().length, 1);
plot.commands.clearOverlays();
assert.deepEqual(overlayEvents, [
  { count: 2, reason: 'set' },
  { count: 1, reason: 'clear' },
  { count: 0, reason: 'clear' },
]);

const measurementEvents: Array<null | string> = [];
plot.on('measurementchange', (event) => {
  measurementEvents.push(event?.reference.bin.subplotId ?? null);
});
const binHit = plot.commands.getBinAtPoint(pointer.x, pointer.y);
assert.ok(binHit);
plot.commands.setMeasurement({
  current: null,
  reference: {
    ...binHit.binRef,
    canvasPoint: binHit.canvasPoint,
  },
});
assert.deepEqual(plot.commands.getStateSnapshot().measurement?.reference.source, {
  datasetKey: 'demo',
  fieldKey: 'temperature_c',
  tableKey: 'samples',
});
plot.commands.setMeasurement(null);
assert.deepEqual(measurementEvents, ['temperature', null]);

const requestEvents: string[] = [];
plot.on('binsizeadjustrequest', (event) => {
  requestEvents.push(`bin:${event.delta}:${event.source}:${event.subplotId}`);
});
plot.on('viewportundorequest', (event) => {
  requestEvents.push(`undo:${event.source}`);
});
plot.commands.requestBinSizeAdjust({
  delta: 1,
  source: 'wheel',
  subplotId: 'temperature',
});
plot.commands.requestViewportUndo('keyboard');
assert.deepEqual(requestEvents, ['bin:1:wheel:temperature', 'undo:keyboard']);

const previewAggregation = plot.commands.setBinSizes({
  binSizes: [
    {
      binSize: 4,
      mode: 'continuous',
      parameterKey: 'temperature',
      subplotId: 'temperature',
    },
  ],
  materializeMembership: false,
});
assert.equal(
  previewAggregation?.subplots.find((subplot) => subplot.subplotId === 'temperature')
    ?.sourceIndicesState,
  'pending',
);
const materializedAggregation = plot.commands.materializeVisibleMembership();
assert.equal(
  materializedAggregation?.subplots.find((subplot) => subplot.subplotId === 'temperature')
    ?.sourceIndicesState,
  'available',
);
plot.commands.setBinSizes({ binSizes, materializeMembership: true });

host.setRect(640, 320);
plot.commands.resize();
assert.equal(renderers[0]?.updates.at(-1)?.layout?.widthCssPx, 640);
assert.equal(renderers[0]?.updates.at(-1)?.layout?.heightCssPx, 320);

let bindingDisposed = false;
const binding = plot.use(() => () => {
  bindingDisposed = true;
});
binding.dispose();
assert.equal(bindingDisposed, true);

const contextEvents: string[] = [];
plot.on('contextlost', () => contextEvents.push('lost'));
plot.on('contextrestored', () => contextEvents.push('restored'));
const contextLost = new Event('webglcontextlost', { cancelable: true });
plot.canvas.dispatchEvent(contextLost);
assert.equal(contextLost.defaultPrevented, true);
assert.equal(renderers[0]?.disposed, true);
plot.canvas.dispatchEvent(new Event('webglcontextrestored'));
assert.equal(renderers.length, 2);
assert.deepEqual(contextEvents, ['lost', 'restored']);
// The restored canvas is empty and needs a picture.
assert.equal(renderers[1]?.renders.length, 1);

const overlayEventsBeforeDispose = overlayEvents.length;
const requestEventsBeforeDispose = requestEvents.length;
plot.dispose();
assert.equal(host.children.length, 0);
assert.equal(host.style.position, '');
assert.equal(renderers[1]?.disposed, true);

plot.update({ selectedSourceIndices: new Uint32Array([1]) });
plot.commands.render();
plot.commands.resize();
plot.commands.setViewport(nextViewport);
plot.commands.setActivePlot('active');
plot.commands.setCursorState('grabbing');
plot.commands.setOverlays([
  {
    anchor: { xCssPx: 1, yCssPx: 2 },
    bin: binHit.bin.descriptor,
    id: 'disposed-hover',
    kind: 'hover-guide',
    subplotId: 'temperature',
  },
]);
plot.commands.clearOverlays();
plot.commands.requestBinSizeAdjust({ delta: 2 });
plot.commands.requestViewportUndo();
plot.use(() => {
  throw new Error('disposed plot should not attach bindings');
});
assert.equal(renderers[1]?.renders.length, 1);
assert.equal(renderers[1]?.updates.length, 1);
assert.equal(overlayEvents.length, overlayEventsBeforeDispose);
assert.equal(requestEvents.length, requestEventsBeforeDispose);
assert.equal(cursorEvents.length, 1);

const positionedHost = new FakeElement(document);
positionedHost.style.position = 'absolute';
positionedHost.setRect(320, 180);
const positionedPlot = createHistogramPlot(
  positionedHost as unknown as HTMLElement,
  createOptions((rendererOptions) => new MockRenderer(rendererOptions)),
);
positionedPlot.dispose();
assert.equal(positionedHost.style.position, 'absolute');

// Replacing rows can change the samples even when the bin and its count are unchanged.
{
  const hoverHost = new FakeElement(document);
  hoverHost.setRect(420, 260);
  const samples: (string | null)[] = [];
  const instance = createHistogramPlot(hoverHost as unknown as HTMLElement, {
    ...createOptions((options) => new MockRenderer(options)),
    onHoverChange: (event) => samples.push(event?.bin.sampleIds?.[0] ?? null),
  });
  const point = pointInTemperatureBin(instance);
  const inspect = () => instance.commands.hoverAtPoint({
    pointerCssX: point.x, pointerCssY: point.y, source: 'shift-hover',
  });
  assert.equal(inspect()?.candidateCount, 2);
  instance.update({ axisMode: 'y', binSizes: [...binSizes], selectedSourceIndices: [] });
  inspect();
  instance.update({ columns: { ...columns, ids: ['new', 'b', 'c', 'd'] } });
  assert.equal(instance.commands.getStateSnapshot().hover, null);
  assert.equal(instance.commands.getRenderSnapshot().hoverBin, null);
  assert.deepEqual(samples, ['row-0']);
  assert.equal(inspect()?.candidateCount, 2);
  inspect();
  assert.deepEqual(instance.commands.getStateSnapshot().hover?.bin.sampleIds, ['new', 'b']);
  instance.update({ columns });
  instance.commands.clearHover();
  instance.commands.clearHover();
  assert.deepEqual(samples, ['row-0', 'new', null]);
  instance.dispose();
}

// Clipping the same bin to a different pair of rows must refresh its samples.
{
  const instance = createHistogramPlot(host as unknown as HTMLElement, {
    ...createOptions(rendererFactory),
    columns: { ...columns, valuesByParameter: { ...columns.valuesByParameter, temperature: [0.25, 0.75, 1.5, 9] } },
  });
  const { commands } = instance;
  const viewport = (min: number, max: number) => ({
    subplotById: { ...previewViewport.subplotById, temperature: { x: { min, max }, y: { min: 0, max: 3 } } },
  });
  const samples: (readonly string[] | null)[] = [];
  instance.on('hoverchange', (event) => samples.push(event?.bin.sampleIds ?? null));
  const inspect = () => {
    const point = pointInTemperatureBin(instance);
    commands.hoverAtPoint({ pointerCssX: point.x, pointerCssY: point.y, source: 'shift-hover' });
  };
  instance.update({ viewport: viewport(0, 1.25) });
  inspect();
  const shifted = viewport(0.5, 1.75);
  commands.setViewport(shifted, 'programmatic', 'preview');
  commands.setViewport(shifted);
  assert.equal(commands.getStateSnapshot().hover, null);
  assert.equal(renderers.at(-1)?.updates.at(-1)?.hoverBin, null);
  inspect();
  instance.update({ viewport: shifted });
  inspect();
  assert.deepEqual(samples, [['row-0', 'row-1'], ['row-1', 'row-2']]);
  instance.dispose();
}

const barHost = new FakeElement(document);
barHost.setRect(420, 260);
const barAggregation = normalizeHistogramBarSeries({
  bins: [
    { count: 2, max: 10, min: 0, sourceIndices: [40, 41] },
    { count: 3, max: 20, min: 10 },
  ],
  parameterKey: 'temperature',
  subplotId: 'temperature',
});
// A source-only reset is silent. If the bins also change, the next clear
// must dismiss the old pointer tooltip exactly once.
for (const change of ['source', 'width', 'bars']) {
  const instance = createHistogramPlot(barHost as unknown as HTMLElement, change === 'bars'
    ? { aggregation: barAggregation, rendererFactory, spec: { ...spec, mode: 'bar' } }
    : createOptions(rendererFactory));
  const events: (number | null)[] = [];
  instance.on('hoverchange', (event) => events.push(event?.candidateCount ?? null));
  const { x, y } = pointInTemperatureBin(instance);
  instance.commands.hoverAtPoint({ pointerCssX: x, pointerCssY: y, source: 'shift-hover' });
  instance.update({
    hoverSourceIndex: null,
    ...(change === 'width' ? { binSizes: [{ ...binSizes[0]!, binSize: 1.25 }] } : {}),
    ...(change === 'bars' ? { aggregation: { ...barAggregation } } : {}),
  });
  assert.deepEqual(events, [2]);
  assert.equal(instance.commands.getStateSnapshot().hover, null);
  instance.commands.clearHover();
  instance.commands.clearHover();
  assert.deepEqual(events, change === 'source' ? [2] : [2, null], change);
  instance.dispose();
}

const barCommandPlot = createHistogramPlot(barHost as unknown as HTMLElement, {
  aggregation: barAggregation,
  rendererFactory: (rendererOptions) => new MockRenderer(rendererOptions),
  spec: { ...spec, mode: 'bar' },
});
const mixedMembershipSelection = barCommandPlot.commands.selectBins({
  binIndices: [0, 1],
  subplotId: 'temperature',
});
assert.equal(mixedMembershipSelection?.selectedBinCount, 2);
assert.equal(mixedMembershipSelection?.sourceIndicesAvailable, false);
assert.equal(mixedMembershipSelection?.selectedSourceCount, 0);
assert.deepEqual(Array.from(mixedMembershipSelection?.sourceIndices ?? []), []);
assert.deepEqual(
  mixedMembershipSelection?.binDescriptors.map((descriptor) => [
    descriptor.min,
    descriptor.max,
  ]),
  [
    [0, 10],
    [10, 20],
  ],
);
const incomplete = barCommandPlot.commands.selectBins({ kind: 'append', sourceIndices: [99] });
assert.equal(incomplete?.sourceIndicesAvailable, false);
assert.equal(incomplete?.sourceIndicesStatus, 'unavailable');
// A bar can have a count but no row IDs. Appending explicit rows must
// preserve that known count and still flag the incomplete membership.
const barRect = barCommandPlot.commands.getRenderSnapshot().layout.plotRects[0]!;
const barSelection = barCommandPlot.commands.selectRectangle({
  subplotId: 'temperature',
  bounds: {
    minX: barRect.xCssPx, maxX: barRect.xCssPx + barRect.widthCssPx,
    minY: barRect.yCssPx, maxY: barRect.yCssPx + barRect.heightCssPx,
  },
});
assert.equal(barSelection?.selectedSourceCount, 5);
const partialBar = barCommandPlot.commands.selectBins({ kind: 'append', sourceIndices: [99] });
assert.equal(partialBar?.sourceIndicesStatus, 'unavailable');
assert.equal(partialBar?.selectedSourceCount, 6);
assert.equal(barCommandPlot.commands.materializeSelectionSourceIndices()?.selectedSourceCount, 6);

const explicitSourceSelection = barCommandPlot.commands.selectBins({
  binIndices: [1],
  sourceIndices: [99],
  subplotId: 'temperature',
});
assert.equal(explicitSourceSelection?.sourceIndicesAvailable, true);
assert.deepEqual(Array.from(explicitSourceSelection?.sourceIndices ?? []), [99]);
barCommandPlot.dispose();

const countingHost = new FakeElement(document);
countingHost.setRect(420, 260);
let aggregationBuildCount = 0;
let omitResolution = false;
const countingPlot = createHistogramEngine(
  countingHost as unknown as HTMLElement,
  createOptions((rendererOptions) => new MockRenderer(rendererOptions)),
  {
    aggregationProvider: {
      build(currentColumns, request) {
        aggregationBuildCount += 1;
        const result = buildHistogramAggregation(currentColumns, request);
        if (!omitResolution) return result;
        return {
          ...result,
          subplots: result.subplots.map((subplot) => ({ ...subplot, continuousBinResolution: undefined })),
        };
      },
      dispose() {},
      prepare: prepareHistogramAggregationState,
    },
    canvasClassName: 'histogram-test-canvas',
    canvasLabel: 'Histogram test canvas',
    canvasRenderer: 'histogram-test',
    createRenderer(rendererOptions) {
      return new MockRenderer(rendererOptions as HistogramWebglRendererOptions);
    },
    hostClassName: 'histogram-test-host',
    setupErrorMessage: 'Histogram test setup failed.',
  },
);
assert.equal(aggregationBuildCount, 1);
countingPlot.commands.setBinSizes({
  binSizes: [{
    binSize: 4,
    mode: 'continuous',
    parameterKey: 'temperature',
    subplotId: 'temperature',
  }],
  materializeMembership: false,
});
assert.equal(
  aggregationBuildCount,
  2,
  'A bin-size update should aggregate once when viewport normalization only changes Y.',
);
// Wrapping a provider must not lose the inherited width of a sibling subplot.
const siblingWidth = (binSize: number) => [{ ...binSizes[0]!, subplotId: 'sibling', binSize }];
countingPlot.update({
  binSizes: siblingWidth(2),
  spec: { ...spec, subplots: [spec.subplots[0], { ...spec.subplots[0], id: 'sibling' }] },
});
const brushPoint = pointInTemperatureBin(countingPlot);
const originalRows = countingPlot.commands.selectRectangle({
  subplotId: 'temperature',
  bounds: {
    minX: brushPoint.x - 1, maxX: brushPoint.x + 1,
    minY: brushPoint.y - 1, maxY: brushPoint.y + 1,
  },
});
assert.equal(originalRows?.sourceIndicesStatus, 'pending');
countingPlot.commands.setBinSizes({ binSizes: siblingWidth(4), materializeMembership: false });
assert.deepEqual([...countingPlot.commands.materializeSelectionSourceIndices()!.sourceIndices], [0, 1]);
// A custom provider may omit continuousBinResolution on any build.
omitResolution = true;
const customWidths = (binSize: number) => [...siblingWidth(2), { ...binSizes[0]!, binSize }];
const customZoom = { x: { min: 0.5, max: 8 }, y: { min: 0, max: 1.1 } };
const siblingZoom = { ...customZoom, y: { min: 1, max: 9 } };
countingPlot.update({
  columns: { ids: columns.ids, valuesByParameter: { temperature: Float64Array.of(1, 3, 5, 7) } },
  binSizes: customWidths(2), selectedSourceIndices: [],
  viewport: { subplotById: { temperature: customZoom, sibling: siblingZoom } },
});
const customAxes = () => countingPlot.commands.getStateSnapshot().viewport.subplotById;
countingPlot.commands.setBinSizes({ binSizes: customWidths(10) });
assert.deepEqual(customAxes().temperature, { x: customZoom.x, y: { min: 0, max: 4.4 } });
assert.deepEqual(customAxes().sibling, siblingZoom);
// The same grid can be inherited from a sibling instead of an explicit default.
const shared = { ...binSizes[0]!, subplotId: '', binSize: 2 };
countingPlot.update({ binSizes: [shared], viewport: { subplotById: { temperature: siblingZoom, sibling: customZoom } } });
countingPlot.update({ binSizes: siblingWidth(2) });
assert.deepEqual(customAxes().temperature, siblingZoom);
countingPlot.update({ binSizes: siblingWidth(10) });
assert.deepEqual(customAxes().temperature, { x: customZoom.x, y: { min: 0, max: 4.4 } });
omitResolution = false;
countingPlot.update({ binSizes: customWidths(2) });
assert.deepEqual(customAxes(), { temperature: customZoom, sibling: customZoom });
countingPlot.dispose();

// External numeric indices need not be positions in the local ID column.
const sparseHost = new FakeElement(document);
sparseHost.setRect(420, 260);
const externalIndices = Uint32Array.of(13, 10, 12, 11);
const sparse = createHistogramPlot(sparseHost as unknown as HTMLElement, {
  ...createOptions(rendererFactory),
  columns: { ...columns, sourceIndex: externalIndices },
  binSizes: [{ ...binSizes[0]!, binSize: 10 }],
});
const sparsePoint = pointInTemperatureBin(sparse);
const sparseSelection = sparse.commands.selectBins({ subplotId: 'temperature', binIndices: [0] })!;
assert.deepEqual([...sparseSelection.sourceIndices], [10, 11, 12, 13]);
assert.deepEqual(sparseSelection.sampleIds, ['row-1', 'row-3', 'row-2', 'row-0']);
assert.deepEqual(
  sparse.commands.getBinAtPoint(sparsePoint.x, sparsePoint.y)?.binRef.sampleIds,
  columns.ids,
);
sparse.commands.selectRectangle({
  bounds: { minX: sparsePoint.x - 1, maxX: sparsePoint.x + 1, minY: sparsePoint.y - 1, maxY: sparsePoint.y + 1 },
  subplotId: 'temperature',
});
assert.deepEqual(sparse.commands.materializeSelectionSourceIndices()?.sampleIds, sparseSelection.sampleIds);
sparse.commands.selectBins({ sourceIndices: [10] });
assert.deepEqual(sparse.commands.selectBins({ kind: 'append', sourceIndices: [13] })?.sampleIds, ['row-1', 'row-0']);
externalIndices.set([11, 12, 13, 10]);
sparse.update({ columns: { ...columns, sourceIndex: externalIndices } });
assert.deepEqual(sparse.commands.selectBins({ sourceIndices: [10, 13] })?.sampleIds, ['row-3', 'row-2']);
sparse.dispose();

// Subplots can inherit the same width or override it independently. Changing
// the default should refit only the affected Y axes and leave X zoom intact.
for (const aggregationBackend of ['typescript', 'rust-wasm'] as const) {
  const target = new FakeElement(document);
  target.setRect(640, 600);
  const sizes = (width: number, override = 2) => [
    { ...binSizes[0]!, subplotId: '', binSize: width },
    { ...binSizes[0]!, subplotId: 'fixed', binSize: override },
  ];
  const provider = new HistogramWebgpuAggregationProvider(aggregationBackend);
  const instance = createHistogramEngine(target as unknown as HTMLElement, {
    binSizes: sizes(2),
    columns: { ids: columns.ids, valuesByParameter: { temperature: Float64Array.of(1, 3, 5, 7) } },
    spec: {
      mode: 'histogram', parameters: [spec.parameters[0]],
      subplots: [spec.subplots[0], { ...spec.subplots[0], id: 'fixed' }],
    },
  }, {
    aggregationProvider: provider,
    canvasClassName: 'chart', canvasLabel: 'Histogram', canvasRenderer: 'test',
    hostClassName: 'test', setupErrorMessage: 'Histogram setup failed.',
    createRenderer: (options) => new MockRenderer(options as HistogramWebglRendererOptions),
    deferMembership: true,
  });
  const c = instance.commands;
  const x = { min: 0.5, max: 8 };
  const viewport = { subplotById: {
    temperature: { x, y: { min: 0, max: 1.1 } },
    fixed: { x, y: { min: 1, max: 9 } },
  } };
  for (const apply of [
    (width: number) => instance.update({ binSizes: sizes(width) }),
    (width: number) => c.setBinSizes({ binSizes: sizes(width), materializeMembership: false }),
  ]) {
    instance.update({ binSizes: sizes(2), viewport });
    apply(10);
    const snapshot = c.getStateSnapshot();
    assert.equal(snapshot.aggregation.subplots[0]!.bins[0]!.totalCount, 4);
    assert.deepEqual(snapshot.viewport.subplotById.temperature, { x, y: { min: 0, max: 4.4 } });
    assert.deepEqual(snapshot.viewport.subplotById.fixed, viewport.subplotById.fixed);
    apply(2);
    assert.deepEqual(c.getStateSnapshot().viewport, viewport);
  }
  // Neither changing a different subplot nor replacing the selection needs
  // a membership build for the old gesture.
  const builds = () => provider.getDiagnostics().buildCount;
  const startBrush = () => {
    const { x, y } = pointInTemperatureBin(instance);
    const bounds = { minX: x - 1, maxX: x + 1, minY: y - 1, maxY: y + 1 };
    assert.equal(c.selectRectangle({ bounds, subplotId: 'temperature' })?.sourceIndicesStatus, 'pending');
    return builds();
  };
  const first = startBrush();
  c.setBinSizes({ binSizes: sizes(2, 4), materializeMembership: false });
  assert.equal(builds(), first + 1);
  assert.deepEqual([...c.materializeSelectionSourceIndices()!.sourceIndices], [0]);
  const second = startBrush();
  instance.update({ binSizes: sizes(10), selectedSourceIndices: [3] });
  assert.equal(builds(), second + 1);
  assert.deepEqual([...c.getStateSnapshot().selectedSourceIndices], [3]);
  assert.equal(c.materializeSelectionSourceIndices(), null);
  assert.equal(provider.getDiagnostics().backend, aggregationBackend);
  instance.dispose();
}

// Full-data fitting must work while the displayed bins are restricted by zoom,
// for both aggregation implementations used by streamed WebGPU histograms.
for (const aggregationBackend of ['typescript', 'rust-wasm'] as const) {
  const fitHost = new FakeElement(document);
  fitHost.setRect(420, 260);
  const provider = new HistogramWebgpuAggregationProvider(aggregationBackend);
  let renderer!: MockRenderer;
  const fitPlot = createHistogramEngine(
    fitHost as unknown as HTMLElement,
    {
      ...createOptions((rendererOptions) => new MockRenderer(rendererOptions)),
      columns: { ids: ['a', 'b', 'c', 'd'], valuesByParameter: { temperature: new Float64Array([1, 1.5, 5, 9]) } },
      spec: { mode: 'histogram', parameters: [{ ...spec.parameters[0], domain: aggregationBackend === 'rust-wasm' ? { min: 0, max: 100 } : undefined }], subplots: [spec.subplots[0]] },
    },
    {
      aggregationProvider: provider,
      canvasClassName: 'histogram-test-canvas',
      canvasLabel: 'Histogram test canvas',
      canvasRenderer: 'histogram-test',
      createRenderer(options) {
        renderer = new MockRenderer(options as HistogramWebglRendererOptions);
        return renderer;
      },
      hostClassName: 'histogram-test-host',
      setupErrorMessage: 'Histogram test setup failed.',
    },
  );
  const full = fitPlot.commands.getDataViewport();
  const zoom = { subplotById: {
    ...full.subplotById,
    temperature: { x: { min: 0, max: 2 }, y: { min: 0, max: 1 } },
  } };
  fitPlot.commands.setViewport(zoom, 'rectangle-zoom');
  const beforeFit = fitPlot.commands.getStateSnapshot().viewport;
  assert.deepEqual(fitPlot.commands.getDataViewport(), full, `${aggregationBackend}: zoom must not change full-data bounds`);
  assert.deepEqual(fitPlot.commands.getStateSnapshot().viewport, beforeFit, 'Reading bounds must not move the viewport');
  fitPlot.update({
    columns: {
      ids: ['a', 'b', 'c', 'd', 'e'],
      valuesByParameter: { temperature: new Float64Array([1, 1.5, 5, 9, 50]) },
    },
    viewport: beforeFit,
  });
  assert.ok(fitPlot.commands.getDataViewport().subplotById.temperature.x.max >= 50);
  assert.deepEqual(fitPlot.commands.getStateSnapshot().viewport, beforeFit, 'New offscreen data must not move a preserved viewport');
  fitPlot.commands.setViewport(fitPlot.commands.getDataViewport(), 'fit');
  assert.ok(fitPlot.commands.getStateSnapshot().viewport.subplotById.temperature.x.max >= 50);
  assert.equal(provider.getDiagnostics().backend, aggregationBackend);

  // The clipped first bin contains only 1.5. After zooming out, 1 becomes
  // visible in the same bin. Changing bin size also changes its key.
  const c = fitPlot.commands;
  const windowAt = (min: number) => ({
    subplotById: { temperature: { x: { min, max: 8 }, y: { min: 0, max: 4 } } },
  });
  const marked = () => {
    const snapshot = c.getStateSnapshot();
    return buildHistogramRendererBuffers({
      aggregation: snapshot.aggregation,
      layout: snapshot.render.layout,
      selectedBinKeys: renderer.updates.at(-1)?.selectedBinKeys,
      viewport: snapshot.viewport,
    }).metrics.selectedSourceCount;
  };
  let changes = 0;
  fitPlot.on('selectionchange', () => { changes++; });
  for (const change of [
    () => c.setViewport(windowAt(0), 'wheel'),
    () => c.setBinSizes({ binSizes: widerBins, materializeMembership: false }),
    () => fitPlot.update({ binSizes: widerBins }),
    () => fitPlot.update({ binSizes: [{ ...widerBins[0]!, subplotId: '' }] }),
    () => fitPlot.update({ viewport: windowAt(0), selectedSourceIndices: [] }),
    () => fitPlot.update({ viewport: { subplotById: {
      temperature: { x: { min: 8, max: 0 }, y: { min: 0, max: 4 } },
    } } }),
    () => {
      c.setViewport(windowAt(0), 'drag', 'preview');
      fitPlot.update({ selectedSourceIndices: [] });
      c.setViewport(windowAt(0), 'drag', 'commit');
    },
    () => {
      c.setViewport(windowAt(0), 'drag', 'preview');
      fitPlot.update({ mode: 'select' });
      c.setViewport(windowAt(0), 'drag', 'commit');
      assert.equal(c.getStateSnapshot().aggregation.subplots[0]!.bins[0]!.totalCount, 2);
    },
    () => {
      c.setViewport(windowAt(6), 'drag');
      assert.equal(marked(), 0);
      c.setViewport(windowAt(0), 'drag', 'preview');
      fitPlot.update({ viewport: windowAt(0) });
    },
  ]) {
    fitPlot.update({ binSizes, viewport: windowAt(1.25) });
    const rect = c.getStateSnapshot().render.layout.plotRects[0]!;
    const px = rect.xCssPx + rect.widthCssPx * (1.5 - 1.25) / (8 - 1.25);
    const py = rect.yCssPx + rect.heightCssPx * 0.875;
    const brush = c.selectRectangle({
      subplotId: 'temperature', bounds: { minX: px - 2, maxX: px + 2, minY: py - 2, maxY: py + 2 },
    })!;
    assert.equal(brush.sourceIndicesStatus, 'pending');
    assert.equal(brush.selectedSourceCount, 1);
    assert.equal(marked(), 1);
    const before = changes;
    change();
    assert.equal(marked(), 1, `${aggregationBackend}: keep only the original row highlighted`);
    // Controlled hosts can echo the deferred event back before export.
    fitPlot.update({ selectedSourceIndices: brush.sourceIndices, viewport: c.getStateSnapshot().viewport });
    assert.equal(marked(), 1);
    assert.equal(c.getStateSnapshot().selectedSourceIndices.length, 0);
    assert.equal(changes, before);
    assert.deepEqual([...c.materializeSelectionSourceIndices()!.sourceIndices], [1]);
    assert.equal(marked(), 1);
    assert.equal(changes, before + 1);
    c.clearSelection();
    assert.equal(marked(), 0);
  }
  fitPlot.dispose();
}

// With millions of rows, a gesture draws an estimate at once and the counted bars soon after.
{
  const rowCount = (1 << 22) + 5;
  const values = Float32Array.from({ length: rowCount }, (_, row) => (Math.imul(row, 0x9e3779b1) >>> 0) / 2 ** 32 * 10);
  const drawn: MockRenderer[] = [];
  const largeColumns = { ids: { length: rowCount } as unknown as HistogramColumns['ids'], valuesByParameter: { v: values } };
  const largeSpec = { mode: 'histogram', parameters: [{ domain: { max: 10, min: 0 }, key: 'v', kind: 'numeric', label: 'V' }], subplots: [{ id: 'v', label: 'V', parameterKey: 'v' }] } as const;
  const largePlot = createHistogramPlot(host as unknown as HTMLElement, {
    columns: largeColumns, rendererFactory: (options) => { drawn.push(new MockRenderer(options)); return drawn.at(-1)!; }, spec: largeSpec,
  });
  const { commands } = largePlot;
  const updates = () => drawn[0]!.updates.filter(({ aggregation }) => aggregation !== undefined);
  const settle = async () => { while (getPendingCounts(commands.getStateSnapshot().aggregation) !== null) await new Promise((resolve) => setTimeout(resolve, 5)); };
  const layoutReasons: string[] = [];
  largePlot.on('layoutchange', ({ reason }) => layoutReasons.push(reason));
  // Other options do not count all rows for the ends of an axis that nobody has read.
  largePlot.update({ axisMode: 'x' });
  assert.ok(Object.getOwnPropertyDescriptor(commands.getStateSnapshot().viewport.subplotById.v, 'y')!.get);
  const { y } = commands.getStateSnapshot().viewport.subplotById.v!;
  for (const x of [{ max: 6, min: 2 }, { max: 5, min: 3 }]) {
    const count = updates().length;
    commands.setViewport({ subplotById: { v: { x, y } } });
    assert.equal(updates().length, count + 1);
    assert.ok(isEstimate(updates().at(-1)!.aggregation!));
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(updates().length, count + 2);
    const bins = updates().at(-1)!.aggregation!.subplots[0]!.bins;
    assert.ok(!isEstimate(updates().at(-1)!.aggregation!));
    const expected = buildHistogramAggregation(largeColumns, { plotSpec: largeSpec, viewport: { subplotById: { v: { x, y } } } }).subplots[0]!.bins;
    assert.deepEqual(bins.map(({ totalCount }) => totalCount), expected.map(({ totalCount }) => totalCount));
  }
  // Selected bars are known at once, and their rows only when something reads them.
  const selection = commands.selectBins({ binIndices: [1, 2], subplotId: 'v' })!;
  const { bins } = updates().at(-1)!.aggregation!.subplots[0]!;
  assert.deepEqual(bins.map(({ selectedCount }, bin) => selectedCount === (bin === 1 || bin === 2 ? bins[bin]!.totalCount : 0)), bins.map(() => true));
  assert.equal(selection.selectedSourceCount, bins[1]!.totalCount + bins[2]!.totalCount);
  assert.equal(selection.sourceIndices.length, selection.selectedSourceCount);
  // Wider bars change the axis of counts, which is estimated as well. The axes follow twice.
  layoutReasons.length = 0;
  commands.setBinSizes({ binSizes: [{ binSize: 0.5, mode: 'continuous', parameterKey: 'v', subplotId: 'v' }] });
  const estimated = updates().at(-1)!.viewport!.subplotById.v!.y.max;
  assert.ok(isEstimate(updates().at(-1)!.aggregation!));
  await settle();
  await new Promise((resolve) => setTimeout(resolve, 5));
  const exact = updates().at(-1)!.viewport!.subplotById.v!.y.max;
  assert.ok(Math.abs(estimated / exact - 1) < 0.05);
  assert.equal(commands.getStateSnapshot().viewport.subplotById.v!.y.max, exact);
  assert.deepEqual(new Set(layoutReasons), new Set(['binsizes']));
  // A chart that is gone draws nothing more.
  commands.setViewport({ subplotById: { v: { x: { max: 4, min: 3 }, y } } });
  const count = updates().length;
  largePlot.dispose();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(updates().length, count);
}

console.log('histogram-fast engine tests passed');
