import assert from 'node:assert/strict';

import {
  createDefaultHistogramAxes,
  createHistogramPlot,
  type HistogramRendererLike,
} from '../../packages/m-charts/src/m-histogram/engine/index.ts';
import {
  createHistogramCountTicks,
  formatHistogramAxisTitle,
  formatHistogramCountAxisTitle,
  type HistogramColumns,
  type HistogramPlotSpec,
} from '../../packages/m-charts/src/m-histogram/core/index.ts';
import * as root from '../../packages/m-charts/src/index.ts';

// Count ticks: compact labels, and one shared precision when they collide.
const labels = (min: number, max: number, count?: number) =>
  createHistogramCountTicks({ max, min }, count).map((tick) => tick.label);
assert.deepEqual(labels(0, 100), ['0', '25', '50', '75', '100']);
assert.deepEqual(labels(0, 20_000), ['0', '5K', '10K', '15K', '20K']);
assert.deepEqual(labels(1_000, 1_100), ['1,000', '1,025', '1,050', '1,075', '1,100']);
assert.deepEqual(labels(110_000, 110_010), ['110000', '110002.5', '110005', '110007.5', '110010']);
assert.deepEqual(labels(0, 10, 3), ['0', '5', '10']);
assert.deepEqual(labels(4, 4), ['4']);
assert.equal(formatHistogramAxisTitle({ key: 'l', kind: 'numeric', label: 'Latency', unit: 'ms' }, 'l'), 'Latency (ms)');
assert.equal(formatHistogramAxisTitle({ key: 'l', kind: 'numeric', label: 'Latency (ms)', unit: 'ms' }, 'l'), 'Latency (ms)');
assert.equal(formatHistogramCountAxisTitle(undefined, 'fallback'), '# fallback');
assert.equal(root.createDefaultHistogramAxes, createDefaultHistogramAxes);
assert.equal(root.createHistogramCountTicks, createHistogramCountTicks);

// A small DOM: enough for the engine and SVG axes.
class FakeNode {
  readonly children: FakeNode[] = [];
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly classList = {
    add: (...tokens: string[]) => {
      this.className = [...new Set([...this.className.split(/\s+/u).filter(Boolean), ...tokens])].join(' ');
    },
  };
  className = '';
  parentElement: FakeNode | null = null;
  private text = '';
  private rect = { height: 0, width: 0 };

  constructor(readonly ownerDocument: FakeDocument, readonly tagName: string) {}

  get childNodes(): FakeNode[] { return this.children; }
  get lastElementChild(): FakeNode | null { return this.children.at(-1) ?? null; }
  get textContent(): string { return this.text + this.children.map((child) => child.textContent).join(''); }
  set textContent(value: string) { this.text = value; }

  addEventListener(): void {}
  removeEventListener(): void {}
  append(...nodes: FakeNode[]): void { for (const node of nodes) this.insertBefore(node, null); }
  insertBefore(node: FakeNode, reference: FakeNode | null): void {
    node.remove();
    node.parentElement = this;
    const index = reference === null ? -1 : this.children.indexOf(reference);
    if (index < 0) this.children.push(node);
    else this.children.splice(index, 0, node);
  }
  remove(): void {
    if (this.parentElement === null) return;
    this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1);
    this.parentElement = null;
  }
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  removeAttribute(name: string): void { this.attributes.delete(name); }
  getBoundingClientRect() {
    return { bottom: this.rect.height, height: this.rect.height, left: 0, right: this.rect.width,
      top: 0, width: this.rect.width, x: 0, y: 0, toJSON: () => ({}) };
  }
  setRect(width: number, height: number): void { this.rect = { height, width }; }
  querySelectorAll(className: string): FakeNode[] {
    const found: FakeNode[] = [];
    const visit = (node: FakeNode) => {
      if ((node.getAttribute('class') ?? '').split(' ').includes(className)) found.push(node);
      node.children.forEach(visit);
    };
    this.children.forEach(visit);
    return found;
  }
}

class FakeDocument {
  createElement(tag: string): FakeNode { return new FakeNode(this, tag); }
  createElementNS(_namespace: string, tag: string): FakeNode { return new FakeNode(this, tag); }
}

const document = new FakeDocument();
Object.assign(globalThis, {
  devicePixelRatio: 1,
  document,
  window: { addEventListener: () => {}, removeEventListener: () => {} },
});

const spec = {
  mode: 'histogram',
  parameters: [
    { domain: { max: 10, min: 0 }, key: 'temperature', kind: 'numeric', label: 'Temperature', unit: '°C' },
    {
      categories: [{ encoded: 0, label: 'Off', value: false }, { encoded: 1, label: 'On', value: true }],
      key: 'active', kind: 'boolean', label: 'Active',
    },
  ],
  subplots: [
    { id: 'temperature', label: 'Temperature', parameterKey: 'temperature' },
    { id: 'active', label: 'Active', parameterKey: 'active' },
  ],
} as const satisfies HistogramPlotSpec;
const columns: HistogramColumns = {
  ids: ['a', 'b', 'c', 'd'],
  sourceIndex: new Uint32Array([0, 1, 2, 3]),
  valuesByParameter: { active: [true, false, true, true], temperature: [1, 1.5, 5, 9] },
};
const renderer: HistogramRendererLike = { dispose() {}, render: () => null, update() {} };

const host = new FakeNode(document, 'div');
host.setRect(420, 260);
const plot = createHistogramPlot(host as unknown as HTMLElement, {
  binSizes: [{ binSize: 2, mode: 'continuous', parameterKey: 'temperature', subplotId: 'temperature' }],
  columns,
  rendererFactory: () => renderer,
  spec,
});
const overlay = plot.overlayElement as unknown as FakeNode;
const layoutEvents: string[] = [];
plot.on('layoutchange', (event) => layoutEvents.push(event.reason));
assert.equal(plot.commands.getSpec(), spec);
assert.equal(plot.commands.getLayout().widthCssPx, 420);

const axes = createDefaultHistogramAxes();
const attached = plot.use(axes);
const svg = overlay.children[0]!;
assert.equal(svg.getAttribute('data-testid') ?? svg.dataset.testid, 'histogram-default-axes');
assert.equal(svg.getAttribute('class'), 'histogram-fast-overlay');
assert.equal(svg.getAttribute('viewBox'), '0 0 420 260');
assert.equal(svg.style.pointerEvents, 'none');
assert.equal(svg.children.length, 2);

const frames = svg.querySelectorAll('histogram-fast-overlay-plot-frame');
assert.deepEqual(frames.map((frame) => frame.getAttribute('data-plot-id')), ['temperature', 'active']);
const subplot = (id: string) => svg.querySelectorAll('histogram-fast-overlay-plot-frame')
  .find((frame) => frame.getAttribute('data-plot-id') === id)!.parentElement!;
const texts = (node: FakeNode, className: string) => node.querySelectorAll(className).map((item) => item.textContent);
assert.deepEqual(texts(subplot('active'), 'histogram-fast-overlay-x-label'), ['false', 'true']);
assert.equal(texts(subplot('temperature'), 'histogram-fast-overlay-y-label').length, 5);
assert.deepEqual(texts(svg, 'histogram-fast-overlay-axis-title'), ['# Temperature (°C)', '# Active']);
const temperatureXLabels = subplot('temperature').querySelectorAll('histogram-fast-overlay-x-label');
assert.ok(temperatureXLabels.length >= 2 && temperatureXLabels.length <= 5);
assert.equal(temperatureXLabels[0]!.getAttribute('text-anchor'), 'start');
assert.equal(temperatureXLabels.at(-1)!.getAttribute('text-anchor'), 'end');

// Viewport changes redraw and reuse the tick nodes.
const firstYLabel = subplot('temperature').querySelectorAll('histogram-fast-overlay-y-label')[0];
const viewport = plot.commands.getStateSnapshot().viewport;
plot.commands.setViewport({
  subplotById: { ...viewport.subplotById, temperature: { x: { max: 8, min: 2 }, y: { max: 100, min: 0 } } },
}, 'programmatic', 'preview');
assert.deepEqual(texts(subplot('temperature'), 'histogram-fast-overlay-y-label'), ['0', '25', '50', '75', '100']);
assert.equal(subplot('temperature').querySelectorAll('histogram-fast-overlay-y-label')[0], firstYLabel);

// Resize and spec updates report a layout change; the axes follow it.
host.setRect(800, 300);
plot.commands.resize();
assert.equal(svg.getAttribute('viewBox'), '0 0 800 300');
plot.update({ spec: { ...spec, subplots: [spec.subplots[0]] } });
assert.deepEqual(layoutEvents, ['resize', 'update']);
assert.equal(svg.children.length, 1);
plot.update({ spec });
assert.equal(svg.children.length, 2);
assert.deepEqual(svg.querySelectorAll('histogram-fast-overlay-plot-frame').map((frame) => frame.getAttribute('data-plot-id')),
  ['temperature', 'active']);

// Options: formatter, title override, extra class.
axes.update({
  className: 'my-axes',
  formatTick: ({ axis, label }) => (axis === 'x' ? `x:${label}` : label),
  title: false,
  xTickCount: 3,
});
assert.equal(svg.getAttribute('class'), 'histogram-fast-overlay my-axes');
assert.deepEqual(texts(subplot('active'), 'histogram-fast-overlay-x-label'), ['x:false', 'x:true']);
assert.equal(subplot('temperature').querySelectorAll('histogram-fast-overlay-x-label').length, 3);
assert.equal(svg.querySelectorAll('histogram-fast-overlay-axis-title')[0]!.getAttribute('display'), 'none');
axes.update({ title: ({ subplotId }) => `Count of ${subplotId}` });
assert.deepEqual(texts(svg, 'histogram-fast-overlay-axis-title'), ['Count of temperature', 'Count of active']);
// Letters keep their shape, unless the title is too long for its plot.
const getTitleLengths = () => svg.querySelectorAll('histogram-fast-overlay-axis-title').map((title) => title.getAttribute('textLength'));
axes.update({ title: ({ subplotId }) => (subplotId === 'active' ? 'Count of active' : 'Count') });
assert.ok(getTitleLengths()[0] == null && Number(getTitleLengths()[1]) > 24);
axes.update({ title: ({ subplotId }) => `Count of ${subplotId}` });

// A coarse formatTick cannot show a label twice: repeated interior ticks drop out.
plot.commands.setViewport({
  subplotById: { ...viewport.subplotById, temperature: { x: { max: 8, min: 2 }, y: { max: 100, min: 0 } } },
}, 'programmatic', 'preview');
axes.update({ formatTick: ({ axis, label, value }) => (axis === 'x' ? String(Math.round(value / 5) * 5) : label), xTickCount: 6 });
assert.deepEqual(texts(subplot('temperature'), 'histogram-fast-overlay-x-label'), ['0', '5', '10']);
assert.equal(subplot('temperature').querySelectorAll('histogram-fast-overlay-x-label')[1]!.getAttribute('text-anchor'), 'middle');
// Category axes keep every category, even when the formatter merges labels.
assert.deepEqual(texts(subplot('active'), 'histogram-fast-overlay-x-label'), ['0', '0']);

// Dispose removes the DOM and stops listening.
// Translucent defaults live in the stroke colour, so CSS strokes replace them
// instead of multiplying with a stroke-opacity.
const frame = svg.querySelectorAll('histogram-fast-overlay-plot-frame')[0]!;
const gridLine = svg.querySelectorAll('histogram-fast-overlay-grid-line')[0]!;
assert.equal(frame.getAttribute('stroke'), 'color-mix(in srgb, currentColor 35%, transparent)');
assert.equal(gridLine.getAttribute('stroke'), 'color-mix(in srgb, currentColor 15%, transparent)');
assert.equal(frame.getAttribute('stroke-opacity'), null);
assert.equal(gridLine.getAttribute('stroke-opacity'), null);

// One binding can serve several plots; update() and redraw() reach each one.
const secondHost = new FakeNode(document, 'div');
secondHost.setRect(300, 200);
const secondPlot = createHistogramPlot(secondHost as unknown as HTMLElement, {
  columns, rendererFactory: () => renderer, spec,
});
const secondAttached = secondPlot.use(axes);
const secondSvg = (secondPlot.overlayElement as unknown as FakeNode).children[0]!;
axes.update({ className: 'shared' });
assert.equal(svg.getAttribute('class'), 'histogram-fast-overlay shared');
assert.equal(secondSvg.getAttribute('class'), 'histogram-fast-overlay shared');
// update() merges: the earlier title function still applies.
assert.deepEqual(texts(secondSvg, 'histogram-fast-overlay-axis-title'), ['Count of temperature', 'Count of active']);
secondHost.setRect(320, 200);
axes.redraw();
assert.equal(secondSvg.getAttribute('viewBox'), '0 0 320 200');
secondAttached.dispose();
assert.equal((secondPlot.overlayElement as unknown as FakeNode).children.length, 0);
secondPlot.dispose();

attached.dispose();
assert.equal(overlay.children.length, 0);
plot.commands.setViewport(viewport, 'programmatic', 'commit');
assert.equal(overlay.children.length, 0);

// Disposing the plot disposes axes attached through use().
plot.use(createDefaultHistogramAxes({ className: 'second' }));
assert.equal(overlay.children.length, 1);
plot.dispose();
assert.equal(overlay.children.length, 0);

console.log('histogram default axes tests passed');
