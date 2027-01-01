import assert from 'node:assert/strict';

import {
  createDefaultParallelBindings,
  createParallelEngine,
  createParallelFastPlot,
} from '../../packages/m-charts/src/m-parallel/engine/index.ts';
import type {
  DomInputAdapter,
  NormalizedKeyEvent,
  NormalizedPointerEvent,
  PlotInputEvents,
  Unsubscribe,
} from '../../packages/m-charts/src/plot-engine/core/index.ts';
import type {
  ParallelFastHoverRendererFactory,
  ParallelFastHoverRendererLike,
  ParallelFastRendererFactory,
  ParallelFastRendererLifecycleHandlers,
  ParallelFastRendererLike,
  ParallelFastRendererMetricsEvent,
} from '../../packages/m-charts/src/m-parallel/engine/index.ts';
import type {
  NumericRange,
  ParallelBrushIntervals,
  ParallelBrushSelectionResult,
  ParallelBuffers,
  ParallelWebgl2HoverDrawMetrics,
  ParallelWebgl2HoverUpdateMetrics,
  ParallelWebgl2RendererDrawMetrics,
  ParallelWebgl2RendererSetupMetrics,
  ParallelWebgl2SelectedUpdateMetrics,
} from '../../packages/m-charts/src/m-parallel/core/index.ts';
import { createRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import {
  createParallelClientDataView,
  PARALLEL_AXIS_MAX_DISPLAY_VALUE,
  PARALLEL_AXIS_MIN_DISPLAY_VALUE,
  parallelDisplayValueToRenderedNormalizedValue,
  selectParallelRecordIdsByBrushes,
} from '../../packages/m-charts/src/m-parallel/core/index.ts';
import type { ParallelFastTheme } from '../../packages/m-charts/src/m-parallel/core/webglSegmentRenderer.ts';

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

class MockRenderer implements ParallelFastRendererLike {
  readonly axisViewportPhases: Array<'commit' | 'initial' | 'preview'> = [];
  readonly brushUpdates: ParallelBrushIntervals[] = [];
  readonly draws: ParallelWebgl2RendererDrawMetrics[] = [];
  readonly preselectedUpdates: Uint32Array[] = [];
  readonly selectedUpdates: Uint32Array[] = [];
  disposed = false;
  hoverFocusActive = false;
  lineOpacityScale = 1;
  theme: ParallelFastTheme | undefined;
  axisViewports: import('../../packages/m-charts/src/m-parallel/core/index.ts').ParallelAxisViewports =
    {};
  setupMetrics: ParallelWebgl2RendererSetupMetrics = {
    blendMode: 'src-alpha-one-minus-src-alpha',
    densityMode: 'adaptive-alpha-source-over',
    lineAlpha: 0.1,
    lineOpacityScale: 1,
    selectedLineAlpha: 0.5,
    segmentCount: 4,
    uploadMs: 2,
    vertexCount: 8,
  };

  dispose(): void {
    this.disposed = true;
  }

  draw(): ParallelWebgl2RendererDrawMetrics | null {
    if (this.disposed) {
      return null;
    }
    const metrics = { drawCallCount: 1, redrawMs: 3 };
    this.draws.push(metrics);
    return metrics;
  }

  setHoverFocusActive(active: boolean): boolean {
    const changed = this.hoverFocusActive !== active;
    this.hoverFocusActive = active;
    return changed;
  }

  updateLineOpacityScale(lineOpacityScale: number): void {
    this.lineOpacityScale = lineOpacityScale;
  }

  updateAxisViewports(
    axisViewports: import('../../packages/m-charts/src/m-parallel/core/index.ts').ParallelAxisViewports,
    options?: { phase: 'commit' | 'preview' },
  ): void {
    this.axisViewports = axisViewports;
    this.axisViewportPhases.push(options?.phase ?? 'initial');
  }

  updateBrushIntervals(brushIntervals: ParallelBrushIntervals): void {
    this.brushUpdates.push(brushIntervals);
  }

  updatePreselectedSourceIndices(
    _buffers: ParallelBuffers,
    preselectedSourceIndices: Uint32Array,
  ): void {
    this.preselectedUpdates.push(preselectedSourceIndices);
  }

  updateSelectedSourceIndices(
    _buffers: ParallelBuffers,
    selectedSourceIndices: Uint32Array,
  ): ParallelWebgl2SelectedUpdateMetrics {
    this.selectedUpdates.push(selectedSourceIndices);
    return {
      bufferCreationMs: 0,
      gpuUploadMs: 1,
      maskBuildMs: 2,
      maskGpuUploadMs: 3,
      selectedLineAlpha: 0.42,
      selectedRecordCount: selectedSourceIndices.length,
      selectedSegmentCount: selectedSourceIndices.length * 2,
      selectedVertexCount: selectedSourceIndices.length * 4,
      updateMs: 4,
    };
  }

  updateTheme(theme: ParallelFastTheme | undefined): void {
    this.theme = theme;
  }
}

class MockHoverRenderer implements ParallelFastHoverRendererLike {
  readonly draws: ParallelWebgl2HoverDrawMetrics[] = [];
  readonly hoverUpdates: Array<number | null> = [];
  disposed = false;
  theme: ParallelFastTheme | undefined;

  dispose(): void {
    this.disposed = true;
  }

  draw(): ParallelWebgl2HoverDrawMetrics | null {
    if (this.disposed) {
      return null;
    }
    const metrics = { drawCallCount: 1, redrawMs: 2 };
    this.draws.push(metrics);
    return metrics;
  }

  setHoverSourceIndex(
    _buffers: ParallelBuffers,
    sourceIndex: number | null,
  ): ParallelWebgl2HoverUpdateMetrics {
    this.hoverUpdates.push(sourceIndex);
    return {
      changed: true,
      gpuUploadMs: 1,
      hoverRecordIndex: sourceIndex,
      hoverSegmentCount: sourceIndex === null ? 0 : 2,
      hoverVertexCount: sourceIndex === null ? 0 : 4,
      updateMs: 2,
      uploadBytes: sourceIndex === null ? 0 : 16,
    };
  }

  updateTheme(theme: ParallelFastTheme | undefined): void {
    this.theme = theme;
  }
}

class ManualInputAdapter implements DomInputAdapter {
  private readonly handlers = new Map<string, Set<(event: never) => void>>();

  dispose(): void {
    this.handlers.clear();
  }

  emit<K extends keyof PlotInputEvents & string>(
    type: K,
    event: PlotInputEvents[K],
  ): void {
    for (const handler of this.handlers.get(type) ?? []) {
      handler(event as never);
    }
  }

  on<K extends keyof PlotInputEvents & string>(
    type: K,
    handler: (event: PlotInputEvents[K]) => void,
  ): Unsubscribe {
    let handlers = this.handlers.get(type);
    if (!handlers) {
      handlers = new Set();
      this.handlers.set(type, handlers);
    }
    handlers.add(handler as (event: never) => void);
    return () => {
      handlers?.delete(handler as (event: never) => void);
    };
  }
}

function installDomGlobals(): FakeDocument {
  const document = new FakeDocument();
  Object.assign(globalThis, {
    cancelAnimationFrame: () => {},
    devicePixelRatio: 2,
    document,
    requestAnimationFrame: () => 1,
    window: {
      addEventListener: () => {},
      devicePixelRatio: 2,
      removeEventListener: () => {},
    },
  });
  return document;
}

function createBuffers(): ParallelBuffers {
  return {
    axisCount: 3,
    axisMetadataByAxis: {
      a: {
        categories: [
          { encoded: 0, label: 'Low', value: 'low' },
          { encoded: 1, label: 'Mid', value: 'mid' },
          { encoded: 2, label: 'High', value: 'high' },
        ],
        domain: { max: 2, min: 0 },
        key: 'a',
        kind: 'categorical',
        label: 'A',
        source: { fieldKey: 'category_a', tableKey: 'records' },
      },
      b: {
        domain: { max: 3, min: 1 },
        key: 'b',
        kind: 'numeric',
        label: 'B',
      },
      c: {
        domain: { max: 4, min: 2 },
        key: 'c',
        kind: 'numeric',
        label: 'C',
      },
    },
    axisOrder: ['a', 'b', 'c'],
    domainsByAxis: {
      a: { max: 2, min: 0, span: 2 },
      b: { max: 3, min: 1, span: 2 },
      c: { max: 4, min: 2, span: 2 },
    },
    ids: ['r0', 'r1'],
    lineSeriesBuffers: {
      gapCount: 0,
      pointsPerRecord: 3,
      sampleCount: 6,
      x: new Float32Array([0, 1, 2, 0, 1, 2]),
      y: new Float32Array([0, 0.5, 1, 1, 0.5, 0]),
    },
    normalizedValuesByAxis: {
      a: new Float32Array([0, 1]),
      b: new Float32Array([0.5, 0.5]),
      c: new Float32Array([1, 0]),
    },
    preselectedCount: 0,
    preselectedSourceIndices: new Uint32Array(0),
    rawValuesByAxis: {
      a: new Float64Array([0, 2]),
      b: new Float64Array([2, 2]),
      c: new Float64Array([4, 2]),
    },
    recordIdentityBySourceIndex: [
      { id: 'r0', sourceIndex: 0, table: 'parallel-a' },
      { id: 'r1', sourceIndex: 1, table: 'parallel-b' },
    ],
    recordCount: 2,
    webglSegmentBuffers: {
      positions: new Float32Array([0, 0, 1, 0.5, 1, 0.5, 2, 1]),
      segmentCount: 4,
      sourceIndices: new Uint32Array([0, 0, 1, 1]),
      valuesPerVertex: 2,
      verticesPerSegment: 2,
    },
  };
}

function createRendererFactories(
  renderers: MockRenderer[],
  hoverRenderers: MockHoverRenderer[],
): {
  hoverRendererFactory: ParallelFastHoverRendererFactory;
  rendererFactory: ParallelFastRendererFactory;
} {
  return {
    hoverRendererFactory: () => {
      const renderer = new MockHoverRenderer();
      hoverRenderers.push(renderer);
      return renderer;
    },
    rendererFactory: () => {
      const renderer = new MockRenderer();
      renderers.push(renderer);
      return renderer;
    },
  };
}

function makePointerEvent(
  type: NormalizedPointerEvent['type'],
  values: {
    button?: number;
    buttons?: number;
    clientX: number;
    clientY: number;
    ctrlKey?: boolean;
    hostX: number;
    hostY: number;
    shiftKey: boolean;
  },
): NormalizedPointerEvent {
  const originalEvent = new Event(type, { cancelable: true });
  return {
    button:
      values.button ??
      (type === 'pointerdown'
        ? 0
        : type === 'pointermove'
          ? -1
          : values.button === 1
            ? 1
            : values.button === 2
              ? 2
              : 0),
    buttons:
      values.buttons ??
      (type === 'pointerup' || type === 'pointercancel'
        ? 0
        : values.button === 1
          ? 4
          : values.button === 2
            ? 2
            : 1),
    client: { x: values.clientX, y: values.clientY },
    defaultPrevented: false,
    host: { x: values.hostX, y: values.hostY },
    modifiers: {
      altKey: false,
      ctrlKey: values.ctrlKey ?? false,
      metaKey: false,
      shiftKey: values.shiftKey,
    },
    originalEvent,
    pointerId: 1,
    pointerType: 'mouse',
    timeStamp: 0,
    type,
  };
}

function makeKeyEvent(
  type: NormalizedKeyEvent['type'],
  values: { code: string; key: string },
): NormalizedKeyEvent {
  const originalEvent = new Event(type, { cancelable: true });
  return {
    code: values.code,
    defaultPrevented: false,
    key: values.key,
    modifiers: {
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
    },
    originalEvent,
    repeat: false,
    timeStamp: 0,
    type,
  };
}

function getFirstBrushRange(
  interval: NumericRange | readonly NumericRange[] | null | undefined,
): NumericRange | null {
  if (interval === null || interval === undefined) {
    return null;
  }
  return Array.isArray(interval) ? interval[0] ?? null : interval;
}

function rawValueAtTestClientY(
  clientY: number,
  domain: { min: number; span: number } = { min: 0, span: 2 },
): number {
  return domain.min +
    parallelDisplayValueToRenderedNormalizedValue(1 - clientY / 100) * domain.span;
}

const document = installDomGlobals();

{
  const lifecycleHost = new FakeElement(document);
  lifecycleHost.setRect(320, 180);
  const lifecycleRenderers: MockRenderer[] = [];
  const lifecycleHoverRenderers: MockHoverRenderer[] = [];
  let rendererLifecycle: ParallelFastRendererLifecycleHandlers | null = null;
  const callbackResidentBytes: number[] = [];
  const eventResidentBytes: number[] = [];
  const contextEvents: string[] = [];
  const lifecyclePlot = createParallelEngine(
    lifecycleHost as unknown as HTMLElement,
    {
      buffers: createBuffers(),
      onMetrics(event) {
        if (event.webgpuResidentBytes !== undefined) {
          callbackResidentBytes.push(event.webgpuResidentBytes);
        }
      },
    },
    {
      hoverRendererFactory() {
        const nextRenderer = new MockHoverRenderer();
        lifecycleHoverRenderers.push(nextRenderer);
        return nextRenderer;
      },
      rendererFactory(_canvas, _buffers, _options, lifecycle) {
        rendererLifecycle = lifecycle;
        const nextRenderer = new MockRenderer();
        lifecycleRenderers.push(nextRenderer);
        return nextRenderer;
      },
    },
  );
  lifecyclePlot.on('metrics', (event) => {
    if (event.webgpuResidentBytes !== undefined) {
      eventResidentBytes.push(event.webgpuResidentBytes);
    }
  });
  lifecyclePlot.on('contextlost', (event) => {
    contextEvents.push(`lost:${event.detail ?? 'none'}`);
  });
  lifecyclePlot.on('contextrestored', (event) => {
    contextEvents.push(`restored:${event.detail ?? 'none'}`);
  });

  assert.notEqual(rendererLifecycle, null);
  const activeLifecycle =
    rendererLifecycle as unknown as ParallelFastRendererLifecycleHandlers;
  activeLifecycle.onMetrics({
    rendererKind: 'webgpu-parallel-density',
    webgpuResidentBytes: 4096,
  });
  assert.deepEqual(callbackResidentBytes, [4096]);
  assert.deepEqual(eventResidentBytes, [4096]);

  activeLifecycle.onContextLost('device removed');
  assert.equal(
    lifecyclePlot.commands.getRenderSnapshot().renderState,
    'rendering',
  );
  activeLifecycle.onContextRestored('replacement device ready');
  assert.equal(lifecyclePlot.commands.getRenderSnapshot().renderState, 'ready');
  assert.deepEqual(contextEvents, [
    'lost:device removed',
    'restored:replacement device ready',
  ]);

  activeLifecycle.onError(new Error('asynchronous parallel renderer failed'));
  assert.equal(lifecyclePlot.commands.getRenderSnapshot().renderState, 'error');
  assert.equal(
    lifecyclePlot.commands.getRenderSnapshot().renderStateMessage,
    'asynchronous parallel renderer failed',
  );

  lifecyclePlot.dispose();
  activeLifecycle.onMetrics({ webgpuResidentBytes: 8192 });
  activeLifecycle.onContextLost('stale renderer');
  assert.deepEqual(callbackResidentBytes, [4096]);
  assert.deepEqual(contextEvents, [
    'lost:device removed',
    'restored:replacement device ready',
  ]);
}

{
  class DeferredSelectionRenderer extends MockRenderer {
    readonly selectionBuffers: ParallelBuffers[] = [];

    selectByBrushes(
      buffers: ParallelBuffers,
      brushIntervals: ParallelBrushIntervals,
    ) {
      this.selectionBuffers.push(buffers);
      return Promise.resolve(
        selectParallelRecordIdsByBrushes(buffers, brushIntervals),
      );
    }
  }

  const initialBuffers = createBuffers();
  const replacementBuffers = createBuffers();
  const deferredRenderers: DeferredSelectionRenderer[] = [];
  const deferredHost = new FakeElement(document);
  deferredHost.setRect(320, 180);
  const deferredPlot = createParallelEngine(
    deferredHost as unknown as HTMLElement,
    {
      brushIntervals: { a: { max: 2.5, min: 1.5 } },
      buffers: initialBuffers,
      deferSelectionUntilRenderer: true,
      selectedVisualUpdateDelayMs: 0,
    },
    {
      hoverRendererFactory: () => new MockHoverRenderer(),
      rendererFactory: () => {
        const nextRenderer = new DeferredSelectionRenderer();
        deferredRenderers.push(nextRenderer);
        return nextRenderer;
      },
    },
  );
  deferredPlot.update({ buffers: replacementBuffers });
  await new Promise((resolve) => globalThis.setTimeout(resolve, 0));
  assert.equal(deferredRenderers.length, 2);
  assert.deepEqual(deferredRenderers[0]!.selectionBuffers, [initialBuffers]);
  assert.deepEqual(deferredRenderers[1]!.selectionBuffers, [replacementBuffers]);
  assert.deepEqual(
    [...deferredPlot.commands.getStateSnapshot().selectedSourceIndices],
    [1],
  );
  deferredPlot.dispose();
}

// A brush without rows still dims all others.
{
  const renderer = new MockRenderer();
  const plot = createParallelEngine(new FakeElement(document) as unknown as HTMLElement, { buffers: createBuffers(), selectedVisualUpdateDelayMs: 0 }, {
    hoverRendererFactory: () => new MockHoverRenderer(), rendererFactory: () => renderer,
  });
  for (const change of [() => plot.commands.commitBrushIntervals({ a: { max: 60, min: 50 } }), () => plot.commands.clearBrushes()]) {
    const drawn = renderer.draws.length;
    change();
    assert.equal(renderer.draws.length, drawn + 1);
  }
  plot.dispose();
}

// A selection that comes with other rows belongs to them, also without a renderer that has to look for it.
{
  const renderers: MockRenderer[] = [];
  const plot = createParallelEngine(new FakeElement(document) as unknown as HTMLElement, { buffers: createBuffers(), selectedVisualUpdateDelayMs: 0 }, {
    hoverRendererFactory: () => new MockHoverRenderer(),
    rendererFactory: () => { renderers.push(new MockRenderer()); return renderers.at(-1)!; },
  });
  const reported: number[] = [];
  plot.on('selectionchange', ({ selectedCount }) => { reported.push(selectedCount); });
  plot.update({ buffers: createBuffers(), selectedSourceIndices: Uint32Array.of(1) });
  assert.deepEqual([...plot.commands.getStateSnapshot().selectedSourceIndices], [1]);
  assert.deepEqual(reported, [1]);
  assert.deepEqual(renderers.at(-1)!.selectedUpdates.map((rows) => [...rows]), [[1]]);
  plot.update({ buffers: createBuffers() });
  assert.deepEqual([...plot.commands.getStateSnapshot().selectedSourceIndices], [], 'the next rows are other ones');
  plot.dispose();
}

// The canvas keeps the picture of earlier rows until the one of the next. Nothing of a hover or a selection may go from one to the other.
{
  class LateRenderer extends MockRenderer {
    show!: () => void;
    readonly interactive = new Promise<void>((resolve) => { this.show = resolve; });
    isRetired = false;
    retire(): void { this.isRetired = true; }
    async selectByBrushes(buffers: ParallelBuffers, brushIntervals: ParallelBrushIntervals) {
      await Promise.resolve();
      return selectParallelRecordIdsByBrushes(buffers, brushIntervals);
    }
  }
  const renderers: LateRenderer[] = [];
  const hovers: MockHoverRenderer[] = [];
  const pause = () => new Promise((resolve) => globalThis.setTimeout(resolve, 5));
  const plot = createParallelEngine(new FakeElement(document) as unknown as HTMLElement, {
    buffers: createBuffers(), deferSelectionUntilRenderer: true, selectedVisualUpdateDelayMs: 0,
  }, {
    hoverRendererFactory: () => { hovers.push(new MockHoverRenderer()); return hovers.at(-1)!; },
    rendererFactory: () => { renderers.push(new LateRenderer()); return renderers.at(-1)!; },
  });
  const { style } = plot.commands.getCanvas();
  const hover = () => plot.commands.setHoverState({ dimBackground: true, sourceIndex: 1, sourceIndices: Uint32Array.of(1) });
  renderers[0]!.show();
  await pause();
  hover();
  assert.equal(style.opacity, '0.25');
  for (let turn = 1; turn < 4; turn += 1) {
    plot.update({ buffers: createBuffers() });
    assert.equal(renderers[turn - 1]!.isRetired, true);
    assert.equal(style.opacity, '');
    // Retired ones get their picture too.
    renderers[turn - 1]!.show();
    hover();
    await pause();
    assert.deepEqual([style.opacity, hovers.at(-1)!.hoverUpdates], ['', []]);
  }
  renderers.at(-1)!.show();
  await pause();
  assert.deepEqual([style.opacity, hovers.at(-1)!.hoverUpdates], ['0.25', [1]]);

  const counts: number[] = [];
  plot.on('selectionchange', ({ selectedCount }) => { counts.push(selectedCount); });
  plot.commands.commitBrushIntervals({ a: { max: 2.5, min: 1.5 } });
  await pause();
  const shown = () => [...renderers.at(-1)!.selectedUpdates.at(-1) ?? []];
  assert.deepEqual(shown(), [1]);
  const known = () => plot.commands.getStateSnapshot().selection.selectedCount;
  // Until the rows of the brush are known, there are none instead of the ones before.
  plot.update({ buffers: createBuffers() });
  assert.deepEqual([shown(), known()], [[], 0]);
  await pause();
  assert.deepEqual([shown(), known(), counts], [[1], 1, [1, 1]]);
  plot.update({ brushIntervals: {}, buffers: createBuffers() });
  await pause();
  assert.deepEqual([shown(), counts], [[], [1, 1, 0]]);
  plot.update({ buffers: createBuffers(), selectedSourceIndices: Uint32Array.of(0, 1) });
  await pause();
  assert.deepEqual([shown(), known(), counts], [[0, 1], 2, [1, 1, 0, 2]]);
  plot.update({ buffers: createBuffers() });
  await pause();
  assert.deepEqual([shown(), counts], [[], [1, 1, 0, 2, 0]]);

  // Preselected rows of the buffers change with them, and those of the app stay.
  const preselected = () => [...plot.commands.getStateSnapshot().preselectedSourceIndices];
  for (const rows of [[0], [1]]) {
    plot.update({ buffers: { ...createBuffers(), preselectedSourceIndices: Uint32Array.from(rows) } });
    assert.deepEqual(preselected(), rows);
  }
  plot.update({ preselectedSourceIndices: Uint32Array.of(0, 1) });
  plot.update({ buffers: createBuffers() });
  assert.deepEqual(preselected(), [0, 1]);
  plot.dispose();
}

// Some renderers show the rows of a brush by themselves. Clearing it earlier than the delay of the engine has to reach it too.
{
  const renderer = new class extends MockRenderer {
    shown = new Uint32Array(0);

    async selectByBrushes(buffers: ParallelBuffers, brushIntervals: ParallelBrushIntervals) {
      const result = selectParallelRecordIdsByBrushes(buffers, brushIntervals);
      this.shown = result.sourceIndices;
      return result;
    }

    override updateSelectedSourceIndices(buffers: ParallelBuffers, sourceIndices: Uint32Array) {
      this.shown = sourceIndices;
      return super.updateSelectedSourceIndices(buffers, sourceIndices);
    }
  }();
  const { requestAnimationFrame } = globalThis;
  globalThis.requestAnimationFrame = (callback) => { globalThis.setTimeout(callback, 0); return 1; };
  const plot = createParallelEngine(new FakeElement(document) as unknown as HTMLElement, { buffers: createBuffers(), selectedVisualUpdateDelayMs: 10 }, {
    hoverRendererFactory: () => new MockHoverRenderer(), rendererFactory: () => renderer,
  });
  plot.commands.commitBrushIntervals({ a: { max: 2.5, min: 1.5 } });
  await Promise.resolve();
  assert.deepEqual([...renderer.shown], [1]);
  plot.commands.clearBrushes();
  await new Promise((resolve) => globalThis.setTimeout(resolve, 60));
  assert.deepEqual([...renderer.shown], []);
  plot.dispose();
  globalThis.requestAnimationFrame = requestAnimationFrame;
}

{
  class PendingSelectionRenderer extends MockRenderer {
    pending: {
      brushIntervals: ParallelBrushIntervals;
      buffers: ParallelBuffers;
      resolve(result: ParallelBrushSelectionResult): void;
    } | null = null;

    selectByBrushes(
      buffers: ParallelBuffers,
      brushIntervals: ParallelBrushIntervals,
    ): Promise<ParallelBrushSelectionResult> {
      return new Promise((resolve) => {
        this.pending = { brushIntervals, buffers, resolve };
      });
    }
  }

  const pendingRenderer = new PendingSelectionRenderer();
  const pendingHost = new FakeElement(document);
  pendingHost.setRect(320, 180);
  const pendingPlot = createParallelEngine(
    pendingHost as unknown as HTMLElement,
    { buffers: createBuffers(), selectedVisualUpdateDelayMs: 0 },
    {
      hoverRendererFactory: () => new MockHoverRenderer(),
      rendererFactory: () => pendingRenderer,
    },
  );
  const selectionPayloadBrushes: ParallelBrushIntervals[] = [];
  pendingPlot.on('selectionchange', (event) => {
    selectionPayloadBrushes.push(event.brushIntervals);
  });
  const committedBrushes = { a: { max: 2.5, min: 1.5 } };
  const previewBrushes = { b: { max: 2.75, min: 2.25 } };
  pendingPlot.commands.commitBrushIntervals(committedBrushes);
  pendingPlot.commands.previewBrushIntervals(previewBrushes);
  assert.notEqual(pendingRenderer.pending, null);
  const pendingSelection = pendingRenderer.pending!;
  pendingSelection.resolve(
    selectParallelRecordIdsByBrushes(
      pendingSelection.buffers,
      pendingSelection.brushIntervals,
    ),
  );
  await new Promise((resolve) => globalThis.setTimeout(resolve, 0));
  assert.deepEqual(selectionPayloadBrushes, [committedBrushes]);
  assert.deepEqual(
    pendingPlot.commands.getStateSnapshot().brush.brushIntervals,
    previewBrushes,
  );
  pendingPlot.dispose();
}

// A canvas for hovered lines that does not come back is an error, not a ready chart.
{
  let isBroken = false;
  const plot = createParallelFastPlot(new FakeElement(document) as unknown as HTMLElement, {
    buffers: createBuffers(),
    hoverRendererFactory: () => {
      if (isBroken) throw new Error('no context');
      return new MockHoverRenderer();
    },
    rendererFactory: () => new MockRenderer(),
  });
  await new Promise((resolve) => globalThis.setTimeout(resolve, 5));
  const states: (string | undefined)[] = [];
  plot.on('metrics', ({ rendererState }) => states.push(rendererState));
  isBroken = true;
  plot.commands.getHoverCanvas().dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  plot.commands.getHoverCanvas().dispatchEvent(new Event('webglcontextrestored'));
  await new Promise((resolve) => globalThis.setTimeout(resolve, 5));
  assert.equal(plot.commands.getRenderSnapshot().renderState, 'error');
  assert.ok(!states.includes('ready'));
  plot.dispose();
}

// Rows that an app selects replace those of a brush that a renderer is still looking for, in the state and in the picture.
{
  for (const select of ['command', 'option', 'both'] as const) {
    const renderer = new class extends MockRenderer {
      finish: (() => void) | null = null;
      shown: number[] | null = null;
      private selection = 0;

      selectByBrushes(buffers: ParallelBuffers, brushIntervals: ParallelBrushIntervals): Promise<ParallelBrushSelectionResult> {
        const request = ++this.selection;
        return new Promise((resolve) => {
          this.finish = () => {
            const result = selectParallelRecordIdsByBrushes(buffers, brushIntervals);
            if (request === this.selection) this.shown = [...result.sourceIndices];
            resolve(result);
          };
        });
      }

      override updateSelectedSourceIndices(buffers: ParallelBuffers, sourceIndices: Uint32Array) {
        this.selection++;
        this.shown = [...sourceIndices];
        return super.updateSelectedSourceIndices(buffers, sourceIndices);
      }
    }();
    const plot = createParallelEngine(new FakeElement(document) as unknown as HTMLElement, { buffers: createBuffers(), selectedVisualUpdateDelayMs: 0 }, {
      hoverRendererFactory: () => new MockHoverRenderer(), rendererFactory: () => renderer,
    });
    const brushIntervals = { a: { max: 2.5, min: 1.5 } };
    const selectedSourceIndices = Uint32Array.of(0, 2);
    if (select === 'both') plot.update({ brushIntervals, selectedSourceIndices });
    else {
      plot.commands.commitBrushIntervals(brushIntervals);
      if (select === 'command') plot.commands.setSelectedSourceIndices(selectedSourceIndices);
      else plot.update({ selectedSourceIndices });
    }
    renderer.finish!();
    await new Promise((resolve) => globalThis.setTimeout(resolve, 0));
    // The brush counts when both come at once, as with a renderer that selects right away.
    const expected = select === 'both' ? [1] : [0, 2];
    assert.deepEqual([renderer.shown, [...plot.commands.getStateSnapshot().selectedSourceIndices]], [expected, expected], select);
    plot.dispose();
  }
}

{
  const initialHost = new FakeElement(document);
  initialHost.setRect(320, 180);
  const initialRenderers: MockRenderer[] = [];
  const initialHoverRenderers: MockHoverRenderer[] = [];
  const { hoverRendererFactory, rendererFactory } = createRendererFactories(
    initialRenderers,
    initialHoverRenderers,
  );
  const initialPlot = createParallelFastPlot(
    initialHost as unknown as HTMLElement,
    {
      brushIntervals: { a: { max: 2.5, min: 1.5 } },
      buffers: createBuffers(),
      hoverRendererFactory,
      rendererFactory,
      selectedVisualUpdateDelayMs: 0,
    },
  );
  let lateSelectionEventCount = 0;
  initialPlot.on('selectionchange', () => {
    lateSelectionEventCount += 1;
  });
  const initialSnapshot = initialPlot.commands.getStateSnapshot();
  assert.equal(initialSnapshot.brush.activeBrushes.length, 1);
  assert.equal(initialSnapshot.selection.selectedCount, 1);
  assert.deepEqual([...initialSnapshot.selection.sourceIndices], [1]);
  assert.deepEqual([...initialSnapshot.selectedSourceIndices], [1]);
  const initialBrushOverlay = initialPlot.commands
    .getOverlays()
    .find((overlay) => overlay.kind === 'axis-brush');
  assert.equal(initialBrushOverlay?.activeBrushes.length, 1);
  assert.deepEqual([...initialRenderers[0]!.selectedUpdates.at(-1)!], [1]);
  assert.equal(lateSelectionEventCount, 0);
  initialPlot.dispose();
}

{
  const controlledHost = new FakeElement(document);
  controlledHost.setRect(320, 180);
  const controlledRenderers: MockRenderer[] = [];
  const controlledHoverRenderers: MockHoverRenderer[] = [];
  const { hoverRendererFactory, rendererFactory } = createRendererFactories(
    controlledRenderers,
    controlledHoverRenderers,
  );
  const controlledPlot = createParallelFastPlot(
    controlledHost as unknown as HTMLElement,
    {
      buffers: createBuffers(),
      hoverRendererFactory,
      rendererFactory,
      selectedVisualUpdateDelayMs: 0,
    },
  );
  const controlledBrushChanges: string[] = [];
  const controlledBrushCommits: string[] = [];
  const controlledSelections: number[][] = [];
  const controlledSelectionSources: unknown[] = [];
  const controlledSelectionValues: unknown[] = [];
  const controlledOverlayKinds: string[] = [];
  controlledPlot.on('brushchange', (event) => {
    controlledBrushChanges.push(
      `${event.phase}:${event.reason}:${event.source}:${event.activeBrushes.length}`,
    );
  });
  controlledPlot.on('brushcommit', (event) => {
    controlledBrushCommits.push(
      `${event.phase}:${event.defaultAction}:${event.target.parameterKey}:${event.range?.value?.min}:${event.range?.value?.max}`,
    );
  });
  controlledPlot.on('selectionchange', (event) => {
    controlledSelections.push([...event.sourceIndices]);
    controlledSelectionSources.push(event.filters[0]?.source);
    controlledSelectionValues.push(event.filters[0]?.values);
  });
  controlledPlot.on('overlaychange', (event) => {
    controlledOverlayKinds.push(event.kinds.join('+') || 'none');
  });

  controlledPlot.commands.previewBrushIntervals(
    { b: { max: 2.5, min: 1.5 } },
    { reason: 'create', source: 'pointer' },
  );
  assert.deepEqual(controlledSelections, []);

  controlledPlot.update({ brushIntervals: { a: { max: 2.5, min: 1.5 } } });
  assert.equal(controlledBrushChanges.at(-1), 'commit:set:command:1');
  assert.equal(controlledBrushCommits.at(-1), 'commit:select:a:1.5:2.5');
  assert.deepEqual(controlledSelections.at(-1), [1]);
  assert.deepEqual(controlledSelectionSources.at(-1), {
    fieldKey: 'category_a',
    tableKey: 'records',
  });
  assert.deepEqual(controlledSelectionValues.at(-1), [
    { encoded: 2, label: 'High', value: 'high' },
  ]);
  assert.equal(controlledOverlayKinds.at(-1), 'axis-brush');
  assert.equal(
    controlledPlot.commands.getOverlays().find((overlay) => overlay.kind === 'axis-brush')
      ?.activeBrushes.length,
    1,
  );
  assert.deepEqual(
    [...controlledPlot.commands.getStateSnapshot().selection.sourceIndices],
    [1],
  );
  assert.deepEqual([...controlledRenderers[0]!.selectedUpdates.at(-1)!], [1]);

  const nextBuffers = createBuffers();
  nextBuffers.rawValuesByAxis = {
    ...nextBuffers.rawValuesByAxis,
    a: new Float64Array([2, 2]),
  };
  controlledPlot.update({ buffers: nextBuffers });
  assert.deepEqual(controlledSelections.at(-1), [0, 1]);
  assert.deepEqual(
    [...controlledPlot.commands.getStateSnapshot().selection.sourceIndices],
    [0, 1],
  );
  assert.equal(controlledBrushChanges.at(-1), 'commit:set:command:1');

  const controlledMultiAxisSelections: Array<{
    activeBrushCount: number;
    aBrushCount: number;
    bBrushCount: number;
  }> = [];
  const unsubscribeControlledMultiAxisSelection = controlledPlot.on(
    'selectionchange',
    (event) => {
      controlledMultiAxisSelections.push({
        activeBrushCount: event.activeBrushes.length,
        aBrushCount: Array.isArray(event.brushIntervals.a)
          ? event.brushIntervals.a.length
          : event.brushIntervals.a === undefined
            ? 0
            : 1,
        bBrushCount: Array.isArray(event.brushIntervals.b)
          ? event.brushIntervals.b.length
          : event.brushIntervals.b === undefined
            ? 0
            : 1,
      });
    },
  );
  controlledPlot.commands.commitBrushIntervals(
    {
      a: [
        { max: 1.25, min: 0.75 },
        { max: 2.25, min: 1.75 },
      ],
      b: { max: 2.5, min: 1.5 },
    },
    { reason: 'set', source: 'command' },
  );
  assert.deepEqual(controlledMultiAxisSelections.at(-1), {
    activeBrushCount: 3,
    aBrushCount: 2,
    bBrushCount: 1,
  });
  unsubscribeControlledMultiAxisSelection();

  const commandInspection = {
    activeAxis: 'b',
    activeAxisValue: 2,
    distancePx: 0,
    id: 'r1',
    normalizedAxisValue: 0.5,
    projectedAxisPosition: 1,
    projectedNormalizedValue: 0.5,
    recordIndex: 1,
    segmentEndAxis: 'c',
    segmentStartAxis: 'b',
    source: 'local-nearest-segment',
  } as const;
  controlledPlot.commands.commitBrushIntervals({
    b: { max: 2.5, min: 1.5 },
  });
  controlledPlot.commands.setAxisViewports({
    a: { max: 1.5, min: 0.5 },
  });
  controlledPlot.commands.setInspection(commandInspection);
  controlledPlot.update({ buffers: createBuffers() });
  const replacementSnapshot = controlledPlot.commands.getStateSnapshot();
  assert.deepEqual(replacementSnapshot.brush.brushIntervals, {
    b: { max: 2.5, min: 1.5 },
  });
  assert.deepEqual(replacementSnapshot.axisViewports, {
    a: { max: 1.5, min: 0.5 },
  });
  assert.deepEqual(replacementSnapshot.inspection, commandInspection);
  controlledPlot.dispose();
}

{
  const explicitInspection = {
    activeAxis: 'b',
    activeAxisValue: 2,
    distancePx: 0,
    id: 'r1',
    normalizedAxisValue: 0.5,
    projectedAxisPosition: 1,
    projectedNormalizedValue: 0.5,
    recordIndex: 1,
    segmentEndAxis: 'c',
    segmentStartAxis: 'b',
    source: 'local-nearest-segment',
  } as const;
  const explicitHost = new FakeElement(document);
  explicitHost.setRect(320, 180);
  const explicitRenderers: MockRenderer[] = [];
  const explicitHoverRenderers: MockHoverRenderer[] = [];
  const explicitFactories = createRendererFactories(
    explicitRenderers,
    explicitHoverRenderers,
  );
  const explicitPlot = createParallelFastPlot(
    explicitHost as unknown as HTMLElement,
    {
      buffers: createBuffers(),
      hoverRendererFactory: explicitFactories.hoverRendererFactory,
      inspection: explicitInspection,
      rendererFactory: explicitFactories.rendererFactory,
      selectedVisualUpdateDelayMs: 0,
    },
  );
  const explicitAdapter = new ManualInputAdapter();
  const explicitBinding = explicitPlot.use(
    createDefaultParallelBindings({
      inputAdapter: explicitAdapter,
      inspection: {
        explicitHoverModeActive: () => true,
      },
    }),
  );
  explicitAdapter.emit('key', makeKeyEvent('keyup', { code: 'ShiftLeft', key: 'Shift' }));
  assert.equal(explicitPlot.commands.getStateSnapshot().inspection?.id, 'r1');
  explicitBinding.dispose();
  explicitPlot.dispose();

  const transientHost = new FakeElement(document);
  transientHost.setRect(320, 180);
  const transientRenderers: MockRenderer[] = [];
  const transientHoverRenderers: MockHoverRenderer[] = [];
  const transientFactories = createRendererFactories(
    transientRenderers,
    transientHoverRenderers,
  );
  const transientPlot = createParallelFastPlot(
    transientHost as unknown as HTMLElement,
    {
      buffers: createBuffers(),
      hoverRendererFactory: transientFactories.hoverRendererFactory,
      inspection: explicitInspection,
      rendererFactory: transientFactories.rendererFactory,
      selectedVisualUpdateDelayMs: 0,
    },
  );
  const transientAdapter = new ManualInputAdapter();
  const transientBinding = transientPlot.use(
    createDefaultParallelBindings({
      inputAdapter: transientAdapter,
      inspection: {
        explicitHoverModeActive: () => false,
      },
    }),
  );
  transientAdapter.emit('key', makeKeyEvent('keyup', { code: 'ShiftLeft', key: 'Shift' }));
  assert.equal(transientPlot.commands.getStateSnapshot().inspection, null);
  transientBinding.dispose();
  transientPlot.dispose();
}

{
  const zoomedBrushHost = new FakeElement(document);
  zoomedBrushHost.setRect(320, 100);
  const zoomedBrushRenderers: MockRenderer[] = [];
  const zoomedBrushHoverRenderers: MockHoverRenderer[] = [];
  const zoomedBrushFactories = createRendererFactories(
    zoomedBrushRenderers,
    zoomedBrushHoverRenderers,
  );
  const zoomedBrushPlot = createParallelFastPlot(
    zoomedBrushHost as unknown as HTMLElement,
    {
      buffers: createBuffers(),
      ...zoomedBrushFactories,
      selectedVisualUpdateDelayMs: 0,
    },
  );
  zoomedBrushPlot.commands.setAxisViewports({
    a: { max: 1.5, min: 0.5 },
  });
  const zoomedBrushAdapter = new ManualInputAdapter();
  const zoomedBrushCommits: NumericRange[] = [];
  zoomedBrushPlot.on('brushcommit', (event) => {
    const range = getFirstBrushRange(event.brushIntervals.a);
    if (range !== null) zoomedBrushCommits.push(range);
  });
  const zoomedBrushBinding = zoomedBrushPlot.use(
    createDefaultParallelBindings({
      brushHitTest: () => ({
        axis: 'a',
        axisBounds: { height: 100, top: 0 },
        axisRangeIndex: -1,
        kind: 'create',
      }),
      inputAdapter: zoomedBrushAdapter,
    }),
  );
  zoomedBrushAdapter.emit(
    'pointer',
    makePointerEvent('pointerdown', {
      button: 2,
      clientX: 0,
      clientY: 20,
      hostX: 0,
      hostY: 20,
      shiftKey: false,
    }),
  );
  zoomedBrushAdapter.emit(
    'pointer',
    makePointerEvent('pointermove', {
      button: 2,
      clientX: 0,
      clientY: 60,
      hostX: 0,
      hostY: 60,
      shiftKey: false,
    }),
  );
  zoomedBrushAdapter.emit(
    'pointer',
    makePointerEvent('pointerup', {
      button: 2,
      clientX: 0,
      clientY: 60,
      hostX: 0,
      hostY: 60,
      shiftKey: false,
    }),
  );
  assert.deepEqual(zoomedBrushCommits, [
    {
      max: rawValueAtTestClientY(20, { min: 0.5, span: 1 }),
      min: rawValueAtTestClientY(60, { min: 0.5, span: 1 }),
    },
  ]);
  zoomedBrushBinding.dispose();
  zoomedBrushPlot.dispose();
}

{
  // Framework-free axes align to the host size and axis positions.
  const layoutHost = new FakeElement(document);
  layoutHost.setRect(320, 180);
  const layoutPlot = createParallelFastPlot(layoutHost as unknown as HTMLElement, {
    buffers: createBuffers(),
    ...createRendererFactories([], []),
  });
  const layout = layoutPlot.commands.getLayout();
  const axisCount = layoutPlot.commands.getStateSnapshot().buffers.axisOrder.length;
  assert.equal(layout.width, 320);
  assert.equal(layout.height, 180);
  assert.equal(layout.axisOrder.length, axisCount);
  assert.equal(layout.axisPositions[0], 0);
  assert.equal(layout.axisPositions[axisCount - 1], 1);
  const layoutReasons: string[] = [];
  layoutPlot.on('layoutchange', (event) => layoutReasons.push(event.reason));
  layoutPlot.update({ lineOpacityScale: 1 });
  assert.deepEqual(layoutReasons, [], 'style-only updates keep the layout');
  layoutPlot.update({ buffers: createBuffers() });
  assert.deepEqual(layoutReasons, ['data']);
  layoutPlot.commands.resize();
  assert.deepEqual(layoutReasons, ['data', 'resize'], 'commands.resize() reports the new layout');
  layoutPlot.dispose();
}

const host = new FakeElement(document);
host.setRect(320, 180);
const renderers: MockRenderer[] = [];
const hoverRenderers: MockHoverRenderer[] = [];
const metrics: ParallelFastRendererMetricsEvent[] = [];
const { hoverRendererFactory, rendererFactory } = createRendererFactories(
  renderers,
  hoverRenderers,
);

const plot = createParallelFastPlot(host as unknown as HTMLElement, {
  buffers: createBuffers(),
  hoverRendererFactory,
  onMetrics: (event) => metrics.push(event),
  rendererFactory,
  selectedVisualUpdateDelayMs: 0,
});

assert.equal(host.children.length, 2);
assert.equal(plot.commands.getCanvas(), host.children[0] as unknown as HTMLCanvasElement);
assert.equal(
  plot.commands.getHoverCanvas(),
  host.children[1] as unknown as HTMLCanvasElement,
);
assert.equal(renderers.length, 1);
assert.equal(hoverRenderers.length, 1);

const renderStates: string[] = [];
plot.on('renderstate', (event) => renderStates.push(event.state));
const hoverEvents: number[] = [];
plot.on('hovervisualchange', (event) => {
  hoverEvents.push(event.state.sourceIndex ?? -1);
});

plot.commands.render();
assert.equal(renderers[0]!.draws.length, 1);
assert.equal(hoverRenderers[0]!.draws.length, 1);
assert.deepEqual(renderStates, ['ready']);
assert.equal(plot.commands.getRenderSnapshot().canvas.width, 640);
assert.equal(plot.commands.getRenderSnapshot().canvas.height, 360);

plot.commands.setSelectedSourceIndices(new Uint32Array([1]));
assert.deepEqual([...renderers[0]!.selectedUpdates.at(-1)!], [1]);
assert.equal(metrics.at(-1)?.selectedLineSampleCount, 4);

plot.commands.setPreselectedSourceIndices(new Uint32Array([0]));
assert.deepEqual([...renderers[0]!.preselectedUpdates.at(-1)!], [0]);

const hoverMetrics = plot.commands.setHoverSourceIndex(1);
assert.equal(hoverMetrics?.hoverRecordIndex, 1);
assert.deepEqual(hoverRenderers[0]!.hoverUpdates, [1]);
assert.equal(renderers[0]!.hoverFocusActive, false);
assert.deepEqual(hoverEvents, [1]);
assert.equal(plot.commands.getStateSnapshot().hover.sourceIndex, 1);

const unchangedHover = plot.commands.setHoverState({
  dimBackground: true,
  sourceIndex: 1,
});
assert.equal(unchangedHover?.changed, false);
assert.equal(unchangedHover?.skipped, true);
assert.deepEqual(hoverEvents, [1]);

plot.commands.updateLineOpacityScale(0.25);
assert.equal(renderers[0]!.lineOpacityScale, 0.25);
assert.equal(plot.commands.getStateSnapshot().lineOpacityScale, 0.25);

const brushPreviewEvents: string[] = [];
const brushChangeEvents: string[] = [];
const brushCommitEvents: string[] = [];
const selectionEvents: Array<{
  activeBrushCount: number;
  reason: string;
  selectedCount: number;
  source: string;
  sourceIndices: number[];
}> = [];
const inspectionEvents: string[] = [];
const overlayKinds: string[] = [];
const lineOpacityRequests: string[] = [];
plot.on('brushpreview', (event) => {
  brushPreviewEvents.push(
    `${event.phase}:${event.reason}:${event.source}:${event.defaultAction}:${event.target.parameterKey}:${event.range?.value?.min}:${event.range?.value?.max}`,
  );
});
plot.on('brushchange', (event) => {
  brushChangeEvents.push(
    `${event.phase}:${event.reason}:${event.source}:${event.activeBrushes.length}`,
  );
});
plot.on('brushcommit', (event) => {
  brushCommitEvents.push(
    `${event.phase}:${event.reason}:${event.source}:${event.defaultAction}:${event.target.parameterKey}:${event.range?.value?.min}:${event.range?.value?.max}`,
  );
});
plot.on('selectionchange', (event) => {
  selectionEvents.push({
    activeBrushCount: event.activeBrushes.length,
    reason: event.reason,
    selectedCount: event.selectedCount,
    source: event.source,
    sourceIndices: [...event.sourceIndices],
  });
});
plot.on('inspectionchange', (event) => {
  inspectionEvents.push(
    `${event.lookupSource}:${event.source}:${event.inspection?.recordIndex ?? -1}:${event.inspection?.record?.table ?? 'none'}`,
  );
});
plot.on('overlaychange', (event) => {
  overlayKinds.push(event.kinds.join('+') || 'none');
});
plot.on('lineopacityadjustrequest', (event) => {
  lineOpacityRequests.push(
    `${event.adjustment}:${event.source}:${event.currentScale}`,
  );
});

plot.commands.previewBrushIntervals(
  { a: { max: 1.5, min: 0.5 } },
  { reason: 'create', source: 'pointer' },
);
assert.deepEqual(brushPreviewEvents, ['preview:create:pointer:select:a:0.5:1.5']);
assert.equal(plot.commands.getStateSnapshot().brush.activeBrushes[0]?.parameter, 'a');
assert.deepEqual(selectionEvents, []);
assert.deepEqual(renderers[0]!.brushUpdates, [{}]);

plot.commands.commitBrushIntervals(
  { a: [{ max: 1.5, min: 0.5 }] },
  { reason: 'set', source: 'route' },
);
assert.deepEqual(renderers[0]!.brushUpdates.at(-1), {
  a: [{ max: 1.5, min: 0.5 }],
});
assert.equal(renderers[0]!.brushUpdates.length, 2);
assert.deepEqual(brushChangeEvents, ['commit:set:route:1']);
assert.deepEqual(brushCommitEvents, ['commit:set:route:select:a:0.5:1.5']);
assert.equal(plot.commands.getStateSnapshot().brush.activeBrushes.length, 1);
assert.deepEqual(selectionEvents.at(-1), {
  activeBrushCount: 1,
  reason: 'set',
  selectedCount: 0,
  source: 'route',
  sourceIndices: [],
});

plot.commands.removeBrushInterval('a', 0, { source: 'pointer' });
assert.equal(brushChangeEvents.at(-1), 'commit:remove:pointer:0');
assert.equal(brushCommitEvents.at(-1), 'commit:remove:pointer:select:null:undefined:undefined');
assert.equal(plot.commands.getStateSnapshot().brush.activeBrushes.length, 0);
assert.deepEqual(selectionEvents.at(-1), {
  activeBrushCount: 0,
  reason: 'remove',
  selectedCount: 0,
  source: 'pointer',
  sourceIndices: [],
});

const inspection = {
  activeAxis: 'b',
  activeAxisValue: 2,
  distancePx: 3,
  id: 'r1',
  normalizedAxisValue: 0.5,
  projectedAxisPosition: 1,
  projectedNormalizedValue: 0.5,
  record: { id: 'r1', sourceIndex: 1, table: 'parallel-b' },
  recordIndex: 1,
  segmentEndAxis: 'c',
  segmentStartAxis: 'b',
  source: 'local-nearest-segment',
} as const;
plot.commands.setInspection(inspection, {
  lookupSource: 'index',
  resolveMs: 1.25,
  source: 'pointer',
});
assert.deepEqual(inspectionEvents, ['index:pointer:1:parallel-b']);
assert.equal(plot.commands.getStateSnapshot().inspection?.id, 'r1');
assert.equal(overlayKinds.at(-1), 'inspection');

plot.commands.clearInspection({ lookupSource: 'none', source: 'keyboard' });
assert.equal(inspectionEvents.at(-1), 'none:keyboard:-1:none');
assert.equal(plot.commands.getStateSnapshot().inspection, null);
assert.equal(plot.commands.getStateSnapshot().hover.sourceIndex, null);
const inspectionEventCountBeforeControlledUpdate = inspectionEvents.length;
plot.update({ inspection });
assert.equal(inspectionEvents.length, inspectionEventCountBeforeControlledUpdate);
assert.equal(plot.commands.getStateSnapshot().inspection?.id, 'r1');
assert.equal(
  plot.commands.getOverlays().find((overlay) => overlay.kind === 'inspection')
    ?.inspection.id,
  'r1',
);
plot.commands.clearInspection({ lookupSource: 'none', source: 'keyboard' });
assert.equal(inspectionEvents.at(-1), 'none:keyboard:-1:none');
assert.equal(plot.commands.getStateSnapshot().inspection, null);

plot.commands.clearBrushes({ source: 'keyboard' });
assert.equal(brushChangeEvents.at(-1), 'commit:clear:keyboard:0');
assert.equal(brushCommitEvents.at(-1), 'commit:clear:keyboard:select:null:undefined:undefined');
assert.equal(plot.commands.getStateSnapshot().brush.activeBrushes.length, 0);
assert.equal(overlayKinds.at(-1), 'none');
assert.deepEqual(selectionEvents.at(-1), {
  activeBrushCount: 0,
  reason: 'clear',
  selectedCount: 0,
  source: 'keyboard',
  sourceIndices: [],
});

plot.commands.requestLineOpacityAdjustment('increase', { source: 'keyboard' });
assert.deepEqual(lineOpacityRequests, ['increase:keyboard:0.25']);

Object.assign(globalThis, {
  requestAnimationFrame: (callback: FrameRequestCallback) => {
    callback(performance.now());
    return 2;
  },
});
const adapter = new ManualInputAdapter();
const bindingBrushChanges: string[] = [];
const bindingInspections: string[] = [];
plot.on('brushchange', (event) => {
  bindingBrushChanges.push(`${event.reason}:${event.activeBrushes.length}`);
});
plot.on('inspectionchange', (event) => {
  bindingInspections.push(
    `${event.lookupSource}:${event.inspection?.recordIndex ?? -1}:${event.inspection?.record?.table ?? 'none'}`,
  );
});
const defaultBinding = plot.use(
  createDefaultParallelBindings({
    brushHitTest: () => ({
      axis: 'a',
      axisBounds: { height: 100, top: 0 },
      kind: 'create',
    }),
    inputAdapter: adapter,
  }),
);
const noHitBrushChangeCount = bindingBrushChanges.length;
const noHitAdapter = new ManualInputAdapter();
const noHitBinding = plot.use(
  createDefaultParallelBindings({
    inputAdapter: noHitAdapter,
  }),
);
noHitAdapter.emit(
  'pointer',
  makePointerEvent('pointerdown', {
    clientX: 20,
    clientY: 80,
    hostX: 20,
    hostY: 80,
    shiftKey: false,
  }),
);
noHitAdapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    clientX: 20,
    clientY: 20,
    hostX: 20,
    hostY: 20,
    shiftKey: false,
  }),
);
noHitAdapter.emit(
  'pointer',
  makePointerEvent('pointerup', {
    clientX: 20,
    clientY: 20,
    hostX: 20,
    hostY: 20,
    shiftKey: false,
  }),
);
assert.equal(bindingBrushChanges.length, noHitBrushChangeCount);
noHitBinding.dispose();
adapter.emit(
  'pointer',
  makePointerEvent('pointerdown', {
    button: 0,
    clientX: 20,
    clientY: 80,
    hostX: 20,
    hostY: 80,
    shiftKey: false,
  }),
);
adapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    button: 0,
    clientX: 20,
    clientY: 20,
    hostX: 20,
    hostY: 20,
    shiftKey: false,
  }),
);
adapter.emit(
  'pointer',
  makePointerEvent('pointerup', {
    button: 0,
    clientX: 20,
    clientY: 20,
    hostX: 20,
    hostY: 20,
    shiftKey: false,
  }),
);
assert.equal(bindingBrushChanges.length, noHitBrushChangeCount);
plot.commands.resetAxisViewports();
const colorRuleAdapter = new ManualInputAdapter();
const colorRuleBinding = plot.use(
  createDefaultParallelBindings({
    axisBrushGestures: [
      { button: 0, defaultAction: 'none', modifiers: { ctrlKey: true } },
    ],
    brushHitTest: () => ({
      axis: 'a',
      axisBounds: { height: 100, top: 0 },
      kind: 'create',
    }),
    inputAdapter: colorRuleAdapter,
  }),
);
const colorRuleSelectionEventCount = selectionEvents.length;
const colorRuleBrushChangeCount = bindingBrushChanges.length;
colorRuleAdapter.emit(
  'pointer',
  makePointerEvent('pointerdown', {
    button: 0,
    clientX: 20,
    clientY: 80,
    ctrlKey: true,
    hostX: 20,
    hostY: 80,
    shiftKey: false,
  }),
);
colorRuleAdapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    button: 0,
    clientX: 20,
    clientY: 20,
    ctrlKey: true,
    hostX: 20,
    hostY: 20,
    shiftKey: false,
  }),
);
colorRuleAdapter.emit(
  'pointer',
  makePointerEvent('pointerup', {
    button: 0,
    clientX: 20,
    clientY: 20,
    ctrlKey: true,
    hostX: 20,
    hostY: 20,
    shiftKey: false,
  }),
);
assert.match(
  brushPreviewEvents.at(-1) ?? '',
  /^preview:create:pointer:none:a:/,
);
assert.match(brushCommitEvents.at(-1) ?? '', /^commit:create:pointer:none:a:/);
assert.equal(selectionEvents.length, colorRuleSelectionEventCount);
assert.equal(bindingBrushChanges.length, colorRuleBrushChangeCount);
const colorRuleBrushOverlay = plot.commands
  .getOverlays()
  .find((overlay) => overlay.kind === 'color-rule-brush');
assert.equal(colorRuleBrushOverlay?.activeBrushes.length, 1);
assert.equal(
  getFirstBrushRange(colorRuleBrushOverlay?.brushIntervals.a)?.min,
  rawValueAtTestClientY(80),
);
plot.commands.clearOverlays('color-rule-brush');
assert.equal(
  plot.commands.getOverlays().some((overlay) => overlay.kind === 'color-rule-brush'),
  false,
);
colorRuleBinding.dispose();
adapter.emit(
  'pointer',
  makePointerEvent('pointerdown', {
    button: 2,
    clientX: 20,
    clientY: 80,
    hostX: 20,
    hostY: 80,
    shiftKey: false,
  }),
);
adapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    button: 2,
    clientX: 20,
    clientY: 20,
    hostX: 20,
    hostY: 20,
    shiftKey: false,
  }),
);
adapter.emit(
  'pointer',
  makePointerEvent('pointerup', {
    button: 2,
    clientX: 20,
    clientY: 20,
    hostX: 20,
    hostY: 20,
    shiftKey: false,
  }),
);
assert.equal(bindingBrushChanges.at(-1), 'create:1');
const resizeAdapter = new ManualInputAdapter();
const resizeBinding = plot.use(
  createDefaultParallelBindings({
    brushHitTest: () => ({
      axis: 'a',
      axisBounds: { height: 100, top: 0 },
      axisRangeIndex: 0,
      kind: 'max',
    }),
    inputAdapter: resizeAdapter,
  }),
);
resizeAdapter.emit(
  'pointer',
  makePointerEvent('pointerdown', {
    button: 2,
    clientX: 20,
    clientY: 20,
    hostX: 20,
    hostY: 20,
    shiftKey: false,
  }),
);
resizeAdapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    button: 2,
    clientX: 20,
    clientY: 5,
    hostX: 20,
    hostY: 5,
    shiftKey: false,
  }),
);
resizeAdapter.emit(
  'pointer',
  makePointerEvent('pointerup', {
    button: 2,
    clientX: 20,
    clientY: 5,
    hostX: 20,
    hostY: 5,
    shiftKey: false,
  }),
);
assert.equal(bindingBrushChanges.at(-1), 'resize-max:1');
assert.equal(
  getFirstBrushRange(plot.commands.getStateSnapshot().brush.brushIntervals.a)?.max,
  rawValueAtTestClientY(5),
);
resizeBinding.dispose();

const moveAdapter = new ManualInputAdapter();
const moveBinding = plot.use(
  createDefaultParallelBindings({
    brushHitTest: () => ({
      axis: 'a',
      axisBounds: { height: 100, top: 0 },
      axisRangeIndex: 0,
      kind: 'move',
    }),
    inputAdapter: moveAdapter,
  }),
);
moveAdapter.emit(
  'pointer',
  makePointerEvent('pointerdown', {
    button: 2,
    clientX: 20,
    clientY: 50,
    hostX: 20,
    hostY: 50,
    shiftKey: false,
  }),
);
moveAdapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    button: 2,
    clientX: 20,
    clientY: 60,
    hostX: 20,
    hostY: 60,
    shiftKey: false,
  }),
);
moveAdapter.emit(
  'pointer',
  makePointerEvent('pointerup', {
    button: 2,
    clientX: 20,
    clientY: 60,
    hostX: 20,
    hostY: 60,
    shiftKey: false,
  }),
);
assert.equal(bindingBrushChanges.at(-1), 'move:1');
const movedBrushDelta = rawValueAtTestClientY(60) - rawValueAtTestClientY(50);
assert.deepEqual(getFirstBrushRange(plot.commands.getStateSnapshot().brush.brushIntervals.a), {
  max: rawValueAtTestClientY(5) + movedBrushDelta,
  min: rawValueAtTestClientY(80) + movedBrushDelta,
});
moveBinding.dispose();

const appendAdapter = new ManualInputAdapter();
const appendBinding = plot.use(
  createDefaultParallelBindings({
    brushHitTest: () => ({
      axis: 'a',
      axisBounds: { height: 100, top: 0 },
      kind: 'create',
    }),
    inputAdapter: appendAdapter,
  }),
);
plot.commands.clearBrushes({ source: 'test-hook' });
appendAdapter.emit(
  'pointer',
  makePointerEvent('pointerdown', {
    button: 2,
    clientX: 20,
    clientY: 80,
    hostX: 20,
    hostY: 80,
    shiftKey: false,
  }),
);
appendAdapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    button: 2,
    clientX: 20,
    clientY: 60,
    hostX: 20,
    hostY: 60,
    shiftKey: false,
  }),
);
appendAdapter.emit(
  'pointer',
  makePointerEvent('pointerup', {
    button: 2,
    clientX: 20,
    clientY: 60,
    hostX: 20,
    hostY: 60,
    shiftKey: false,
  }),
);
appendAdapter.emit(
  'pointer',
  makePointerEvent('pointerdown', {
    button: 2,
    clientX: 20,
    clientY: 40,
    ctrlKey: true,
    hostX: 20,
    hostY: 40,
    shiftKey: false,
  }),
);
appendAdapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    button: 2,
    clientX: 20,
    clientY: 20,
    ctrlKey: true,
    hostX: 20,
    hostY: 20,
    shiftKey: false,
  }),
);
appendAdapter.emit(
  'pointer',
  makePointerEvent('pointerup', {
    button: 2,
    clientX: 20,
    clientY: 20,
    ctrlKey: true,
    hostX: 20,
    hostY: 20,
    shiftKey: false,
  }),
);
assert.equal(bindingBrushChanges.at(-1), 'create:2');
appendAdapter.emit(
  'pointer',
  makePointerEvent('pointerdown', {
    button: 2,
    clientX: 20,
    clientY: 70,
    hostX: 20,
    hostY: 70,
    shiftKey: false,
  }),
);
appendAdapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    button: 2,
    clientX: 20,
    clientY: 30,
    hostX: 20,
    hostY: 30,
    shiftKey: false,
  }),
);
appendAdapter.emit(
  'pointer',
  makePointerEvent('pointerup', {
    button: 2,
    clientX: 20,
    clientY: 30,
    hostX: 20,
    hostY: 30,
    shiftKey: false,
  }),
);
assert.equal(bindingBrushChanges.at(-1), 'create:1');
appendBinding.dispose();

const perAxisReplaceAdapter = new ManualInputAdapter();
const perAxisReplaceBinding = plot.use(
  createDefaultParallelBindings({
    brushHitTest: (event) => ({
      axis: event.host.x < 40 ? 'a' : 'b',
      axisBounds: { height: 100, top: 0 },
      kind: 'create',
    }),
    inputAdapter: perAxisReplaceAdapter,
  }),
);
plot.commands.clearBrushes({ source: 'test-hook' });
perAxisReplaceAdapter.emit(
  'pointer',
  makePointerEvent('pointerdown', {
    button: 2,
    clientX: 20,
    clientY: 80,
    hostX: 20,
    hostY: 80,
    shiftKey: false,
  }),
);
perAxisReplaceAdapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    button: 2,
    clientX: 20,
    clientY: 60,
    hostX: 20,
    hostY: 60,
    shiftKey: false,
  }),
);
perAxisReplaceAdapter.emit(
  'pointer',
  makePointerEvent('pointerup', {
    button: 2,
    clientX: 20,
    clientY: 60,
    hostX: 20,
    hostY: 60,
    shiftKey: false,
  }),
);
perAxisReplaceAdapter.emit(
  'pointer',
  makePointerEvent('pointerdown', {
    button: 2,
    clientX: 60,
    clientY: 75,
    hostX: 60,
    hostY: 75,
    shiftKey: false,
  }),
);
perAxisReplaceAdapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    button: 2,
    clientX: 60,
    clientY: 55,
    hostX: 60,
    hostY: 55,
    shiftKey: false,
  }),
);
perAxisReplaceAdapter.emit(
  'pointer',
  makePointerEvent('pointerup', {
    button: 2,
    clientX: 60,
    clientY: 55,
    hostX: 60,
    hostY: 55,
    shiftKey: false,
  }),
);
assert.equal(bindingBrushChanges.at(-1), 'create:2');
assert.equal(plot.commands.getStateSnapshot().brush.activeBrushes.length, 2);
perAxisReplaceAdapter.emit(
  'pointer',
  makePointerEvent('pointerdown', {
    button: 2,
    clientX: 60,
    clientY: 40,
    hostX: 60,
    hostY: 40,
    shiftKey: false,
  }),
);
perAxisReplaceAdapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    button: 2,
    clientX: 60,
    clientY: 20,
    hostX: 60,
    hostY: 20,
    shiftKey: false,
  }),
);
perAxisReplaceAdapter.emit(
  'pointer',
  makePointerEvent('pointerup', {
    button: 2,
    clientX: 60,
    clientY: 20,
    hostX: 60,
    hostY: 20,
    shiftKey: false,
  }),
);
assert.equal(bindingBrushChanges.at(-1), 'create:2');
const perAxisBrushIntervals = plot.commands.getStateSnapshot().brush.brushIntervals;
assert.equal(
  getFirstBrushRange(perAxisBrushIntervals.a)?.min,
  rawValueAtTestClientY(80),
);
assert.equal(
  getFirstBrushRange(perAxisBrushIntervals.a)?.max,
  rawValueAtTestClientY(60),
);
assert.equal(
  getFirstBrushRange(perAxisBrushIntervals.b)?.min,
  rawValueAtTestClientY(40, { min: 1, span: 2 }),
);
assert.equal(
  getFirstBrushRange(perAxisBrushIntervals.b)?.max,
  rawValueAtTestClientY(20, { min: 1, span: 2 }),
);
perAxisReplaceBinding.dispose();

const removeInput = new FakeElement(document);
plot.commands.commitBrushIntervals(
  { a: [{ max: 1.5, min: 0.5 }] },
  { reason: 'set', source: 'test-hook' },
);
const removeBinding = plot.use(
  createDefaultParallelBindings({
    brushHitTest: () => ({
      axis: 'a',
      axisBounds: { height: 100, top: 0 },
      axisRangeIndex: 0,
      kind: 'move',
    }),
    inputAdapter: new ManualInputAdapter(),
    inputElement: removeInput as unknown as HTMLElement,
  }),
);
removeInput.dispatchEvent(
  Object.assign(new Event('dblclick', { cancelable: true }), { button: 2 }),
);
assert.equal(bindingBrushChanges.at(-1), 'remove:0');
removeBinding.dispose();

const gatedAdapter = new ManualInputAdapter();
const gatedBinding = plot.use(
  createDefaultParallelBindings({
    inputAdapter: gatedAdapter,
    shortcutGate: () => false,
  }),
);
const ignoredEscape = makeKeyEvent('keydown', { code: 'Escape', key: 'Escape' });
gatedAdapter.emit('key', ignoredEscape);
assert.equal(ignoredEscape.originalEvent.defaultPrevented, false);
assert.equal(bindingBrushChanges.at(-1), 'remove:0');
gatedBinding.dispose();

plot.commands.commitBrushIntervals(
  { a: [{ max: 1.5, min: 0.5 }] },
  { reason: 'set', source: 'test-hook' },
);
const handledEscape = makeKeyEvent('keydown', { code: 'Escape', key: 'Escape' });
const brushChangeCountBeforeEscape = bindingBrushChanges.length;
adapter.emit('key', handledEscape);
assert.equal(handledEscape.originalEvent.defaultPrevented, true);
assert.equal(bindingBrushChanges.at(-1), 'clear:0');
assert.equal(bindingBrushChanges.length, brushChangeCountBeforeEscape + 1);
const lineOpacityRequestCountBeforeKey = lineOpacityRequests.length;
const increaseKey = makeKeyEvent('keydown', { code: 'Period', key: '.' });
adapter.emit('key', increaseKey);
assert.equal(increaseKey.originalEvent.defaultPrevented, true);
assert.equal(lineOpacityRequests.at(-1), 'increase:keyboard:0.25');
assert.equal(lineOpacityRequests.length, lineOpacityRequestCountBeforeKey + 1);
adapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    clientX: 160,
    clientY: 90,
    hostX: 160,
    hostY: 90,
    shiftKey: true,
  }),
	);
assert.equal(bindingInspections.at(-1)?.startsWith('fallback:'), true);
defaultBinding.dispose();

let queuedRafCallbacks: FrameRequestCallback[] = [];
const flushQueuedRafCallbacks = () => {
  const callbacks = queuedRafCallbacks;
  queuedRafCallbacks = [];
  callbacks.forEach((callback) => callback(performance.now()));
};
Object.assign(globalThis, {
  cancelAnimationFrame: (handle: number) => {
    void handle;
  },
  requestAnimationFrame: (callback: FrameRequestCallback) => {
    queuedRafCallbacks.push(callback);
    return queuedRafCallbacks.length;
  },
});

plot.commands.clearBrushes({ source: 'test-hook' });
const brushUpdateCountBeforeDeferredDrag = renderers[0]!.brushUpdates.length;
const deferredAdapter = new ManualInputAdapter();
const deferredBrushEvents: Array<{
  max: number | undefined;
  min: number | undefined;
  phase: string;
}> = [];
const unsubscribeDeferredBrush = plot.on('brushchange', (event) => {
  const range = getFirstBrushRange(event.brushIntervals.a);
  deferredBrushEvents.push({
    max: range?.max,
    min: range?.min,
    phase: event.phase,
  });
});
const unsubscribeDeferredPreview = plot.on('brushpreview', (event) => {
  const range = getFirstBrushRange(event.brushIntervals.a);
  deferredBrushEvents.push({
    max: range?.max,
    min: range?.min,
    phase: event.phase,
  });
});
const deferredBinding = plot.use(
  createDefaultParallelBindings({
    brushHitTest: () => ({
      axis: 'a',
      axisBounds: { height: 100, top: 0 },
      kind: 'create',
    }),
    inputAdapter: deferredAdapter,
  }),
);
deferredAdapter.emit(
  'pointer',
  makePointerEvent('pointerdown', {
    button: 2,
    clientX: 20,
    clientY: 80,
    hostX: 20,
    hostY: 80,
    shiftKey: false,
  }),
);
assert.equal(
  renderers[0]!.brushUpdates.length,
  brushUpdateCountBeforeDeferredDrag,
);
deferredAdapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    button: 2,
    clientX: 20,
    clientY: 20,
    hostX: 20,
    hostY: 20,
    shiftKey: false,
  }),
);
assert.equal(
  renderers[0]!.brushUpdates.length,
  brushUpdateCountBeforeDeferredDrag,
);
deferredAdapter.emit(
  'pointer',
  makePointerEvent('pointerup', {
    button: 2,
    clientX: 20,
    clientY: 20,
    hostX: 20,
    hostY: 20,
    shiftKey: false,
  }),
);
assert.equal(
  renderers[0]!.brushUpdates.length,
  brushUpdateCountBeforeDeferredDrag + 1,
);
const deferredCommitCount = deferredBrushEvents.filter(
  (event) => event.phase === 'commit',
).length;
assert.deepEqual(deferredBrushEvents.at(-1), {
  max: rawValueAtTestClientY(20),
  min: rawValueAtTestClientY(80),
  phase: 'commit',
});
flushQueuedRafCallbacks();
assert.equal(
  deferredBrushEvents.filter((event) => event.phase === 'commit').length,
  deferredCommitCount,
);
deferredBinding.dispose();
unsubscribeDeferredPreview();
unsubscribeDeferredBrush();

plot.commands.clearBrushes({ source: 'test-hook' });
queuedRafCallbacks = [];
const coalescedAdapter = new ManualInputAdapter();
const coalescedPreviews: Array<{
  max: number | undefined;
  min: number | undefined;
}> = [];
const unsubscribeCoalescedPreview = plot.on('brushpreview', (event) => {
  const range = getFirstBrushRange(event.brushIntervals.a);
  coalescedPreviews.push({
    max: range?.max,
    min: range?.min,
  });
});
const coalescedBinding = plot.use(
  createDefaultParallelBindings({
    brushHitTest: () => ({
      axis: 'a',
      axisBounds: { height: 100, top: 0 },
      kind: 'create',
    }),
    inputAdapter: coalescedAdapter,
  }),
);
coalescedAdapter.emit(
  'pointer',
  makePointerEvent('pointerdown', {
    button: 2,
    clientX: 20,
    clientY: 80,
    hostX: 20,
    hostY: 80,
    shiftKey: false,
  }),
);
coalescedAdapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    button: 2,
    clientX: 20,
    clientY: 60,
    hostX: 20,
    hostY: 60,
    shiftKey: false,
  }),
);
coalescedAdapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    button: 2,
    clientX: 20,
    clientY: 10,
    hostX: 20,
    hostY: 10,
    shiftKey: false,
  }),
);
assert.equal(coalescedPreviews.length, 1);
flushQueuedRafCallbacks();
assert.deepEqual(coalescedPreviews.at(-1), {
  max: rawValueAtTestClientY(10),
  min: rawValueAtTestClientY(80),
});
coalescedBinding.dispose();
unsubscribeCoalescedPreview();

plot.commands.clearBrushes({ source: 'test-hook' });
queuedRafCallbacks = [];
plot.commands.commitBrushIntervals({ a: [{ max: 2, min: 1 }] });
const committedBeforeCancel = plot.commands.getStateSnapshot().brush.brushIntervals;
const selectionBeforeCancel = plot.commands.getStateSnapshot().selectedSourceIndices;
const cancelEvents: unknown[] = [];
const unsubscribeCancelEvent = plot.on('brushcancel', (event) => {
  cancelEvents.push(event.brushIntervals);
});
const cancelAdapter = new ManualInputAdapter();
const cancelCommits: Array<{ max: number | undefined; min: number | undefined }> =
  [];
const unsubscribeCancelBrush = plot.on('brushchange', (event) => {
  if (event.phase === 'commit') {
    const range = getFirstBrushRange(event.brushIntervals.a);
    cancelCommits.push({
      max: range?.max,
      min: range?.min,
    });
  }
});
const cancelBinding = plot.use(
  createDefaultParallelBindings({
    brushHitTest: () => ({
      axis: 'a',
      axisBounds: { height: 100, top: 0 },
      kind: 'create',
    }),
    inputAdapter: cancelAdapter,
  }),
);
cancelAdapter.emit(
  'pointer',
  makePointerEvent('pointerdown', {
    button: 2,
    clientX: 20,
    clientY: 80,
    hostX: 20,
    hostY: 80,
    shiftKey: false,
  }),
);
cancelAdapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    button: 2,
    clientX: 20,
    clientY: 20,
    hostX: 20,
    hostY: 20,
    shiftKey: false,
  }),
);
cancelAdapter.emit(
  'pointer',
  makePointerEvent('pointercancel', {
    button: 2,
    clientX: 20,
    clientY: 20,
    hostX: 20,
    hostY: 20,
    shiftKey: false,
  }),
);
assert.equal(cancelCommits.length, 0, 'a cancelled gesture commits nothing');
assert.deepEqual(cancelEvents, [committedBeforeCancel]);
assert.deepEqual(plot.commands.getStateSnapshot().brush.brushIntervals, committedBeforeCancel);
assert.equal(plot.commands.getStateSnapshot().selectedSourceIndices, selectionBeforeCancel);
cancelAdapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    button: 2,
    clientX: 20,
    clientY: 5,
    hostX: 20,
    hostY: 5,
    shiftKey: false,
  }),
);
assert.equal(cancelCommits.length, 0);
plot.commands.cancelBrushPreview();
assert.equal(cancelEvents.length, 1, 'nothing is left to cancel');
cancelBinding.dispose();
unsubscribeCancelBrush();
unsubscribeCancelEvent();
plot.commands.clearBrushes({ source: 'test-hook' });

Object.assign(globalThis, {
  requestAnimationFrame: (callback: FrameRequestCallback) => {
    callback(performance.now());
    return 3;
  },
});

const theme: ParallelFastTheme = {
  backgroundColor: [0, 0, 0, 1],
  lineColor: [1, 1, 1, 1],
  preselectedColor: [1, 0.7, 0, 0.7],
  selectedColor: [1, 0, 0, 1],
};
plot.commands.updateTheme(theme);
assert.equal(renderers[0]!.theme, theme);
assert.equal(hoverRenderers[0]!.theme, theme);

plot.commands.resetAxisViewports();
const axisViewportEvents: string[] = [];
plot.on('axisviewportpreview', (event) => {
  axisViewportEvents.push(`preview:${Object.keys(event.axisViewports).length}`);
});
plot.on('axisviewportchange', (event) => {
  axisViewportEvents.push(`${event.reason}:${Object.keys(event.axisViewports).length}`);
});
plot.commands.setAxisViewports(
  { a: { max: 1.5, min: 0.5 } },
  { phase: 'preview', reason: 'zoom' },
);
plot.commands.setAxisViewports(
  { a: { max: 1.5, min: 0.5 } },
  { phase: 'commit', reason: 'zoom' },
);
assert.deepEqual(plot.commands.getStateSnapshot().axisViewports, {
  a: { max: 1.5, min: 0.5 },
});
assert.deepEqual(renderers[0]!.axisViewports, {
  a: { max: 1.5, min: 0.5 },
});
plot.commands.undoAxisViewport();
assert.deepEqual(plot.commands.getStateSnapshot().axisViewports, {});
plot.commands.setAxisViewports({ a: { max: 1.75, min: 0.75 } });
plot.commands.resetAxisViewports();
assert.deepEqual(plot.commands.getStateSnapshot().axisViewports, {});
assert.deepEqual(axisViewportEvents, [
  'preview:1',
  'zoom:1',
  'undo:0',
  'set:1',
  'reset:0',
]);
assert.deepEqual(renderers[0]!.axisViewportPhases.slice(-5), [
  'preview',
  'commit',
  'commit',
  'commit',
  'commit',
]);

const viewportAdapter = new ManualInputAdapter();
const viewportGestureEvents: string[] = [];
const unsubscribeViewportGesturePreview = plot.on('axisviewportpreview', () => {
  viewportGestureEvents.push('preview');
});
const unsubscribeViewportGestureChange = plot.on('axisviewportchange', (event) => {
  viewportGestureEvents.push(event.reason);
});
const viewportBinding = plot.use(
  createDefaultParallelBindings({ inputAdapter: viewportAdapter }),
);
const viewportOverlay = host.children.find(
  (child) => child.className === 'parallel-fast-axis-viewport-box',
);
assert.ok(viewportOverlay);
const normalAxisTop = 180 * (1 - PARALLEL_AXIS_MAX_DISPLAY_VALUE);
const normalAxisBottom = 180 * (1 - PARALLEL_AXIS_MIN_DISPLAY_VALUE);
const normalAxisHeight = normalAxisBottom - normalAxisTop;
viewportAdapter.emit(
  'pointer',
  makePointerEvent('pointerdown', {
    button: 0,
    clientX: 150,
    clientY: 0,
    hostX: 150,
    hostY: 0,
    shiftKey: false,
  }),
);
viewportAdapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    button: 0,
    clientX: 150,
    clientY: 180,
    hostX: 150,
    hostY: 180,
    shiftKey: false,
  }),
);
assert.equal(viewportOverlay.style.top, `${normalAxisTop}px`);
assert.equal(viewportOverlay.style.height, `${normalAxisHeight}px`);
viewportAdapter.emit(
  'pointer',
  makePointerEvent('pointercancel', {
    button: 0,
    clientX: 150,
    clientY: 180,
    hostX: 150,
    hostY: 180,
    shiftKey: false,
  }),
);
assert.equal(viewportOverlay.style.display, 'none');
assert.deepEqual(plot.commands.getStateSnapshot().axisViewports, {});
viewportAdapter.emit(
  'pointer',
  makePointerEvent('pointerdown', {
    button: 0,
    clientX: 150,
    clientY: 30,
    hostX: 150,
    hostY: 30,
    shiftKey: false,
  }),
);
viewportAdapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    button: 0,
    clientX: 300,
    clientY: 120,
    hostX: 300,
    hostY: 120,
    shiftKey: false,
  }),
);
assert.deepEqual(plot.commands.getStateSnapshot().axisViewports, {});
assert.deepEqual(renderers[0]!.axisViewports, {});
assert.deepEqual(viewportGestureEvents, []);
assert.equal(viewportOverlay.dataset.axis, 'b');
assert.equal(viewportOverlay.style.display, 'block');
assert.equal(viewportOverlay.style.left, '160px');
assert.equal(viewportOverlay.style.top, '30px');
assert.equal(viewportOverlay.style.height, '90px');
viewportAdapter.emit(
  'pointer',
  makePointerEvent('pointerup', {
    button: 0,
    clientX: 300,
    clientY: 120,
    hostX: 300,
    hostY: 120,
    shiftKey: false,
  }),
);
const zoomedAxisViewports = plot.commands.getStateSnapshot().axisViewports;
assert.deepEqual(zoomedAxisViewports, {
  b: {
    max: 3 - ((30 - normalAxisTop) / normalAxisHeight) * 2,
    min: 3 - ((120 - normalAxisTop) / normalAxisHeight) * 2,
  },
});
assert.deepEqual(renderers[0]!.axisViewports, zoomedAxisViewports);
assert.deepEqual(viewportGestureEvents, ['zoom']);
assert.equal(viewportOverlay.style.display, 'none');

viewportAdapter.emit(
  'pointer',
  makePointerEvent('pointerdown', {
    button: 1,
    clientX: 150,
    clientY: 60,
    hostX: 150,
    hostY: 60,
    shiftKey: false,
  }),
);
assert.equal(viewportOverlay.style.top, `${normalAxisTop}px`);
assert.equal(viewportOverlay.style.height, `${normalAxisHeight}px`);
viewportAdapter.emit(
  'pointer',
  makePointerEvent('pointermove', {
    button: 1,
    clientX: 20,
    clientY: 80,
    hostX: 20,
    hostY: 80,
    shiftKey: false,
  }),
);
assert.deepEqual(plot.commands.getStateSnapshot().axisViewports, zoomedAxisViewports);
assert.deepEqual(viewportGestureEvents, ['zoom']);
assert.equal(viewportOverlay.dataset.axis, 'b');
assert.equal(viewportOverlay.dataset.interaction, 'pan');
assert.equal(viewportOverlay.style.borderStyle, 'dashed');
assert.equal(viewportOverlay.style.top, `${normalAxisTop + 20}px`);
assert.equal(viewportOverlay.style.height, `${normalAxisHeight}px`);
viewportAdapter.emit(
  'pointer',
  makePointerEvent('pointerup', {
    button: 1,
    clientX: 20,
    clientY: 80,
    hostX: 20,
    hostY: 80,
    shiftKey: false,
  }),
);
assert.notDeepEqual(plot.commands.getStateSnapshot().axisViewports, zoomedAxisViewports);
assert.deepEqual(viewportGestureEvents, ['zoom', 'pan']);

viewportAdapter.emit(
  'pointer',
  makePointerEvent('pointerdown', {
    button: 1,
    clientX: 150,
    clientY: 60,
    hostX: 150,
    hostY: 60,
    shiftKey: false,
  }),
);
viewportAdapter.emit(
  'pointer',
  makePointerEvent('pointerup', {
    button: 1,
    clientX: 150,
    clientY: 60,
    hostX: 150,
    hostY: 60,
    shiftKey: false,
  }),
);
assert.deepEqual(plot.commands.getStateSnapshot().axisViewports, zoomedAxisViewports);
assert.deepEqual(viewportGestureEvents, ['zoom', 'pan', 'undo']);
viewportBinding.dispose();
unsubscribeViewportGestureChange();
unsubscribeViewportGesturePreview();

host.setRect(400, 200);
plot.commands.resize();
assert.equal(plot.commands.getRenderSnapshot().canvas.width, 800);
assert.equal(plot.commands.getRenderSnapshot().hoverCanvas.height, 400);

let bindingDisposed = false;
const binding = plot.use(() => () => {
  bindingDisposed = true;
});
binding.dispose();
assert.equal(bindingDisposed, true);

const contextLost = new Event('webglcontextlost', { cancelable: true });
plot.commands.getCanvas().dispatchEvent(contextLost);
assert.equal(contextLost.defaultPrevented, true);
assert.equal(renderers[0]!.disposed, true);
assert.equal(hoverRenderers[0]!.disposed, true);

// A stream (or a client view) can replace buffers before WebGL2 returns.
plot.update({ buffers: createBuffers(), axisViewports: { b: { min: 1.25, max: 2.5 } } });
assert.equal(renderers.length, 1);
assert.equal(hoverRenderers.length, 1);
assert.equal(plot.commands.getRenderSnapshot().renderState, 'rendering');

plot.commands.getCanvas().dispatchEvent(new Event('webglcontextrestored'));
assert.equal(renderers.length, 2);
assert.deepEqual(renderers[1]!.axisViewports.b, { min: 1.25, max: 2.5 });
assert.equal(hoverRenderers.length, 2);

// The canvas of the hovered lines can be lost on its own. What happens until it is back still counts.
plot.commands.setHoverState({ dimBackground: true, sourceIndex: 1, sourceIndices: Uint32Array.of(1) });
assert.equal(plot.commands.getCanvas().style.opacity, '0.25');
plot.commands.getHoverCanvas().dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
assert.deepEqual([renderers[1]!.disposed, hoverRenderers[1]!.disposed], [false, true]);
plot.commands.setHoverState({ dimBackground: false, sourceIndex: 0 });
assert.equal(plot.commands.getCanvas().style.opacity, '');
plot.commands.getHoverCanvas().dispatchEvent(new Event('webglcontextrestored'));
assert.deepEqual(hoverRenderers[2]!.hoverUpdates, [0]);

// Losing both canvases keeps the hovered row too, in any order of their return. Other data does not.
const dimmed = { dimBackground: true, sourceIndex: 1, sourceIndices: Uint32Array.of(1) };
const both = () => [plot.commands.getCanvas(), plot.commands.getHoverCanvas()];
const lose = () => both().forEach((target) => target.dispatchEvent(new Event('webglcontextlost', { cancelable: true })));
const restore = (targets: HTMLCanvasElement[]) => targets.forEach((target) => target.dispatchEvent(new Event('webglcontextrestored')));
for (const targets of [both(), both().reverse()]) {
  plot.commands.setHoverState({ dimBackground: false, sourceIndex: null });
  lose();
  plot.commands.setHoverState(dimmed);
  restore(targets);
  assert.deepEqual([hoverRenderers.at(-1)!.hoverUpdates, plot.commands.getCanvas().style.opacity], [[1], '0.25']);
}
lose();
plot.update({ buffers: createBuffers() });
restore(both());
assert.deepEqual([hoverRenderers.at(-1)!.hoverUpdates, plot.commands.getCanvas().style.opacity], [[], '']);
plot.commands.setHoverState({ dimBackground: false, sourceIndex: null });

// A new renderer neither commits a brush preview nor ends it.
plot.commands.commitBrushIntervals({ a: [{ max: 2, min: 1 }] });
const committedBrush = plot.commands.getStateSnapshot();
const previewedBrush = { a: [{ max: 1, min: 0 }] };
plot.commands.previewBrushIntervals(previewedBrush);
plot.update({ preserveDrawingBuffer: true });
assert.deepEqual(plot.commands.getStateSnapshot().brush.brushIntervals, previewedBrush);
assert.deepEqual(plot.commands.getStateSnapshot().selectedSourceIndices, committedBrush.selectedSourceIndices);
plot.commands.cancelBrushPreview();
assert.deepEqual(plot.commands.getStateSnapshot().brush.brushIntervals, committedBrush.brush.brushIntervals);
plot.update({ preserveDrawingBuffer: false });
plot.commands.clearBrushes({ source: 'test-hook' });

// Neither do new rows of a client view, also with a renderer that cannot take them.
{
  const buffers = createBuffers();
  const view = createParallelClientDataView({ buffers });
  const viewPlot = createParallelFastPlot(new FakeElement(document as unknown as FakeDocument) as unknown as HTMLElement, {
    buffers, clientView: { view }, hoverRendererFactory, rendererFactory, selectedVisualUpdateDelayMs: 0,
  });
  const commits: ParallelBrushIntervals[] = [];
  viewPlot.on('brushcommit', (event) => commits.push(event.brushIntervals));
  viewPlot.commands.previewBrushIntervals(previewedBrush);
  view.setRowMask(createRowMask([0, 1], buffers.recordCount));
  assert.deepEqual([commits, viewPlot.commands.getStateSnapshot().brush.brushIntervals], [[], previewedBrush]);
  viewPlot.commands.cancelBrushPreview();
  assert.deepEqual(viewPlot.commands.getStateSnapshot().brush.brushIntervals, {});
  viewPlot.commands.commitBrushIntervals(previewedBrush);
  view.setRowMask(null);
  assert.deepEqual(viewPlot.commands.getStateSnapshot().brush.brushIntervals, previewedBrush);
  // Rows selected by a command stay selected without brushes.
  viewPlot.commands.clearBrushes();
  viewPlot.commands.setSelectedSourceIndices(Uint32Array.of(1));
  view.setRowMask(createRowMask([1], buffers.recordCount));
  assert.deepEqual([...viewPlot.commands.getStateSnapshot().selectedSourceIndices], [1]);
  // A key of the application clears them too. The default one waits for a brush.
  const escape = (own: boolean) => {
    const input = new ManualInputAdapter();
    const binding = viewPlot.use(createDefaultParallelBindings({
      ...(own ? { gestures: { 'key:escape': 'clear' } } : {}), inputAdapter: input,
    }));
    input.emit('key', makeKeyEvent('keydown', { code: 'Escape', key: 'Escape' }));
    binding.dispose();
    return viewPlot.commands.getStateSnapshot().selectedSourceIndices.length;
  };
  assert.deepEqual([escape(false), escape(true)], [1, 0]);
  // A preview is not part of the selection yet.
  const filters: unknown[] = [];
  viewPlot.on('selectionchange', (event) => filters.push(event.filters, event.brushIntervals));
  viewPlot.commands.previewBrushIntervals(previewedBrush);
  view.setRowMask(null);
  assert.deepEqual(filters, [[], {}]);
  viewPlot.dispose();
}

const restoredRendererDrawCount = renderers.at(-1)!.draws.length;

let disposeEventCount = 0;
plot.on('dispose', () => {
  disposeEventCount += 1;
});
plot.dispose();
assert.equal(disposeEventCount, 1);
assert.equal(host.children.length, 0);
assert.equal(renderers.at(-1)!.disposed, true);
assert.equal(hoverRenderers[1]!.disposed, true);

plot.commands.render();
plot.commands.setSelectedSourceIndices(new Uint32Array([0]));
plot.commands.setHoverSourceIndex(0);
plot.update({ lineOpacityScale: 2 });
plot.use(() => {
  throw new Error('disposed plot should not attach bindings');
});
assert.equal(renderers.at(-1)!.draws.length, restoredRendererDrawCount);
assert.deepEqual(hoverEvents, [1, -1, 1, -1, 1, -1, 1, 0, -1, -1]);

console.log('parallel-fast engine lifecycle tests passed');
