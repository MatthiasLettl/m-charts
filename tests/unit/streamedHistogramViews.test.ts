import assert from 'node:assert/strict';

import { appendClientViewRows, createClientDataView } from '../../packages/m-charts/src/client-data-view/core/controller.ts';
import type { ClientDataViewState } from '../../packages/m-charts/src/client-data-view/core/types.ts';
import { createHistogramClientDataSet, evaluateHistogramClientView } from '../../packages/m-charts/src/m-histogram/core/clientView.ts';
import { BinRows } from '../../packages/m-charts/src/m-histogram/core/binRows.ts';
import type { HistogramColumns, HistogramPlotSpec } from '../../packages/m-charts/src/m-histogram/core/index.ts';
import { AutoHistogramAggregationProvider } from '../../packages/m-charts/src/m-histogram/engine/aggregationProvider.ts';
import { markAppended } from '../../packages/m-charts/src/plot-engine/core/appendedRows.ts';

/** The most rows that a count had to read. */
let readRows = 0;
const { count: countRows } = BinRows.prototype;
BinRows.prototype.count = function (request) {
  readRows = Math.max(readRows, this.countOpenRows(request), this.countOpenColors(request));
  return countRows.call(this, request);
};

let seed = 5;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const ROWS = 160_000;
const BATCH = 17_003;
const amount = Float32Array.from({ length: ROWS }, () => random() * 100);
// The ends of what the filters show are there from the start, as other ends mean other bins.
amount.set([5, 8, 90]);
const size = Float32Array.from({ length: ROWS }, (_, row) => random() < 0.01 ? NaN : random() * (row < 90_000 ? 5 : 8));
// New kinds arrive late.
const kind = Uint8Array.from({ length: ROWS }, (_, row) => row > 2 ? random() * (row < 60_000 ? 3 : 9) : 0);
const color = Uint32Array.from({ length: ROWS }, (_, row) => 0xff + (Math.floor(random() * (row < 60_000 ? 3 : 5)) << 12));

type Styles = Pick<ClientDataViewState, 'styles'>['styles'];
const byKind: Styles = [{ channels: { color: { fallback: { op: 'constant', value: '#808080' }, field: 'kind', op: 'categorical', values: { 0: '#ff0000', 1: '#00ff00', 7: '#0000ff' } } }, id: 'kind' }];
const cases: Record<string, { hasColor?: boolean; styles: Styles }> = {
  'a color for each row': { styles: [{ channels: { color: { domain: [0, 100], field: 'amount', op: 'continuous', range: ['#102030', '#f0e0d0'] }, opacity: { domain: [0, 9], field: 'size', op: 'continuous', range: [0.2, 1] } }, id: 'all' }] },
  'colors of the source': { hasColor: true, styles: [] },
  'few colors': { styles: byKind },
  'no colors': { styles: [] },
  'one color': { styles: [{ channels: { color: { op: 'constant', value: '#123456' } }, id: 'one' }] },
  'rules next to colors of the source': { hasColor: true, styles: [{ channels: { color: { op: 'constant', value: '#ffffff' } }, id: 'some', when: { field: 'amount', max: 60, min: 40, op: 'between' } }, ...byKind.map((rule) => ({ ...rule, when: { field: 'amount', op: 'gt', value: 80 } }) as const)] },
  'rules that no row matches at first': { styles: [{ channels: { color: { op: 'constant', value: '#ffffff' } }, id: 'late', when: { field: 'size', op: 'gt', value: 6 } }] },
};
const spec: HistogramPlotSpec = {
  mode: 'histogram', parameters: ['amount', 'size', 'half'].map((key) => ({ ...(key !== 'half' && { domain: { max: 100, min: 0 } }), key, kind: 'numeric', label: key })),
  subplots: ['amount', 'size', 'half'].map((key) => ({ id: key, label: key, parameterKey: key })),
};
const transformations: ClientDataViewState['transformations'] = [{ factor: 0.5, id: 'halve', input: 'amount', offset: 1, op: 'affine', output: 'half' }];
const createFilters = (min: number): ClientDataViewState['filters'] => [
  { id: 'f-amount', predicate: { field: 'amount', max: 90, min, op: 'between' } },
  { id: 'f-kind', predicate: { field: 'kind', op: 'ne', value: 2 } },
  { id: 'f-half', predicate: { field: 'half', op: 'lt', value: 44 }, stage: 'transformed' },
];

for (const backend of ['auto', 'typescript'] as const) {
  for (const [name, { hasColor, styles }] of Object.entries(cases)) {
    const read = (count: number): HistogramColumns => ({
      ids: new Array<string>(count).fill(''), valuesByParameter: { amount: amount.subarray(0, count), half: amount.subarray(0, count), size: size.subarray(0, count) },
      ...(hasColor && { color: color.subarray(0, count), colorFormat: 'rgba32' as const }),
    });
    const readSet = (columns: HistogramColumns) => createHistogramClientDataSet({ columns, fields: { kind: { kind: 'categorical', values: kind.subarray(0, columns.ids.length) } } });
    const state = { filters: createFilters(5), styles, transformations };
    let columns = read(BATCH);
    const view = createClientDataView({ dataset: readSet(columns), state });
    const binding = { view };
    const streamed = new AutoHistogramAggregationProvider(backend);
    const build = (provider: AutoHistogramAggregationProvider, shown: HistogramColumns) => {
      const plotSpec = { ...spec, parameters: spec.parameters.map((parameter) => shown.parameters?.find(({ key }) => key === parameter.key) ?? parameter) };
      return provider.build(shown, { hoverSourceIndex: null, includeMembership: false, plotSpec, selectedSourceIndices: undefined });
    };
    build(streamed, evaluateHistogramClientView(binding, columns).columns);
    for (let count = BATCH * 2, step = 1; count - BATCH < ROWS; count += BATCH, step += 1) {
      const next = read(Math.min(ROWS, count));
      markAppended(next, columns);
      if (hasColor) markAppended(next.color!, columns.color!);
      columns = next;
      readRows = 0;
      appendClientViewRows(view, readSet(columns).fields, columns.ids.length);
      const added = build(streamed, evaluateHistogramClientView(binding, columns).columns);
      const label = `${backend}, ${name}, ${columns.ids.length} rows`;
      // The kernels start with the third batch, and the first row of a rule gives all others a color.
      if (step > 2 && !name.includes('at first')) assert.ok(readRows <= BATCH, `${label}: ${readRows} rows were read`);

      const complete = createClientDataView({ dataset: readSet(columns), state: view.getState() });
      const expected = build(new AutoHistogramAggregationProvider(backend), evaluateHistogramClientView({ ...binding, view: complete }, columns).columns);
      const describe = ({ subplots }: typeof added) => subplots.map(({ bins, domain }) => ({ bins: bins.map(({ stack, totalCount }) => ({ stack: stack.map((part) => ({ ...part })), totalCount })), domain }));
      assert.deepEqual(describe(added), describe(expected), label);
      if (step === 5) {
        view.updateFilter('f-amount', createFilters(8)[0]!);
        build(streamed, evaluateHistogramClientView(binding, columns).columns);
      }
    }
    streamed.dispose();
  }
}
