import assert from 'node:assert/strict';

import { LineScene } from '../../packages/m-charts/src/m-line/core/lineScene.ts';
import { resolveLineSpec } from '../../packages/m-charts/src/m-line/core/spec.ts';
import { MapScene } from '../../packages/m-charts/src/m-map/core/scene.ts';
import { resolveMapSpec } from '../../packages/m-charts/src/m-map/core/spec.ts';
import type { MapLayerSpec } from '../../packages/m-charts/src/m-map/core/types.ts';

// Lines and maps take signed whole numbers as well, and draw the same as for 64-bit floats.
const kinds = { Int16Array, Int32Array, Int8Array };
const random = () => (seed = seed * 16_807 % 2_147_483_647) / 2_147_483_647;
let seed = 7;

for (const rowCount of [500, 5000, 50_000]) {
  const x = Array.from({ length: rowCount }, (_, row) => Math.floor(row / rowCount * 200) - 100);
  const y = Array.from({ length: rowCount }, () => Math.floor(random() * 160) - 80);
  const series = Uint8Array.from(x, () => random() * 3);

  const readLine = (kind: typeof kinds[keyof typeof kinds] | typeof Float64Array) => {
    const scene = new LineScene({
      columns: { ids: [], series, x: kind.from(x), y: { a: kind.from(y) } },
      spec: resolveLineSpec({ plots: [{ id: 'p', label: 'P', lines: [{ yKey: 'a' }] }], xLabel: 'X' }),
      viewport: { x: { max: 50, min: -100 }, yByPlot: { p: { max: 90, min: -90 } } },
    });
    scene.resize(1000, 400, 1000);
    const { draws } = scene.getFrame();
    assert.ok(draws.length > 0);
    return draws.map(({ count, first, kind: type, points }) => ({ type, words: points.words.slice(first * 5, (first + count) * 5) }));
  };
  const readMap = (kind: typeof kinds[keyof typeof kinds] | typeof Float64Array, layer: MapLayerSpec) => {
    const scene = new MapScene(
      { columns: { ids: [], series, x: kind.from(x), y: { lat: kind.from(y) } }, spec: resolveMapSpec({ layers: [layer] }) },
      { viewport: { center: { x: 0, y: 0 }, zoom: 1 } },
    );
    scene.resize(800, 600, 1);
    scene.finishOrders();
    const [part] = scene.getFrame(false).parts;
    if (part!.kind === 'stroke') return part!.points.data.slice(0, part!.count * 6);
    const [{ order }] = scene.getLayers() as [ReturnType<typeof scene.getLayers>[number]];
    const { x: placesX, y: placesY } = order.positions;
    return { order: order.order.slice(0, order.length), x: placesX.slice(0, rowCount), y: placesY.slice(0, rowCount) };
  };
  const layers = [{ type: 'point', yKey: 'lat' }, { type: 'line', yKey: 'lat' }] as const satisfies readonly MapLayerSpec[];
  const line = readLine(Float64Array);
  const maps = layers.map((layer) => readMap(Float64Array, layer));
  for (const [name, kind] of Object.entries(kinds)) {
    assert.ok(JSON.stringify(readLine(kind)) === JSON.stringify(line), `lines of ${rowCount} rows in an ${name}`);
    layers.forEach((layer, index) => assert.ok(
      JSON.stringify(readMap(kind, layer)) === JSON.stringify(maps[index]), `${layer.type}s on a map of ${rowCount} rows in an ${name}`,
    ));
  }
}
