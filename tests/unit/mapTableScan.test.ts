import assert from 'node:assert/strict';

import { countRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { lookupMapRow } from '../../packages/m-charts/src/m-map/core/lookup.ts';
import { MapScene } from '../../packages/m-charts/src/m-map/core/scene.ts';
import { selectMapRows, selectMapRowsAsync, type MapSelectionShape } from '../../packages/m-charts/src/m-map/core/selection.ts';
import { calculateMapDomain } from '../../packages/m-charts/src/m-map/core/viewport.ts';
import { resolveMapSpec } from '../../packages/m-charts/src/m-map/core/spec.ts';
import type { MapColumns, MapPlotSpec, MapViewport } from '../../packages/m-charts/src/m-map/core/types.ts';

let state = 11;
const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;

const total = 300_007;
/** Around the world more than once, with rows that have no position. */
const longitudes = Float64Array.from({ length: total }, (_, row) => (row % 997 === 0 ? Number.NaN : row % 5 === 0 ? 170 + random() * 20 : random() * 1100 - 550));
const latitudes = Float64Array.from({ length: total }, (_, row) => (row % 991 === 0 ? Number.NaN : row % 7 === 0 ? 90 - random() * 0.01 : random() * 182 - 91));
const heights = Float32Array.from({ length: total }, () => random() * 400_000);
longitudes.set([180, -180, 540, -540, 179.999_999_99, 0, 0, 0], 100);
latitudes.set([10, 10, 10, 10, 10, 90, -90, 90.000_000_05], 100);
const activeMask = Uint32Array.from({ length: Math.ceil(total / 32) }, () => random() * 2 ** 32);

const tables: Record<string, (columns: { x: ArrayLike<number>; lat: ArrayLike<number> }) => MapColumns> = {
  doubles: ({ x, lat }) => ({ activeMask, ids: [], x: x as Float64Array, y: { height: heights, lat: lat as Float64Array } }),
  floats: ({ x, lat }) => ({ ids: [], x: Float32Array.from(x), y: { height: heights, lat: Float32Array.from(lat) } }),
  // No kernel reads these.
  lists: ({ x, lat }) => ({ ids: [], x: Array.from(x) as never, y: { height: heights, lat: Array.from(lat) as never } }),
};
const views: Record<string, { readonly altitudeKey?: string; readonly projection?: 'globe'; readonly viewport: MapViewport }> = {
  'around the antimeridian': { viewport: { center: { x: 175, y: 20 }, zoom: 2.4 } },
  'close to a pole': { viewport: { center: { x: 20, y: 84 }, zoom: 3 } },
  globe: { projection: 'globe', viewport: { center: { x: -170, y: 60 }, zoom: 1.6 } },
  'several worlds': { viewport: { center: { x: 0, y: 0 }, zoom: 0 } },
  tilted: { viewport: { bearing: 35, center: { x: 175, y: 45 }, pitch: 60, zoom: 4 } },
  'with heights': { altitudeKey: 'height', viewport: { bearing: 35, center: { x: 10, y: 45 }, pitch: 45, zoom: 4 } },
};
const star = Array.from({ length: 14 }, (_, index) => {
  const reach = index % 2 === 0 ? 260 : 110;
  return { x: 400 + reach * Math.cos(index * Math.PI / 7), y: 300 + reach * Math.sin(index * Math.PI / 7) };
});
const shapes: Record<string, MapSelectionShape> = {
  'a box over the antimeridian': { kind: 'ground', points: [{ x: 172, y: -20 }, { x: 188, y: -20 }, { x: 188, y: 25 }, { x: 172, y: 25 }] },
  'a tiny triangle': { kind: 'screen', points: [{ x: 400, y: 300 }, { x: 402, y: 300 }, { x: 401, y: 303 }] },
  everything: { kind: 'ground', points: [{ x: -180, y: -90 }, { x: 180, y: -90 }, { x: 180, y: 90 }, { x: -180, y: 90 }] },
  lasso: { kind: 'screen', points: star },
};

for (const [table, create] of Object.entries(tables)) {
  const columns = create({ lat: latitudes, x: longitudes });
  await Promise.all(Object.entries(views).map(async ([view, { altitudeKey, projection, viewport }]) => {
    const createScene = () => {
      const spec: MapPlotSpec = { layers: [{ altitudeKey, type: 'point', yKey: 'lat' }], ...(projection && { projection }) };
      const scene = new MapScene({ columns, spec: resolveMapSpec(spec) }, { viewport });
      scene.resize(800, 600, 1);
      return scene;
    };
    const [scene, sorted] = [createScene(), createScene()];
    sorted.finishOrders();
    // The order of the rows gives the same selection as a look at the table.
    for (const [name, shape] of Object.entries(shapes)) {
      const expected = selectMapRows(sorted, columns, shape);
      assert.ok(name === 'a tiny triangle' || countRowMask(expected) > 0, `${view}, ${name}`);
      assert.deepEqual(selectMapRows(scene, columns, shape), expected, `${table}, ${view}, ${name}`);
      assert.deepEqual(await selectMapRowsAsync(scene, columns, shape, () => true), expected);
    }
    for (let index = 0; index < 5; index += 1) {
      const pointer = { source: 'pointer', x: random() * 800, y: random() * 600 } as const;
      const [found, expected] = [scene, sorted].map((own) => {
        const hover = lookupMapRow(own, columns, pointer);
        // Of marks at the same place the one in front counts, which depends on the order.
        return hover && [hover.distancePx, hover.stackCount, hover.canvasPoint];
      });
      assert.deepEqual(found, expected, `${table}, ${view}, ${JSON.stringify(pointer)}`);
    }
    assert.ok(!scene.getLayers()[0]!.order.isReady);
  }));
}

// The area of a large table has every row, although most of them are only compared with it.
{
  const spec: MapPlotSpec = { layers: [{ type: 'point', yKey: 'lat' }] };
  const calculate = (x: number[] | Float32Array | Float64Array, lat: typeof x, mask?: Uint32Array) => calculateMapDomain({ activeMask: mask, ids: [], x: x as Float64Array, y: { lat: lat as Float64Array } }, spec);
  const areas: Record<string, (row: number) => number> = {
    'a few outliers': (row) => (row === 77_777 ? -31.7 : row === 200_001 ? 63.2 : random() * 20),
    'around the world': () => random() * 360 - 180,
    'next to the antimeridian': (row) => (row % 2 === 0 ? 160 + random() * 60 : -170 + random() * 20),
    'on another copy of the world': () => 300 + random() * 90,
    'places far apart': (row) => [-120, 0, 95.25, 140][row % 4]! + random() * 3,
    'without a position': () => 600,
  };
  for (const [name, getLongitude] of Object.entries(areas)) {
    const x = Float64Array.from({ length: total }, (_, row) => (row % 997 === 0 ? Number.NaN : getLongitude(row)));
    for (const own of [x, Float32Array.from(x)]) {
      for (const mask of [undefined, activeMask]) {
        // Lists always go through every row.
        assert.deepEqual(calculate(own, latitudes, mask), calculate(Array.from(own), Array.from(latitudes), mask), name);
      }
    }
  }
}

// Directions, altitudes and several layers have the same area as well, also when none of them reaches around half of the world.
{
  const small = (from: number, size: number) => Float64Array.from({ length: total }, (_, row) => (row % 997 === 0 ? Number.NaN : row % 991 === 0 ? -Infinity : from + random() * size));
  const columns = { high: heights, higher: small(0, 9000), lat: small(40, 9), north: small(48, 5), wide: latitudes };
  const point = { altitudeKey: 'higher', type: 'point', yKey: 'lat' } as const;
  const segment = { altitudeKey: 'higher', endAltitudeKey: 'high', endXKey: 'east', endYKey: 'north', type: 'segment', yKey: 'lat' } as const;
  const specs: Record<string, MapPlotSpec['layers']> = {
    'a direction of a few rows': [{ ...segment, altitudeKey: undefined, endAltitudeKey: undefined, yKey: 'wide' }], directions: [segment], points: [point], 'points and directions': [point, segment],
    'points at both ends': [{ type: 'point', yKey: 'lat' }, { type: 'point', xKey: 'east', yKey: 'north' }], 'points with rays': [point, { angleKey: 'north', length: 100_000, type: 'ray', xKey: 'east', yKey: 'north' }],
  };
  const isNear: boolean[] = [];
  for (const [x, east] of [[small(5, 10), small(20, 3)], [small(-90, 20), small(60, 30)], [small(-120, 20), small(60, 30)], [small(170, 20), small(-170, 5)], [longitudes, small(5, 10)]] as const) {
    for (const [name, layers] of Object.entries(specs)) {
      for (const mask of [undefined, activeMask]) {
        const calculate = (read: (values: Float32Array | Float64Array) => Float32Array | Float64Array) => calculateMapDomain({
          activeMask: mask, ids: [], x: read(x), y: Object.fromEntries(Object.entries({ ...columns, east }).map(([key, values]) => [key, read(values)])),
        }, { layers });
        const area = calculate((values) => values);
        assert.deepEqual(area, calculate((values) => Array.from(values) as never), `${name}${mask ? ' of some rows' : ''}`);
        assert.equal(area?.altitude !== undefined, layers.some(({ altitudeKey }) => altitudeKey !== undefined), name);
        isNear.push(area!.x.max - area!.x.min <= 180);
      }
    }
  }
  assert.ok(isNear.includes(true) && isNear.includes(false));
}
