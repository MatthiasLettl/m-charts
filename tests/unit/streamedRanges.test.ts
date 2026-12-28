import assert from 'node:assert/strict';

import type { ClientDataViewState } from '../../packages/m-charts/src/client-data-view/core/types.ts';
import { prepareMapBinding } from '../../packages/m-charts/src/m-map/engine/clientBinding.ts';
import { createMapEngine } from '../../packages/m-charts/src/m-map/engine/createMapEngine.ts';
import type { MapPlotOptions } from '../../packages/m-charts/src/m-map/engine/types.ts';
import { mountMapStream } from '../../packages/m-charts/src/m-map-webgpu/adapters/streaming.ts';
import { createFastScatterPlot, type FastScatterPlotOptions } from '../../packages/m-charts/src/m-scatter/engine/index.ts';
import { KERNEL_ROWS } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';
import { mountXyStream } from '../../packages/m-charts/src/xy-plot/engine/streaming.ts';

// The range that a live chart follows is the one of the rows so far, whatever the batches are and whatever its view changed on the way.

const rect = { bottom: 180, height: 180, left: 0, right: 320, top: 0, width: 320, x: 0, y: 0 };
const createElement = (): object => ({
  addEventListener() {}, append() {}, classList: { add() {}, remove() {} }, className: '', dataset: {}, getBoundingClientRect: () => rect, getContext: () => null, ownerDocument: document,
  remove() {}, removeEventListener() {}, setAttribute() {}, style: {},
});
const document = { createElement };
Object.assign(globalThis, { cancelAnimationFrame: clearTimeout, devicePixelRatio: 1, document, requestAnimationFrame: (run: () => void) => setTimeout(run, 0), window: { addEventListener() {}, removeEventListener() {} } });
const renderer = new Proxy({}, { get: () => () => null });

const interactive = Promise.resolve();
const mountScatter = (host: HTMLElement, options: FastScatterPlotOptions) =>
  Object.assign(createFastScatterPlot(host, { ...options, rendererFactory: () => renderer as never }), { interactive });
const mountMap = (host: HTMLElement, options: MapPlotOptions) => {
  const binding = prepareMapBinding(options);
  const plot = createMapEngine(host, { ...options, columns: binding.columns }, {
    canvasClassName: '', canvasLabel: '', canvasRenderer: 'none', createRenderer: () => renderer as never, hostClassName: '',
  });
  binding.attach(plot);
  return Object.assign(plot, { interactive });
};

type Chart = 'line' | 'map' | 'scatter' | 'segments';
type State = Pick<ClientDataViewState, 'filters' | 'transformations'>;
/** Rows from `limit` on have no place, as the filter hides them before the formula. The other filter hides rows with a place. */
const createState = (factor: number, limit: number): State => ({
  filters: [
    { id: 'source', predicate: { field: 'number', op: 'lt', value: limit } },
    { id: 'shown', predicate: { field: 'place', op: 'lt', value: 1.5 * factor }, stage: 'transformed' },
  ],
  transformations: [{ factor, id: 'place', input: 'number', offset: 0, op: 'affine', output: 'place' }],
});

/** The numbers repeat, so that some rows have the same range as all. The last row has the largest one that the filter allows. */
const numberOf = (row: number, rows: number) => row === rows - 1 ? 2 : [0, 1, 1.75, 8][row % 4]!;

async function openStream(chart: Chart, rows: number, batch: number, state: State, hasXKey: boolean) {
  const isMap = chart === 'map' || chart === 'segments';
  async function* batches() {
    for (let start = 0; start < rows; start += batch) {
      const count = Math.min(batch, rows - start);
      const numbers = Float64Array.from({ length: count }, (_, index) => numberOf(start + index, rows));
      yield {
        columns: { ids: Array.from(numbers, (_, index) => String(start + index)), x: new Float64Array(count), ...hasXKey && { xKey: 'x' }, y: { end: numbers.slice(), y: numbers } },
        fields: { number: { kind: 'numeric' as const, values: numbers } },
      };
    }
  }
  const layer = chart === 'map' ? { type: 'point', yKey: 'y' } : { endXKey: 'end', endYKey: 'end', type: 'segment', yKey: 'y' };
  const plots = [{ id: 'a', label: 'A', yKey: 'y' }];
  const options = {
    clientView: { state, xField: 'place', ...chart !== 'scatter' && { yFieldByKey: { end: 'place', y: chart === 'line' ? 'number' : 'place' } } },
    dataSource: { batches: batches(), spec: isMap ? { layers: [layer] } : { plots, xLabel: 'X' } }, mode: 'pan',
  } as never;
  const host = createElement() as HTMLElement;
  const plot = isMap ? await mountMapStream(host, options, mountMap as never) : await mountXyStream(host, options, mountScatter as never, {
    getYKeys: ({ yKey }: { readonly yKey?: string }) => [yKey!], name: chart, needsX: chart === 'line',
  });
  await plot.streaming.done;
  return plot as unknown as { commands: { getStateSnapshot(): { viewport: unknown } }; dispose(): void; streaming: typeof plot.streaming };
}

const starts = [createState(10, 3), createState(10, 9), createState(-4, 3)];
for (const chart of ['scatter', 'line', 'map', 'segments'] as const) {
  for (const hasXKey of [false, true]) {
    const expected: unknown[] = [];
    for (const rows of [300, KERNEL_ROWS + 500]) {
      for (const batch of [rows, Math.ceil(rows / 2.3), rows - 1]) {
        for (const [index, state] of starts.entries()) {
          const plot = await openStream(chart, rows, batch, state, hasXKey);
          const name = `${chart}${hasXKey ? ' with a key' : ''}, ${rows} rows in batches of ${batch}`;
          const bounds = plot.streaming.getBounds() as { x: object };
          expected[index] ??= bounds;
          assert.deepEqual(bounds, expected[index], `${name}, start ${index}`);
          // Another formula or filter gives the rows other places, also when no batch comes any more.
          const viewports = new Set([JSON.stringify(plot.commands.getStateSnapshot().viewport)]);
          for (const next of [(index + 1) % starts.length, (index + 2) % starts.length, index]) {
            plot.streaming.view!.replaceState({ ...plot.streaming.view!.exportState(), ...starts[next]! });
            if (expected[next] !== undefined) assert.deepEqual(plot.streaming.getBounds(), expected[next], `${name}, change from ${index} to ${next}`);
            viewports.add(JSON.stringify(plot.commands.getStateSnapshot().viewport));
          }
          assert.equal(viewports.size, 3, `${name}: the chart follows`);
          plot.streaming.setViewportFollowing(false);
          const last = plot.commands.getStateSnapshot().viewport;
          plot.streaming.view!.updateTransformation('place', { ...starts[0]!.transformations[0]!, factor: 7 } as never);
          assert.deepEqual(plot.commands.getStateSnapshot().viewport, last, `${name}: nothing moves after a pause`);
          assert.notDeepEqual(plot.streaming.getBounds(), expected[index], name);
          plot.dispose();
        }
      }
    }
    if (chart === 'map') assert.deepEqual(expected.map((bounds) => (bounds as { x: object }).x), [{ max: 20, min: 0 }, { max: 80, min: 0 }, { max: 0, min: -8 }]);
    // With some space around them.
    if (chart !== 'map' && chart !== 'segments') assert.deepEqual((expected[0] as { x: object }).x, { max: 21, min: -1 });
  }
}

console.log('Ranges of live charts follow their formulas and filters.');
