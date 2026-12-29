import assert from 'node:assert/strict';

import { decodeClientField } from '../../packages/m-charts/src/client-data-view/core/encoding.ts';
import { createClientDataView, type ClientDataField } from '../../packages/m-charts/src/client-data-view/index.ts';
import { createHistogramClientDataView, evaluateHistogramClientView } from '../../packages/m-charts/src/m-histogram/core/clientView.ts';
import type { HistogramColumns } from '../../packages/m-charts/src/m-histogram/core/types.ts';
import { createMapClientDataView } from '../../packages/m-charts/src/m-map/core/clientView.ts';
import { countSeries } from '../../packages/m-charts/src/m-map/core/spec.ts';
import type { MapColumns, MapPlotSpec } from '../../packages/m-charts/src/m-map/core/types.ts';
import { prepareMapBinding } from '../../packages/m-charts/src/m-map/engine/clientBinding.ts';
import type { MapPlotOptions } from '../../packages/m-charts/src/m-map/engine/types.ts';
import { createParallelFastBuffers } from '../../packages/m-charts/src/m-parallel/core/buffers.ts';
import { createParallelClientDataView, evaluateParallelClientView } from '../../packages/m-charts/src/m-parallel/core/clientView.ts';
import { createTableClientDataView, createTableViewReader, viewSources } from '../../packages/m-charts/src/m-table/core/clientView.ts';
import type { TableColumns } from '../../packages/m-charts/src/m-table/core/types.ts';
import { createXyClientDataView, evaluateXyClientView, evaluateXyLineView } from '../../packages/m-charts/src/xy-plot/core/clientView.ts';
import type { XyColumns } from '../../packages/m-charts/src/xy-plot/core/types.ts';
import { getXRevision, withXOrder } from '../../packages/m-charts/src/xy-plot/core/xOrder.ts';
import { bindClientView } from '../../packages/m-charts/src/xy-plot/engine/clientBinding.ts';
import type { XyEngineOptions, XyPlotInstance } from '../../packages/m-charts/src/xy-plot/engine/types.ts';

const numeric = (values: ClientDataField['values']): ClientDataField => ({ kind: 'numeric', values });
const load = Float64Array.of(1, 2, 3);
const names = ['a', 'b', 'c'];
const time = decodeClientField(Float64Array.of(1, 2, 3), { encodedScale: 2, kind: 'numeric' });
const createView = () => createClientDataView({
  dataset: { fields: { load: numeric(load), name: { kind: 'categorical', values: names }, other: numeric(load), time }, rowCount: 3 },
  state: { filters: [{ id: 'some', predicate: { field: 'load', op: 'gt', value: 1 } }], styles: [], transformations: [{ factor: 2, id: 'double', input: 'time', offset: 0, op: 'affine', output: 'double' }] },
});

// A chart can start with an array that got its new values in a view that no chart with an X axis shows.
for (const refill of [[4, 1, 3, 2], [9, 8, 1, 2]]) {
  const x = Float64Array.of(1, 2, 3, 4);
  assert.equal(withXOrder({ x }).xOrder, undefined);
  const revision = getXRevision(x);
  const view = createClientDataView({ dataset: { fields: { x: numeric(x) }, rowCount: 4 } });
  view.updateFields({ y: numeric(Float64Array.of(1, 2, 3, 4)) });
  assert.equal(getXRevision(x), revision, 'other columns change nothing');
  x.set(refill);
  view.updateFields({ x: numeric(x) });
  assert.notEqual(getXRevision(x), revision);
  assert.deepEqual([...withXOrder({ x }).xOrder!], [0, 1, 2, 3].sort((row, other) => x[row]! - x[other]!));
}

// Charts know an array by the object. So one that was filled again is another object for them, and the same one for the application.
{
  const view = createView();
  const before = view.evaluate();
  assert.equal(before.fields.load!.values, load);
  load.set([5, 0, 7]);
  names[1] = 'z';
  view.updateFields({ load: numeric(load), name: { kind: 'categorical', values: names } });
  const { activeMask, fields } = view.evaluate();
  assert.equal(activeMask[0], 0b101);
  assert.ok(fields.load!.values !== load && fields.name!.values !== names);
  assert.deepEqual([...fields.load!.values as Float64Array], [5, 0, 7]);
  assert.equal((fields.load!.values as Float64Array).buffer, load.buffer, 'numbers are not copied');
  assert.deepEqual(fields.name!.values, ['a', 'z', 'c']);
  assert.equal(fields.other!.values, fields.load!.values, 'fields with one array still have one');
  assert.equal(fields.time, time, 'what follows from other values stays');
  assert.equal(view.dataset.fields.load!.values, load);
  assert.equal(view.dataset.fields.name!.values, names);
  // Once more, also with another array for the same memory.
  for (const values of [load, new Float64Array(load.buffer)]) {
    view.updateFields({ load: numeric(values) });
    const { fields: next } = view.evaluate();
    assert.ok(next.load!.values !== fields.load!.values && next.load!.values !== values);
    assert.equal(view.dataset.fields.load!.values, values);
  }
  // New arrays, and fields that a view has made, are what they are.
  const fresh = Float64Array.of(1, 2, 3);
  const { double } = view.evaluate().fields;
  view.updateFields({ copy: double!, fresh: numeric(fresh), time });
  assert.equal(view.evaluate().fields.fresh!.values, fresh);
  assert.equal(view.evaluate().fields.copy, double);
}

// A column with an encoding too, with every field of the same array.
{
  const seconds = Float64Array.of(1, 2, 3);
  const read = (encodedScaleMs: number) => decodeClientField(seconds, { datetimeOriginNs: '1000', encodedScaleMs, kind: 'datetime-ns' });
  const view = createClientDataView({ dataset: { fields: { ms: read(1), other: time, s: read(1000), values: numeric(seconds) }, rowCount: 3 } });
  const before = view.evaluate().fields;
  assert.deepEqual([...before.s!.values], [1_000_001_000n, 2_000_001_000n, 3_000_001_000n]);
  seconds.set([5, 0, 7]);
  view.updateFields({ s: view.dataset.fields.s! });
  const { ms, other, s, values } = view.evaluate().fields;
  assert.deepEqual([...s!.values], [5_000_001_000n, 1000n, 7_000_001_000n]);
  assert.deepEqual([...ms!.values], [5_001_000n, 1000n, 7_001_000n]);
  assert.ok(values !== before.values && other === time && view.dataset.fields.s === before.s);
}

// What does not follow from the replaced columns stays as it is, and everything else changes.
for (const rowCount of [6, 70_000]) {
  const create = (read: (row: number) => number) => Float64Array.from({ length: rowCount }, (_, row) => read(row));
  const memory = new Float64Array(rowCount);
  const [amount, day, part] = [create((row) => row % 5), create((row) => rowCount - row), create((row) => row % 2)];
  /** An object with values is no array, so nothing can stand for it. */
  const list = { ...Array.from({ length: rowCount }, () => 'a'), length: rowCount } as unknown as string[];
  const dataset = {
    fields: {
      amount: numeric(amount), day: numeric(day), list: { kind: 'categorical', values: list }, left: numeric(memory), other: numeric(create(() => 1)),
      part: numeric(part), right: numeric(new Float64Array(memory.buffer)),
    } as Record<string, ClientDataField>,
    rowCount,
  };
  const state = {
    filters: [
      { id: 'amount', predicate: { field: 'amount', op: 'lt', value: 4 } }, { id: 'left', predicate: { field: 'left', op: 'eq', value: 0 } },
      { id: 'list', predicate: { field: 'list', op: 'eq', value: 'a' } },
    ],
    styles: [{ channels: { size: { field: 'step', op: 'field' } }, id: 'size' }],
    transformations: [
      { expression: { left: { field: 'amount', op: 'field' }, op: 'multiply', right: { op: 'literal', value: 2 } }, id: 'double', op: 'calculate', output: 'double' },
      { direction: 'backward', id: 'step', input: 'double', op: 'difference', orderBy: 'day', output: 'step', partitionBy: ['part'] },
      { factor: 3, id: 'triple', input: 'other', offset: 0, op: 'affine', output: 'triple' },
    ],
  } as const;
  const view = createClientDataView({ dataset, state });
  const read = () => {
    const evaluation = view.evaluate();
    const { fields, activeMask, styles } = createClientDataView({ dataset: { ...view.dataset, fields: Object.fromEntries(Object.entries(view.dataset.fields).map(([name, { kind, values }]) =>
      [name, { kind, values: ArrayBuffer.isView(values) ? (values as Float64Array).slice() : Array.from(values) }])) }, state }).evaluate();
    assert.ok(evaluation.activeMask.every((word, index) => word === activeMask[index]), 'rows');
    for (const name of ['double', 'step', 'triple']) assert.ok(Array.from(evaluation.fields[name]!.values).every((value, row) => Object.is(value, fields[name]!.values[row])), name);
    assert.ok(evaluation.styles.size!.values.every((value, row) => value === styles.size!.values[row]), 'styles');
    return evaluation;
  };
  const replace = (name: string, write: (row: number) => number) => {
    const values = view.dataset.fields[name]!.values as Float64Array;
    for (let row = 0; row < rowCount; row += 1) values[row] = write(row);
    view.updateFields({ [name]: view.dataset.fields[name]! });
    return read();
  };
  const first = read();
  const other = replace('other', (row) => row);
  assert.ok(other.activeMask === first.activeMask && other.styles === first.styles && other.fields.step === first.fields.step && other.fields.double === first.fields.double);
  assert.equal(other.fields.triple!.values[2], 6);
  const later = replace('part', (row) => row % 3);
  assert.ok(later.activeMask === first.activeMask && later.fields.double === first.fields.double && later.fields.triple === other.fields.triple);
  assert.ok(later.fields.step !== first.fields.step && later.styles !== first.styles);
  replace('day', (row) => row);
  replace('amount', (row) => row % 7);
  // Two arrays for the same memory.
  assert.notEqual(replace('right', (row) => Number(row % 2 === 0)).activeMask, first.activeMask);
  (list as unknown as Record<number, string>)[1] = 'b';
  view.updateFields({ list: view.dataset.fields.list! });
  read();
  // Without any field, everything is looked at again.
  list[3] = 'c';
  view.updateFields({});
  read();
}

// Charts keep the unit and the range that the application gave a column. They look at its rows again, also while another chart still shows them.
{
  const count = 8;
  const time = Float64Array.from({ length: count }, (_, row) => count - row);
  const load = Float64Array.from(time);
  const axis = (columnKey: string) => ({ columnKey, datetimeOriginNs: '0', datetimeOriginNsBigInt: 0n, epochNsValues: [], kind: 'datetime-ns', parameterName: columnKey, title: 'T' });
  const range = { domain: { max: 100, min: 0 }, kind: 'numeric', unit: 'kW' };
  const columns = { axisByColumn: { load: { ...axis('load'), ...range }, x: axis('x') }, ids: { length: count }, x: time, y: { load } } as unknown as XyColumns;
  const open = () => {
    const view = createXyClientDataView({ columns });
    const stops: (() => void)[] = [];
    let shown: XyColumns | undefined;
    const binding = bindClientView({
      clientView: { view }, evaluate: (_: unknown, source: XyColumns) => evaluateXyClientView({ view }, source), name: 'Test', needsEvaluation: () => false,
      options: { columns } as unknown as XyEngineOptions, source: columns,
    });
    binding.attach({
      on: () => () => undefined, update: (next: { columns?: XyColumns }) => { shown = next.columns ?? shown; }, use: (start: () => () => void) => { stops.push(start()); },
    } as unknown as XyPlotInstance);
    return { close: () => { for (const stop of stops) stop(); }, getColumns: () => (shown ?? binding.initial.interactionColumns) as typeof columns & { axisByColumn: object }, view };
  };
  const isSorted = ({ x, xOrder }: XyColumns) => Array.from({ length: count }, (_, at) => x[xOrder?.[at] ?? at]!).every((value, at, all) => at === 0 || value >= all[at - 1]!);
  const first = open();
  assert.ok(isSorted(first.getColumns()));
  for (const values of [[3, 1, 4, 2, 8, 6, 7, 5], [5, 6, 7, 8, 1, 2, 3, 4]]) {
    time.set(values);
    load.set(values);
    first.view.updateFields({ load: first.view.dataset.fields.load!, x: first.view.dataset.fields.x! });
    const shown = first.getColumns();
    assert.ok(shown.x !== time && shown.y.load !== load && isSorted(shown), 'the chart of the view');
    assert.deepEqual([...shown.x], values);
    assert.deepEqual(shown.axisByColumn, (columns as unknown as typeof shown).axisByColumn);
    const second = open();
    assert.ok(second.getColumns().x === time && isSorted(second.getColumns()), 'another chart');
    second.close();
  }
  first.close();

  const parameters = [{ ...range, key: 'load', label: 'Load' }];
  const bars = { ids: { length: count }, parameters, valuesByParameter: { load } } as unknown as HistogramColumns;
  const histogram = createHistogramClientDataView({ columns: bars });
  const rows = { axisByColumn: { load: { ...axis('load'), encodedScale: 0.5, kind: 'numeric' } }, ids: { length: count }, values: { load } } as unknown as TableColumns;
  const table = createTableClientDataView({ columns: rows });
  const readTable = createTableViewReader({ view: table }, rows);
  const getSource = () => viewSources.get(readTable({ columns: [{ key: 'load' }] }).columns)!.load!;
  const [bar, cell] = [evaluateHistogramClientView({ view: histogram }, bars).columns, getSource()];
  assert.ok(bar.valuesByParameter.load === load && cell.values === load);
  load.fill(20);
  for (const view of [histogram, table]) view.updateFields({ load: view.dataset.fields.load! });
  const next = evaluateHistogramClientView({ view: histogram }, bars).columns;
  assert.ok(next.valuesByParameter.load !== load && next.valuesByParameter.load![0] === 20);
  assert.deepEqual(next.parameters, parameters);
  const { values } = getSource();
  assert.ok(values !== load && (values as Float64Array).buffer === load.buffer, 'a table does not decode a column to show it');
  assert.equal(getSource().read(0), 10);
}

// Without any field, every array can have other values, also one that was filled again before.
{
  const kind = ['a', 'b'];
  const place = Float64Array.of(1, 2);
  const code = Uint8Array.of(0, 1);
  const columns = { ids: { length: 2 }, x: place, y: { y: Float64Array.of(1, 2) } } as unknown as XyColumns;
  const view = createXyClientDataView({
    columns, state: { filters: [{ id: 'kind', predicate: { field: 'kind', op: 'eq', value: 'a' } }] },
    fields: { code: decodeClientField(code, { categories: [{ encoded: 0, label: 'A', value: 'a' }, { encoded: 1, label: 'B', value: 'b' }], kind: 'categorical' }), kind: { kind: 'categorical', values: kind } },
  });
  const read = () => {
    const { activeMask, interactionColumns: { x, xOrder } } = evaluateXyClientView(binding, columns);
    return [activeMask[0], Array.from(x, (_, at) => x[xOrder?.[at] ?? at]!)];
  };
  const binding = { view };
  assert.deepEqual(read(), [0b01, [1, 2]]);
  [kind[0], kind[1]] = ['b', 'a'];
  place.set([2, 1]);
  view.updateFields(view.dataset.fields);
  assert.deepEqual(read(), [0b10, [1, 2]]);
  [kind[0], kind[1]] = ['a', 'b'];
  place.set([3, 4]);
  code.set([1, 0]);
  view.updateFields({});
  assert.deepEqual(read(), [0b01, [3, 4]]);
  view.updateFilter('kind', { id: 'kind', predicate: { field: 'code', op: 'eq', value: 'a' } });
  assert.equal(read()[0], 0b10);
}

// Charts get other paths, also when nothing else changes.
{
  const series = Uint8Array.of(0, 0, 1, 1);
  const values = Float64Array.of(1, 2, 3, 4);
  const columns = { ids: { length: 4 }, series, x: values, y: { y: values } } as unknown as XyColumns;
  const view = createMapClientDataView({ columns: columns as unknown as MapColumns, state: { styles: [{ channels: { size: { op: 'constant', value: 3 } }, id: 'size' }] } });
  for (const evaluate of [evaluateXyClientView, evaluateXyLineView]) {
    const binding = { view };
    const read = () => (evaluate(binding, columns).interactionColumns as { readonly series?: Uint8Array }).series!;
    const before = read();
    series.set([0, 1, 2, 3]);
    view.updateFields({ series: view.dataset.fields.series! });
    const next = read();
    assert.ok(next !== before && next.buffer === series.buffer);
    assert.equal(read(), next);
  }
}

// The axes of parallel coordinates keep their categories and units, and show all of the new values.
{
  const [kind, flag, load] = [Uint8Array.of(0, 1, 2), Uint8Array.of(0, 1, 1), Float32Array.of(1, 2, 3)];
  const categories = ['a', 'b', 'c'].map((value, encoded) => ({ encoded, label: `Kind ${value}`, value }));
  const buffers = createParallelFastBuffers({
    axes: [
      { categories, key: 'kind', kind: 'categorical' }, { categories: [false, true].map((value, encoded) => ({ encoded, label: `Group ${value}`, value })), key: 'flag', kind: 'boolean' },
      { key: 'load', unit: 'kW' },
    ] as never,
    axisOrder: ['kind', 'flag', 'load'], ids: ['1', '2', '3'], valuesByAxis: { flag, kind, load },
  }, {
    compactTypedColumns: true, preparedDomainsByAxis: { flag: { max: 1, min: 0, span: 1 }, kind: { max: 2, min: 0, span: 2 }, load: { max: 3, min: 1, span: 2 } }, trustedEncodedTypedColumns: true,
  });
  const view = createParallelClientDataView({ buffers });
  const binding = { view };
  const before = evaluateParallelClientView(binding, buffers).buffers;
  assert.equal(before.rawValuesByAxis.kind, kind);
  flag.set([1, 0, 0]);
  kind.set([2, 2, 1]);
  load.set([5, 9, 7]);
  view.updateFields(view.dataset.fields);
  const next = evaluateParallelClientView(binding, buffers).buffers;
  for (const key of ['kind', 'flag']) {
    assert.deepEqual((next.axisMetadataByAxis![key] as { categories?: unknown }).categories, (buffers.axisMetadataByAxis![key] as { categories?: unknown }).categories);
    assert.deepEqual(next.domainsByAxis[key], buffers.domainsByAxis[key]);
  }
  assert.deepEqual([...next.rawValuesByAxis.kind as Uint8Array], [2, 2, 1]);
  assert.ok(next.rawValuesByAxis.kind !== kind);
  assert.equal((next.axisMetadataByAxis!.load as { unit?: string }).unit, 'kW');
  assert.deepEqual(next.domainsByAxis.load, { max: 9, min: 5, span: 4 });
}

// A new map counts the paths of a column that was filled again.
{
  const series = Uint8Array.of(0, 1, 1);
  const columns = { ids: { length: 3 }, series, x: load, y: { y: load } } as unknown as MapColumns;
  const spec: MapPlotSpec = { layers: [{ id: 'a', label: 'A', type: 'line', yKey: 'y' }] };
  const count = () => countSeries(prepareMapBinding({ clientView: { view: createMapClientDataView({ columns }) }, columns, spec } as unknown as MapPlotOptions).columns);
  assert.equal(count(), 2);
  series[2] = 4;
  assert.equal(count(), 5);
}

// A listener can fill an array again that is new for the view.
{
  const view = createView();
  const fresh = Float64Array.of(1, 2, 0);
  let next: unknown;
  const stop = view.on('change', () => {
    stop();
    fresh.set([2, 0, 1]);
    view.updateFields({ load: numeric(fresh) });
    next = view.evaluate().fields.load!.values;
  });
  view.updateFields({ load: numeric(fresh) });
  assert.ok(next !== fresh && (next as Float64Array).buffer === fresh.buffer);
}

// A chart can refuse the new values. Then all stays as it was.
{
  const view = createView();
  const { dataset } = view;
  const { fields } = view.evaluate();
  const stop = view.validateWith((evaluation) => { if (evaluation.fields.load!.values !== fields.load!.values) throw new Error('no'); });
  assert.throws(() => view.updateFields({ load: numeric(load) }), /no/);
  assert.equal(view.dataset, dataset);
  assert.equal(view.evaluate().fields.load, fields.load);
  stop();
}

// A worker gets the values that the view has.
{
  let seen: ClientDataField | undefined;
  const view = createClientDataView({
    asyncEvaluator: { evaluate(dataset) { seen = dataset.fields.load; return Promise.resolve(view.evaluate()); } },
    dataset: { fields: { load: numeric(load) }, rowCount: 3 },
  });
  view.updateFields({ load: numeric(load) });
  await view.replaceStateAsync(view.getState());
  assert.equal(seen, view.evaluate().fields.load);
}

console.log('Renewed values passed.');
