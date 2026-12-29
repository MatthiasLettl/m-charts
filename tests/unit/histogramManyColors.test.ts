import assert from 'node:assert/strict';

import {
  buildHistogramAggregation, buildHistogramRendererBuffers, createDefaultHistogramViewport, createHistogramLayout, type HistogramPlotSpec,
} from '../../packages/m-charts/src/m-histogram/core/index.ts';
import { getPendingCounts, materializeHistogramBinSourceIndices } from '../../packages/m-charts/src/m-histogram/core/aggregation.ts';
import { createHistogramClientDataView, evaluateHistogramClientView } from '../../packages/m-charts/src/m-histogram/core/clientView.ts';
import type { HistogramAggregationSet, HistogramColumns } from '../../packages/m-charts/src/m-histogram/core/index.ts';
import { AutoHistogramAggregationProvider } from '../../packages/m-charts/src/m-histogram/engine/aggregationProvider.ts';
import type { RowPainting } from '../../packages/m-charts/src/plot-engine/core/rowKernelProgram.ts';
import { createRowGrouper, GROUP_WORDS, type GroupedRows } from '../../packages/m-charts/src/plot-engine/core/rowGroups.ts';
import { createRowPainter } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';

let seed = 5;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;

interface Known { count: number; row: number; value: number }

/** The colors of each cell from a plain loop, as the words after the value of a group. */
function stackInLoop(starts: Float64Array, values: ArrayLike<number>, colors: Uint32Array, isCounted: (row: number) => boolean, order = values): number[][][] {
  const cells = Array.from({ length: starts.length - 1 }, () => new Map<number, Known>());
  for (let row = 0; row < values.length; row += 1) {
    const value = order[row]!;
    const cell = starts.findLastIndex((start) => values[row]! >= start);
    if (!isCounted(row) || cell < 0 || cell >= cells.length) continue;
    const known = cells[cell]!.get(colors[row]!);
    if (known === undefined) cells[cell]!.set(colors[row]!, { count: 1, row, value });
    else {
      known.count += 1;
      if (value < known.value) Object.assign(known, { row, value });
    }
  }
  return cells.map((stack) => {
    let end = 0;
    return [...stack].sort(([, left], [, right]) => left.value - right.value || left.row - right.row)
      .map(([color, { count, row }]) => [color, end += count, count, row]);
  });
}
const listGroups = (list: Uint32Array): number[][] =>
  Array.from({ length: list.length / GROUP_WORDS }, (_, index) => [...list.subarray(index * GROUP_WORDS + 2, (index + 1) * GROUP_WORDS)]);

// Grouping by cell and color finds the same as a plain loop: also with more colors than its table has places, equal values, both zeros and no numbers.
for (const [rowCount, Type, colorCount] of [
  [1, Float32Array, 3], [33, Float64Array, 2], [70_001, Float32Array, 5], [70_001, Uint8Array, 900], [300_007, Float64Array, 1e9], [300_007, Int16Array, 60_000],
] as const) {
  const values = Type.from({ length: rowCount }, () => random() < 0.05 ? pick([NaN, 0, -0, Infinity, 7]) : (random() - 0.3) * 150);
  const own = Uint32Array.from({ length: rowCount }, () => Math.imul(Math.floor(random() * colorCount), 0x9e3779b1));
  const opacity = Float32Array.from({ length: rowCount }, () => random());
  const mask = Uint32Array.from({ length: Math.ceil(rowCount / 32) }, () => random() * 2 ** 32);
  if (rowCount % 32 > 0) mask[mask.length - 1]! &= 2 ** (rowCount % 32) - 1;
  const starts = Float64Array.of(-40, -1, 0, 3, 7, 50, 90);
  // No row of the first block gets a calculated color.
  const later = mask.map((word, index) => index < 1024 ? 0 : word);
  const calculated = {
    number: { numbers: [{ op: 'column', values: opacity }, { op: 'number', value: 2 }], op: 'multiply' }, op: 'formula',
    ramp: { isClamped: true, span: 1, start: 0, to: { colors: [0x112233ff, 0x445566ff] } }, rows: { mask: later, op: 'mask' },
  } as const;
  for (const colors of [
    { base: own, paints: [calculated, calculated] },
    { base: own, paints: [] },
    { base: 0x336699ff, fade: { base: 0x3f800000, paints: [{ op: 'ramp', ramp: { isClamped: true, span: 1, start: 0, to: { max: 1, min: 0, numbers: [0, 1] } }, rows: { op: 'all' }, values: opacity }] }, paints: [] },
  ] as RowPainting[]) {
    const painted = new Uint32Array(rowCount);
    createRowPainter(colors)!.paint(0, rowCount, painted);
    const isCounted = (row: number) => (mask[row >>> 5]! >>> (row & 31) & 1) === 1;
    const text = `${Type.name}, ${rowCount} rows, ${colorCount} colors`;
    // One pass can count the colors of several columns.
    const second = { starts: Float64Array.of(0, 5, 9), values: Uint8Array.from({ length: rowCount }, () => random() * 12) };
    const expected = [{ starts, values }, second].map((cells) => ({ cells, stacks: stackInLoop(cells.starts, cells.values, painted, isCounted) }));
    for (const columns of [[expected[0]!], [expected[1]!], expected]) {
      const grouper = createRowGrouper({ colors, rows: { mask, op: 'mask' } }, columns.map(({ cells, stacks }) => ({ cells, lists: stacks.map((_, cell) => [cell + 1]) })))!;
      const check = (result: readonly GroupedRows[], how: string) => {
        assert.ok(JSON.stringify(result.map(({ lists }) => lists.map(listGroups))) === JSON.stringify(columns.map(({ stacks }) => stacks)), `${text}, ${how}`);
      };
      check(runNow(grouper.group([[0, rowCount]])), 'at once');
      // Later rows can go on from what is known.
      const half = Math.floor(rowCount / 64) * 32;
      const first = runNow(grouper.group([[0, half]]));
      check(runNow(grouper.group([[half, rowCount]], first.map(({ parts }) => parts))), 'in two parts');
      check(runNow(grouper.group([[half, rowCount]], first.map(({ lists }) => [lists]))), 'from lists');
    }
  }
}

// Bars with thousands of colors look the same as with a rectangle for every color, and count the same.
const rowCount = 40_000;
const spec: HistogramPlotSpec = {
  mode: 'histogram', parameters: [{ domain: { max: 10, min: 0 }, key: 'x', kind: 'numeric', label: 'X' }], subplots: [{ id: 'x', label: 'X', parameterKey: 'x' }],
};
const layout = createHistogramLayout(spec, { heightCssPx: 160, widthCssPx: 150 });
for (const opacity of [0xff, 0x80]) {
  const build = () => buildHistogramAggregation({
    color: Uint32Array.from({ length: rowCount }, () => (Math.floor(random() * 2 ** 24) << 8 | opacity) >>> 0), ids: { length: rowCount } as readonly string[],
    // Some bars are lower than a pixel.
    valuesByParameter: { x: Float64Array.from({ length: rowCount }, (_, row) => row < 70 ? 9.5 : random() * random() * 7) },
  }, {
    binSizes: [{ binSize: 1, mode: 'continuous', parameterKey: 'x', subplotId: 'x' }], plotSpec: spec, selectedSourceIndices: Uint32Array.from({ length: 900 }, (_, index) => index),
  });
  const start = seed;
  const aggregation = build();
  const { bins } = aggregation.subplots[0]!;
  assert.ok(bins[0]!.stack.length > 10_000, 'the bar has thousands of colors');
  assert.deepEqual(bins.map(({ stack }) => stack.at(-1)?.endCount ?? 0), bins.map(({ totalCount }) => totalCount));
  assert.equal(aggregation.metrics.colorSegmentCount, bins.reduce((sum, { stack }) => sum + stack.length, 0));
  const whole = createDefaultHistogramViewport(aggregation);
  const { x } = whole.subplotById.x!;
  for (const viewport of [whole, ...[{ max: 9000.4, min: 800.3 }, { max: 900, min: 890 }, { max: 41.5, min: 0 }].map((y) => ({ ...whole, subplotById: { x: { x: { max: x.max, min: 0.4 }, y } } }))]) {
    for (const devicePixelRatio of [1, 1.25, 2]) {
      const input = { aggregation, hoverBin: { binIndex: 1, subplotId: 'x' }, layout, selectedBinKeys: [['x', 'x', bins[2]!.descriptor.index, bins[2]!.descriptor.min, bins[2]!.descriptor.max, '', ''].join('\u0000')], viewport };
      const [all, visible] = [buildHistogramRendererBuffers(input), buildHistogramRendererBuffers({ ...input, devicePixelRatio })];
      const text = `${devicePixelRatio} ${JSON.stringify(viewport.subplotById)}`;
      const picture = drawPixels(visible, devicePixelRatio);
      let different = 0;
      drawPixels(all, devicePixelRatio).forEach((value, index) => { if (Math.abs(value - picture[index]!) > 1e-6) different += 1; });
      assert.equal(different, 0, text);
      for (const key of ['selectedBinCount', 'selectedSourceCount', 'stackSegmentCount', 'visibleBinCount', 'overlayInstanceCount'] as const) assert.equal(visible.metrics[key], all.metrics[key], `${text}: ${key}`);
      assert.ok(visible.metrics.instanceCount < 6000, 'only as many rectangles as pixels');
    }
  }
  // Bars that move to the side or get wider look the same as new ones.
  for (const range of [{ max: 9, min: 0.4 }, { max: 9.3, min: 0.7 }, { max: 400, min: 0 }, { max: 9, min: 0.4 }, { max: 5, min: 4.2 }]) {
    const viewport = { subplotById: { x: { x: range, y: { max: 2000, min: 0 } } } };
    const [moved, drawn] = [aggregation, (seed = start, build())].map((drawnBars) => buildHistogramRendererBuffers({ aggregation: drawnBars, devicePixelRatio: 2, layout, viewport }));
    assert.deepEqual([moved!.metrics.instanceCount, moved!.metrics.separatorInstanceCount], [drawn!.metrics.instanceCount, drawn!.metrics.separatorInstanceCount]);
    for (const key of Object.keys(drawn!) as (keyof typeof drawn)[]) assert.ok(JSON.stringify(moved![key]) === JSON.stringify(drawn![key]), `${JSON.stringify(range)}: ${String(key)}`);
  }
}

// A client view with a color and an opacity for every row counts the same as a plain loop over its colors, at once or in the background.
const viewRows = 600_001;
const source: HistogramColumns = {
  ids: { length: viewRows } as readonly string[], parameters: ['x', 'z'].map((key) => ({ key, kind: 'numeric' as const, label: key })),
  valuesByParameter: { x: Float32Array.from({ length: viewRows }, () => random() * random() * 80), z: Float32Array.from({ length: viewRows }, () => random() * 100) },
};
const binding = { view: createHistogramClientDataView({ columns: source }) };
binding.view.addTransformation({ expression: { left: { field: 'x', op: 'field' }, op: 'multiply', right: { field: 'z', op: 'field' } }, id: 'area', op: 'calculate', output: 'area' });
binding.view.addStyle({ channels: {
  color: { domain: [0, 6000], field: 'area', op: 'continuous', range: ['#3b82f6', '#e11d48'] }, opacity: { domain: [0, 100], field: 'z', op: 'continuous', range: [0.3, 1] },
}, id: 'every-row' });
const plotSpec: HistogramPlotSpec = { mode: 'histogram', parameters: source.parameters!, subplots: source.parameters!.map(({ key }) => ({ id: key, label: key, parameterKey: key })) };
const providers = [true, false].map((usesKernels) => new AutoHistogramAggregationProvider('auto', 'subplot', usesKernels));
let before: HistogramColumns | undefined;
for (const range of [null, { max: 90, min: 20 }, { max: 60, min: 40 }]) {
  if (range !== null) binding.view.replaceState({ ...binding.view.exportState(), filters: [{ id: 'part', predicate: { field: 'z', op: 'between', ...range } }] });
  const { columns } = evaluateHistogramClientView(binding, source);
  // Only the filter is new, so everything that depends on the values goes on.
  if (before !== undefined) assert.ok(columns.valuesByParameter === before.valuesByParameter);
  before = columns;
  const isCounted = (row: number) => range === null || source.valuesByParameter.z![row]! as number >= range.min && source.valuesByParameter.z![row]! as number <= range.max;
  for (const provider of providers) {
    for (const zoom of [{ max: 80, min: 0 }, { max: 21, min: 3 }]) {
      const viewport = { subplotById: Object.fromEntries(['x', 'z'].map((id) => [id, { x: zoom, y: { max: 1, min: 0 } }])) };
      const aggregation = provider.build(columns, { canWait: provider === providers[0], plotSpec, viewport });
      const pending = getPendingCounts(aggregation);
      if (provider === providers[0]) {
        assert.ok(pending !== null, 'nobody waits for the counts of many colors');
        assert.ok(pending.estimate.subplots.every(({ bins }) => bins.every(({ stack, totalCount }) => totalCount === 0 || stack.length > 0)), 'until then, the bars have colors of an estimate');
        assert.equal(await pending.wait(() => true), true);
      }
      const members = buildHistogramAggregation(source, { includeMembership: true, plotSpec, viewport });
      checkStacks(aggregation, members, columns, isCounted, `${provider === providers[0]} ${JSON.stringify([range, zoom])}`);
    }
  }
}

function checkStacks({ metrics, subplots }: HistogramAggregationSet, members: HistogramAggregationSet, { color, valuesByParameter }: HistogramColumns, isCounted: (row: number) => boolean, text: string): void {
  let colorCount = 0;
  for (const [index, { bins, parameterKey }] of subplots.entries()) {
    const values = valuesByParameter[parameterKey] as Float32Array;
    const binOf = new Int32Array(viewRows).fill(-1);
    bins.forEach((_, bin) => { for (const row of materializeHistogramBinSourceIndices(members.subplots[index]!, bin)) binOf[row] = bin; });
    const expected = stackInLoop(Float64Array.from({ length: bins.length + 1 }, (_, bin) => bin), binOf, color as Uint32Array, isCounted, values);
    bins.forEach(({ stack, totalCount }, bin) => {
      const list = expected[bin]!;
      colorCount += list.length;
      assert.equal(totalCount, list.at(-1)?.[1] ?? 0, `${text}: rows of ${parameterKey} ${bin}`);
      assert.ok(JSON.stringify(stack) === JSON.stringify(list.map(([color, endCount, count]) => ({ color, count, endCount, startCount: endCount! - count! }))), `${text}: colors of ${parameterKey} ${bin}`);
    });
  }
  assert.equal(metrics.colorSegmentCount, colorCount);
}

/** Fills the pixels whose middle is in a rectangle, as a graphics card does: with edges on a grid of 1/256 of a pixel. */
function drawPixels({ colors, rects }: { readonly colors: Float32Array; readonly rects: Float32Array }, ratio: number): Float64Array {
  const [width, height] = [Math.floor(layout.widthCssPx * ratio), Math.floor(layout.heightCssPx * ratio)];
  const picture = new Float64Array(width * height * 3);
  const toPixel = (value: number, size: number, cssSize: number) => Math.max(0, Math.min(size, Math.ceil(Math.round(value * size / cssSize * 256) / 256 - 0.5)));
  for (let at = 0; at < rects.length; at += 4) {
    const [left, right] = [toPixel(rects[at]!, width, layout.widthCssPx), toPixel(rects[at]! + rects[at + 2]!, width, layout.widthCssPx)];
    const [top, bottom] = [toPixel(rects[at + 1]!, height, layout.heightCssPx), toPixel(rects[at + 1]! + rects[at + 3]!, height, layout.heightCssPx)];
    const alpha = colors[at + 3]!;
    for (let y = top; y < bottom; y += 1) {
      for (let x = left; x < right; x += 1) {
        const pixel = (y * width + x) * 3;
        for (let channel = 0; channel < 3; channel += 1) picture[pixel + channel] = picture[pixel + channel]! * (1 - alpha) + colors[at + channel]! * alpha;
      }
    }
  }
  return picture;
}
