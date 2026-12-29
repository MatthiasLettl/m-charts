import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { createClientDataView } from '../../packages/m-charts/src/client-data-view/index.ts';
import { listRows } from '../../packages/m-charts/src/client-data-view/core/rowList.ts';
import { rowMaskToIndices } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { resolveLineSpec } from '../../packages/m-charts/src/m-line/core/spec.ts';
import { LineScene } from '../../packages/m-charts/src/m-line/core/lineScene.ts';
import { MapScene } from '../../packages/m-charts/src/m-map/core/scene.ts';
import { resolveMapSpec } from '../../packages/m-charts/src/m-map/core/spec.ts';
import { createParallelPlotBuffers, selectParallelRecordIdsByBrushes } from '../../packages/m-charts/src/m-parallel/core/index.ts';
import { buildFastScatterBubbleAggregation, buildFastScatterHeatmapAggregation } from '../../packages/m-charts/src/m-scatter/core/aggregation.ts';
import { buildFastScatterWebgpuBubbleAggregation } from '../../packages/m-charts/src/m-scatter-webgpu/core/aggregation.ts';
import { filterOrder } from '../../packages/m-charts/src/m-table/core/rows.ts';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';
import { findVisibleRows } from '../../packages/m-charts/src/xy-plot/core/selection.ts';

// An application can pass a mask that ends early or has bits past the last row. It means the same as a tidy one.
const range = { max: 100, min: 0 };

function createColumns(count: number) {
  const x = Float64Array.from({ length: count }, (_, row) => row * 89 % 1009 / 10.09);
  const y = Float64Array.from({ length: count }, (_, row) => row * 57 % 997 / 9.97);
  return { ids: [], x, y: { y } };
}

function countPoints(
  { ids, x, y }: ReturnType<typeof createColumns>, activeMask: Uint32Array | undefined, mode: 'bubble' | 'heatmap',
) {
  // Several rows at each place. The last row has the lowest number.
  const round = (values: Float64Array) => values.map((value) => Math.floor(value / 20) * 20);
  const color = Uint32Array.from(x, (_, row) => row);
  const sourceIndex = color.toReversed();
  const input = { activeMask, color, colorFormat: 'rgba32' as const, ids, sourceIndex, x: round(x), y: { y: round(y.y) } };
  const request = {
    selectedSourceIndices: selected, subplots: [{ plotHeightPx: 90, plotId: 'a', plotWidthPx: 120, yKey: 'y', yRange: range }], xRange: range,
  };
  const results = mode === 'heatmap' ? [buildFastScatterHeatmapAggregation(input, { ...request, heatBinPx: 10, mode })]
    : [buildFastScatterBubbleAggregation(input, { ...request, mode }), buildFastScatterWebgpuBubbleAggregation(input, { ...request, mode }, 5_000)];
  return results.map(({ subplots: [subplot] }) => {
    const { counts, selectedCounts, sourceIndices } = subplot!;
    return { colors: 'representativeColor' in subplot! && subplot.representativeColor, counts, selectedCounts, sourceIndices };
  });
}

/** What a chart shows with a mask. */
const charts: Record<string, (columns: ReturnType<typeof createColumns>, activeMask: Uint32Array | undefined) => unknown> = {
  bubble: (columns, activeMask) => countPoints(columns, activeMask, 'bubble'),
  heatmap: (columns, activeMask) => countPoints(columns, activeMask, 'heatmap'),
  line: ({ x, ...columns }, activeMask) => {
    const spec = resolveLineSpec({ plots: [{ id: 'p', label: 'P', lines: [{ yKey: 'y' }] }], xLabel: 'X' });
    const viewport = { x: { max: x.length, min: 0 }, yByPlot: { p: range } };
    const scene = new LineScene({ columns: { ...columns, activeMask, x: x.map((_, row) => row) }, selectedSourceIndices: selected, spec, viewport });
    scene.resize(1_000, 400, 1_000);
    return scene.getFrame().draws.map(({ count, first, kind, points }) => ({ kind, words: points.words.slice(first * 5, (first + count) * 5) }));
  },
  map: (columns, activeMask) => {
    const scene = new MapScene({ columns: { ...columns, activeMask }, spec: resolveMapSpec({ layers: [{ type: 'point', yKey: 'y' }] }) }, {
      viewport: { center: { x: 50, y: 42 }, zoom: 1 },
    });
    scene.resize(800, 600, 1);
    scene.getFrame(false);
    const { order } = scene.getLayers()[0]!;
    const readRows = () => {
      const { flags, rows, runs: [runs] } = order.getDrawn([null], 0, 0, Infinity, { isAtRest: true });
      const shown: number[] = [];
      for (let run = 0; run < runs!.length; run += 2) {
        for (let position = runs![run]!, end = position + runs![run + 1]!; position < end; position += 1) {
          if (flags === null || (flags.readBlock(Math.floor(position / 64))[position >>> 5 & 1]! >>> (position & 31) & 1) !== 0) shown.push(rows[position]!);
        }
      }
      // The differences between long lists would take gigabytes.
      return [shown.length, createHash('sha256').update(Uint32Array.from(shown).sort()).digest('hex')];
    };
    // Many rows have a sample until they are in order.
    const sample = readRows();
    order.finish();
    return [sample, readRows()];
  },
  parallel: ({ x, y: { y } }, activeMask) => {
    const buffers = { ...createParallelPlotBuffers({ axisOrder: ['x', 'y'], ids: { length: x.length } as string[], valuesByAxis: { x, y } }), activeMask };
    const { selectedCount, sourceIndices } = selectParallelRecordIdsByBrushes(buffers, { x: { max: 60, min: 5 } });
    return { selectedCount, sourceIndices };
  },
  table: ({ x }, activeMask) => {
    const sorted = Uint32Array.from(x, (_, row) => x.length - 1 - row);
    const order = runNow(filterOrder(sorted, activeMask ?? null, x.length));
    return { all: Array.from({ length: order.count }, (_, position) => order.getRow(position)), count: order.count };
  },
};

let selected: Uint32Array = new Uint32Array(0);
for (const [name, show] of Object.entries(charts)) {
  for (const count of [3, 64, 77, 5_003, ...name === 'map' ? [262_145 + 70] : []]) {
    const columns = createColumns(count);
    selected = Uint32Array.from({ length: Math.min(count, 40) }, (_, index) => count - 1 - index).reverse();
    const words = Math.ceil(count / 32);
    const full = new Uint32Array(words).fill(0xffff_ffff);
    const tidy = full.slice();
    if (count % 32 > 0) tidy[words - 1] = 0xffff_ffff >>> (32 - count % 32);
    const every = show(columns, tidy);
    assert.deepEqual(show(columns, full), every, `${name}: ${count} rows, bits past the last row`);
    const onlyLast = (mask: Uint32Array) => mask.map((word, index) => (index < words - 1 ? 0 : word));
    assert.deepEqual(show(columns, onlyLast(full)), show(columns, onlyLast(tidy)), `${name}: ${count} rows, only the last word`);
    for (const end of new Set([0, 1, words >> 1, words - 1].filter((word) => word < words))) {
      const mask = full.map((word, index) => (index < end ? word & 0xf7f7_f7ff : 0));
      const expected = show(columns, mask);
      assert.notDeepEqual(expected, every);
      assert.deepEqual(show(columns, mask.slice(0, end)), expected, `${name}: ${count} rows, ${end} words`);
    }
  }
}

// The mask of a client view knows how many rows it has. It can have as many as a chart with fewer rows and still lack one of them.
const view = createClientDataView({ dataset: { fields: { row: { kind: 'numeric', values: Uint8Array.of(0, 1, 2, 3, 4) } }, rowCount: 5 } });
view.addFilter({ id: 'later', predicate: { field: 'row', op: 'gte', value: 1 } });
const { activeMask: reused } = view.evaluate();
for (const [name, show] of Object.entries(charts)) {
  const columns = createColumns(4);
  selected = new Uint32Array(0);
  assert.deepEqual(show(columns, reused), show(columns, Uint32Array.of(0b1110)), `${name}: the mask of a view with more rows`);
}
const scatter = { ...createColumns(4), activeMask: reused };
assert.deepEqual([...listRows(runNow(findVisibleRows(Uint32Array.of(0b1111), scatter)))], [1, 2, 3]);

// `map` passes the index as a second argument.
assert.deepEqual([Uint32Array.of(1), Uint32Array.of(2)].map(rowMaskToIndices), [Uint32Array.of(0), Uint32Array.of(1)]);
