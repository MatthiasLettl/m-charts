import assert from 'node:assert/strict';

import { appendClientViewRows, createClientDataView } from '../../packages/m-charts/src/client-data-view/core/controller.ts';
import type { ClientDataExpression, ClientDataFieldKind, ClientDataViewState } from '../../packages/m-charts/src/client-data-view/core/types.ts';
import { createStreamedTableFields, createTableClientDataView, createTableViewReader, getRowLooks, viewSources } from '../../packages/m-charts/src/m-table/core/clientView.ts';
import { createCategoryLevels, createNumberLevels, findCategories, type KnownLevels } from '../../packages/m-charts/src/m-table/core/levels.ts';
import { createOwnOrder, createPlainOrder, type TableRowOrder } from '../../packages/m-charts/src/m-table/core/rows.ts';
import type { TableColumns, TablePlotSpec } from '../../packages/m-charts/src/m-table/core/types.ts';
import { runNow } from '../../packages/m-charts/src/m-table/core/work.ts';
import { continues, markAppended } from '../../packages/m-charts/src/plot-engine/core/appendedRows.ts';
import { KERNEL_ROWS } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';
import type { XyEncodedAxis } from '../../packages/m-charts/src/xy-plot/core/encodedAxis.ts';

let seed = 5;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const ROWS = 90_000;
const BATCH = 13_007;
const list = <T>(create: (row: number) => T) => Array.from({ length: ROWS }, (_, row) => create(row));
const amount = Float32Array.from(list(() => random() * 100));
const names = list((row) => random() < 0.02 ? null : `name ${Math.floor(random() * (row < 40_000 ? 3 : 7))}`);
const code = Uint8Array.from(list((row) => random() * (row < 40_000 ? 2 : 5)));
const listed = Array.from(code);
const time = Float64Array.from(list((row) => row * 0.5));
const origin = 1_700_000_000_000_000_000n;

const createAxes = (count: number) => ({
  code: {
    // Numbers as values would be taken for codes when something decodes them twice.
    categories: list((index) => ({ encoded: index, label: `c${4 - index}`, value: 4 - index })).slice(0, count <= 39_000 ? 2 : 5), columnKey: 'code', domain: { max: 4, min: 0 }, kind: 'categorical', parameterName: 'code', title: 'Code',
  },
  time: { columnKey: 'time', datetimeOriginNs: String(origin), datetimeOriginNsBigInt: origin, domain: { max: 1, min: 0 }, epochNsValues: [], kind: 'datetime-ns', parameterName: 'time', title: 'Time' },
}) as unknown as Record<'code' | 'time', XyEncodedAxis>;
const state: Pick<ClientDataViewState, 'filters' | 'styles' | 'transformations'> = {
  filters: [
    { id: 'f-amount', predicate: { field: 'amount', max: 90, min: 10, op: 'between' } },
    { id: 'f-code', predicate: { field: 'code', op: 'notIn', values: [3] } },
    { id: 'f-listed', predicate: { field: 'listed', op: 'ne', value: 0 } },
    { id: 'f-name', predicate: { field: 'name', op: 'ne', value: 'name 1' } },
  ],
  styles: [
    { channels: { color: { domain: [0, 200], field: 'twice', op: 'continuous', range: ['#102030', '#f0e0d0'] }, opacity: { domain: [0, 100], field: 'extra', op: 'continuous', range: [0.2, 1] } }, id: 'all' },
    { channels: { color: { op: 'constant', value: '#ff0000' } }, id: 'some', when: { field: 'code', op: 'eq', value: 1 } },
  ],
  transformations: [
    { factor: 2, id: 't-twice', input: 'amount', offset: 1, op: 'affine', output: 'twice' },
    { expression: { args: [{ field: 'name', op: 'field' }, { op: 'literal', value: '!' }], op: 'concat' }, id: 't-label', op: 'calculate', output: 'label' },
  ],
};
const spec: TablePlotSpec = { columns: ['amount', 'code', 'label', 'listed', 'name', 'time', 'twice'].map((key) => ({ key })) };

// Lists get longer in place, as in a stream.
const growing = { listed: [] as number[], name: [] as (string | null)[] };
const kinds = new Map<string, ClientDataFieldKind>();
let axes = createAxes(0);
const readStream = (count: number): TableColumns => {
  for (let row = growing.name.length; row < count; row += 1) {
    growing.name.push(names[row]!);
    growing.listed.push(listed[row]!);
  }
  const next = createAxes(count);
  for (const key of ['code', 'time'] as const) markAppended(next[key], axes[key]);
  axes = next;
  return {
    axisByColumn: { ...axes, listed: axes.code }, rowCount: count,
    values: { amount: amount.subarray(0, count), code: code.subarray(0, count), listed: growing.listed, name: growing.name, time: time.subarray(0, count) },
  };
};
const readFields = (columns: TableColumns) => createStreamedTableFields(columns, kinds, { extra: { kind: 'numeric', values: amount.subarray(0, columns.rowCount) } });

let columns = readStream(BATCH);
const view = createClientDataView({ dataset: { fields: readFields(columns), rowCount: BATCH }, state });
const read = createTableViewReader({ view }, columns);
read(spec);
let order: TableRowOrder | undefined;
const known = new Map<string, KnownLevels>();
for (let count = BATCH * 2; count - BATCH < ROWS; count += BATCH) {
  const rowCount = Math.min(ROWS, count);
  const before = columns;
  columns = readStream(rowCount);
  // A filter that changes before the view has the new rows still finds the ones of that time.
  view.updateFilter('f-amount', { id: 'f-amount', predicate: { field: 'amount', max: 90, min: count % 3, op: 'between' } });
  assert.equal(view.evaluate().metrics.rowCount, count - BATCH);
  view.updateFilter('f-amount', state.filters[0]!);
  const shown = read(spec, before);
  appendClientViewRows(view, readFields(columns), rowCount);
  const next = read(spec, columns);
  assert.ok(continues(next.source, shown.source) && continues(next.activeMask, shown.activeMask));
  const [sources, knownSources] = [viewSources.get(next.columns)!, viewSources.get(shown.columns)!];
  // The table keeps its order for these.
  for (const key of ['code', 'label', 'time']) {
    assert.ok(continues(sources[key]!.axis ?? null, knownSources[key]!.axis ?? null) || (key === 'label' && before.rowCount! < 32_768), key);
  }
  assert.equal(sources.name!.values, growing.name);

  const complete: TableColumns = {
    ...columns, axisByColumn: { ...createAxes(rowCount), listed: createAxes(rowCount).code },
    values: { ...columns.values, listed: listed.slice(0, rowCount), name: names.slice(0, rowCount) },
  };
  const expectedView = createTableClientDataView({ columns: complete, fields: { extra: { kind: 'numeric', values: amount.subarray(0, rowCount) } }, state });
  const expected = createTableViewReader({ view: expectedView }, complete)(spec);
  assert.deepEqual(next.activeMask, expected.activeMask);
  const [looks, expectedLooks, expectedSources] = [getRowLooks(next.columns), getRowLooks(expected.columns), viewSources.get(expected.columns)!];
  for (let row = 0; row < rowCount; row += 1) {
    if ((next.activeMask[row >>> 5]! >>> (row & 31) & 1) === 0) continue;
    const values = [looks.readColor!(row), looks.readOpacity!(row), ...spec.columns.map(({ key }) => sources[key!]!.read(row))];
    const wanted = [expectedLooks.readColor!(row), expectedLooks.readOpacity!(row), ...spec.columns.map(({ key }) => expectedSources[key!]!.read(row))];
    if (values.some((value, index) => value !== wanted[index])) assert.deepEqual(values, wanted, `row ${row} of ${rowCount}`);
  }

  // The overview only reads the last blocks and the new rows.
  order = createOwnOrder(next.activeMask, rowCount, order);
  let isRead = false;
  const first = Math.max(0, (known.get('twice')?.count ?? 0) - 4096);
  const watch = <T>(readRow: (row: number) => T) => (row: number) => {
    isRead ||= row < order!.getRow(first);
    return readRow(row);
  };
  const { readNumber } = sources.twice!;
  const getCode = (row: number) => code[row]!;
  const numbers = runNow(createNumberLevels(order, watch(readNumber!), known.get('twice')));
  const categories = runNow(createCategoryLevels(order, watch(getCode), known.get('code')));
  assert.ok(!isRead);
  const own = createOwnOrder(expected.activeMask.slice(), rowCount);
  assert.deepEqual(numbers, runNow(createNumberLevels(own, readNumber!)));
  assert.deepEqual(categories, runNow(createCategoryLevels(own, getCode)));
  known.set('twice', { count: order.count, levels: numbers });
  known.set('code', { count: order.count, levels: categories });
}

// A later batch can say what a code of earlier rows stands for. Their filters and colors follow.
{
  const label = (encoded: number) => ({ encoded, label: `kind ${encoded}`, value: `kind ${encoded}` });
  const isKnown: ClientDataViewState['filters'] = [{ id: 'known', predicate: { field: 'kind', op: 'eq', value: 'kind 1' } }];
  for (const Type of [Uint8Array, Uint32Array, Float32Array]) {
    const codes = Type.from({ length: 2_060 }, (_, row) => row < 2_050 ? 1 : 2);
    const readKinds = (rowCount: number, ...known: readonly number[]): TableColumns => ({
      axisByColumn: { kind: { categories: known.map(label), columnKey: 'kind', domain: { max: 2, min: 0 }, kind: 'categorical', parameterName: 'kind', title: 'Kind' } },
      rowCount, values: { kind: codes.subarray(0, rowCount) },
    });
    const kindOf = new Map<string, ClientDataFieldKind>();
    const readKindFields = (...args: Parameters<typeof readKinds>) => createStreamedTableFields(readKinds(...args), kindOf, {});
    const view = createClientDataView({ dataset: { fields: readKindFields(2_048, 0), rowCount: 2_048 }, state: { filters: isKnown } });
    assert.equal(view.evaluate().metrics.activeRowCount, 0);
    const named = appendClientViewRows(view, readKindFields(2_049, 0, 1), 2_049);
    assert.equal(named.metrics.activeRowCount, 2_049, Type.name);
    // No earlier row has the next one, so the rows before stay as they are.
    const next = appendClientViewRows(view, readKindFields(2_060, 0, 1, 2), 2_060);
    assert.equal(next.metrics.activeRowCount, 2_050, Type.name);
    assert.ok(continues(next, named), Type.name);
  }
}

// The numbers of a formula with texts can stay the same while its texts change, by another formula or by a batch that names a number.
{
  const label = (encoded: number) => ({ encoded, label: `kind ${encoded}`, value: `kind ${encoded}` });
  const calculateLoud = (expression: ClientDataExpression) => ({ expression, id: 'loud', op: 'calculate', output: 'loud' }) as const;
  const kind = { field: 'kind', op: 'field' } as const;
  const add = (suffix: string) => calculateLoud({ args: [kind, { op: 'literal', value: suffix }], op: 'concat' });
  const rename = (value: string) => calculateLoud({ branches: [{ value: { op: 'literal', value }, when: { field: 'kind', op: 'eq', value: 'kind 1' } }], fallback: kind, op: 'case' });
  const spec: TablePlotSpec = { columns: [{ key: 'kind' }, { key: 'loud', kind: 'categorical' }] };
  for (const Type of [Uint8Array, Uint16Array, Uint32Array]) {
    const codes = Type.from({ length: KERNEL_ROWS + 900 }, (_, row) => row % 3);
    const readKinds = (rowCount: number, ...known: readonly number[]): TableColumns => ({
      axisByColumn: { kind: { categories: known.map(label), columnKey: 'kind', domain: { max: 2, min: 0 }, kind: 'categorical', parameterName: 'kind', title: 'Kind' } },
      rowCount, values: { kind: codes.subarray(0, rowCount) },
    });
    const show = ({ columns, source }: ReturnType<ReturnType<typeof createTableViewReader>>) => {
      const { loud } = viewSources.get(columns)!;
      const texts = [0, 1, 2].map((row) => loud!.read(row));
      assert.deepEqual(texts, [0, 1, 2].map((row) => source.fields.loud!.values[row]));
      return texts;
    };

    const columns = readKinds(codes.length, 0, 1, 2);
    const view = createTableClientDataView({ columns, state: { transformations: [add('!')] } });
    const read = createTableViewReader({ view }, columns);
    assert.deepEqual(show(read(spec)), ['kind 0!', 'kind 1!', 'kind 2!'], Type.name);
    for (const [formula, texts] of [
      [add('?'), ['kind 0?', 'kind 1?', 'kind 2?']], [rename('alpha'), ['kind 0', 'alpha', 'kind 2']], [rename('zulu'), ['kind 0', 'zulu', 'kind 2']], [rename('kind 0'), ['kind 0', 'kind 0', 'kind 2']],
    ] as const) {
      view.updateTransformation('loud', formula);
      assert.deepEqual(show(read(spec)), texts, Type.name);
    }

    const kindOf = new Map<string, ClientDataFieldKind>();
    const batches = [readKinds(KERNEL_ROWS, 0, 2), readKinds(KERNEL_ROWS + 10, 0, 1, 2), readKinds(KERNEL_ROWS + 900, 0, 1, 2)] as const;
    for (const [index, batch] of batches.slice(1).entries()) markAppended(batch.values.kind!, batches[index]!.values.kind!);
    const fieldsOf = (batch: TableColumns) => createStreamedTableFields(batch, kindOf, {});
    const stream = createClientDataView({ dataset: { fields: fieldsOf(batches[0]), rowCount: KERNEL_ROWS }, state: { transformations: [add('!')] } });
    const readStreamed = createTableViewReader({ view: stream }, batches[0]);
    const shown = batches.map((batch, index) => {
      if (index > 0) appendClientViewRows(stream, fieldsOf(batch), batch.rowCount!);
      const next = readStreamed(spec, batch);
      return { axis: viewSources.get(next.columns)!.loud!.axis!, texts: show(next) };
    });
    assert.deepEqual(shown.map(({ texts }) => texts[1]), ['!', 'kind 1!', 'kind 1!'], Type.name);
    // The table keeps its order from here on.
    assert.ok(continues(shown[2]!.axis, shown[1]!.axis) && !continues(shown[1]!.axis, shown[0]!.axis), Type.name);
  }
}

// Colors stay with their values as long as these are still the frequent ones.
{
  const rows = createPlainOrder(100).read(0, 100);
  const source = (values: readonly string[]) => ({ kind: 'categorical' as const, length: 100, read: (row: number) => values[row]!, readNumber: null, values });
  const pick = (share: number) => Array.from({ length: 100 }, (_, row) => row < share ? 'a' : 'b');
  const before = new Map([['a', 0], ['b', 1]]);
  assert.deepEqual(findCategories(source(pick(40)), [...rows]), ['b', 'a']);
  assert.deepEqual(findCategories(source(pick(40)), [...rows], before), ['a', 'b']);
  assert.deepEqual(findCategories(source(pick(40)), [...rows], new Map([['a', 0]])), ['b', 'a']);
}

console.log('Streamed table view tests passed');
