import assert from 'node:assert/strict';

import { buildHistogramAggregation } from '../../packages/m-charts/src/m-histogram/core/aggregation.js';
import { createHistogramClientDataView, evaluateHistogramClientView } from '../../packages/m-charts/src/m-histogram/core/clientView.js';
import type { RowColors } from '../../packages/m-charts/src/m-histogram/core/colorClasses.js';
import { getHistogramRows } from '../../packages/m-charts/src/m-histogram/core/histogramRows.js';
import { AutoHistogramAggregationProvider } from '../../packages/m-charts/src/m-histogram/engine/aggregationProvider.js';
import type { HistogramAggregationSet, HistogramColumns, HistogramPlotSpec } from '../../packages/m-charts/src/m-histogram/core/index.js';
import type { ClientStyleChannels, ClientStyleRule } from '../../packages/m-charts/src/client-data-view/index.js';

// Rows are counted by the few colors of the rules. That gives the same bars as a color for each row.
const rowCount = 70_000;
let seed = 3;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const create = <T>(Type: { from(input: { length: number }, map: () => number): T }, value: () => number) => Type.from({ length: rowCount }, value);
const kinds = Array.from({ length: rowCount }, () => ['a', 'b', 'c', 'd'][Math.floor(random() * 4)]!);
const valuesByParameter: HistogramColumns['valuesByParameter'] = {
  bytes: create(Uint8Array, () => random() * 256),
  doubles: create(Float64Array, () => random() < 0.01 ? [NaN, Infinity, -Infinity, 1e300][Math.floor(random() * 4)]! : random() * 3 - 1),
  floats: create(Float32Array, () => random() < 0.01 ? NaN : Math.round(random() * 1000) / 1000),
  halves: create(Float64Array, () => [0.2, 0.49999999999999994, 0.5, 0.7][Math.floor(random() * 4)]!),
  kind: kinds,
  value: create(Float32Array, () => Math.round(random() * 200) / 2),
};
const parameters: NonNullable<HistogramColumns['parameters']> = [
  { domain: { max: 100, min: 0 }, key: 'value', kind: 'numeric', label: 'Value' },
  { categories: ['a', 'b', 'c', 'd'].map((label, encoded) => ({ encoded, label, value: label })), key: 'kind', kind: 'categorical', label: 'Kind' },
];
const spec: HistogramPlotSpec = {
  mode: 'histogram', parameters, subplots: parameters.map(({ key, label }) => ({ id: key, label, parameterKey: key })),
};
const ramp = (field: string, domain: [number, number], range: [string, string], clamp?: boolean): ClientStyleChannels =>
  ({ color: { clamp, domain, field, op: 'continuous', range } });
const rules: Record<string, readonly Omit<ClientStyleRule, 'id'>[]> = {
  constant: [{ channels: { color: { op: 'constant', value: '#123456' } } }],
  kinds: [{ channels: { color: { fallback: { op: 'constant', value: '#999999' }, field: 'kind', op: 'categorical', values: { a: '#ff0000', b: '#00ff00', c: '#ff0000' } } } }],
  nothing: [{ channels: { color: { op: 'constant', value: '#123456' } }, when: { field: 'value', op: 'lt', value: -1 } }],
  ramp: [{ channels: ramp('floats', [0, 1], ['#440154', '#fde725']) }],
  rampDown: [{ channels: ramp('doubles', [1.3, -0.7], ['#00ff80ff', '#ff108000']) }],
  rampFree: [{ channels: ramp('doubles', [0.2, 0.7], ['#30a0b0', '#a030b1'], false) }],
  rampOfHalves: [{ channels: ramp('halves', [0, 1], ['#000000', '#010101']) }],
  rampOfBytes: [{ channels: ramp('bytes', [10, 240], ['#000000', '#ffffff']) }],
  rampOfOnePoint: [{ channels: ramp('bytes', [10, 10], ['#102030', '#ffffff']) }],
  several: [
    { channels: ramp('bytes', [0, 255], ['#0000ff', '#ff0000']) },
    { channels: { color: { op: 'constant', value: '#00ff00' } }, when: { field: 'value', op: 'gte', value: 50 } },
    { channels: { color: { branches: [{ value: { op: 'constant', value: '#ffffff' }, when: { field: 'kind', op: 'eq', value: 'a' } }], op: 'case' } } },
  ],
};
const summarize = ({ subplots }: HistogramAggregationSet) => subplots.map(({ bins }) => bins.map(({ stack, totalCount }) => ({ stack, totalCount })));
const palette = [0xff0000ff, 0x00ff00ff, 0x0000ffff];
const sourceColor = create(Uint32Array, () => palette[Math.floor(random() * 3)]!);

for (const [name, styles] of Object.entries(rules)) {
  for (const color of [undefined, sourceColor]) {
    for (const opacity of name === 'rampDown' || color !== undefined ? [undefined] : [undefined, 0.5]) {
      const columns: HistogramColumns = { color, colorFormat: 'rgba32', ids: { length: rowCount } as string[], parameters, valuesByParameter };
      const binding = { view: createHistogramClientDataView({ columns }) };
      styles.forEach((style, index) => { binding.view.addStyle({ ...style, id: `${index}` }); });
      if (opacity !== undefined) binding.view.addStyle({ channels: { opacity: { op: 'constant', value: opacity } }, id: 'opacity' });
      binding.view.addFilter({ id: 'some', predicate: { field: 'bytes', op: 'lt', value: 200 } });
      const { columns: projected } = evaluateHistogramClientView(binding, columns);
      const expected = summarize(buildHistogramAggregation({ ...projected }, { plotSpec: spec }));
      for (const backend of ['rust-wasm', 'typescript'] as const) {
        const provider = new AutoHistogramAggregationProvider(backend);
        assert.deepEqual(summarize(provider.build(projected, { plotSpec: spec })), expected, `${name} ${backend}`);
      }
      const colors = new Set(expected.flat(2).flatMap(({ stack }) => stack.map((segment) => segment.color)));
      if (name === 'nothing' && color === undefined && opacity === undefined) assert.equal(colors.size, 0);
      if (name === 'ramp') assert.ok(colors.size > 200, String(colors.size));
      if (name === 'rampOfHalves' && color === undefined && opacity === undefined) {
        const black = expected[0]!.flatMap(({ stack }) => stack).filter((segment) => segment.color === 0xff).reduce((sum, { count }) => sum + count, 0);
        assert.ok(Math.abs(black / expected[0]!.reduce((sum, { totalCount }) => sum + totalCount, 0) - 0.5) < 0.05, 'the largest number below a half does not round up');
      }
    }
  }
}

// As long as a filter hides all rows that a rule colors, bars have no stacks, as without the rule.
{
  const columns: HistogramColumns = { ids: { length: rowCount } as string[], parameters, valuesByParameter };
  const binding = { view: createHistogramClientDataView({ columns }) };
  const provider = new AutoHistogramAggregationProvider();
  binding.view.addStyle({ channels: { color: { op: 'constant', value: '#ff0000' } }, id: 'red', when: { field: 'bytes', op: 'gte', value: 200 } });
  const count = (limit?: number) => {
    if (limit !== undefined) binding.view.replaceState({ ...binding.view.exportState(), filters: [{ id: 'some', predicate: { field: 'bytes', op: 'lt', value: limit } }] });
    const { columns: projected } = evaluateHistogramClientView(binding, columns);
    const found = summarize(provider.build(projected, { plotSpec: spec }));
    assert.deepEqual(found, summarize(buildHistogramAggregation({ ...projected }, { plotSpec: spec })));
    return [projected.color === undefined, new Set(found.flat().flatMap(({ stack }) => stack.map(({ color }) => color))).size];
  };
  assert.deepEqual([count(), count(200), count(201), count(100)], [[false, 2], [true, 0], [false, 2], [true, 0]]);
  binding.view.addStyle({ channels: { opacity: { op: 'constant', value: 0.5 } }, id: 'opacity' });
  assert.deepEqual([count(), count(201)], [[false, 1], [false, 2]]);
}

// Other colors for the same rows need no new count.
{
  const columns: HistogramColumns = { ids: { length: rowCount } as string[], parameters, valuesByParameter };
  const binding = { view: createHistogramClientDataView({ columns }) };
  const provider = new AutoHistogramAggregationProvider();
  const build = (values: Record<string, string>) => {
    binding.view.replaceState({
      ...binding.view.exportState(), styles: [{ channels: { color: { field: 'kind', op: 'categorical', values } }, id: 'kinds' }],
    });
    return provider.build(evaluateHistogramClientView(binding, columns).columns, { plotSpec: spec }).subplots[1]!.bins;
  };
  const before = build({ a: '#ff0000', b: '#00ff00', c: '#0000ff', d: '#000000' });
  const after = build({ a: '#ff0000', b: '#ff00ff', c: '#0000ff', d: '#111111' });
  assert.deepEqual(before.map((bin) => bin.stack[0]!.color), [0xff0000ff, 0x00ff00ff, 0x0000ffff, 0x000000ff]);
  assert.deepEqual(after.map((bin) => bin.stack[0]!.color), [0xff0000ff, 0xff00ffff, 0x0000ffff, 0x111111ff]);
  assert.deepEqual(before.map((bin) => bin.totalCount), after.map((bin) => bin.totalCount));
}

// The same for a column of bytes, even with another number of colors in other places.
{
  const columns: HistogramColumns = { ids: { length: rowCount } as string[], parameters, valuesByParameter };
  const binding = { view: createHistogramClientDataView({ columns }) };
  const provider = new AutoHistogramAggregationProvider();
  const ranges: [number, number][] = [[0, 255], [100, 120], [200, 30]];
  const classes = new Set(ranges.map((range) => {
    binding.view.replaceState({ ...binding.view.exportState(), styles: [{ channels: ramp('bytes', range, ['#0000ff', '#ff8000']), id: 'bytes' }] });
    const { columns: projected } = evaluateHistogramClientView(binding, columns);
    const expected = summarize(buildHistogramAggregation({ ...projected }, { plotSpec: spec }));
    assert.deepEqual(summarize(provider.build(projected, { plotSpec: spec })), expected);
    return (getHistogramRows(projected).getColors(projected) as RowColors).classes;
  }));
  // Counts stay as long as the classes do.
  assert.equal(classes.size, 1);
}

// A column of the rules that was filled again gives other classes, also when it is small enough to compare its bytes.
for (const Type of [Uint8Array, Float32Array]) {
  const values = Type.from({ length: rowCount }, (_, row) => row % 200);
  const columns: HistogramColumns = { ids: { length: rowCount } as string[], parameters: [parameters[0]!], valuesByParameter: { value: valuesByParameter.value! } };
  const binding = { view: createHistogramClientDataView({ columns, fields: { colored: { kind: 'numeric', values } }, state: { styles: [{ channels: ramp('colored', [0, 199], ['#0000ff', '#ff8000']), id: 'colored' }] } }) };
  const plotSpec = { ...spec, parameters: [parameters[0]!], subplots: [spec.subplots[0]!] };
  const provider = new AutoHistogramAggregationProvider();
  for (const step of [1, 7]) {
    for (let row = 0; row < rowCount; row += 1) values[row] = row * step % 200;
    if (step > 1) binding.view.updateFields({ colored: binding.view.dataset.fields.colored! });
    const { columns: projected } = evaluateHistogramClientView(binding, columns);
    const expected = summarize(buildHistogramAggregation({ ...projected }, { plotSpec }));
    assert.deepEqual(summarize(provider.build(projected, { plotSpec })), expected, `${Type.name} ${step}`);
  }
}

console.log('Histogram color class tests passed');
