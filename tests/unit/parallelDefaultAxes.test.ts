import assert from 'node:assert/strict';

import { createParallelFastBuffers } from '../../packages/m-charts/src/m-parallel/core/index.ts';
import type {
  ParallelAxisViewports,
  ParallelBrushIntervals,
  ParallelBuffers,
} from '../../packages/m-charts/src/m-parallel/core/index.ts';
import { createDefaultParallelAxes } from '../../packages/m-charts/src/m-parallel/engine/index.ts';
import type {
  ParallelFastOverlayDescriptor,
  ParallelFastPlotInstance,
} from '../../packages/m-charts/src/m-parallel/engine/index.ts';
import {
  createAxisModel,
  getNumericTickCount,
} from '../../packages/m-charts/src/m-parallel/engine/defaultParallelAxes.ts';

// A small DOM: enough for the axes to build, reorder and remove their nodes.
class FakeNode {
  parent: FakeElement | null = null;
  textValue = '';
  constructor(readonly ownerDocument: FakeDocument) {}
  get textContent(): string {
    return this.textValue;
  }
  set textContent(value: string) {
    this.textValue = value;
  }
  remove(): void {
    if (this.parent === null) return;
    this.parent.children.splice(this.parent.children.indexOf(this as unknown as FakeElement), 1);
    this.parent = null;
  }
  getRootNode(): FakeDocument {
    return this.ownerDocument;
  }
}

class FakeStyle {
  readonly values = new Map<string, string>();
  setProperty(name: string, value: string): void {
    this.values.set(name, value);
  }
  set top(value: string) {
    this.values.set('top', value);
  }
}

class FakeElement extends FakeNode {
  children: (FakeElement | FakeNode)[] = [];
  className = '';
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, ((event: { stopPropagation(): void }) => void)[]>();
  readonly style = new FakeStyle();
  constructor(ownerDocument: FakeDocument, readonly tagName: string) {
    super(ownerDocument);
  }
  override get textContent(): string {
    return this.children.length > 0 ? this.children.map((child) => child.textContent).join('') : this.textValue;
  }
  override set textContent(value: string) {
    this.children = [];
    this.textValue = value;
  }
  get firstElementChild(): FakeElement | null {
    return (this.children.find((child) => child instanceof FakeElement) as FakeElement | undefined) ?? null;
  }
  get nextElementSibling(): FakeElement | null {
    const siblings = this.parent?.children ?? [];
    return (siblings.slice(siblings.indexOf(this) + 1).find((child) => child instanceof FakeElement) as FakeElement | undefined) ?? null;
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  append(...nodes: (FakeElement | FakeNode)[]): void {
    for (const node of nodes) {
      node.remove();
      node.parent = this;
      this.children.push(node);
    }
  }
  prepend(...nodes: (FakeElement | FakeNode)[]): void {
    for (const node of [...nodes].reverse()) {
      node.remove();
      node.parent = this;
      this.children.unshift(node);
    }
  }
  after(node: FakeElement): void {
    node.remove();
    const siblings = this.parent!.children;
    siblings.splice(siblings.indexOf(this) + 1, 0, node);
    node.parent = this.parent;
  }
  replaceChildren(...nodes: (FakeElement | FakeNode)[]): void {
    for (const child of [...this.children]) child.remove();
    this.textValue = '';
    this.append(...nodes);
  }
  addEventListener(type: string, listener: (event: { stopPropagation(): void }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  dispatch(type: string): boolean {
    let stopped = false;
    for (const listener of this.listeners.get(type) ?? []) listener({ stopPropagation: () => { stopped = true; } });
    return stopped;
  }
  queryAll(predicate: (element: FakeElement) => boolean): FakeElement[] {
    return this.children.flatMap((child) => child instanceof FakeElement
      ? [...(predicate(child) ? [child] : []), ...child.queryAll(predicate)]
      : []);
  }
  byClass(name: string): FakeElement[] {
    return this.queryAll((element) => element.className.split(' ').includes(name));
  }
  byTestId(id: string): FakeElement[] {
    return this.queryAll((element) => element.getAttribute('data-testid') === id);
  }
}

class FakeDocument {
  readonly head: FakeElement;
  readonly defaultView = {};
  constructor() {
    this.head = new FakeElement(this, 'head');
  }
  createElement(tagName: string): FakeElement {
    return new FakeElement(this, tagName);
  }
  createTextNode(text: string): FakeNode {
    const node = new FakeNode(this);
    node.textContent = text;
    return node;
  }
}

function createBuffers(): ParallelBuffers {
  const count = 6;
  return createParallelFastBuffers({
    axes: [
      { key: 'latency', kind: 'numeric', label: 'Latency', unit: 'ms' },
      {
        categories: [
          { label: 'Queued', value: 'queued' },
          { label: 'Running', value: 'running' },
          { label: 'Done', value: 'done' },
        ],
        key: 'stage',
        kind: 'categorical',
        label: 'Stage',
      },
      { key: 'accepted', kind: 'boolean', label: 'Accepted' },
    ],
    axisOrder: ['latency', 'stage', 'accepted'],
    ids: Array.from({ length: count }, (_, index) => `r${index}`),
    valuesByAxis: {
      accepted: [true, false, true, true, false, true],
      latency: new Float64Array([0, 20, 40, 60, 80, Number.NaN]),
      stage: ['queued', 'running', 'done', 'queued', 'running', 'done'],
    },
  });
}

type Handler = (payload: unknown) => void;

function createFakePlot(buffers: ParallelBuffers) {
  const document = new FakeDocument();
  const host = document.createElement('div');
  const handlers = new Map<string, Set<Handler>>();
  const state = {
    axisViewports: {} as ParallelAxisViewports,
    buffers,
    overlays: [] as readonly ParallelFastOverlayDescriptor[],
    setViewportCalls: [] as { axisViewports: ParallelAxisViewports; source?: string }[],
  };
  const emit = (event: string, payload: unknown = {}) => {
    for (const handler of handlers.get(event) ?? []) handler(payload);
  };
  const plot = {
    commands: {
      getHostElement: () => host,
      getLayout: () => ({ axisOrder: state.buffers.axisOrder, axisPositions: [], height: 480, width: 800 }),
      getOverlays: () => state.overlays,
      getStateSnapshot: () => ({ axisViewports: state.axisViewports, buffers: state.buffers }),
      setAxisViewports(axisViewports: ParallelAxisViewports, options?: { source?: string }) {
        state.setViewportCalls.push({ axisViewports, source: options?.source });
        state.axisViewports = axisViewports;
        emit('axisviewportchange', { axisViewports });
      },
    },
    on(event: string, handler: Handler) {
      const set = handlers.get(event) ?? new Set<Handler>();
      set.add(handler);
      handlers.set(event, set);
      return () => set.delete(handler);
    },
  };
  return {
    document,
    emit,
    handlerCount: () => [...handlers.values()].reduce((sum, set) => sum + set.size, 0),
    host,
    plot: plot as unknown as ParallelFastPlotInstance,
    state,
  };
}

function setBrushes(fake: ReturnType<typeof createFakePlot>, brushIntervals: ParallelBrushIntervals) {
  fake.state.overlays = [
    ...fake.state.overlays.filter((overlay) => overlay.kind !== 'axis-brush'),
    { activeBrushes: [], brushIntervals, id: 'axis-brush', kind: 'axis-brush' },
  ];
  fake.emit('overlaychange');
}

// Tick counts and labels.
{
  assert.equal(getNumericTickCount(3), 6);
  assert.equal(getNumericTickCount(6), 5);
  assert.equal(getNumericTickCount(9), 4);
  const buffers = createBuffers();
  const latency = createAxisModel(buffers, 'latency', 0, {}, {}, 480, {});
  assert.equal(latency.ticks.length, 6);
  assert.equal(latency.renderedTicks.length, 4, 'numeric boundaries render as values, not ticks');
  assert.equal(latency.boundaries.min.label, latency.ticks[0]!.label);
  assert.equal(latency.missingValues, true);
  assert.equal(latency.unit, ' ms');
  const stage = createAxisModel(buffers, 'stage', 1, {}, {}, 480, {});
  assert.equal(stage.discrete, true);
  assert.deepEqual(stage.renderedTicks.map((tick) => tick.label), ['Queued', 'Running', 'Done']);
  // Short plots label fewer categories.
  assert.equal(createAxisModel(buffers, 'stage', 1, {}, {}, 40, {}).ticks.length, 2);
  const custom = createAxisModel(buffers, 'latency', 0, { latency: { max: 50, min: 10 } }, {}, 480, {
    formatTick: (value) => `v${value}`,
    tickCount: 3,
    title: (axis) => axis.toUpperCase(),
  });
  assert.equal(custom.ticks.length, 3);
  assert.ok(custom.ticks.every((tick) => tick.label.startsWith('v')));
  assert.equal(custom.label, 'LATENCY');
  assert.equal(custom.aboveViewport, true);
  assert.equal(custom.belowViewport, true);
  // A coarse formatTick cannot show a label twice: interior repeats drop out.
  const rounded = createAxisModel(buffers, 'latency', 0, { latency: { max: 100, min: 0 } }, {}, 480, {
    formatTick: (value) => String(Math.round(value / 50) * 50),
    tickCount: 6,
  });
  assert.deepEqual(rounded.ticks.map((tick) => tick.label), ['0', '0', '50', '50', '100', '100']);
  assert.equal(rounded.boundaries.min.label, '0');
  assert.equal(rounded.boundaries.max.label, '100');
  assert.deepEqual(rounded.renderedTicks.map((tick) => tick.label), ['50']);
}

// DOM, updates, restore buttons and disposal.
{
  const fake = createFakePlot(createBuffers());
  const axes = createDefaultParallelAxes({ className: 'my-axes' });
  const disposable = axes.attach(fake.plot);
  const root = fake.host.children[0] as FakeElement;
  assert.equal(root.getAttribute('data-testid'), 'parallel-fast-axis-overlay');
  assert.equal(root.className, 'parallel-fast-axis-overlay parallel-fast-axis-defaults my-axes');
  assert.equal(root.getAttribute('data-axis-count'), '3');
  assert.equal(root.style.values.get('--parallel-fast-axis-label-max-width'), '9.5rem');
  const guides = root.byClass('parallel-fast-axis-guide');
  assert.deepEqual(guides.map((guide) => guide.getAttribute('data-axis')), ['latency', 'stage', 'accepted']);
  assert.ok(guides[0]!.className.includes('parallel-fast-axis-guide-first'));
  assert.ok(guides[2]!.className.includes('parallel-fast-axis-guide-last'));
  assert.equal(guides[1]!.style.values.get('left'), '50%');
  assert.deepEqual(root.byTestId('parallel-fast-axis-label').map((label) => label.textContent), ['Latency', 'Stage', 'Accepted']);
  assert.equal(guides[0]!.byTestId('parallel-fast-axis-value-max').length, 1);
  assert.equal(guides[1]!.byTestId('parallel-fast-axis-value-max').length, 0, 'categorical axes show every category as a tick');
  assert.equal(guides[0]!.byClass('parallel-fast-axis-tick-unit')[0]?.textContent, ' ms');
  assert.equal(guides[0]!.getAttribute('data-missing-values'), 'true');
  assert.equal(root.byTestId('parallel-axis-restore-min').length, 0);
  // Default styles install once, as a <style> where constructed sheets are unavailable.
  assert.equal(fake.document.head.children.length, 1);
  // The default stylesheet, not inline styles, positions the root, so host CSS can override it.
  assert.equal(root.style.values.has('position'), false);
  assert.equal(root.style.values.has('inset'), false);
  assert.match(
    (fake.document.head.children[0] as FakeElement).textContent,
    /:where\(\.parallel-fast-axis-defaults\)\{position:absolute;inset:0;/u,
  );

  // Hover inspection changes overlays without touching the brushes: no rebuild.
  const latencyTicks = guides[0]!.byTestId('parallel-fast-axis-tick')[0];
  fake.emit('overlaychange');
  assert.equal(guides[0]!.byTestId('parallel-fast-axis-tick')[0], latencyTicks);

  setBrushes(fake, { stage: [{ max: 1, min: 0 }], latency: { max: 60, min: 20 } });
  const brush = guides[0]!.byTestId('parallel-fast-axis-brush')[0]!;
  assert.equal(brush.getAttribute('data-brush-min'), '20');
  assert.equal(brush.getAttribute('data-axis-range-index'), '0');
  assert.equal(brush.byClass('parallel-fast-axis-brush-band').length, 1);
  // The band lists the maximum first, matching the top-to-bottom axis.
  assert.deepEqual(
    brush.byClass('parallel-fast-axis-brush-band')[0]!.children.map((child) => child.textContent),
    [brush.getAttribute('data-formatted-max'), brush.getAttribute('data-formatted-min')],
  );
  assert.equal(brush.byClass('parallel-fast-axis-brush-handle-max').length, 1);
  assert.equal(guides[1]!.byTestId('parallel-fast-axis-brush')[0]!.getAttribute('data-formatted-max'), 'Running');
  // Unchanged axes keep their nodes.
  assert.equal(guides[2]!.byTestId('parallel-fast-axis-tick').length, 2);

  // A zoomed axis shows overflow rails and restore buttons that reset one end.
  fake.state.axisViewports = { latency: { max: 50, min: 10 } };
  fake.emit('axisviewportpreview');
  assert.equal(guides[0]!.getAttribute('data-above-viewport'), 'true');
  const restoreMax = guides[0]!.byTestId('parallel-axis-restore-max')[0]!;
  assert.equal(restoreMax.getAttribute('aria-label'), 'Restore full maximum for Latency');
  assert.equal(restoreMax.dispatch('pointerdown'), true, 'plot gestures must not start on the button');
  restoreMax.dispatch('click');
  assert.deepEqual(fake.state.setViewportCalls.at(-1), { axisViewports: { latency: { max: 80, min: 10 } }, source: 'pointer' });
  guides[0]!.byTestId('parallel-axis-restore-min')[0]!.dispatch('click');
  assert.deepEqual(fake.state.setViewportCalls.at(-1)!.axisViewports, {});
  assert.equal(guides[0]!.byTestId('parallel-axis-restore-min').length, 0);

  // New data with a different axis order reorders and removes guides.
  fake.state.buffers = { ...createBuffers(), axisCount: 2, axisOrder: ['accepted', 'latency'] };
  fake.emit('layoutchange');
  assert.deepEqual(root.byClass('parallel-fast-axis-guide').map((guide) => guide.getAttribute('data-axis')), ['accepted', 'latency']);
  assert.equal(root.getAttribute('data-axis-count'), '2');

  // Options can change in place.
  axes.update({ defaultStyles: false, restoreButtons: false, title: false });
  assert.equal(root.className, 'parallel-fast-axis-overlay my-axes');
  assert.equal(root.byTestId('parallel-fast-axis-label').length, 0);
  assert.equal(fake.document.head.children.length, 0);
  // update() merges: a later partial update keeps the earlier options.
  const latencyTickCount = () =>
    root.byClass('parallel-fast-axis-guide')[1]!.byTestId('parallel-fast-axis-tick').length;
  const defaultTickCount = latencyTickCount();
  axes.update({ tickCount: 3 });
  assert.equal(root.className, 'parallel-fast-axis-overlay my-axes');
  assert.equal(root.byTestId('parallel-fast-axis-label').length, 0);
  assert.ok(latencyTickCount() < defaultTickCount);

  // redraw() rebuilds from the current plot state without an event.
  const beforeRedraw = root.byClass('parallel-fast-axis-guide')[0]!.byTestId('parallel-fast-axis-tick')[0];
  axes.redraw();
  assert.notEqual(root.byClass('parallel-fast-axis-guide')[0]!.byTestId('parallel-fast-axis-tick')[0], beforeRedraw);

  disposable.dispose();
  axes.redraw();
  assert.equal(fake.host.children.length, 0);
  assert.equal(fake.handlerCount(), 0);
  disposable.dispose();
}

// Plot disposal removes the axes and releases shared styles last.
{
  const first = createFakePlot(createBuffers());
  const axes = createDefaultParallelAxes();
  axes.attach(first.plot);
  const second = axes.attach(first.plot);
  assert.equal(first.document.head.children.length, 1);
  first.emit('dispose');
  assert.equal(first.host.children.length, 0);
  assert.equal(first.document.head.children.length, 0);
  second.dispose();
}

console.log('parallel default axes tests passed');
