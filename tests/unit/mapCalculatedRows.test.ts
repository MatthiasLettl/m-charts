import assert from 'node:assert/strict';

import { createClientDataView } from '../../packages/m-charts/src/client-data-view/core/controller.ts';
import type { ClientDataFilter, ClientDataTransformation } from '../../packages/m-charts/src/client-data-view/core/types.ts';
import type { MapCameraState } from '../../packages/m-charts/src/m-map/core/camera.ts';
import { MapScene } from '../../packages/m-charts/src/m-map/core/scene.ts';
import { selectMapRows, type MapSelectionShape } from '../../packages/m-charts/src/m-map/core/selection.ts';
import { resolveMapSpec } from '../../packages/m-charts/src/m-map/core/spec.ts';
import type { MapColumns, MapLayerSpec } from '../../packages/m-charts/src/m-map/core/types.ts';
import { calculateMapDomain } from '../../packages/m-charts/src/m-map/core/viewport.ts';
import { prepareMapBinding } from '../../packages/m-charts/src/m-map/engine/clientBinding.ts';
import { createMapEngine } from '../../packages/m-charts/src/m-map/engine/createMapEngine.ts';
import type { MapPlotOptions } from '../../packages/m-charts/src/m-map/engine/types.ts';
import { KERNEL_ROWS } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';
import { skipRows } from '../../packages/m-charts/src/xy-plot/engine/streamDomain.ts';

// A row that a filter hides before a formula has no result of it, whether few rows get NaN or the column of many rows has a number there.

let state = 5;
function random(): number {
  let value = state = (state + 0x6d2b_79f5) | 0;
  value = Math.imul(value ^ value >>> 15, value | 1);
  value ^= value + Math.imul(value ^ value >>> 7, value | 61);
  return ((value ^ value >>> 14) >>> 0) / 2 ** 32;
}

const layers: Readonly<Record<string, MapLayerSpec>> = {
  'a path with heights': { altitudeKey: 'high', type: 'line', yKey: 'y' } as MapLayerSpec,
  'points with heights': { altitudeKey: 'high', type: 'point', yKey: 'y' } as MapLayerSpec,
  'rays': { angleKey: 'angle', length: 30_000, lengthKey: 'length', type: 'ray', yKey: 'y' } as MapLayerSpec,
  'rays with heights': { altitudeKey: 'high', angleKey: 'angle', lengthKey: 'length', type: 'ray', yKey: 'y' } as MapLayerSpec,
  'segments with heights': { altitudeKey: 'high', endAltitudeKey: 'end', endXKey: 'toX', endYKey: 'toY', type: 'segment', yKey: 'y' } as MapLayerSpec,
};
const cameras: readonly MapCameraState[] = [
  { projection: 'mercator', viewport: { bearing: 0, center: { x: 10, y: 50 }, pitch: 0, zoom: 5 } },
  { projection: 'mercator', viewport: { bearing: 30, center: { x: 12, y: 49 }, pitch: 55, zoom: 5 } },
  { projection: 'globe', viewport: { bearing: 10, center: { x: 11, y: 50 }, pitch: 20, zoom: 3 } },
];
const shapes = (): MapSelectionShape[] => {
  const [left, top, x, y] = [random() * 600, random() * 400, 5 + random() * 8, 45 + random() * 6];
  return [
    { kind: 'screen', points: [{ x: left, y: top }, { x: left + 200, y: top + 10 }, { x: left + 180, y: top + 200 }, { x: left + 5, y: top + 160 }] },
    { kind: 'ground', points: [{ x, y }, { x: x + 3, y }, { x: x + 3, y: y + 2 }, { x, y: y + 2 }] },
  ];
};

function compare(rows: number, name: string, layer: MapLayerSpec, calculated: readonly string[]): number {
  const create = (read: () => number) => Float64Array.from({ length: rows }, read);
  const x = create(() => 5 + random() * 10);
  const y: Record<string, Float64Array> = {
    angle: create(() => random() * 360), end: create(() => random() < 0.5 ? 0 : random() * 400_000), high: create(() => random() * 300_000),
    // Some rows have none, and some have a long one that turns with the ground.
    length: create(() => random() < 0.1 ? 0 : random() < 0.3 ? 200_000 + random() * 500_000 : random() * 40_000),
    toX: create(() => 5 + random() * 10), toY: create(() => 45 + random() * 8), y: create(() => 45 + random() * 8),
  };
  const group = create(() => Math.floor(random() * 3));
  const filters: ClientDataFilter[] = [{ id: 'some', predicate: { field: 'group', op: 'gt', value: 0 } }];
  const transformations = calculated.map((key) => ({ factor: 1, id: key, input: key, offset: 0, op: 'affine', output: key })) as ClientDataTransformation[];
  const view = createClientDataView({
    dataset: { fields: { ...Object.fromEntries(Object.entries({ ...y, group, x }).map(([key, values]) => [key, { kind: 'numeric', values }])) }, rowCount: rows },
    state: { filters, transformations },
  } as never);
  const spec = resolveMapSpec({ layers: [layer] });
  const { columns } = prepareMapBinding({ clientView: { view }, columns: { ids: [], x, y }, spec } as unknown as MapPlotOptions);
  // What the formulas give for the rows that the filter leaves.
  const limit = (key: string, values: Float64Array) => calculated.includes(key) ? values.map((value, row) => group[row]! > 0 ? value : Number.NaN) : values;
  const expected: MapColumns = {
    activeMask: columns.activeMask, ids: [], x: limit('x', x), y: Object.fromEntries(Object.entries(y).map(([key, values]) => [key, limit(key, values)])),
  };
  assert.deepEqual(calculateMapDomain(skipRows(columns as never, 0) as MapColumns, spec), calculateMapDomain({ ...expected, activeMask: undefined }, spec), `${name}: the area of a stream`);
  assert.deepEqual(calculateMapDomain(columns, spec), calculateMapDomain(expected, spec), `${name}: the area`);
  let count = 0;
  for (const camera of cameras) {
    const own = resolveMapSpec({ layers: [layer], projection: camera.projection });
    const [scene, plain] = [columns, expected].map((shown) => {
      const created = new MapScene({ columns: shown, spec: own }, camera);
      created.resize(800, 600, 1);
      return created;
    });
    for (const shape of shapes()) {
      const [found, wanted] = [selectMapRows(scene!, columns, shape), selectMapRows(plain!, expected, shape)];
      let different = 0;
      for (let row = 0; row < rows; row += 1) {
        const [isFound, isWanted] = [found, wanted].map((mask) => mask[row >>> 5]! >>> (row & 31) & 1);
        if (isFound !== isWanted) different += 1;
        count += isWanted!;
      }
      assert.equal(different, 0, `${name}, ${camera.projection} with a pitch of ${camera.viewport.pitch}, ${shape.kind}`);
    }
  }
  return count;
}

for (const rows of [1_500, KERNEL_ROWS + 500]) {
  for (const [name, layer] of Object.entries(layers)) {
    const keys = ['x', ...Object.entries(layer).filter(([option]) => option.endsWith('Key')).map(([, key]) => key as string)];
    for (const calculated of [[], ...keys.map((key) => [key]), keys]) {
      const found = compare(rows, `${rows} rows, ${name}, calculated: ${calculated.join(', ') || 'nothing'}`, layer, calculated);
      assert.ok(found > 0, `${name}: the shapes have rows`);
    }
  }
}

// A selection that goes on while the filter changes has the rows of the new one, also those that a formula had no value for.
{
  const rect = { bottom: 600, height: 600, left: 0, right: 800, top: 0, width: 800, x: 0, y: 0 };
  const createElement = (): object => ({
    addEventListener() {}, append() {}, classList: { add() {}, remove() {} }, className: '', dataset: {}, getBoundingClientRect: () => rect, getContext: () => null,
    ownerDocument: document, remove() {}, removeEventListener() {}, setAttribute() {}, style: {},
  });
  const document = { createElement };
  Object.assign(globalThis, { cancelAnimationFrame: clearTimeout, devicePixelRatio: 1, document, requestAnimationFrame: (run: () => void) => setTimeout(run, 0), window: { addEventListener() {}, removeEventListener() {} } });
  const spec = resolveMapSpec({ layers: [{ type: 'point', yKey: 'y' }] });
  const viewport = { center: { x: 0, y: 0 }, zoom: 3 };
  for (const rows of [KERNEL_ROWS - 1, KERNEL_ROWS]) {
    const x = Float64Array.from({ length: rows }, (_, row) => row / rows);
    const columns = { ids: [], x, y: { y: x.slice() } };
    const view = createClientDataView({
      dataset: { fields: { group: { kind: 'numeric', values: x.map((_, row) => row % 2) }, x: { kind: 'numeric', values: x }, y: { kind: 'numeric', values: columns.y.y } }, rowCount: rows },
      state: {
        filters: [{ id: 'half', predicate: { field: 'group', op: 'eq', value: 1 } }],
        transformations: [{ factor: 1, id: 'x', input: 'x', offset: 0, op: 'affine', output: 'x' }],
      },
    } as never);
    const options = { clientView: { view }, columns, spec, viewport } as unknown as MapPlotOptions;
    const binding = prepareMapBinding(options);
    const scene = new MapScene({ columns: binding.columns, spec }, { projection: 'mercator', viewport });
    scene.resize(800, 600, 1);
    const plot = createMapEngine(createElement() as HTMLElement, { ...options, columns: binding.columns }, {
      canvasClassName: '', canvasLabel: '', canvasRenderer: 'none', hostClassName: '',
      createRenderer: () => new Proxy({}, { get: (_, key) => key === 'scene' ? scene : key === 'update' ? (changes: object) => scene.update(changes) : () => null }) as never,
    });
    binding.attach(plot);
    const all = { bounds: { x: { max: 2, min: -1 }, y: { max: 2, min: -1 } } } as never;
    assert.equal(plot.commands.selectRectangle(all)!.selectedCount, Math.floor(rows / 2));
    const selecting = plot.commands.selectRectangleAsync(all);
    view.replaceState({ ...view.exportState(), filters: [] });
    assert.equal((await selecting)!.selectedCount, rows, `${rows} rows`);
    plot.dispose();
  }
}

console.log('Maps have the same rows and areas with calculated columns.');
