import assert from 'node:assert/strict';

import { getLinkAdapter } from '../../packages/m-charts/src/client-data-view/core/linkAdapter.ts';
import { mountLineStream } from '../../packages/m-charts/src/m-line-webgpu/adapters/streaming.ts';
import { createLineClientDataView } from '../../packages/m-charts/src/m-line/core/clientView.ts';
import { calculateLineDomain, resolveLineSpec } from '../../packages/m-charts/src/m-line/core/spec.ts';
import type { LineColumns, LinePlotSpec, LineViewport } from '../../packages/m-charts/src/m-line/core/types.ts';
import { prepareLineBinding } from '../../packages/m-charts/src/m-line/engine/clientBinding.ts';
import { createLineEngine } from '../../packages/m-charts/src/m-line/engine/createLineEngine.ts';
import type { LineEngineOptions } from '../../packages/m-charts/src/m-line/engine/types.ts';
import { createDefaultXyViewport } from '../../packages/m-charts/src/xy-plot/core/transforms.ts';
import { createXyAxesModel } from '../../packages/m-charts/src/xy-plot/engine/axes.ts';

const rect = { bottom: 600, height: 600, left: 0, right: 800, top: 0, width: 800, x: 0, y: 0 };
const createElement = (): object => ({
  addEventListener() {}, append() {}, classList: { add() {}, remove() {} }, className: '', dataset: {}, getBoundingClientRect: () => rect, getContext: () => null, ownerDocument: document,
  remove() {}, removeEventListener() {}, setAttribute() {}, style: {},
});
const document = { createElement };
Object.assign(globalThis, { cancelAnimationFrame: clearTimeout, devicePixelRatio: 1, document, requestAnimationFrame: (run: () => void) => setTimeout(run, 0), window: { addEventListener() {}, removeEventListener() {} } });
const open = (host: HTMLElement, options: LineEngineOptions) => Object.assign(createLineEngine(host, options, {
  canvasClassName: '', canvasLabel: '', canvasRenderer: 'none', createRenderer: () => new Proxy({}, { get: () => () => null }) as never, hostClassName: '',
}), { interactive: Promise.resolve() });
const host = createElement() as HTMLElement;
const range = (min: number, max: number) => ({ max, min });
const x = range(0, 5);
const viewport: LineViewport = { x, yByPlot: { p: range(0, 10) }, yByAxis: { p: { b: range(100, 200) } } };
const yAxes = [{ id: 'a' }, { id: 'b', label: 'B' }];
const subplot = { id: 'p', label: 'A', lines: [{ yAxisId: 'b', yKey: 'second' }, { yKey: 'first' }], yAxes };
const spec: LinePlotSpec = { plots: [subplot], xLabel: 'X' };
const columns: LineColumns = {
  ids: ['one', 'two', 'both', 'outside', 'hidden'], x: Float64Array.of(1, 2, 3, 4, 5),
  y: { first: Float64Array.of(5, 1, 5, 8, 999), second: Float64Array.of(120, 150, 150, 180, 9999) },
  activeMask: Uint32Array.of(0b1111),
};
const options = { axisMode: 'xy', columns, mode: 'zoom', spec, viewport } as const;
const domain = calculateLineDomain(columns, spec);
const box = { bounds: { x, y: range(4, 6) }, plotId: 'p' };
const lasso = { plotId: 'p', points: [{ x: 0, y: 4 }, { x: 5, y: 4 }, { x: 5, y: 6 }, { x: 0, y: 6 }] };

assert.deepEqual(createDefaultXyViewport(domain), domain);
assert.ok(domain.yByPlot.p!.max < 10 && domain.yByPlot.p!.min < 1);
assert.ok(domain.yByAxis!.p!.b!.min > 100 && domain.yByAxis!.p!.b!.max > 180);
assert.throws(() => resolveLineSpec({ ...spec, plots: [{ ...subplot, yAxes: [] }] }), /unique/);
assert.throws(() => resolveLineSpec({ ...spec, plots: [{ ...subplot, yAxes: [...yAxes, { id: 'b' }] }] }), /unique/);
assert.throws(() => resolveLineSpec({ ...spec, plots: [{ ...subplot, primaryYAxisId: 'c' }] }), /Unknown/);
assert.throws(() => resolveLineSpec({ ...spec, plots: [{ ...subplot, yAxes: [{ id: 'a' }] }] }), /Unknown/);
assert.throws(() => resolveLineSpec({ ...spec, series: [{ yAxisId: 'c' }] }), /Unknown/);
assert.throws(() => resolveLineSpec({ ...spec, plots: [{ ...subplot, yAxes: [{ id: 'a', side: 'top' as 'left' }, { id: 'b' }] }] }), /side/);

for (const sourceIndex of [undefined, Uint32Array.of(9, 8, 7, 6, 5)]) {
  const plot = open(host, { ...options, columns: { ...columns, sourceIndex } });
  const commands = plot.commands;
  const rows = (...indices: number[]) => Uint32Array.from(indices.map((i) => sourceIndex?.[i] ?? i).sort((a, b) => a - b));
  const both = { a: rows(0, 2), b: rows(1, 2) };
  assert.deepEqual(commands.getPlotYKeys('p', 'b'), ['second']);
  assert.equal(commands.getPlotYKey('p'), 'first');
  assert.deepEqual(commands.getLayout().spec.plots[0]!.yAxes?.map(({ side, label }) => [side, label]), [['left', 'A'], ['right', 'B']]);
  const changes: unknown[] = [];
  plot.on('selectionchange', (event) => { changes.push(event); });
  for (const result of [commands.selectRectangle(box), await commands.selectRectangleAsync(box), commands.selectLasso(lasso), await commands.selectLassoAsync(lasso)]) {
    assert.equal(result!.selectedCount, 3);
    assert.deepEqual(result!.sourceIndices, rows(0, 1, 2));
    assert.deepEqual(result!.sourceIndicesByYAxis, both);
    assert.deepEqual(result!.filters.map(({ yAxisId, ranges }) => [yAxisId, ranges.y]), [['a', range(4, 6)], ['b', range(140, 160)]]);
    if (result!.tool === 'lasso') assert.deepEqual(result!.filters[1]!.points?.map(({ y }) => y), [140, 140, 160, 160]);
  }
  assert.equal(changes.length, 4);
  const own = commands.selectRectangle({ bounds: { x, y: range(140, 160) }, plotId: 'p', yAxisId: 'b' })!;
  assert.deepEqual(own.sourceIndicesByYAxis, { b: rows(1, 2) });
  const appended = await commands.selectLassoAsync({ ...lasso, kind: 'append', yAxisId: 'a' });
  assert.deepEqual(appended!.sourceIndicesByYAxis, both);
  assert.deepEqual(appended!.sourceIndices, rows(0, 1, 2));
  assert.deepEqual(own.sourceIndicesByYAxis, { b: rows(1, 2) });
  assert.equal(await commands.selectRectangleAsync({ ...box, signal: AbortSignal.abort() }), null);
  assert.equal(commands.clearSelection()!.sourceIndicesByYAxis, undefined);
  assert.throws(() => commands.selectRectangle({ ...box, yAxisId: 'missing' }), /Unknown/);
  plot.dispose();
}

// The same source row can occur twice, and the same axis id can occur in two subplots.
{
  const plot = open(host, {
    ...options, columns: { ...columns, sourceIndex: Uint32Array.of(9, 3, 9, 7, 5) },
    spec: { ...spec, plots: [subplot, { id: 'q', label: 'B', yAxes: [{ id: 'b' }], yKey: 'second' }] },
    viewport: { ...viewport, yByPlot: { ...viewport.yByPlot, q: range(100, 200) } },
  });
  const first = plot.commands.selectRectangle(box)!;
  assert.deepEqual(first.sourceIndicesByYAxis, { a: Uint32Array.of(9), b: Uint32Array.of(3, 9) });
  const next = plot.commands.selectRectangle({ bounds: { x, y: range(165, 190) }, kind: 'append', plotId: 'q' })!;
  assert.deepEqual(next.sourceIndices, Uint32Array.of(3, 7, 9));
  assert.deepEqual(next.sourceIndicesByYAxis, { a: Uint32Array.of(9), b: Uint32Array.of(3, 7, 9) });
  assert.deepEqual(next.filters.map(({ plotId, yAxisId }) => [plotId, yAxisId]), [['p', 'a'], ['p', 'b'], ['q', 'b']]);
  plot.dispose();
}

// The outline of a triangle matters even when its bounding box includes both lines.
{
  const plot = open(host, options);
  const points = [{ x: 0, y: 4 }, { x: 5, y: 4 }, { x: 0, y: 6 }];
  const result = await plot.commands.selectLassoAsync({ ...lasso, points });
  assert.deepEqual(result?.sourceIndicesByYAxis, { a: Uint32Array.of(0), b: Uint32Array.of(1) });
  assert.deepEqual(result?.filters[1]?.points, [{ x: 0, y: 140 }, { x: 5, y: 140 }, { x: 0, y: 160 }]);
  // An old subplot still emits the old event shape.
  plot.update({ spec: { xLabel: 'X', plots: [{ id: 'p', label: 'P', yKey: 'first' }] } });
  const legacy = plot.commands.selectRectangle(box)!;
  assert.equal('sourceIndicesByYAxis' in legacy, false);
  assert.equal('yAxisId' in legacy.filters[0]!, false);
  assert.deepEqual(legacy.viewport, { x, yByPlot: viewport.yByPlot });
  plot.dispose();
}

// As on an unnamed axis, one invalid vertex does not discard the rest of the outline.
{
  const plot = open(host, options);
  const points = [...lasso.points, { x: NaN, y: NaN }, lasso.points[0]!];
  const found = plot.commands.selectLasso({ ...lasso, points })!;
  assert.deepEqual(found.sourceIndices, Uint32Array.of(0, 1, 2));
  assert.deepEqual((await plot.commands.selectLassoAsync({ ...lasso, points }))?.sourceIndices, found.sourceIndices);
  plot.dispose();
}

// Removing a targeted axis cancels an outstanding command. Its coordinates cannot move to another axis.
{
  const plot = open(host, options);
  const pending = plot.commands.selectRectangleAsync({ ...box, yAxisId: 'b' });
  plot.update({ spec: { xLabel: 'X', plots: [{ id: 'p', label: 'P', yKey: 'first' }] } });
  assert.equal(await pending, null);
  plot.dispose();
}

// The columns can stay the same while an in-flight selection changes from one to two scales.
{
  const plot = open(host, { ...options, spec: { xLabel: 'X', plots: [{
    id: 'p', label: 'P', lines: [{ yKey: 'second' }, { yKey: 'first' }],
  }] }, viewport: { x, yByPlot: viewport.yByPlot } });
  const pending = plot.commands.selectRectangleAsync(box);
  plot.update({ spec, viewport });
  assert.deepEqual((await pending)?.sourceIndicesByYAxis, { a: Uint32Array.of(0, 2), b: Uint32Array.of(1, 2) });
  plot.dispose();
}

// A shape is tested against the right series of the shared column, including when a batch is appended.
const longSpec = {
  plots: [{ id: 'p', label: 'A', yAxes, yKey: 'value' }], series: [{}, { yAxisId: 'b' }], xLabel: 'X',
};
const long = {
  ids: ['a', 'b', 'c', 'd'], series: Uint8Array.of(0, 1, 0, 1), x: Float64Array.of(1, 2, 3, 4),
  y: { value: Float64Array.of(5, 150, 6, 170) },
};
{
  // The other view hides a hit. It still belongs in the link's preview and result.
  const view = createLineClientDataView({ columns: long, state: {
    filters: [{ id: 'first-two', predicate: { field: 'x', op: 'lt', value: 3 } }],
  } });
  const settings = { ...options, clientView: { view }, columns: long, spec: longSpec };
  const binding = prepareLineBinding(settings);
  const plot = open(host, { ...settings, columns: binding.columns });
  binding.attach(plot);
  const adapter = getLinkAdapter(plot)!;
  const hits: number[] = [];
  const listener = adapter.observe({
    cancel() {}, dispose() {}, start() {},
    preview: (gesture) => { hits.push(gesture.rows()[0]!); },
    commit: (gesture) => { hits.push(gesture.rows()[0]!); },
  });
  const ids: string[] = [];
  plot.on('brushpreview', ({ range, target }) => {
    ids.push(target.yAxisId!, ...range!.yAxes!.map((axis) => axis.yAxisId!));
  });
  plot.commands.emitBrushEvent({
    defaultAction: 'select', modifiers: { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false },
    phase: 'preview', range: box.bounds, shape: 'rectangle', source: 'pointer',
    target: { axisMode: 'xy', parameterKey: 'value', plotId: 'p', yKey: 'value' },
  });
  assert.deepEqual(ids, ['a', 'a', 'b']);
  const event = plot.commands.selectRectangle(box)!;
  assert.deepEqual(event.sourceIndices, Uint32Array.of(0, 1));
  assert.deepEqual(hits, [0b111, 0b111]);
  listener.dispose();
  plot.dispose();
  view.dispose();
}
{
  const plot = open(host, { ...options, columns: long, spec: longSpec });
  const result = await plot.commands.selectRectangleAsync(box);
  assert.deepEqual(result?.sourceIndicesByYAxis, { a: Uint32Array.of(0, 2), b: Uint32Array.of(1) });
  assert.deepEqual(result?.filters[1]!.seriesByYKey?.value?.codes, [1]);
  plot.commands.togglePointMarker({ sourceIndex: 1 });
  assert.deepEqual(plot.commands.getOverlays().filter(({ kind }) => kind === 'point-marker').map((item) => 'yAxisId' in item && item.yAxisId), ['b']);
  plot.dispose();
}
{
  async function* batches() {
    for (const from of [0, 2]) {
      const end = from + 2;
      yield { columns: { ids: long.ids.slice(from, end), series: long.series.slice(from, end), x: long.x.slice(from, end), y: { value: long.y.value.slice(from, end) } } };
    }
  }
  for (const supplied of [undefined, { x, yByPlot: viewport.yByPlot }, viewport]) {
    const plot = await mountLineStream(host, {
      axisMode: 'xy', dataSource: { batches: batches(), domain: supplied, spec: longSpec }, mode: 'zoom',
    }, open);
    await plot.streaming.done;
    assert.deepEqual(plot.streaming.getBounds(), { ...calculateLineDomain(long, longSpec), ...supplied });
    assert.deepEqual(plot.commands.getStateSnapshot().viewport, plot.streaming.getBounds());
    plot.dispose();
  }
}

// Y gestures move every scale of a subplot by the same fraction. Old views only provide the primary range.
{
  const plot = open(host, { ...options, viewport: { x, yByPlot: viewport.yByPlot } });
  const commands = plot.commands;
  const view = () => commands.getStateSnapshot().viewport;
  assert.deepEqual(view().yByAxis, domain.yByAxis);
  commands.setViewport(viewport);
  const plotRect = commands.getLayout().plotRects[0]!;
  const { xCssPx: left, yCssPx: top, heightCssPx: height } = plotRect;
  const drag = { axisMode: 'y', currentPointerCssX: left, currentPointerCssY: top + height * 0.75, startPointerCssX: left, startPointerCssY: top + height * 0.25 } as const;
  commands.zoomToRectangle({ ...drag, plotRect });
  assert.deepEqual(view(), { x, yByPlot: { p: range(2.5, 7.5) }, yByAxis: { p: { b: range(125, 175) } } });
  commands.panFromDrag({ ...drag, plotId: 'p', startViewport: view() });
  assert.deepEqual(view(), { x, yByPlot: { p: range(5, 10) }, yByAxis: { p: { b: range(150, 200) } } });
  commands.setViewport({ x, yByPlot: viewport.yByPlot });
  assert.deepEqual(view().yByAxis, { p: { b: range(150, 200) } });
  plot.update({ spec: { ...spec, plots: [{ ...subplot, primaryYAxisId: 'a', yAxes: [{ id: 'b', side: 'left' }, { id: 'a', side: 'left' }, { id: 'c' }] }] } });
  assert.deepEqual(view().yByAxis?.p?.b, range(150, 200));
  assert.deepEqual(commands.getLayout().spec.plots[0]!.yAxes?.map(({ side }) => side), ['left', 'left', 'right']);
  const layout = commands.getLayout();
  const [model] = createXyAxesModel(layout, view(), {
    formatTick: ({ axis, label, yAxisId }) => axis === 'y' ? `${yAxisId} ${label}` : label,
  });
  assert.deepEqual(model!.yAxes.map(({ offset, primary, yTicks }) => [offset, primary, yTicks[0]?.label[0]]),
    [[0, false, 'b'], [layout.yAxisWidthCssPx, true, 'a'], [0, false, 'c']]);
  assert.equal(layout.navigatorRect!.xCssPx, model!.rect.xCssPx);
  assert.equal(layout.navigatorRect!.widthCssPx, model!.rect.widthCssPx);
  plot.update({ spec: { ...spec, plots: [{ ...subplot, primaryYAxisId: 'b' }] } });
  assert.deepEqual(view(), { x, yByPlot: { p: range(150, 200) }, yByAxis: { p: { a: range(0, 10) } } });
  plot.dispose();
}

console.log('Line scales, selection, gestures and streaming agree.');
