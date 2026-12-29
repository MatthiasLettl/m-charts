import assert from 'node:assert/strict';

import { createClientDataView } from '../../packages/m-charts/src/client-data-view/core/controller.ts';
import { MapScene } from '../../packages/m-charts/src/m-map/core/scene.ts';
import { resolveMapSpec } from '../../packages/m-charts/src/m-map/core/spec.ts';
import { prepareMapBinding } from '../../packages/m-charts/src/m-map/engine/clientBinding.ts';
import { createMapEngine } from '../../packages/m-charts/src/m-map/engine/createMapEngine.ts';
import type { MapPlotOptions } from '../../packages/m-charts/src/m-map/engine/types.ts';
import { createFastScatterPlot } from '../../packages/m-charts/src/m-scatter/engine/index.ts';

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
  readonly plot: { readonly commands: { clearSelection(): unknown }; dispose(): void };
  select(): Count;
  selectLater(signal: AbortSignal): Promise<Count>;
}
/** Two points on both sides of the area, and one in it. A line between the first two crosses it. */
const places = { x: Float64Array.of(-2, 2, 0), y: Float64Array.of(0, 0, 3) };

function openMap(type: 'line' | 'point'): Chart & { setLayer(type: 'line' | 'point'): void; splitSeries(): void } {
  const createSpec = (kind: 'line' | 'point') => resolveMapSpec({ layers: [{ type: kind, yKey: 'y' }] });
  const spec = createSpec(type);
  const viewport = { center: { x: 0, y: 0 }, zoom: 3 };
  const columns = { ids: [], series: Uint8Array.of(0, 0, 1), x: places.x, y: { y: places.y } };
  const fields = { series: { kind: 'numeric', values: columns.series }, x: { kind: 'numeric', values: places.x }, y: { kind: 'numeric', values: places.y } } as const;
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
    const { found, wasDone } = await selectAnd(chart, () => { act(chart); }, turns);
    const now = chart.select()!.selectedCount;
    if (!wasDone) assert.equal(found!.selectedCount, now, `${name} after ${turns} turns`);
  }
}

console.log('Selections in steps have what the chart shows at their end.');
