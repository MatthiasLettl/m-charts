import assert from 'node:assert/strict';
import {
  buildFastScatterBubbleAggregation, buildFastScatterHeatmapAggregation, collectFastScatterAggregationTransferables, countBubbleAggregation,
  getFastScatterBubbleAggregateMembershipSpan, getFastScatterHeatmapCellMembershipSpan, getFirstBubbleSourceIndices,
} from '../../packages/m-charts/src/m-scatter/core/aggregation.js';
import { ScatterAggregationProvider } from '../../packages/m-charts/src/m-scatter/core/aggregationProvider.js';
import { BubbleCache } from '../../packages/m-charts/src/m-scatter/core/bubbleCache.js';
import { findBubblePlaces } from '../../packages/m-charts/src/m-scatter/core/bubblePlaces.js';
import { collectBubbles } from '../../packages/m-charts/src/m-scatter/core/bubbles.js';
import { SelectedRows } from '../../packages/m-charts/src/m-scatter/core/selectionBits.js';
import { createRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.js';
import { createSourceSelectionInSteps } from '../../packages/m-charts/src/client-data-view/core/sourceSelection.js';
import { ROWS_PER_STEP, runNow as finish } from '../../packages/m-charts/src/plot-engine/core/rowWork.js';
import type {
  FastScatterAggregationRequest, FastScatterAggregationSet, FastScatterHeatmapSubplotAggregation, FastScatterPointColumns, FastScatterRange,
} from '../../packages/m-charts/src/m-scatter/core/types.js';
import { buildFastScatterWebgpuBubbleAggregation } from '../../packages/m-charts/src/m-scatter-webgpu/core/aggregation.js';

let seed = 11;
const random = () => (seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;

interface Expected { count: number; hovered: number; selected: number; sources: number[]; x: number; y: number }

/** The rows of every bubble or cell, found in the most simple way. */
function group(columns: FastScatterPointColumns, request: FastScatterAggregationRequest): Expected[] {
  const { xRange } = request;
  const { plotHeightPx, plotWidthPx, yKey, yRange } = request.subplots[0]!;
  const y = columns.y[yKey]!;
  const selected = new Set(request.selectedSourceIndices);
  const groups = new Map<string, Expected>();
  const [low, high] = [Math.min(yRange.min, yRange.max), Math.max(yRange.min, yRange.max)];
  const binPx = request.mode === 'heatmap' ? request.heatBinPx : 0;
  const bin = (value: number, { max, min }: FastScatterRange, sizePx: number) => {
    const count = Math.max(1, Math.ceil(sizePx / binPx));
    return Math.min(count - 1, Math.max(0, Math.floor((value - min) / ((max - min) / count))));
  };
  for (let row = 0; row < columns.x.length; row += 1) {
    const place = { x: columns.x[row]!, y: y[row]! };
    const isActive = ((columns.activeMask?.[row >> 5] ?? -1) & (1 << (row & 31))) !== 0;
    if (!isActive || !(place.x >= xRange.min && place.x <= xRange.max && place.y >= low && place.y <= high)) continue;
    if (binPx > 0) {
      place.x = bin(place.x, xRange, plotWidthPx);
      place.y = bin(place.y, { max: high, min: low }, plotHeightPx);
    }
    const key = `${place.x} ${place.y}`;
    const found = groups.get(key) ?? { ...place, count: 0, hovered: 0, selected: 0, sources: [] };
    groups.set(key, found);
    const source = columns.sourceIndex?.[row] ?? row;
    found.count += 1;
    found.sources.push(source);
    if (selected.has(source)) found.selected += 1;
    if (source === request.hoverSourceIndex) found.hovered = 1;
  }
  for (const { sources } of groups.values()) sources.sort((left, right) => left - right);
  return [...groups.values()].sort(request.mode === 'heatmap'
    ? (left, right) => left.y - right.y || left.x - right.x
    : (left, right) => left.x - right.x || left.y - right.y);
}

function read(aggregation: FastScatterAggregationSet): Expected[] {
  const subplot = aggregation.subplots[0]!;
  const found: Expected[] = [];
  for (let index = 0; index < subplot.counts.length; index += 1) {
    if (subplot.counts[index] === 0) continue;
    const offset = subplot.membershipOffsets[index]!;
    found.push({
      count: subplot.counts[index]!,
      hovered: subplot.hovered[index]!,
      selected: subplot.selectedCounts[index]!,
      sources: [...subplot.sourceIndices.subarray(offset, offset + subplot.membershipCounts[index]!)],
      x: 'centerX' in subplot ? subplot.centerX[index]! : index % subplot.xBinCount,
      y: 'centerY' in subplot ? subplot.centerY[index]! : Math.floor(index / subplot.xBinCount),
    });
  }
  return found;
}

const views: { x: FastScatterRange; y: FastScatterRange }[] = [
  { x: { min: -10, max: 10 }, y: { min: -10, max: 10 } },
  { x: { min: 0.1, max: 0.7 }, y: { min: 0.2, max: 0.9 } },
  { x: { min: 0.3, max: 0.35 }, y: { min: 0.5, max: 0.8 } },
  { x: { min: 4, max: 5 }, y: { min: 0, max: 1 } },
];
for (const length of [0, 1, 40, 20_000]) {
  for (const Column of [Float32Array, Float64Array]) {
    for (const steps of [0, 16]) {
      for (const order of ['row', 'shuffled', 'sorted'] as const) {
        const value = () => steps > 0 ? Math.floor(random() * steps) / steps : random();
        const x = Column.from({ length }, value);
        const y = Column.from({ length }, value);
        if (order === 'sorted') x.sort();
        else for (let row = 0; row < length; row += 41) x[row] = [Number.NaN, Number.POSITIVE_INFINITY, -0][row % 3]!;
        const sourceIndex = order === 'shuffled'
          ? Uint32Array.from({ length }, (_, row) => (length - row) * 2)
          : undefined;
        const mask = Uint32Array.from({ length: Math.ceil(length / 32) }, () => random() * 2 ** 32);
        const columns: FastScatterPointColumns = { ids: [], sourceIndex, x, y: { y } };
        // Like a chart: the data stays while the view and the selection change.
        const provider = new ScatterAggregationProvider();
        const hoverSourceIndex = sourceIndex?.[3] ?? 3;
        const some = Uint32Array.from({ length: length >> 3 }, () => Math.floor(random() * length));
        for (const activeMask of [undefined, mask]) {
          provider.reset();
          for (const selectedSourceIndices of [undefined, some]) {
            for (const view of views) {
              const request = {
                hoverSourceIndex, selectedSourceIndices, xRange: view.x,
                subplots: [{ plotHeightPx: 200, plotId: 'y', plotWidthPx: 300, yKey: 'y', yRange: view.y }],
              };
              const input = { ...columns, activeMask };
              const name = `${length} ${Column.name} ${steps} ${order} ${activeMask !== undefined} ${view.x.min}`;
              const bubbles = { ...request, mode: 'bubble' as const };
              const places = group(input, bubbles).map((place) => ({ ...place, x: place.x + 0, y: place.y + 0 }));
              const clean = (found: Expected[]) => found.map((place) => ({ ...place, x: place.x + 0, y: place.y + 0 }));
              assert.deepEqual(clean(read(finish(provider.start(input, bubbles)))), places, name);
              assert.deepEqual(clean(read(buildFastScatterBubbleAggregation(input, bubbles))), places, name);
              const cells = { ...request, heatBinPx: 12, mode: 'heatmap' as const };
              assert.deepEqual(read(finish(provider.start(input, cells))), group(input, cells), name);
              assert.deepEqual(read(buildFastScatterHeatmapAggregation(input, cells)), group(input, cells), name);
            }
          }
        }
      }
    }
  }
}

// More bubbles than the limit: no pixel loses its last bubble, and selected ones stay.
{
  const length = 200_000;
  const x = Float32Array.from({ length }, () => random() ** 3);
  const y = Float32Array.from({ length }, () => random() ** 3);
  for (let row = 0; row < 3_000; row += 1) {
    x[row] = x[row % 30]!;
    y[row] = y[row % 30]!;
  }
  const size = 100;
  const limit = 45_000;
  const view = { min: 0, max: 1 };
  const selectedSourceIndices = Uint32Array.of(5, 70_000, 150_001);
  const [subplot] = buildFastScatterWebgpuBubbleAggregation({ ids: [], x, y: { y } } as FastScatterPointColumns, {
    mode: 'bubble', selectedSourceIndices, xRange: view,
    subplots: [{ plotHeightPx: size, plotId: 'y', plotWidthPx: size, yKey: 'y', yRange: view }],
  }, limit).subplots;
  assert.ok(subplot!.aggregateCount <= limit);
  assert.equal(subplot!.totalAggregateCount, length - 3_000 + 30);
  const toPixel = (left: number, top: number) => Math.floor(left * size) * size + Math.floor(top * size);
  const drawn = new Set(Array.from(subplot!.centerX, (left, index) => toPixel(left, subplot!.centerY[index]!)));
  const all = new Set(Array.from(x, (left, row) => toPixel(left, y[row]!)));
  assert.equal(drawn.size, all.size);
  assert.equal(subplot!.selectedCounts.reduce((sum, count) => sum + count, 0), 3);
  assert.equal(subplot!.counts.filter((count) => count === 100).length, 30);
}

// Kernels drop rows that others hide, which changes nothing about the bubbles of a loop.
for (const [isSorted, limit] of [[true, 5_000], [false, 5_000], [true, 45_000], [true, 80_000]] as const) {
  const length = 90_001;
  const x = Float32Array.from({ length }, (_, row) => isSorted ? Math.floor(row / 3) / 30_001 : random());
  const y = Float64Array.from({ length }, (_, row) => row % 500 === 0 ? Number.NaN : random() ** 2);
  for (let row = 0; row < 900; row += 3) y[row] = y[row + 1]!;
  const activeMask = createRowMask(Array.from({ length }, (_, row) => row).filter((row) => row % 7 !== 0), length);
  for (const selectedSourceIndices of [new Uint32Array(0), Uint32Array.from({ length: 700 }, (_, index) => index * 120 + 5)]) {
    const [left, right] = [[x, y], [Array.from(x), Array.from(y)]].map(([x, y]) => buildFastScatterWebgpuBubbleAggregation(
      { activeMask, ids: [], x, y: { y } } as unknown as FastScatterPointColumns, {
        mode: 'bubble', selectedSourceIndices, xRange: { max: 0.95, min: 0.05 },
        subplots: [{ plotHeightPx: 90, plotId: 'y', plotWidthPx: 120, yKey: 'y', yRange: { max: 0.9, min: 0 } }],
      }, limit).subplots[0]!) as [Record<string, unknown>, Record<string, unknown>];
    assert.ok(left.aggregateCount as number > 1_000 && left.aggregateCount as number <= limit);
    for (const name of ['aggregateCount', 'centerX', 'centerY', 'counts', 'selectedCounts', 'singletonCount', 'totalAggregateCount']) {
      assert.deepEqual(left[name], right[name], `${name} ${isSorted} ${limit}`);
    }
  }
}

// Every bubble of a view is there up to the limit, also when most of them have several rows.
{
  const pairs = 70_000;
  // The single rows outside of the view do not count.
  for (const [singles, limit] of [[100, pairs + 100], [pairs, pairs]] as const) {
    const x = Float64Array.from({ length: pairs * 2 + singles }, (_, row) => row < pairs * 2 ? (row % pairs) / pairs : row);
    const columns = { ids: [], x, y: { y: x } } as FastScatterPointColumns;
    const caches = [new BubbleCache(), new BubbleCache(false)];
    for (const [cache, size] of caches.flatMap((cache) => [1, 0.01, 1].map((size) => [cache, size] as const))) {
      const view = { max: size, min: 0 };
      const [subplot] = finish(countBubbleAggregation(columns, {
        mode: 'bubble', xRange: view, subplots: [{ plotHeightPx: 100, plotId: 'y', plotWidthPx: 100, yKey: 'y', yRange: view }],
      }, limit, cache)).subplots;
      const expected = Float64Array.from({ length: pairs }, (_, place) => place / pairs).filter((value) => value <= size);
      assert.deepEqual('centerX' in subplot! && subplot.centerX, expected);
      assert.ok(subplot!.counts.every((count) => count === 2));
    }
  }
}

// Results keep their rows when the caller writes to the data afterwards.
{
  const x = Float64Array.from({ length: 1_000 }, () => Math.floor(random() * 8));
  const y = Float64Array.from({ length: 1_000 }, () => Math.floor(random() * 8));
  const view = { max: 10, min: 0 };
  const request = { xRange: view, subplots: [{ plotHeightPx: 100, plotId: 'y', plotWidthPx: 100, yKey: 'y', yRange: view }] };
  const build = (columns: FastScatterPointColumns) => [
    buildFastScatterBubbleAggregation(columns, { ...request, mode: 'bubble' }),
    buildFastScatterWebgpuBubbleAggregation(columns, { ...request, mode: 'bubble' }),
    buildFastScatterHeatmapAggregation(columns, { ...request, heatBinPx: 10, mode: 'heatmap' }),
  ].map((aggregation) => ({ aggregation, span: () => {
    const subplot = aggregation.subplots[0]!;
    return 'centerX' in subplot ? getFastScatterBubbleAggregateMembershipSpan(subplot, 3) : getFastScatterHeatmapCellMembershipSpan(subplot, 3);
  } }));
  const columns = { color: new Uint32Array(1_000).fill(5), colorFormat: 'rgba32', ids: [], x: x.slice(), y: { y: y.slice() } } as FastScatterPointColumns;
  const expected = build({ ...columns, x, y: { y } });
  const results = build(columns);
  for (const column of [columns.color, columns.x, columns.y.y]) (column as Float64Array).fill(1);
  for (const [index, { aggregation, span }] of results.entries()) {
    assert.deepEqual(span(), expected[index]!.span());
    assert.deepEqual(aggregation.subplots, expected[index]!.aggregation.subplots);
    assert.ok(aggregation.metrics.resultBytes > 4_000);
  }
}

// Colors in a format that does not fit are no reason for WebGPU to have no bubbles, and 0 and -0 are one place.
{
  const view = { max: 1, min: -1 };
  const columns = { ids: [], x: Float64Array.of(0, -0), y: { y: Float64Array.of(-0, 0) } };
  // Without a cast, since callers could always pass objects with other colors.
  const count = (colors: { color?: unknown; colorFormat?: string }) => buildFastScatterWebgpuBubbleAggregation({ ...columns, ...colors }, {
    mode: 'bubble', subplots: [{ plotHeightPx: 100, plotId: 'y', plotWidthPx: 100, yKey: 'y', yRange: view }], xRange: view,
  }).subplots[0]!;
  for (const [color, colorFormat, expected] of [
    [Uint32Array.of(5, 6), undefined, 0xffff_ffff], [Uint32Array.of(5, 6), 'rgba32', 5], [Uint32Array.of(5, 6), 'hex', 0xffff_ffff],
    [Uint8Array.of(0, 0, 0, 7), 'hex', 0xffff_ffff], [Uint8Array.of(0, 0, 0, 7), undefined, 7], [['red'], undefined, 0xffff_ffff], [null, undefined, 0xffff_ffff],
    [BigUint64Array.of(1n, 2n), undefined, 0xffff_ffff],
  ] as const) {
    const subplot = count({ color, colorFormat });
    assert.deepEqual([...subplot.representativeColor, ...subplot.counts], [expected, 2]);
  }
  // Columns can also be getters of a class.
  class Columns {
    constructor(readonly color?: unknown) {}
    get activeMask() { return Uint32Array.of(0b10); }
    get ids() { return []; }
    get x() { return columns.x; }
    get y() { return columns.y; }
  }
  // So can the subplots of a request.
  class Subplot {
    constructor(private readonly key: string) {}
    get plotHeightPx() { return 100; }
    get plotId() { return this.key; }
    get plotWidthPx() { return 100; }
    get yKey() { return this.key; }
    get yRange() { return view; }
  }
  const apart = buildFastScatterBubbleAggregation({ x: Float64Array.of(0, 0), y: { a: Float64Array.of(0, 0), b: Float64Array.of(0, 1) } }, {
    mode: 'bubble', subplots: [new Subplot('a'), new Subplot('b')], xRange: view,
  });
  assert.deepEqual(apart.subplots.map(({ counts, plotId, yKey }) => [plotId, yKey, ...counts]), [['a', 'a', 2], ['b', 'b', 1, 1]]);
  for (const input of [new Columns(), new Columns(['red'])]) {
    const [subplot] = buildFastScatterWebgpuBubbleAggregation(input as FastScatterPointColumns, {
      mode: 'bubble', subplots: [{ plotHeightPx: 100, plotId: 'y', plotWidthPx: 100, yKey: 'y', yRange: view }], xRange: view,
    }).subplots;
    assert.deepEqual([...subplot!.counts], [1]);
  }
}

// An order from the app counts more than what is known about the values from before.
{
  const x = Float64Array.of(0, 1, 2, 3);
  const xOrder = Uint32Array.of(0, 1, 2, 3);
  const columns = { ids: [], x, xOrder, y: { y: Float64Array.of(0, 0, 0, 0) } } as FastScatterPointColumns;
  const view = { max: 0.5, min: 0 };
  const request = { xRange: view, subplots: [{ plotHeightPx: 100, plotId: 'y', plotWidthPx: 100, yKey: 'y', yRange: view }] };
  for (const row of [0, 3]) {
    for (const { subplots: [subplot] } of [
      buildFastScatterBubbleAggregation({ ...columns, xOrder: undefined, x: x.slice() }, { ...request, mode: 'bubble' }),
      buildFastScatterBubbleAggregation(columns, { ...request, mode: 'bubble' }),
      buildFastScatterWebgpuBubbleAggregation(columns, { ...request, mode: 'bubble' }),
      buildFastScatterHeatmapAggregation(columns, { ...request, heatBinPx: 10, mode: 'heatmap' }),
    ]) assert.deepEqual([...subplot!.sourceIndices], [row]);
    // Now the first row is the last one of the view.
    x.reverse();
    xOrder.reverse();
  }
}

// Finding the rows of external IDs pauses, and happens once for all subplots and views.
for (const mode of ['bubble', 'heatmap'] as const) {
  const length = 5 * ROWS_PER_STEP;
  const values = Float64Array.from({ length }, (_, row) => row / length);
  let reads = 0;
  const sourceIndex = new Proxy(Uint32Array.from(values, (_, row) => 4_000_000 - row * 3), { get: (target, key) => {
    if (typeof key === 'string' && /^[0-9]/.test(key)) reads += 1;
    const value: unknown = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  const columns = { ids: [], sourceIndex, x: values, y: { left: values, right: values.slice() } } as unknown as FastScatterPointColumns;
  const provider = new ScatterAggregationProvider();
  const selectedSourceIndices = Uint32Array.from({ length: 5_000 }, (_, index) => 4_000_000 - index * 6);
  for (const [max, expectedReads] of [[1, length], [0.5, 0]] as const) {
    const view = { max, min: 0 };
    const work = provider.start(columns, {
      ...(mode === 'heatmap' ? { heatBinPx: 10, mode } : { mode }), selectedSourceIndices, xRange: view,
      subplots: ['left', 'right'].map((yKey) => ({ plotHeightPx: 100, plotId: yKey, plotWidthPx: 100, yKey, yRange: view })),
    });
    let total = 0;
    for (let step = work.next(); ; step = work.next()) {
      assert.ok(reads <= ROWS_PER_STEP);
      total += reads;
      reads = 0;
      if (step.done !== true) continue;
      for (const { selectedCounts } of step.value.subplots) assert.equal(selectedCounts.reduce((sum, count) => sum + count, 0), 5_000);
      break;
    }
    // The first one also tells that the rows have other numbers.
    assert.ok(total >= expectedReads && total <= expectedReads + 1, `${total} reads`);
  }
}

// An array of IDs can come back with other IDs after the selection was empty, also for a plot that was hidden in between.
for (const mode of ['bubble', 'heatmap'] as const) {
  const view = { max: 2, min: 0 };
  const columns = { ids: [], x: Float64Array.of(0, 1), y: { left: Float64Array.of(0, 1), right: Float64Array.of(0, 1) } } as FastScatterPointColumns;
  const provider = new ScatterAggregationProvider();
  const count = (selectedSourceIndices?: Uint32Array, keys = ['left', 'right']) => finish(provider.start(columns, {
    ...(mode === 'heatmap' ? { heatBinPx: 50, mode } : { mode }), selectedSourceIndices, xRange: view,
    subplots: keys.map((yKey) => ({ plotHeightPx: 100, plotId: yKey, plotWidthPx: 100, yKey, yRange: view })),
  })).subplots.map(({ counts, selectedCounts }) => [...selectedCounts].filter((_, index) => counts[index]! > 0));
  const ids = Uint32Array.of(0);
  assert.deepEqual(count(ids), [[1, 0], [1, 0]]);
  assert.deepEqual(count(undefined, ['left']), [[0, 0]]);
  ids[0] = 1;
  assert.deepEqual(count(ids), [[0, 1], [0, 1]]);
  // A chart tells about every change, so it does not matter whether it drew the empty selection.
  ids[0] = 0;
  provider.forgetSelection();
  assert.deepEqual(count(ids), [[1, 0], [1, 0]]);
}

// Several who look for the same rows share the work.
{
  const columns = { sourceIndex: Uint32Array.from({ length: 3 * ROWS_PER_STEP }, (_, row) => row * 5), x: new Float64Array(3 * ROWS_PER_STEP) };
  const rows = new SelectedRows();
  const ids = Uint32Array.of(5, 10, 7);
  const [first, second] = [rows.find(ids, columns), rows.find(ids, columns)];
  first.next();
  // The work goes on without the one who started it.
  first.return(undefined as never);
  assert.equal(finish(second).count, 2);
  assert.equal(finish(rows.find(ids, columns)), finish(rows.find(ids, columns)));
}

// Looking up millions of IDs from far above the number of rows pauses, too.
{
  const length = 5 * ROWS_PER_STEP;
  let reads = 0;
  const ids = new Proxy(Uint32Array.from({ length }, (_, index) => 4_000_000_000 - index * 7), { get: (target, key) => {
    if (typeof key === 'string' && /^[0-9]/.test(key)) reads += 1;
    const value: unknown = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  const work = createSourceSelectionInSteps(ids, 10);
  for (let step = work.next(); ; step = work.next()) {
    assert.ok(reads <= 2 * ROWS_PER_STEP, `${reads} reads`);
    reads = 0;
    if (step.done !== true) continue;
    assert.ok(step.value.has(4_000_000_000) && step.value.has(4_000_000_000 - (length - 1) * 7));
    assert.ok(!step.value.has(4_000_000_001) && !step.value.has(5));
    break;
  }
}

// The GPU gets all bubbles for all views, unless its 32-bit numbers would put one from outside onto the edge.
{
  const columns = { ids: [], x: Float64Array.of(0, 86_400_000, 86_400_000), y: { y: Float64Array.of(0, 5, 5) } } as FastScatterPointColumns;
  const cache = new BubbleCache();
  for (const [max, yMax, isShared] of [
    [86_400_000, 5, true], [86_000_000, 5, true], [86_399_999, 5, false], [86_400_000, 4.9, true], [86_400_000, 5 - 1e-9, false],
  ] as const) {
    const { all, bubbles } = finish(cache.collect(columns, columns.y.y!, undefined, {
      hoverRows: [], limit: 100, plotHeightPx: 100, plotId: 'y', plotWidthPx: 100, xRange: { max, min: 0 }, yKey: 'y', yRange: { max: yMax, min: 0 },
    }));
    assert.equal(all !== null, isShared, `${max} ${yMax}`);
    assert.equal(bubbles.aggregateCount, max === 86_400_000 && yMax === 5 ? 2 : 1);
  }
}

// With more bubbles than a chart shows, a pointer only moves the mark of those before.
{
  const values = () => Float64Array.from({ length: 6000 }, () => Math.floor(random() * 60) / 10);
  const y = values();
  const columns = { ids: [], x: values(), y: { y } } as FastScatterPointColumns;
  const cache = new BubbleCache();
  let last: Float32Array | Float64Array | undefined;
  const [none, some] = [new Uint32Array(0), Uint32Array.of(1, 2, 3)];
  for (const [max, selected, hoverRows, isKept] of [
    [6, none, [], false], [6, none, [17], true], [6, none, [18, 40], true], [3, none, [18], false], [3, none, [], true],
    [3, some, [], false], [3, some, [40], true], [6, some, [40], false], [6, none, [40], false],
  ] as [number, Uint32Array, number[], boolean][]) {
    const view = { hoverRows, limit: 300, plotHeightPx: 100, plotId: 'y', plotWidthPx: 100, xRange: { max, min: 0 }, yKey: 'y', yRange: { max, min: 0 } };
    const { all, bubbles } = finish(cache.collect(columns, y, selected, view));
    assert.equal(all, null);
    assert.deepEqual(bubbles, finish(new BubbleCache().collect(columns, y, selected, view)).bubbles, `${max} ${selected} ${hoverRows}`);
    assert.equal(bubbles.centerX === last, isKept, `${max} ${selected} ${hoverRows}`);
    last = bubbles.centerX;
  }
}

// An app can freeze a result, or transfer it to a worker while the chart goes on with the same data.
{
  const columns = { ids: [], x: Float64Array.of(0, 1, 1, 2), y: { y: Float64Array.of(0, 1, 1, 2) } } as FastScatterPointColumns;
  const provider = new ScatterAggregationProvider();
  const build = (max: number, mode: 'bubble' | 'heatmap', selectedSourceIndices?: Uint32Array, min = 0) => finish(provider.start(columns, {
    ...(mode === 'heatmap' ? { heatBinPx: 50, mode } : { mode }), selectedSourceIndices, xRange: { max, min },
    subplots: [{ plotHeightPx: 100, plotId: 'y', plotWidthPx: 100, yKey: 'y', yRange: { max: 2, min: 0 } }],
  }));
  for (const mode of ['bubble', 'heatmap'] as const) {
    const subplot = Object.freeze(build(2, mode).subplots[0]!);
    assert.deepEqual([...subplot.sourceIndices], [0, 1, 2, 3]);
    assert.equal(subplot.membershipOffsets, subplot.membershipOffsets);
  }
  for (const selected of [undefined, Uint32Array.of(1), undefined]) {
    const result = build(2, 'bubble', selected);
    assert.deepEqual([...result.subplots[0]!.counts], [1, 2, 1]);
    structuredClone(result, { transfer: collectFastScatterAggregationTransferables(result) });
    assert.equal(result.subplots[0]!.counts.length, 0);
    const next = build(1, 'bubble', selected).subplots[0]!;
    assert.deepEqual([[...next.counts], [...next.selectedCounts]], [[1, 2], [0, selected ? 1 : 0]]);
    const empty = build(0.6, 'bubble', selected, 0.4);
    assert.equal(empty.subplots[0]!.counts.length, 0);
    structuredClone(empty, { transfer: collectFastScatterAggregationTransferables(empty) });
    assert.deepEqual([...build(1, 'bubble', selected).subplots[0]!.counts], [1, 2]);
  }
  const none = { ...columns, activeMask: new Uint32Array(1) };
  provider.reset();
  for (let time = 0; time < 2; time += 1) {
    const empty = finish(provider.start(none, {
      mode: 'bubble', xRange: { max: 2, min: 0 },
      subplots: [{ plotHeightPx: 100, plotId: 'y', plotWidthPx: 100, yKey: 'y', yRange: { max: 2, min: 0 } }],
    }));
    assert.equal(empty.subplots[0]!.counts.length, 0);
    structuredClone(empty, { transfer: collectFastScatterAggregationTransferables(empty) });
  }
}

// Rows of a stream only add to the counts of the same view. The result is the one of all rows at once.
for (const isSorted of [false, true]) {
  const count = 60_000;
  const [x, y] = Array.from({ length: 2 }, () => Float64Array.from({ length: count }, (_, row) => (row % 997 === 0 && !isSorted ? Number.NaN : random() * 12 - 1)));
  if (isSorted) x!.sort();
  const selectedSourceIndices = Uint32Array.from({ length: 300 }, (_, index) => index * 199);
  const build = (provider: ScatterAggregationProvider, end: number, max: number) => {
    const { subplots } = finish(provider.start({ ids: [], x: x!.subarray(0, end), y: { y: y!.subarray(0, end) } }, {
      heatBinPx: 10, hoverSourceIndex: 5, mode: 'heatmap', selectedSourceIndices, xRange: { max, min: 0 },
      subplots: [{ plotHeightPx: 90, plotId: 'y', plotWidthPx: 130, yKey: 'y', yRange: { max: 9, min: 0 } }],
    }));
    const subplot = subplots[0] as FastScatterHeatmapSubplotAggregation;
    return { ...subplot, spans: Array.from(subplot.counts, (_, cell) => getFastScatterHeatmapCellMembershipSpan(subplot, cell)) };
  };
  const provider = new ScatterAggregationProvider();
  for (const [end, max] of [[1, 10], [20_000, 10], [20_001, 10], [45_000, 8], [45_000, 8], [count, 8]] as const) {
    provider.append();
    assert.deepEqual(build(provider, end, max), build(new ScatterAggregationProvider(), end, max), `${isSorted} ${end}`);
  }
}

// Another filter only counts the places again that several rows share, with the same result.
{
  const length = 60_000;
  for (const Type of [Float32Array, Float64Array, Array] as const) {
    const pick = (places: number) => Type.from({ length } as ArrayLike<number>, (_, row) => row % 1_000 === 7 ? NaN : row < 40_000 ? Math.floor(random() * places) / places : random());
    const [x, y] = [pick(200), pick(150)] as [Float32Array, Float32Array];
    const provider = new ScatterAggregationProvider();
    const request = {
      mode: 'bubble' as const, selectedSourceIndices: Uint32Array.from({ length: 900 }, (_, index) => index * 61), xRange: { max: 0.9, min: 0.1 },
      subplots: [{ plotHeightPx: 100, plotId: 'y', plotWidthPx: 100, yKey: 'y', yRange: { max: 0.8, min: 0 } }],
    };
    for (const share of [1, 0.5, 0.01, 0, 0.9, undefined]) {
      const activeMask = share === undefined ? undefined : createRowMask(Array.from({ length }, (_, row) => row).filter(() => random() < share), length);
      const columns = { ...activeMask && { activeMask }, ids: [], x, y: { y } } as FastScatterPointColumns;
      provider.forgetFilter();
      assert.deepEqual(finish(provider.start(columns, request)).subplots, buildFastScatterBubbleAggregation(columns, request).subplots);
    }
  }
}

// A kernel leaves out rows of pixels that take no more bubbles. The loop for other columns picks the same ones.
{
  const count = 3 * 2 ** 20 + 77;
  const [x, y] = Array.from({ length: 2 }, () => Float32Array.from({ length: count }, () => random() < 0.001 ? Number.NaN : (random() + random()) / 2));
  const loops = [Array.from(x!), Array.from(y!)];
  const bits = createRowMask(Array.from({ length: 600 }, (_, index) => index * 5_003), count);
  for (const [selection, min] of [[null, 0], [null, 0.4], [{ bits, counts: new Uint32Array(count) }, 0.1]] as const) {
    const [kernel, loop] = [[x!, y!], loops].map(([xValues, yValues]) => {
      const columns = { ids: [], x: xValues!, y: { y: yValues! } } as unknown as FastScatterPointColumns;
      return finish(collectBubbles(columns, yValues!, finish(findBubblePlaces({ x: x! }, y!)), selection, {
        hoverRows: [], limit: 20_000, plotHeightPx: 60, plotId: 'y', plotWidthPx: 80, xRange: { max: 0.9, min }, yKey: 'y', yRange: { max: 0.8, min },
      }));
    });
    assert.ok(kernel!.totalAggregateCount > 4 * kernel!.aggregateCount);
    assert.deepEqual(kernel, loop);
  }
}

// When a graphics card finds the bubbles, the ones under the pointer have a mark as well, and the pointer needs no other count.
{
  const count = 2 ** 20;
  const x = Float32Array.from({ length: count }, (_, row) => row % 7);
  const columns = { ids: [], x, y: { y: x } } as unknown as FastScatterPointColumns;
  const cache = new BubbleCache();
  let counted = 0;
  const help = {
    countBubbles: async () => {
      counted += 1;
      return { counts: new Uint32Array(7).fill(count / 7), firstRows: Uint32Array.of(3, 1, 0, 2, 6, 5, 4), isCut: false, selectedCounts: null, total: 1000 };
    },
    findRepeatedRows: () => null,
  };
  for (const hoverSourceIndex of [42, 100, null, 13]) {
    const work = countBubbleAggregation(columns, {
      hoverSourceIndex, mode: 'bubble', subplots: [{ plotHeightPx: 10, plotId: 'y', plotWidthPx: 10, yKey: 'y', yRange: { max: 10, min: 0 } }], xRange: { max: 10, min: 0 },
    }, 100, cache, help);
    let step = work.next();
    for (; !step.done; step = work.next()) await step.value;
    const { subplots } = step.value;
    assert.deepEqual([...subplots[0]!.hovered], Array.from({ length: 7 }, (_, place) => Number(hoverSourceIndex !== null && hoverSourceIndex % 7 === place)));
  }
  assert.equal(counted, 1);
}

// One sample of a bubble is its lowest source index, and rows after the end of a mask are hidden.
{
  const x = new Float64Array(33);
  const count = (columns: Partial<FastScatterPointColumns>) => finish(countBubbleAggregation({ ids: [], x, y: { y: x }, ...columns } as FastScatterPointColumns, {
    mode: 'bubble', subplots: [{ plotHeightPx: 10, plotId: 'y', plotWidthPx: 10, yKey: 'y', yRange: { max: 1, min: -1 } }], xRange: { max: 1, min: -1 },
  }, 1_000)).subplots[0]!;
  const mapped = count({ sourceIndex: Uint32Array.from(x, (_, row) => 99 - row), activeMask: Uint32Array.of(0b11_1110, 0) });
  assert.deepEqual([0, 1, 2].map((limit) => [...getFirstBubbleSourceIndices(mapped, 0, limit)]), [[], [94], [94, 95]]);
  assert.deepEqual(getFastScatterBubbleAggregateMembershipSpan(count({ activeMask: Uint32Array.of(3) }), 0), { count: 2, maxSourceIndex: 1, minSourceIndex: 0, offset: 0 });
}
