import assert from 'node:assert/strict';

import { getLinkAdapter } from '../../packages/m-charts/src/client-data-view/core/linkAdapter.js';
import { createRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.js';
import { buildHistogramAggregation } from '../../packages/m-charts/src/m-histogram/core/aggregation.js';
import {
  createBinSearch, createHistogramBinLayout, createHistogramBinsKey, createHistogramRowBins, createHistogramTile,
} from '../../packages/m-charts/src/m-histogram/core/linkTile.js';
import { registerHistogramColors } from '../../packages/m-charts/src/m-histogram/core/histogramRows.js';
import { registerHistogramLink, registerHistogramLinkAccess } from '../../packages/m-charts/src/m-histogram/engine/linkAdapter.js';
import { runNow, type RowWork } from '../../packages/m-charts/src/plot-engine/core/rowWork.js';
import { AutoHistogramAggregationProvider } from '../../packages/m-charts/src/m-histogram/engine/aggregationProvider.js';
import type {
  HistogramAggregationSet, HistogramColumns, HistogramParameterSpec, HistogramViewport,
} from '../../packages/m-charts/src/m-histogram/core/index.js';

function* toWork<T>(result: T): RowWork<T> {
  yield;
  return result;
}

const rowCount = 5000;
let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const rows = Array.from({ length: rowCount }, (_, row) => row);
// Tenths fall on bin edges, where rounding decides about the bin.
const value = Float64Array.from(rows, (row) => row % 97 === 0 ? NaN : Math.round(random() * 110 - 5) / 10);
const kind = Uint8Array.from(rows, () => random() * 3);
const color = Uint32Array.from(rows, () => [0xff0000ff, 0x00ff00ff, 0x0000ffff][Math.floor(random() * 3)]!);
const parameters: HistogramParameterSpec[] = [
  { domain: { max: 10, min: 0 }, key: 'value', kind: 'numeric', label: 'Value' },
  {
    categories: ['a', 'b', 'c'].map((label, encoded) => ({ encoded, label, value: label })),
    domain: { max: 2, min: 0 }, key: 'kind', kind: 'categorical', label: 'Kind',
  },
];
const plotSpec = {
  parameters, subplots: parameters.map(({ key, label }) => ({ id: key, label, parameterKey: key })),
};
const columns: HistogramColumns = {
  color, colorFormat: 'rgba32', ids: rows.map(String), parameters, valuesByParameter: { kind, value },
};
const viewport: HistogramViewport = {
  subplotById: { kind: { x: { max: 2.5, min: -0.5 }, y: { max: 1, min: 0 } }, value: { x: { max: 7.33, min: 1.27 }, y: { max: 1, min: 0 } } },
};
const steps = Int16Array.from(rows, (row) => row % 50 === 0 ? -1 : Math.floor(random() * 32));
const selectedRows = rows.filter((row) => row % 3 === 0);

const summarize = (aggregation: HistogramAggregationSet) => aggregation.subplots.map((subplot) =>
  subplot.bins.map((bin) => ({
    count: bin.totalCount,
    selected: bin.selectedCount,
    stack: bin.stack.map((segment) => [segment.color, segment.count]).sort((a, b) => a[0]! - b[0]!),
    top: bin.stack.at(-1)?.endCount ?? 0,
  })));

for (const colored of [true, false]) {
  for (const view of [undefined, viewport]) {
    const source = colored ? columns : { ...columns, color: undefined };
    const provider = new AutoHistogramAggregationProvider('auto');
    const build = (active: number[] | undefined, builder: 'provider' | 'typescript') => {
      const request = {
        binSizes: [{ binSize: 0.1, mode: 'continuous' as const, parameterKey: 'value', subplotId: 'value' }],
        plotSpec, selectedSourceIndices: Uint32Array.from(selectedRows), viewport: view,
      };
      const masked = active === undefined ? source : { ...source, activeMask: createRowMask(active, rowCount) };
      return builder === 'provider' ? provider.build(masked, request) : buildHistogramAggregation(masked, request);
    };
    const aggregation = build(undefined, 'typescript');
    const base = rows.filter((row) => row % 7 !== 0);
    const always = rows.filter((row) => row % 11 === 0);
    let shown: HistogramAggregationSet | undefined;
    const tile = createHistogramTile({
      aggregation, columns: source, parameters, selected: createRowMask(selectedRows, rowCount),
      show(next) { shown = next; },
    }, {
      always: createRowMask(always, rowCount), base: createRowMask(base, rowCount),
      dimension: { createSteps: () => toWork(steps), key: 'steps', stepCount: 32 }, maxCellCount: 1e6,
    })!;
    for (const ranges of [[[0, 32]], [[3, 9], [20, 21]], []] as [number, number][][]) {
      tile.show(ranges);
      const active = rows.filter((row) => row % 11 === 0 ||
        (row % 7 !== 0 && ranges.some(([start, end]) => steps[row]! >= start && steps[row]! < end)));
      for (const builder of ['provider', 'typescript'] as const) {
        assert.deepEqual(summarize(shown!), summarize(build(active, builder)), `${builder} ${JSON.stringify(ranges)}`);
      }
    }
    assert.equal(provider.getDiagnostics().backend, 'rust-wasm');
    // The rows of a bin match the rows the aggregation assigned to it.
    aggregation.subplots.forEach((subplot, index) => {
      const bins = runNow(createHistogramRowBins(source, parameters[index]!, subplot));
      subplot.bins.forEach((bin, binIndex) => assert.deepEqual(
        [...subplot.sourceIndices!.subarray(bin.membership!.offset, bin.membership!.offset + bin.membership!.count)]
          .sort((a, b) => a - b),
        rows.filter((row) => bins[row] === binIndex),
      ));
    });
    assert.equal(createHistogramTile({
      aggregation, columns: source, parameters, selected: null, show() {},
    }, {
      always: null, base: null, dimension: { createSteps: () => toWork(steps), key: 'steps', stepCount: 32 }, maxCellCount: 100,
    }), null, 'too large');
  }
}

// Prepared counts belong to one bin width, also when the number of bins and the range stay the same.
{
  const build = (binSize: number) => buildHistogramAggregation(columns, {
    binSizes: [{ binSize, mode: 'continuous' as const, parameterKey: 'value', subplotId: 'value' }], plotSpec,
  }).subplots[0]!;
  const [wide, wider] = [build(2), build(2.4)];
  assert.equal(wide.bins.length, wider.bins.length);
  assert.notEqual(createHistogramBinsKey(columns, wide), createHistogramBinsKey(columns, wider));
  assert.equal(createHistogramBinsKey(columns, wide), createHistogramBinsKey(columns, build(2)));
  // What a plot remembers of its selection has no rows in it, but finds the same ones.
  const layout = createHistogramBinLayout(wide);
  assert.ok(!('sourceIndices' in layout) && layout.bins.every((bin) => Object.keys(bin).join() === 'descriptor'));
  assert.deepEqual(runNow(createHistogramRowBins(columns, parameters[0]!, layout)), runNow(createHistogramRowBins(columns, parameters[0]!, wide)));
}

// Many rows are counted in parts, which give the same bars.
{
  const count = 1_100_000;
  const values = Float32Array.from({ length: count }, () => random() * 10);
  const many: HistogramColumns = {
    ids: { length: count } as unknown as string[], parameters: [parameters[0]!], valuesByParameter: { value: values },
  };
  const spec = { parameters: [parameters[0]!], subplots: [plotSpec.subplots[0]!] };
  const manySteps = Int16Array.from({ length: count }, () => random() * 16);
  let shown: HistogramAggregationSet | undefined;
  const tile = createHistogramTile({
    aggregation: buildHistogramAggregation(many, { plotSpec: spec }), columns: many, parameters: spec.parameters, selected: null,
    show(next) { shown = next; },
  }, { always: null, base: null, dimension: { createSteps: () => toWork(manySteps), key: 'steps', stepCount: 16 }, maxCellCount: 1e6 })!;
  let parts = 1;
  while (!tile.work!.next().done) parts += 1;
  assert.ok(parts > 2);
  tile.show([[2, 7]]);
  const active = new Uint32Array(Math.ceil(count / 32));
  manySteps.forEach((step, row) => { if (step >= 2 && step < 7) active[row >>> 5]! |= 1 << (row & 31); });
  assert.deepEqual(
    summarize(shown!), summarize(buildHistogramAggregation({ ...many, activeMask: active }, { plotSpec: spec })));
}

// Rows get the bins that counted them, also next to the edges of a bin.
{
  const count = 40_000;
  const numbers = [Float32Array, Float64Array, Int16Array, Uint8Array].map((Type) =>
    Type.from({ length: count }, (_, row) => row % 101 === 0 ? NaN : row % 3 === 0 ? Math.round(random() * 120 - 10) / 10 : random() * 12 - 1));
  for (const values of numbers) {
    for (const [binSize, x] of [[0.1, undefined], [0.7, undefined], [0.3, { max: 7.33, min: 1.27 }], [1, { max: 10, min: 4 }]] as const) {
      const source: HistogramColumns = { ids: { length: count } as unknown as string[], parameters: [parameters[0]!], valuesByParameter: { value: values } };
      const spec = { parameters: [parameters[0]!], subplots: [plotSpec.subplots[0]!] };
      const subplot = buildHistogramAggregation(source, {
        binSizes: [{ binSize, mode: 'continuous', parameterKey: 'value', subplotId: 'value' }], plotSpec: spec,
        viewport: x && { subplotById: { value: { x, y: { max: 1, min: 0 } } } },
      }).subplots[0]!;
      const bins = runNow(createHistogramRowBins(source, parameters[0]!, subplot));
      const plain = runNow(createHistogramRowBins(source, parameters[0]!, { ...subplot, bins: Array.from({ length: 0x7fff }, (_, bin) => subplot.bins[bin] ?? subplot.bins[0]!) }));
      assert.ok(bins instanceof Int16Array && plain instanceof Int32Array);
      const counts = new Uint32Array(subplot.bins.length);
      let wrong = 0;
      bins.forEach((bin, row) => {
        if (bin !== plain[row]) wrong += 1;
        if (bin >= 0) counts[bin]! += 1;
      });
      assert.equal(wrong, 0);
      assert.deepEqual([...counts], subplot.bins.map((bin) => bin.totalCount));
    }
  }
}

console.log('histogram link tile tests passed');

// Selected bars keep their edges and categories, also when a stream changes the range or the numbers of the categories.
{
  const [first, last] = [1984, rowCount];
  const unlimited: HistogramParameterSpec = { key: 'value', kind: 'numeric', label: 'Value' };
  const early: HistogramColumns = { ids: [], valuesByParameter: { kind: kind.subarray(0, 2000), value: value.subarray(0, 2000).map((number) => number > 5 ? 5 : number) } };
  const spec = { parameters: [unlimited, parameters[1]!], subplots: plotSpec.subplots };
  const [numbers, kinds] = buildHistogramAggregation(early, { plotSpec: spec, selectedSourceIndices: undefined }).subplots;
  const { max, min } = { max: numbers!.bins[4]!.descriptor.max, min: numbers!.bins[2]!.descriptor.min };
  const findNumbers = createBinSearch(early, unlimited, createHistogramBinLayout(numbers!), new Set([2, 3, 4]));
  const findKinds = createBinSearch(early, parameters[1]!, createHistogramBinLayout(kinds!), new Set([0, 2]));
  // In these columns, the categories have other numbers and order.
  const categories = ['c', 'x', 'a', 'b'].map((label, encoded) => ({ encoded, label, value: label }));
  const texts = Array.from(kind, (code) => 'abc'[code]!);
  for (const later of [
    { ids: [], valuesByParameter: { kind: texts, value: Array.from(value) } },
    { ids: [], parameters: [{ ...parameters[1]!, categories }], valuesByParameter: { kind: Uint32Array.from(texts, (text) => categories.findIndex(({ value: known }) => known === text)), value } },
  ] satisfies HistogramColumns[]) {
    for (const from of [0, first]) {
      const added = rows.slice(from, last);
      assert.deepEqual(findNumbers(later, from), createRowMask(added.filter((row) => value[row]! >= min && value[row]! < max).map((row) => row - from), last - from));
      assert.deepEqual(findKinds(later, from), createRowMask(added.filter((row) => kind[row] !== 1).map((row) => row - from), last - from));
    }
  }
}

// A chart that is asked whether its preview still fits does not write the colors of all rows into an array.
{
  const painted: HistogramColumns = { ...columns, get color(): Uint32Array { throw new Error('All colors were written.'); } };
  registerHistogramColors(painted, { classes: null, palette: Uint32Array.of(0xff0000ff) });
  const aggregation = buildHistogramAggregation(columns, { plotSpec });
  const plot = { commands: { getStateSnapshot: () => ({ aggregation }) }, on() {} } as unknown as Parameters<typeof registerHistogramLink>[0];
  registerHistogramLinkAccess(plot, { getParameters: () => parameters, getSelectedRows: () => ({}) } as unknown as Parameters<typeof registerHistogramLinkAccess>[1]);
  registerHistogramLink(plot, { getColumns: () => painted, setHighlight() {}, view: {} as Parameters<typeof registerHistogramLink>[1]['view'] });
  assert.match(getLinkAdapter(plot)!.tiles!.getLayoutKey(), /^\[/);
}
