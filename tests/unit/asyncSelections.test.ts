import assert from 'node:assert/strict';

import { createClientDataView } from '../../packages/m-charts/src/client-data-view/core/controller.ts';
import { MapScene } from '../../packages/m-charts/src/m-map/core/scene.ts';
import { resolveMapSpec } from '../../packages/m-charts/src/m-map/core/spec.ts';
import { prepareMapBinding } from '../../packages/m-charts/src/m-map/engine/clientBinding.ts';
import { createMapEngine } from '../../packages/m-charts/src/m-map/engine/createMapEngine.ts';
import type { MapPlotOptions } from '../../packages/m-charts/src/m-map/engine/types.ts';
import { createLineEngine } from '../../packages/m-charts/src/m-line/engine/createLineEngine.ts';
import { countHeatmapAggregation } from '../../packages/m-charts/src/m-scatter/core/aggregation.ts';
import type { FastScatterPointColumns } from '../../packages/m-charts/src/m-scatter/core/types.ts';
import { createFastScatterPlot } from '../../packages/m-charts/src/m-scatter/engine/index.ts';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';

// A selection that works in steps never ends with what was right before something else happened, whenever that is.

const rect = { bottom: 600, height: 600, left: 0, right: 800, top: 0, width: 800, x: 0, y: 0 };
const createElement = (): object => ({
  addEventListener() {}, append() {}, classList: { add() {}, remove() {} }, className: '', dataset: {}, getBoundingClientRect: () => rect, getContext: () => null,
  ownerDocument: document, remove() {}, removeEventListener() {}, setAttribute() {}, style: {},
});
const document = { createElement };
Object.assign(globalThis, { cancelAnimationFrame: clearTimeout, devicePixelRatio: 1, document, requestAnimationFrame: (run: () => void) => setTimeout(run, 0), window: { addEventListener() {}, removeEventListener() {} } });

type Count = { readonly selectedCount: number } | null;
interface Chart {
  /** Counts of all events. */
  readonly counts: number[];
  readonly plot: { readonly commands: { clearSelection(): unknown }; dispose(): void; on(name: 'selectionchange', listener: (event: { readonly filters?: unknown }) => void): unknown };
  select(): Count;
  selectLater(signal: AbortSignal): Promise<Count>;
}
/** Two points on both sides of the area, and one in it. A line between the first two crosses it. */
const places = { x: Float64Array.of(-2, 2, 0), y: Float64Array.of(0, 0, 3) };

function openMap(type: 'line' | 'point'): Chart & { setLayer(type: 'line' | 'point'): void; splitSeries(): void } {
  const createSpec = (kind: 'line' | 'point') => resolveMapSpec({ layers: [{ type: kind, yKey: kind === type ? 'y' : 'copy' }] });
  const spec = createSpec(type);
  const viewport = { center: { x: 0, y: 0 }, zoom: 3 };
  const columns = { ids: [], series: Uint8Array.of(0, 0, 1), x: places.x, y: { copy: places.y, y: places.y } };
  const fields = { copy: { kind: 'numeric', values: places.y }, series: { kind: 'numeric', values: columns.series }, x: { kind: 'numeric', values: places.x }, y: { kind: 'numeric', values: places.y } } as const;
  const view = createClientDataView({ dataset: { fields, rowCount: 3 }, state: { filters: [{ id: 'low', predicate: { field: 'y', op: 'lt', value: 10 } }] } });
  const options = { clientView: { view }, columns, spec, viewport } as unknown as MapPlotOptions;
  const binding = prepareMapBinding(options);
  const scene = new MapScene({ columns: binding.columns, spec }, { projection: 'mercator', viewport });
  scene.resize(800, 600, 1);
  const plot = createMapEngine(createElement() as HTMLElement, { ...options, columns: binding.columns }, {
    canvasClassName: '', canvasLabel: '', canvasRenderer: 'none', hostClassName: '',
    createRenderer: () => new Proxy({}, { get: (_, key) => key === 'scene' ? scene : key === 'update' ? (changes: object) => scene.update(changes) : () => null }) as never,
  });
  binding.attach(plot);
  const counts: number[] = [];
  plot.on('selectionchange', ({ selectedCount }) => { counts.push(selectedCount); });
  const request = { bounds: { x: { max: 1, min: -1 }, y: { max: 4, min: -1 } } } as never;
  return {
    counts, plot, select: () => plot.commands.selectRectangle(request),
    selectLater: (signal) => plot.commands.selectRectangleAsync({ ...request as object, signal } as never),
    setLayer: (kind) => plot.update({ spec: createSpec(kind) }),
    /** The application changes its array and only passes this one. */
    splitSeries() {
      columns.series[1] = 2;
      view.updateFields({ series: fields.series });
    },
  };
}

function openScatter(): Chart {
  const plot = createFastScatterPlot(createElement() as HTMLElement, {
    columns: { ids: ['a', 'b', 'c'], x: places.x, y: { y: places.y } }, rendererFactory: () => new Proxy({}, { get: () => () => null }) as never,
    spec: { plots: [{ id: 'a', label: 'A', yKey: 'y' }], xLabel: 'X' }, viewport: { x: { max: 5, min: -5 }, yByPlot: { a: { max: 5, min: -5 } } },
  } as never);
  const counts: number[] = [];
  plot.on('selectionchange', ({ selectedCount }) => { counts.push(selectedCount); });
  const bounds = { x: { max: 1, min: -1 }, y: { max: 4, min: -1 }, yKey: 'y' };
  return { counts, plot, select: () => plot.commands.selectRectangle({ bounds, plotId: 'a' }), selectLater: (signal) => plot.commands.selectRectangleAsync({ bounds, plotId: 'a', signal }) };
}

/** Runs `act` after some microtasks. Returns the result of the selection, and whether it was there before. */
async function selectAnd(chart: Chart, act: (abort: () => void) => void, turns: number): Promise<{ readonly found: Count; readonly wasDone: boolean }> {
  const controller = new AbortController();
  let isDone = false;
  const selecting = chart.selectLater(controller.signal).then((found) => {
    isDone = true;
    return found;
  });
  for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
  // The events come before the result.
  const wasDone = isDone || chart.counts.length > 0;
  act(() => { controller.abort(); });
  return { found: await selecting, wasDone };
}

const TURNS = Array.from({ length: 24 }, (_, turn) => turn);
for (const [name, open] of Object.entries({ map: () => openMap('point'), path: () => openMap('line'), scatter: openScatter })) {
  const count = open().select()!.selectedCount;
  assert.ok(count > 0, name);
  const seen = { after: 0, before: 0 };
  for (const turns of TURNS) {
    const cleared = open();
    const { found, wasDone } = await selectAnd(cleared, () => cleared.plot.commands.clearSelection(), turns);
    assert.deepEqual([found?.selectedCount ?? null, cleared.counts.at(-1) ?? 0], [wasDone ? count : null, 0], `${name}, cleared after ${turns} turns`);
    seen[wasDone ? 'after' : 'before'] += 1;
    const stopped = open();
    const stop = await selectAnd(stopped, (abort) => { abort(); }, turns);
    assert.deepEqual([stop.found?.selectedCount ?? null, stopped.counts], stop.wasDone ? [count, [count]] : [null, []], `${name}, stopped after ${turns} turns`);
    const closed = open();
    const end = await selectAnd(closed, () => { closed.plot.dispose(); }, turns);
    assert.equal(end.found?.selectedCount ?? null, end.wasDone ? count : null, `${name}, closed after ${turns} turns`);
  }
  assert.ok(seen.after > 0 && seen.before > 1, `${name}: ${JSON.stringify(seen)}`);
}

// Lines depend on their series and layers.
for (const [name, act] of Object.entries({
  layer: (chart: ReturnType<typeof openMap>) => { chart.setLayer('point'); },
  series: (chart: ReturnType<typeof openMap>) => { chart.splitSeries(); },
})) {
  for (const turns of TURNS) {
    const chart = openMap('line');
    let filters: unknown;
    chart.plot.on('selectionchange', (event) => { ({ filters } = event); });
    const { found, wasDone } = await selectAnd(chart, () => { act(chart); }, turns);
    const late = filters;
    const now = chart.select()!.selectedCount;
    if (!wasDone) assert.equal(found!.selectedCount, now, `${name} after ${turns} turns`);
    if (!wasDone) assert.deepEqual(late, filters, `${name} after ${turns} turns`);
  }
}

// A heat map selects the cells that it shows, and the look of the chart decides whether there are any.
const plots = [{ id: 'a', label: 'A', yKey: 'y' }];
const unit = { max: 1, min: 0 };

/** `count` rows on a diagonal, of which every other one is hidden. */
function createRows(count: number): FastScatterPointColumns {
  const numbers = Float64Array.from({ length: count }, (_, row) => row % 997 / 997);
  return { activeMask: new Uint32Array(Math.ceil(count / 32)).fill(0x5555_5555), ids: [], x: numbers, y: { other: numbers.map((value) => 1 - value), y: numbers } } as never;
}

function openHeatmap(columns: FastScatterPointColumns, visualizationMode: 'heatmap' | 'points', heatmapBinSizePx = 100) {
  const shown = { columns, heatmapBinSizePx, visualizationMode };
  const renderer = {
    getAggregation: () => shown.visualizationMode === 'heatmap' ? runNow(countHeatmapAggregation(shown.columns, {
      heatBinPx: shown.heatmapBinSizePx, mode: 'heatmap', subplots: [{ plotHeightPx: 100, plotId: 'a', plotWidthPx: 100, yKey: 'y', yRange: unit }], xRange: unit,
    })) : null,
    update: (changes: object) => { Object.assign(shown, changes); },
  };
  const plot = createFastScatterPlot(createElement() as HTMLElement, {
    ...shown, rendererFactory: () => new Proxy(renderer, { get: (target, key) => (target as Record<PropertyKey, unknown>)[key] ?? (() => null) }) as never,
    spec: { plots, xLabel: 'X' }, viewport: { x: unit, yByPlot: { a: unit } },
  } as never);
  const counts: number[] = [];
  plot.on('selectionchange', ({ selectedCount }) => { counts.push(selectedCount); });
  const bounds = { x: { max: 0.3, min: 0 }, y: { max: 0.3, min: 0 }, yKey: 'y' };
  return {
    counts, plot, select: () => plot.commands.selectRectangle({ bounds, plotId: 'a' }),
    selectLater: (signal: AbortSignal) => plot.commands.selectRectangleAsync({ bounds, plotId: 'a', signal }),
  };
}

for (const [name, open, act] of [
  ['more rows', () => openHeatmap(createRows(16_384), 'heatmap', 10), ({ plot }) => { plot.update({ columns: createRows(17_000) }); }],
  ['points', () => openHeatmap(createRows(5000), 'heatmap'), ({ plot }) => { plot.update({ visualizationMode: 'points' }); }],
  ['cells', () => openHeatmap(createRows(5000), 'points'), ({ plot }) => { plot.update({ visualizationMode: 'heatmap' }); }],
  ['smaller cells', () => openHeatmap(createRows(5000), 'heatmap'), ({ plot }) => { plot.update({ heatmapBinSizePx: 10 }); }],
] satisfies readonly [string, () => ReturnType<typeof openHeatmap>, (chart: ReturnType<typeof openHeatmap>) => void][]) {
  let retries = 0;
  for (const turns of TURNS) {
    const chart = open();
    const before = chart.select()!.selectedCount;
    chart.counts.length = 0;
    const { found, wasDone } = await selectAnd(chart, () => { act(chart); }, turns);
    const now = chart.select()!.selectedCount;
    assert.notEqual(now, before, name);
    if (!wasDone) retries += 1;
    assert.equal(found!.selectedCount, wasDone ? before : now, `${name} after ${turns} turns`);
  }
  assert.ok(retries > 1, name);
}

// So do other lines, whose columns are in the event.
{
  const createSpec = (yKey: string) => ({ plots: [{ id: 'a', label: 'A', lines: [{ dash: 'solid', width: 1, yKey }], yKey }], xLabel: 'X' });
  let retries = 0;
  for (const turns of TURNS) {
    const plot = createLineEngine(createElement() as HTMLElement, {
      columns: createRows(5000), spec: createSpec('y'), viewport: { x: unit, yByPlot: { a: unit } },
    } as never, { createRenderer: () => new Proxy({}, { get: () => () => null }) } as never);
    const request = { bounds: { x: { max: 1, min: 0.5 }, y: { max: 0.3, min: 0 } }, plotId: 'a' } as never;
    const chart = {
      counts: [] as number[], plot, select: () => plot.commands.selectRectangle(request), selectLater: (signal: AbortSignal) => plot.commands.selectRectangleAsync({ ...request as object, signal } as never),
    };
    plot.on('selectionchange', ({ selectedCount }) => { chart.counts.push(selectedCount); });
    const { found, wasDone } = await selectAnd(chart, () => { plot.update({ spec: createSpec('other') } as never); }, turns);
    if (!wasDone) retries += 1;
    const { filters, selectedCount } = found as unknown as { readonly filters: unknown; readonly selectedCount: number };
    const now = chart.select() as unknown as { readonly filters: unknown; readonly selectedCount: number };
    assert.ok(now.selectedCount > 0);
    assert.deepEqual([selectedCount, JSON.stringify(filters).includes('other')], wasDone ? [0, false] : [now.selectedCount, true], `lines after ${turns} turns`);
    plot.dispose();
  }
  assert.ok(retries > 1);
}

console.log('Selections in steps have what the chart shows at their end.');
