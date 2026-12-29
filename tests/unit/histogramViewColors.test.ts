import assert from 'node:assert/strict';

import { appendClientViewRows } from '../../packages/m-charts/src/client-data-view/core/controller.ts';
import type { ClientDataFilter, ClientStyleRule } from '../../packages/m-charts/src/client-data-view/index.ts';
import { createHistogramClientDataSet, createHistogramClientDataView, evaluateHistogramClientView } from '../../packages/m-charts/src/m-histogram/core/clientView.ts';
import type { HistogramColumns, HistogramPlotSpec } from '../../packages/m-charts/src/m-histogram/core/index.ts';
import { AutoHistogramAggregationProvider } from '../../packages/m-charts/src/m-histogram/engine/aggregationProvider.ts';
import { markAppended } from '../../packages/m-charts/src/plot-engine/core/appendedRows.ts';

// Bars only have stacks when a rule gives a row behind the filters of the view another color than the one of the theme. That
// is the same for any number of rows, in one or several batches, and whatever the view showed before.
const ROWS = 40_000;
const parts = { first: 1, late: 1, mixed: 0, none: 0 };
const createGroups = (kind: keyof typeof parts) =>
  Uint8Array.from({ length: ROWS }, (_, row) => (kind === 'first' ? row < 900 : kind === 'late' ? row > 36_000 : kind === 'mixed' && row % 2 === 1) ? 1 : row % 3 === 0 ? 2 : 0);
const constant = (value: number | string) => ({ op: 'constant', value }) as const;
const isRed: ClientStyleRule['when'] = { field: 'group', op: 'eq', value: 1 };
const red: ClientStyleRule = { channels: { color: constant('#ff0000') }, id: 'red', when: isRed };
/** With the groups whose rows get another color. */
const rules: Record<string, readonly [styles: readonly ClientStyleRule[], colored: readonly number[]]> = {
  'an opacity of one next to a rule': [[red, { channels: { opacity: constant(1) }, id: 'opaque' }], [1]],
  'an opacity of one where another field says so': [[red, { channels: { opacity: constant(1) }, id: 'opaque', when: { field: 'group', op: 'gte', value: 1 } }], [1]],
  'half of the opacity for all': [[red, { channels: { opacity: constant(0.5) }, id: 'half' }], [0, 1, 2]],
  'half of the opacity for some': [[{ channels: { opacity: constant(0.5) }, id: 'half', when: isRed }], [1]],
  'the color of the theme': [[{ channels: { color: { field: 'group', op: 'categorical', values: { 1: '#ff0000', 2: '#1f6badeb' } } }, id: 'kinds' }], [1]],
  'one rule': [[red], [1]],
};
const filters: Record<string, readonly [filters: readonly ClientDataFilter[], shown: readonly number[]]> = {
  'all rows': [[], [0, 1, 2]],
  'no red rows': [[{ id: 'group', predicate: { field: 'group', op: 'ne', value: 1 } }], [0, 2]],
  'only red rows': [[{ id: 'group', predicate: { field: 'group', op: 'eq', value: 1 } }], [1]],
};
const spec: HistogramPlotSpec = {
  mode: 'histogram', parameters: [{ domain: { max: 3, min: 0 }, key: 'value', kind: 'numeric', label: 'Value' }], subplots: [{ id: 'value', label: 'Value', parameterKey: 'value' }],
};

for (const kind of Object.keys(parts) as (keyof typeof parts)[]) {
  const group = createGroups(kind);
  const read = (count: number): HistogramColumns => ({ ids: { length: count } as string[], valuesByParameter: { value: group.subarray(0, count) } });
  const readFields = ({ ids: { length } }: HistogramColumns) => ({ group: { kind: 'numeric', values: group.subarray(0, length) } }) as const;
  // What a link may still show.
  const isPlain = Uint32Array.from({ length: ROWS / 32 }, (_, word) => group.subarray(word * 32, word * 32 + 32).reduce((bits, value, row) => value === 1 ? bits : bits | 1 << row, 0));
  for (const [rule, [styles, colored]] of Object.entries(rules)) {
    for (const counts of [[900, 34_000, ROWS], [32_000, 34_000], [2_000, 3_000], [32_767], [32_768]]) {
      for (const hidesRed of [false, true]) {
        // Another filter shows the rows when the next batch arrives.
        const order = Object.entries(filters);
        let columns = read(counts[0]!);
        const view = createHistogramClientDataView({ columns, fields: readFields(columns), state: { filters: order[0]![1][0], styles } });
        const binding = { view };
        const provider = new AutoHistogramAggregationProvider();
        let current = order[0]![0];
        for (const count of counts) {
          if (count !== columns.ids.length) {
            const next = read(count);
            markAppended(next, columns);
            columns = next;
            appendClientViewRows(view, createHistogramClientDataSet({ columns, fields: readFields(columns) }).fields, count);
          }
          if (hidesRed) {
            const mask = isPlain.slice(0, Math.ceil(count / 32));
            if (count % 32 > 0) mask[mask.length - 1]! &= 2 ** (count % 32) - 1;
            view.setRowMask(mask);
          }
          for (const [name, [, shown]] of [order[0]!, order[1]!, order[2]!, order[1]!]) {
            if (name !== current) view.replaceState({ ...view.exportState(), filters: filters[name]![0] });
            current = name;
            const { columns: projected } = evaluateHistogramClientView(binding, columns);
            const place = `${rule}, ${kind}, ${name}, ${count} rows of ${counts.join()}${hidesRed ? ', masked' : ''}`;
            const isColored = group.subarray(0, count).some((value) => colored.includes(value) && shown.includes(value));
            assert.equal(projected.color !== undefined, isColored, place);
            const { bins } = provider.build(projected, { plotSpec: spec }).subplots[0]!;
            assert.ok(bins.every((bin) => bin.stack.length > 0 === (isColored && bin.totalCount > 0)), place);
          }
          order.push(order.shift()!);
        }
      }
    }
  }
}
