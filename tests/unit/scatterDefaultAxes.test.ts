import assert from 'node:assert/strict';

import {
  createDefaultScatterAxes,
  createFastScatterPlot,
  type FastScatterLayoutChangeEvent,
  type FastScatterPlotOptions,
  type FastScatterRendererLike,
} from '../../packages/m-charts/src/m-scatter/engine/index.ts';
import { appendFastScatterEngineData } from '../../packages/m-charts/src/m-scatter/engine/createScatterEngine.ts';
import { createScatterAxesModel } from '../../packages/m-charts/src/m-scatter/engine/defaultScatterAxes.ts';
import type { FastScatterViewport } from '../../packages/m-charts/src/m-scatter/core/index.ts';

class FakeElement {
  readonly attributes = new Map<string, string>();
  readonly children: FakeElement[] = [];
  readonly classList = {
    add: (...tokens: string[]) => {
      this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...tokens])].join(' ');
    },
  };
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  className = '';
  parentElement: FakeElement | null = null;
  textContent = '';
  private size = { height: 0, width: 0 };

  constructor(readonly ownerDocument: FakeDocument, readonly tagName: string) {}

  addEventListener(): void {}
  removeEventListener(): void {}
  append(...children: FakeElement[]): void {
    for (const child of children) this.adopt(child, this.children.length);
  }
  prepend(...children: FakeElement[]): void {
    children.forEach((child, index) => this.adopt(child, index));
  }
  replaceChildren(...children: FakeElement[]): void {
    for (const child of this.children) child.parentElement = null;
    this.children.length = 0;
    this.append(...children);
  }
  remove(): void {
    const siblings = this.parentElement?.children;
    if (siblings) siblings.splice(siblings.indexOf(this), 1);
    this.parentElement = null;
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  getBoundingClientRect(): DOMRect {
    const { height, width } = this.size;
    return { bottom: height, height, left: 0, right: width, top: 0, width, x: 0, y: 0, toJSON: () => ({}) };
  }
  setSize(width: number, height: number): void {
    this.size = { height, width };
  }
  /** Every descendant with this class. */
  findAllByClass(className: string): FakeElement[] {
    return this.children.flatMap((child) => [
      ...((child.getAttribute('class') ?? '').split(' ').includes(className) ? [child] : []),
      ...child.findAllByClass(className),
    ]);
  }
  /** Every descendant with this `data-testid`. */
  findAll(testId: string): FakeElement[] {
    return this.children.flatMap((child) => [
      ...(child.getAttribute('data-testid') === testId ? [child] : []),
      ...child.findAll(testId),
    ]);
  }
  private adopt(child: FakeElement, index: number): void {
    child.remove();
    child.parentElement = this;
    this.children.splice(index, 0, child);
  }
}

class FakeDocument {
  createElement(tagName: string): FakeElement {
    return Object.assign(new FakeElement(this, tagName), tagName === 'canvas' ? { height: 0, width: 0 } : {});
  }
  createElementNS(_namespace: string, tagName: string): FakeElement {
    return new FakeElement(this, tagName);
  }
}

const document = new FakeDocument();
Object.assign(globalThis, {
  devicePixelRatio: 1,
  document,
  window: { addEventListener: () => {}, removeEventListener: () => {} },
});

const viewport: FastScatterViewport = {
  x: { max: 100, min: 0 },
  yByPlot: { a: { max: 10, min: 0 }, b: { max: 1, min: -1 } },
};
const options: FastScatterPlotOptions = {
  axisMode: 'xy',
  columns: {
    axisByColumn: {
      a: { columnKey: 'a', kind: 'numeric', parameterName: 'a', title: 'A', unit: 'ms' },
    },
    ids: ['p0', 'p1'],
    x: new Float32Array([0, 100]),
    xKey: 'x',
    y: { a: new Float32Array([0, 10]), b: new Float32Array([-1, 1]) },
  },
  mode: 'pan',
  rendererFactory: () => ({
    dispose() {}, render() {}, resize() {}, update() {},
  }) as unknown as FastScatterRendererLike,
  spec: {
    plots: [{ id: 'a', label: 'Signal A', yKey: 'a' }, { id: 'b', label: 'Signal B', yKey: 'b' }],
    xLabel: 'Time',
  },
  viewport,
};

const host = new FakeElement(document, 'div');
host.setSize(800, 400);
const plot = createFastScatterPlot(host as unknown as HTMLElement, options);
const overlay = plot.overlayElement as unknown as FakeElement;

// The engine exposes the layout the axes draw from.
const layout = plot.commands.getLayout();
assert.equal(layout.widthCssPx, 800);
assert.equal(layout.heightCssPx, 400);
assert.deepEqual(layout.plotRects.map((rect) => rect.id), ['a', 'b']);
assert.equal(layout.xKey, 'x');
assert.equal(layout.axisByColumn?.a?.unit, 'ms');
assert.equal(layout.focusedPlotId, null);
assert.equal(layout.viewport, viewport);

// Ticks, labels and titles.
const model = createScatterAxesModel(layout, viewport);
assert.equal(model.length, 2);
assert.equal(model[0]!.xTicks.length, 5);
assert.deepEqual(model[0]!.xTicks.map((tick) => tick.anchor), ['start', 'middle', 'middle', 'middle', 'end']);
assert.equal(model[0]!.xTicks[0]!.pixel, layout.plotRects[0]!.xCssPx);
assert.equal(model[0]!.yTicks.length, 3);
assert.ok(model[0]!.yTicks.every((tick) => tick.label.endsWith('ms')), 'Y labels keep the axis unit.');
assert.equal(model[0]!.showXLabels, false);
assert.equal(model[0]!.xTitle, null);
assert.equal(model[1]!.showXLabels, true);
assert.equal(model[1]!.xTitle, 'Time');
assert.deepEqual(model.map((plotModel) => plotModel.yTitle), ['Signal A', 'Signal B']);
// Letters keep their shape, unless the title is too long for its plot.
assert.deepEqual(model.map((plotModel) => plotModel.yTitleLength), [undefined, undefined]);
const height = layout.plotRects[0]!.heightCssPx;
for (const yTitle of ['A title that is much longer than its plot is high', '\u6e29\u5ea6'.repeat(9)]) {
  assert.equal(createScatterAxesModel(layout, viewport, { yTitle })[0]!.yTitleLength, height - 24);
}

const custom = createScatterAxesModel(layout, viewport, {
  formatTick: ({ axis, label, value }) => axis === 'x' ? `${value}s` : label,
  xTickCount: 3,
  xTitle: 'Seconds',
  yTickCount: 4,
  yTitle: false,
});
assert.deepEqual(custom[1]!.xTicks.map((tick) => tick.label), ['0s', '50s', '100s']);
assert.equal(custom[1]!.xTitle, 'Seconds');
assert.equal(custom[0]!.yTicks.length, 4);
assert.deepEqual(custom.map((plotModel) => plotModel.yTitle), [null, null]);
assert.equal(createScatterAxesModel(layout, viewport, { xTitle: false })[1]!.xTitle, null);
// Interior ticks that repeat a shown label are dropped; boundaries stay.
const rounded = createScatterAxesModel(layout, viewport, {
  formatTick: ({ axis, label, value }) => axis === 'x' ? String(Math.round(value / 50) * 50) : label,
});
assert.deepEqual(rounded[1]!.xTicks.map((tick) => tick.label), ['0', '50', '100']);
assert.deepEqual(rounded[1]!.xTicks.map((tick) => tick.anchor), ['start', 'middle', 'end']);

// DOM, live updates and cleanup.
const layoutEvents: FastScatterLayoutChangeEvent['reason'][] = [];
plot.on('layoutchange', ({ reason }) => layoutEvents.push(reason));
const axesBinding = createDefaultScatterAxes({ className: 'custom-axes' });
const axes = plot.use(axesBinding);
const svg = overlay.children[0]!;
assert.equal(svg.tagName, 'svg');
assert.equal(svg.getAttribute('class'), 'scatter-fast-overlay custom-axes');
assert.equal(svg.getAttribute('viewBox'), '0 0 800 400');
assert.equal(svg.style.pointerEvents, 'none');
const hitRegions = () => svg.findAll('scatter-fast-hit-region');
assert.equal(hitRegions().length, 2);
assert.equal(hitRegions()[1]!.getAttribute('data-y-key'), 'b');
assert.equal(hitRegions()[1]!.getAttribute('data-plot-index'), '1');
assert.equal(svg.findAll('scatter-fast-overlay-x-title').length, 1);
assert.equal(svg.findAll('scatter-fast-overlay-x-title')[0]!.textContent, 'Time');
assert.equal(svg.findAll('scatter-fast-overlay-y-title').length, 2);
assert.equal(svg.findAll('scatter-fast-overlay-plot-a').length, 1);

// Preview viewports from drags move the axes before any commit.
const firstHitRegion = hitRegions()[0];
plot.commands.setViewport({ ...viewport, x: { max: 80, min: 20 } }, 'drag', 'preview');
assert.equal(hitRegions()[0], firstHitRegion, 'Redraws keep element identity for hit regions.');
assert.equal(hitRegions()[0]!.getAttribute('data-x-min'), '20');
assert.equal(hitRegions()[0]!.getAttribute('data-x-max'), '80');

// The lowest label of a plot stays clear of the highest one of the plot below. The outer ones keep their place.
{
  const [upper, lower] = plot.commands.getLayout().plotRects;
  const places = svg.findAllByClass('scatter-fast-overlay-y-label').map((label) => Number(label.getAttribute('y')));
  const [lastOfUpper, firstOfLower] = [upper!.yCssPx + upper!.heightCssPx - 4, lower!.yCssPx + 4];
  assert.ok(places.includes(upper!.yCssPx) && places.includes(lower!.yCssPx + lower!.heightCssPx));
  assert.ok(places.includes(lastOfUpper) && places.includes(firstOfLower));
  assert.ok(places.every((y) => y <= lastOfUpper || y >= firstOfLower));
}

// Focus changes resize the subplots through update().
plot.update({ focusedPlotId: 'a' });
assert.deepEqual(layoutEvents, ['update']);
const focused = plot.commands.getLayout().plotRects;
assert.ok(focused[0]!.heightCssPx > focused[1]!.heightCssPx);
assert.equal(hitRegions()[0]!.getAttribute('height'), String(focused[0]!.heightCssPx));

// Appended batches that bring new axis metadata redraw the axes.
const yLabels = () => svg.findAllByClass('scatter-fast-overlay-y-label').map((label) => label.textContent);
assert.ok(yLabels().some((label) => label.endsWith('ms')));
const appendDomain = { x: { max: 100, min: 0 }, yByPlot: { a: { max: 10, min: 0 }, b: { max: 1, min: -1 } } };
const appendedColumns = {
  ...options.columns,
  axisByColumn: { a: { columnKey: 'a', kind: 'numeric' as const, parameterName: 'a', title: 'A', unit: 'V' } },
};
await appendFastScatterEngineData(plot, {
  capacity: 2, columns: appendedColumns, dataDomain: appendDomain, startPoint: 2,
});
assert.deepEqual(layoutEvents, ['update', 'data']);
assert.equal(plot.commands.getLayout().axisByColumn?.a?.unit, 'V');
assert.ok(yLabels().some((label) => label.endsWith('V')), 'Axes read appended axis metadata.');
assert.ok(!yLabels().some((label) => label.endsWith('ms')));
await appendFastScatterEngineData(plot, {
  capacity: 2, columns: { ...appendedColumns }, dataDomain: appendDomain, startPoint: 2,
});
assert.deepEqual(layoutEvents, ['update', 'data'], 'Batches with the same axis metadata stay quiet.');

// update() merges options and redraws; redraw() picks up external formatter state.
axesBinding.update({ xTitle: 'Seconds' });
assert.equal(svg.findAll('scatter-fast-overlay-x-title')[0]!.textContent, 'Seconds');
assert.equal(svg.getAttribute('class'), 'scatter-fast-overlay custom-axes', 'update() keeps earlier options.');
let tickSuffix = '';
axesBinding.update({ className: 'other-axes', formatTick: ({ label }) => `${label}${tickSuffix}` });
assert.equal(svg.getAttribute('class'), 'scatter-fast-overlay other-axes');
assert.ok(!yLabels().some((label) => label?.endsWith('!')));
tickSuffix = '!';
axesBinding.redraw();
assert.ok(yLabels().every((label) => label?.endsWith('!')), 'redraw() reruns the formatter.');
assert.equal(svg.findAll('scatter-fast-overlay-x-title')[0]!.textContent, 'Seconds');
axesBinding.update({ className: 'custom-axes', formatTick: undefined, xTitle: undefined });
assert.equal(svg.findAll('scatter-fast-overlay-x-title')[0]!.textContent, 'Time');

// Hidden titles leave the DOM, and the hit regions can be turned off.
const plain = plot.use(createDefaultScatterAxes({ hitRegions: false, xTitle: false, yTitle: false }));
const plainSvg = overlay.children[0]!;
assert.notEqual(plainSvg, svg);
assert.equal(plainSvg.findAll('scatter-fast-hit-region').length, 0);
assert.equal(plainSvg.findAll('scatter-fast-overlay-x-title').length, 0);
assert.equal(plainSvg.findAll('scatter-fast-overlay-y-title').length, 0);
plain.dispose();
assert.equal(overlay.children[0], svg);

// Options that do not move axes stay quiet.
plot.update({ pointSizeScale: 2 });
assert.deepEqual(layoutEvents, ['update', 'data']);

// Resize follows the host.
host.setSize(400, 300);
plot.commands.resize();
assert.deepEqual(layoutEvents, ['update', 'data', 'resize']);
assert.equal(svg.getAttribute('viewBox'), '0 0 400 300');
assert.equal(createScatterAxesModel(plot.commands.getLayout(), viewport)[1]!.xTicks.length, 3, 'Narrow plots use three x ticks.');

const lastXMin = hitRegions()[0]!.getAttribute('data-x-min');
axes.dispose();
assert.equal(svg.parentElement, null);
assert.ok(!overlay.children.includes(svg));
plot.commands.setViewport({ ...viewport, x: { max: 60, min: 40 } }, 'programmatic', 'commit');
assert.equal(hitRegions()[0]!.getAttribute('data-x-min'), lastXMin, 'Disposed axes no longer redraw.');
axesBinding.redraw();
axes.dispose();
assert.ok(!overlay.children.includes(svg), 'redraw() and a second dispose() ignore detached plots.');

// Disposing the plot removes axes that are still attached.
plot.use(createDefaultScatterAxes());
const attached = overlay.children[0]!;
assert.equal(attached.getAttribute('data-testid'), 'scatter-fast-overlay');
assert.equal(attached.findAll('scatter-fast-hit-region')[0]!.getAttribute('data-x-min'), '40');
plot.dispose();
assert.equal(attached.parentElement, null);
assert.equal(host.children.length, 0);

// Renderers that report frames: preview axes wait for the frame that shows
// the preview, so they never run ahead of the points. Commits draw at once.
let presentFrame: (() => void) | null = null;
const framedHost = new FakeElement(document, 'div');
framedHost.setSize(800, 400);
const framed = createFastScatterPlot(framedHost as unknown as HTMLElement, {
  ...options,
  rendererFactory: (rendererOptions) => {
    let current = rendererOptions;
    presentFrame = () => current.onViewportRender?.(current.viewport);
    return {
      dispose() {}, render() {}, resize() {},
      update(next: Partial<typeof rendererOptions>) { current = { ...current, ...next }; },
    } as unknown as FastScatterRendererLike;
  },
});
const renderedViewports: FastScatterViewport[] = [];
framed.on('viewportrender', ({ viewport: rendered }) => renderedViewports.push(rendered));
framed.use(createDefaultScatterAxes());
const framedRegion = () => (framed.overlayElement as unknown as FakeElement).children[0]!
  .findAll('scatter-fast-hit-region')[0]!;
presentFrame!();
assert.equal(renderedViewports.length, 1, 'Renderer frames emit viewportrender.');
framed.commands.setViewport({ ...viewport, x: { max: 70, min: 30 } }, 'drag', 'preview');
assert.equal(framedRegion().getAttribute('data-x-min'), '0', 'Preview axes wait for the frame.');
presentFrame!();
assert.equal(framedRegion().getAttribute('data-x-min'), '30', 'The presented frame moves the axes.');
framed.commands.setViewport({ ...viewport, x: { max: 90, min: 50 } }, 'drag', 'commit');
assert.equal(framedRegion().getAttribute('data-x-min'), '50', 'Commits draw at once.');
framed.dispose();

console.log('scatter default axes tests passed');
