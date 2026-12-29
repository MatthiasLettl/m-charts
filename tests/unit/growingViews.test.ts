import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

import { appendClientViewRows, createClientDataView, createStreamedClientView } from '../../packages/m-charts/src/client-data-view/core/controller.ts';
import { projectClientField, type ClientProjection } from '../../packages/m-charts/src/client-data-view/core/encoding.ts';
import { evaluateClientDataView } from '../../packages/m-charts/src/client-data-view/core/evaluator.ts';
import { createFullRowMask, isRowMarked } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { createListField } from '../../packages/m-charts/src/client-data-view/core/growingFields.ts';
import type {
  ClientDataSet, ClientDataTransformation, ClientDataView, ClientDataViewEvaluation, ClientDataViewState,
} from '../../packages/m-charts/src/client-data-view/core/types.ts';
import { continues, markAppended } from '../../packages/m-charts/src/plot-engine/core/appendedRows.ts';
import { createReadonlyArrayView } from '../../packages/m-charts/src/plot-engine/core/growingColumn.ts';
import { createXyClientDataView, evaluateXyClientView, streamedViews } from '../../packages/m-charts/src/xy-plot/core/clientView.ts';
import type { XyColumns } from '../../packages/m-charts/src/xy-plot/core/types.ts';

let seed = 3;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const ROWS = 150_000;
const list = <T>(create: (row: number) => T) => Array.from({ length: ROWS }, (_, row) => create(row));

// Reading an old row of these again would cost more with every batch.
let firstReadable = 0;
let oldReads = 0;
const watch = <T>(values: readonly T[], length: number) => createReadonlyArrayView(length, (row) => {
  if (row < firstReadable) oldReads += 1;
  return values[row];
});

const numbers = Float32Array.from(list((row) => random() < 0.02 ? NaN : row / 1000 + random() * 50));
const doubles = Float64Array.from(list(() => random() * 10 - 5));
// More than 256 values, and one that is no whole number, arrive late.
const levels = Float32Array.from(list((row) => row === 120_000 ? 1.5 : Math.floor(random() * (row < 60_000 ? 5 : 700))));
const bytes = Uint8Array.from(list(() => random() * 6));
const kinds = list((row) => random() < 0.01 ? null : `kind ${Math.floor(random() * (row < 80_000 ? 4 : 600))}`);
const names = list((row) => `name ${row}`);
const flags = list(() => random() < 0.5);
const times = list((row) => String(1_700_000_000_000_000_000n + BigInt(row) * 1_000_003n));
const epochs = BigInt64Array.from(times, BigInt);
// From the middle on too many for codes.
const persons = list((row) => row % 1_000 === 0 ? null : `person ${Math.floor(random() * 90_000)}`);
const read = (count: number, isWatched = false): ClientDataSet => {
  const show = <T>(values: readonly T[]) => isWatched ? watch(values, count) : values.slice(0, count);
  return {
    fields: {
      byte: { kind: 'numeric', values: bytes.subarray(0, count) },
      double: { kind: 'numeric', values: doubles.subarray(0, count) },
      epoch: { kind: 'datetime-ns', values: epochs.subarray(0, count) },
      flag: { kind: 'boolean', values: show(flags) },
      kind: { kind: 'categorical', values: show(kinds) },
      level: { kind: 'categorical', values: levels.subarray(0, count) },
      name: { kind: 'categorical', values: show(names) },
      number: { kind: 'numeric', values: numbers.subarray(0, count) },
      person: { kind: 'categorical', values: show(persons) },
      time: { kind: 'datetime-ns', values: show(times) },
    },
    rowCount: count,
  };
};

const field = (name: string) => ({ field: name, op: 'field' }) as const;
type State = Pick<ClientDataViewState, 'filters' | 'styles' | 'transformations'>;
const formulas: readonly ClientDataTransformation[] = [
  { expression: { left: field('number'), op: 'multiply', right: field('double') }, id: 'product', op: 'calculate', output: 'product' },
  { expression: { args: [field('kind'), { op: 'literal', value: '!' }], op: 'concat' }, id: 'label', op: 'calculate', output: 'label' },
  { factor: 1e-9, id: 'seconds', input: 'epoch', offset: 0, op: 'affine', output: 'seconds' },
  // The first one of two results with the same name still counts for what lies between them.
  { factor: 2, id: 'twice', input: 'product', offset: 1, op: 'affine', output: 'product' },
];
const states: Record<string, State> = {
  filters: {
    filters: [
      { id: 'range', predicate: { field: 'number', max: 120, min: 10, op: 'between' } },
      { id: 'other range', predicate: { field: 'number', op: 'gt', value: 15 } },
      { id: 'kinds', predicate: { field: 'kind', op: 'notIn', values: ['kind 1', 'kind 300'] } },
      { id: 'text', predicate: { args: [{ field: 'name', op: 'endsWith', value: '7' }, { field: 'flag', op: 'eq', value: true }, { field: 'level', op: 'gt', value: 2 }], op: 'or' } },
      { id: 'since', predicate: { field: 'time', op: 'gte', value: times[500]! } },
    ],
    styles: [], transformations: [],
  },
  formulas: {
    filters: [
      { id: 'source', predicate: { field: 'byte', op: 'ne', value: 3 } },
      { id: 'result', predicate: { field: 'product', op: 'gt', value: 0 }, stage: 'transformed' },
      { id: 'no label', predicate: { field: 'label', op: 'ne', value: 'kind 2!' }, stage: 'transformed' },
    ],
    styles: [
      { channels: { color: { field: 'label', op: 'hashedColor' }, size: { domain: [0, 500], field: 'product', op: 'continuous', range: [1, 9] } }, id: 'styles' },
    ],
    transformations: formulas,
  },
  styles: {
    filters: [{ id: 'some', predicate: { field: 'double', op: 'lt', value: 4 } }],
    styles: [
      { channels: { color: { domain: [0, 150], field: 'number', op: 'continuous', range: ['#102030', '#f0e0d0'] } }, id: 'ramp' },
      { channels: { color: { fallback: { op: 'constant', value: '#808080' }, field: 'level', op: 'categorical', values: { 1: '#ff0000', 400: '#00ff00' } } }, id: 'level', when: { field: 'kind', op: 'ne', value: 'kind 0' } },
      { channels: { opacity: { domain: [-5, 5], field: 'double', op: 'continuous', range: [0.1, 1] }, shape: field('byte'), size: { op: 'constant', value: 5 } }, id: 'form' },
      { channels: { rotation: { branches: [{ value: { op: 'constant', value: 1 }, when: { field: 'flag', op: 'eq', value: true } }], fallback: field('double'), op: 'case' } }, id: 'rotation' },
    ],
    transformations: [],
  },
  // Too many names for a table, so that every row gets its color on its own.
  'own styles': {
    filters: [{ id: 'some', predicate: { field: 'double', op: 'lt', value: 4 } }],
    styles: [
      { channels: { color: { field: 'name', op: 'hashedColor' }, opacity: { op: 'constant', value: 0.5 } }, id: 'name' },
      { channels: { color: { op: 'constant', value: '#123456' } }, id: 'flag', when: { field: 'flag', op: 'eq', value: false } },
    ],
    transformations: [],
  },
  // Each new row follows the last one of its part.
  differences: {
    filters: [{ id: 'some', predicate: { field: 'double', op: 'lt', value: 4 } }],
    styles: [{ channels: { size: { domain: [-9, 9], field: 'change', op: 'continuous', range: [1, 9] } }, id: 'size' }],
    transformations: [
      { direction: 'backward', id: 'step', input: 'epoch', op: 'difference', orderBy: 'epoch', output: 'step' },
      { direction: 'backward', id: 'by kind', input: 'double', missingValue: 'zero', op: 'difference', output: 'change', partitionBy: ['kind', 'flag'] },
      { direction: 'backward', id: 'text', input: 'time', op: 'difference', output: 'pause', partitionBy: ['level'] },
      { direction: 'backward', id: 'by person', input: 'double', op: 'difference', output: 'visit', partitionBy: ['person'] },
      { direction: 'backward', id: 'by both', input: 'double', op: 'difference', output: 'own visit', partitionBy: ['flag', 'person'] },
      { factor: 3, id: 'scaled', input: 'change', offset: 1, op: 'affine', output: 'scaled' },
      { direction: 'backward', id: 'again', input: 'scaled', op: 'difference', output: 'again' },
    ],
  },
  texts: {
    filters: [
      { id: 'some', predicate: { field: 'double', op: 'lt', value: 4 } },
      { id: 'size', predicate: { field: 'size', op: 'ne', value: 'small' }, stage: 'transformed' },
    ],
    styles: [{ channels: { color: { field: 'size', op: 'hashedColor' } }, id: 'size color' }],
    transformations: [
      { expression: { branches: [
        { value: { op: 'literal', value: 'large' }, when: { field: 'number', op: 'gt', value: 100 } }, { value: field('kind'), when: { field: 'flag', op: 'eq', value: true } },
      ], fallback: { op: 'literal', value: 'small' }, op: 'case' }, id: 'case', op: 'calculate', output: 'size' },
      { expression: { args: [field('size'), { op: 'literal', value: '-' }, field('byte')], op: 'concat' }, id: 'both', op: 'calculate', output: 'both' },
      { expression: { input: field('name'), op: 'upper' }, id: 'upper', op: 'calculate', output: 'upper' },
    ],
  },
  plain: { filters: [], styles: [{ channels: { color: { op: 'constant', value: '#123456' } }, id: 'color' }], transformations: [] },
};

/** `assert.deepEqual` would list all rows of long arrays. */
function assertSame(actual: ArrayLike<unknown>, expected: ArrayLike<unknown>, name: string, mask?: Uint32Array): void {
  assert.equal(actual.length, expected.length, name);
  for (let row = 0; row < expected.length; row += 1) if ((mask === undefined || isRowMarked(mask, row)) && !Object.is(actual[row], expected[row])) assert.fail(`${name} differs at ${row}: ${String(actual[row])} instead of ${String(expected[row])}`);
}

function assertComplete(evaluation: ClientDataViewEvaluation, count: number, state: State, name: string): void {
  const complete = evaluateClientDataView(read(count), { ...state, revision: 0, version: 2 });
  assertSame(evaluation.activeMask, complete.activeMask, `${name}: mask`);
  assert.equal(evaluation.metrics.activeRowCount, complete.metrics.activeRowCount, name);
  assert.equal(evaluation.metrics.rowCount, count, name);
  for (const { output } of state.transformations) assertSame(evaluation.fields[output]!.values, complete.fields[output]!.values, `${name}: ${output}`);
  for (const channel of ['color', 'opacity', 'rotation', 'shape', 'size'] as const) {
    const [own, expected] = [evaluation.styles[channel], complete.styles[channel]];
    assert.equal(own === undefined, expected === undefined, `${name}: ${channel}`);
    if (own === undefined || expected === undefined) continue;
    assert.equal(own.constant, expected.constant, `${name}: ${channel}`);
    assertSame(own.assigned, expected.assigned, `${name}: rows with ${channel}`);
    assertSame(own.values, expected.values, `${name}: ${channel}`);
  }
}

const append = (view: ClientDataView, count: number, readsAll = false) => {
  // Work starts at a whole block of rows.
  firstReadable = readsAll ? 0 : view.dataset.rowCount - view.dataset.rowCount % 2048;
  oldReads = 0;
  const evaluation = appendClientViewRows(view, read(count, true).fields, count);
  firstReadable = 0;
  // A difference looks at the last row of each part.
  const isDifference = view.getState().transformations.some(({ op }) => op === 'difference');
  assert.ok(oldReads <= (isDifference ? 1_000 : 0), `${oldReads} rows were read again, new rows start behind ${view.dataset.rowCount}`);
  return evaluation;
};

/** What a chart draws of each field, from the numbers of the rows before. */
function assertProjections(evaluation: ClientDataViewEvaluation, count: number, state: State, known: Map<string, ClientProjection>, name: string): void {
  const complete = evaluateClientDataView(read(count), { ...state, revision: 0, version: 2 });
  for (const [key, field] of Object.entries(evaluation.fields)) {
    const projection = projectClientField(field, [], undefined, known.get(key));
    const expected = projectClientField(complete.fields[key]!, []);
    known.set(key, projection);
    const { epochNsValues, ...encoding } = projection.encoding;
    const { epochNsValues: times, ...expectedEncoding } = expected.encoding;
    assert.ok(isDeepStrictEqual(encoding, expectedEncoding), `${name}: encoding of ${key}`);
    if (times !== undefined) assertSame(epochNsValues!, times, `${name}: times of ${key}`);
    // Some projections are read after each step, and others only at the end. Hidden rows can have any number.
    if (count % 2 === 0 && count !== ROWS) continue;
    assertSame(projection.values, expected.values, `${name}: numbers of ${key}`, evaluation.activeMask);
    if (expected.getCodes) assertSame(projection.getCodes!(), expected.getCodes(), `${name}: codes of ${key}`, evaluation.activeMask);
  }
}

const HAS_ALL_ROWS = { differences: 40_000, formulas: 40_000, 'own styles': 77_777, texts: 40_000 };

const HAS_PROJECTIONS: ReadonlySet<string> = new Set(['formulas', 'plain', 'texts']);

// A view that grows says the same as one of all rows, and reads only the new ones.
for (const [name, state] of Object.entries(states)) {
  let count = 1_000;
  const view = createClientDataView({ dataset: read(count, true), state });
  let previous = view.evaluate();
  const projections = new Map<string, ClientProjection>();
  // Later results of the formulas have to be right also when nobody has read the earlier ones.
  for (const next of [1_001, 5_000, 40_000, 40_020, 77_777, 125_000, ROWS]) {
    count = next;
    // Once each, a larger table turns to a kernel, and there are too many names for codes.
    const evaluation = append(view, count, count === (HAS_ALL_ROWS as Record<string, number>)[name]);
    assert.ok(continues(evaluation, previous), name);
    assert.ok(continues(evaluation.activeMask, previous.activeMask), name);
    assert.equal(view.evaluate(), evaluation);
    if (count !== 40_020) assertComplete(evaluation, count, state, `${name} with ${count} rows`);
    if (HAS_PROJECTIONS.has(name)) assertProjections(evaluation, count, state, projections, `${name} with ${count} rows`);
    previous = evaluation;
  }
  if (!HAS_PROJECTIONS.has(name)) continue;
  for (const { id } of state.filters) view.removeFilter(id);
  assertProjections(view.evaluate(), count, { ...state, filters: [] }, new Map(), `${name} without filters`);
}

// The first new row changes the last difference before it, and what a formula makes of that.
{
  const state: State = {
    filters: [], styles: [],
    transformations: [
      { direction: 'forward', id: 'step', input: 'double', op: 'difference', output: 'step' },
      { factor: 3, id: 'scaled', input: 'step', offset: 1, op: 'affine', output: 'scaled' },
      { factor: 2, id: 'other', input: 'double', offset: 0, op: 'affine', output: 'other' },
    ],
  };
  const view = createClientDataView({ dataset: read(10_000), state });
  const first = view.evaluate();
  void first.fields.scaled!.values;
  const evaluation = append(view, 20_000, true);
  assert.ok(!continues(evaluation, first));
  assertComplete(evaluation, 20_000, state, 'differences');
}

// Changes of the view go on with the rows of that time.
{
  const view = createClientDataView({ dataset: read(30_000, true), state: states.formulas });
  let events = 0;
  view.on('change', () => { events += 1; });
  view.evaluate();
  append(view, 50_000, true);
  assert.equal(events, 0);
  view.updateFilter('source', { id: 'source', predicate: { field: 'byte', op: 'ne', value: 1 } });
  const { filters, styles, transformations } = view.getState();
  assertComplete(view.evaluate(), 50_000, { filters, styles, transformations }, 'changed filter');
  assertComplete(append(view, 90_000), 90_000, { filters, styles, transformations }, 'rows after a changed filter');
  view.addStyle({ channels: { color: { op: 'constant', value: '#010203' } }, id: 'last', when: { field: 'flag', op: 'eq', value: true } });
  assertComplete(append(view, 91_000), 91_000, { filters, styles: view.getStyles(), transformations }, 'rows after a new style');
  assert.throws(() => view.updateFields({}), /come with its batches/u);
  assert.throws(() => createStreamedClientView({ dataset: read(30_000) }).updateFields({}), /come with its batches/u, 'before its second batch');

  // The rows of each filter are kept while others change, and get longer with the stream.
  const dragged = createClientDataView({ dataset: read(30_000), state: { ...states.formulas, filters: [...states.formulas!.filters, ...states.filters!.filters] } });
  for (const [step, end] of [30_000, 30_000, 45_007, 45_007, 45_007, 70_000, 99_999].entries()) {
    if (end > dragged.dataset.rowCount) appendClientViewRows(dragged, read(end).fields, end);
    // Two filters take turns, one for each stage. Every third step brings the first rows of a filter back.
    if (step % 2 === 0) dragged.updateFilter('range', { id: 'range', predicate: { field: 'number', max: 120, min: step % 3 * 20, op: 'between' } });
    else dragged.updateFilter('result', { id: 'result', predicate: { field: 'product', op: 'gt', value: step % 3 }, stage: 'transformed' });
    const { filters: current, styles: looks, transformations: steps } = dragged.getState();
    assertComplete(dragged.evaluate(), end, { filters: current, styles: looks, transformations: steps }, `dragged filter, step ${step}`);
  }

  // A row mask only knows the rows of its time.
  const mask = new Uint32Array(Math.ceil(91_000 / 32)).fill(0x5555_5555);
  mask[mask.length - 1] = 0x55;
  view.setRowMask(mask);
  const masked = append(view, 100_000);
  const all = evaluateClientDataView(read(100_000), { ...view.getState() });
  assertSame(masked.activeMask, all.activeMask.map((word, index) => word & (mask[index] ?? 0)), 'row mask');
  assert.equal(mask.length, Math.ceil(91_000 / 32));
  view.setRowMask(null);
  assertSame(view.evaluate().activeMask, all.activeMask, 'without the row mask');
}

// Only with many rows, hidden ones have a style. Those before them get theirs then, so that a filter can show them later.
{
  const createColumns = (count: number): XyColumns => ({ x: numbers.subarray(0, count), y: { y: doubles.subarray(0, count) } });
  const state = {
    filters: [{ id: 'few', predicate: { field: 'byte', op: 'eq', value: 1 } }],
    styles: [{ channels: { size: { domain: [0, 5], field: 'byte', op: 'continuous', range: [2, 7] } }, id: 'size' }],
  } as unknown as Partial<ClientDataViewState>;
  const getFields = (count: number) => ({ byte: { kind: 'numeric' as const, values: bytes.subarray(0, count) } });
  let columns = createColumns(10_000);
  const binding = { view: createXyClientDataView({ columns, fields: getFields(10_000), state }) };
  streamedViews.add(binding);
  let last = evaluateXyClientView(binding, columns).interactionColumns;
  const kept: boolean[] = [];
  for (const count of [20_000, 30_000, 40_000, 50_000]) {
    const next = createColumns(count);
    markAppended(next, columns);
    columns = next;
    appendClientViewRows(binding.view, { ...binding.view.dataset.fields, ...getFields(count), x: { kind: 'numeric', values: columns.x as Float32Array }, y: { kind: 'numeric', values: columns.y.y as Float64Array } }, count);
    const { interactionColumns } = evaluateXyClientView(binding, columns);
    kept.push(continues(interactionColumns, last));
    // Reading them writes what the next rows are added to.
    assert.equal(interactionColumns.size!.length, count);
    last = interactionColumns;
  }
  assert.deepEqual(kept, [true, true, false, true]);
  assertSame(last.size as Float32Array, bytes.subarray(0, 50_000).map((byte) => byte + 2), 'sizes of all rows');
}

// Every column of numbers goes to a chart as numbers, also one that no chart can use as it is.
for (const values of [
  [2.5, null, '7', Infinity, -4], Int8Array.of(5, -2, 0, 9, 9), Int32Array.of(5, -2, 0, 9, 9), Uint8ClampedArray.of(5, 2, 0, 9, 9), BigInt64Array.of(5n, -2n, 0n, 9n, 9n),
]) {
  const expected = Float64Array.from(values as ArrayLike<unknown> as unknown[], (value) => typeof value === 'bigint' || Number.isFinite(value) ? Number(value) : NaN);
  const project = (count: number, first?: ClientProjection) =>
    projectClientField({ kind: 'numeric', values: values.slice(0, count) as unknown as readonly number[] }, [], undefined, first);
  for (const { encoding, values: numbers } of [project(5), project(5, project(2))]) {
    assertSame(numbers, expected, values.constructor.name);
    const finite = expected.filter(Number.isFinite);
    assert.deepEqual(encoding, { domain: { max: Math.max(...finite), min: Math.min(...finite) }, kind: 'numeric' });
  }
}
{
  const view = createClientDataView({ dataset: read(40_000), state: { filters: states.texts!.filters.slice(0, 1), transformations: [
    { expression: { args: [field('time'), { op: 'literal', value: null }], op: 'coalesce' }, id: 'copy', op: 'calculate', output: 'copy' },
  ] } });
  const { activeSourceIndices, fields } = view.evaluate();
  assert.equal(projectClientField(fields.copy!, []).encoding.datetimeOriginNs, times[activeSourceIndices[0]!], 'times count from the first one that is there');
}

// A formula without any column has the new rows as well.
{
  const transformations = [3, 'text'].map((value) => ({ expression: { op: 'literal', value }, id: String(value), op: 'calculate', output: String(value) }) as const);
  const view = createClientDataView({ dataset: read(40_000), state: { transformations } });
  view.evaluate();
  const { fields } = append(view, 40_010);
  for (const { expression: { value }, output } of transformations) assertSame(fields[output]!.values, list(() => value).slice(0, 40_010), output);
}

// More parts than a stream keeps in mind.
{
  const [first, count] = [2 ** 21 - 1_000, 2 ** 21 + 5_000];
  const id = Uint32Array.from({ length: count }, (_, row) => row % (count - 2_000));
  const value = Float32Array.from(id, (_, row) => row % 1_000);
  const readIds = (length: number): ClientDataSet => ({
    fields: { id: { kind: 'numeric', values: id.subarray(0, length) }, value: { kind: 'numeric', values: value.subarray(0, length) } }, rowCount: length,
  });
  const transformations = [{ direction: 'backward', id: 'step', input: 'value', op: 'difference', output: 'step', partitionBy: ['id'] }] as const;
  const view = createClientDataView({ dataset: readIds(first), state: { transformations } });
  view.evaluate();
  for (const length of [first + 10, first + 2_000, count - 1_000, count]) {
    const { step } = appendClientViewRows(view, readIds(length).fields, length).fields;
    if (length < count - 1_000) continue;
    const complete = evaluateClientDataView(readIds(length), { filters: [], revision: 0, styles: [], transformations, version: 2 });
    assertSame(step!.values, complete.fields.step!.values, `${length} rows of many parts`);
  }
}

// Whoever keeps an earlier evaluation, as a chart that is late, finds the same rows in it.
{
  const text = { id: 'text', predicate: { field: 'name', op: 'contains', value: '1' } } as const;
  const result = { id: 'result', predicate: { field: 'twice', op: 'gt', value: 0 }, stage: 'transformed' } as const;
  const transformations = [{ factor: 2, id: 'twice', input: 'double', offset: 0, op: 'affine', output: 'twice' }] as const;
  const view = createClientDataView({ dataset: read(5), state: { filters: [], transformations } });
  const kept: { evaluation: ClientDataViewEvaluation; filters: ClientDataViewState['filters']; mask: Uint32Array | null }[] = [];
  let mask: Uint32Array | null = null;
  for (const [step, count] of [5, 9, 12, 32, 40, 41, 70, 2_050, 2_060, 2_070, 4_096, 5_000].entries()) {
    if (count > 5) appendClientViewRows(view, read(count).fields, count);
    if (step === 3) view.addFilter(text);
    if (step === 5) view.addFilter(result);
    if (step === 8) view.setRowMask(mask = new Uint32Array(Math.ceil(count / 32)).fill(0x0f0f_0f0f, 0, -1));
    // Goes back to the rows of an earlier search.
    if (step === 10) view.updateFilter('text', { ...text, predicate: { ...text.predicate, value: '2' } });
    if (step === 11) view.updateFilter('text', text);
    kept.push({ evaluation: view.evaluate(), filters: view.getFilters(), mask });
    for (const { evaluation, filters, mask } of kept) {
      const rowCount = evaluation.metrics.rowCount;
      const complete = evaluateClientDataView(read(rowCount), { filters, revision: 0, styles: [], transformations, version: 2 });
      assertSame(evaluation.activeMask, complete.activeMask.map((word, index) => mask === null ? word : word & (mask[index] ?? 0)), `${rowCount} rows in step ${step}`);
    }
  }
}

// A formula with texts gets its own codes from 32,768 rows on, where hidden rows have some as well.
{
  const kinds = list((row) => ['hidden', 'only hidden', 'a', 'b', 'a', 'c'][row < 6 ? row : row % 2 + 2]!);
  const rows = Float64Array.from({ length: ROWS }, (_, row) => row);
  const readKinds = (rowCount: number): ClientDataSet => ({ fields: { kind: { kind: 'categorical', values: kinds.slice(0, rowCount) }, row: { kind: 'numeric', values: rows.subarray(0, rowCount) } }, rowCount });
  const state: State = {
    filters: [{ id: 'shown', predicate: { field: 'row', op: 'gte', value: 2 } }], styles: [],
    transformations: [
      { expression: { args: [field('kind'), { op: 'literal', value: '!' }], op: 'concat' }, id: 'group', op: 'calculate', output: 'group' },
      { direction: 'backward', id: 'step', input: 'row', op: 'difference', output: 'step', partitionBy: ['group'] },
      { direction: 'backward', id: 'pair', input: 'row', op: 'difference', output: 'pair', partitionBy: ['kind', 'group'] },
    ],
  };
  const view = createClientDataView({ dataset: readKinds(32_000), state });
  view.evaluate();
  for (const count of [32_500, 32_768, 32_770, 33_000]) {
    const evaluation = appendClientViewRows(view, readKinds(count).fields, count);
    const complete = evaluateClientDataView(readKinds(count), { ...state, revision: 0, version: 2 });
    for (const name of ['step', 'pair']) assertSame(evaluation.fields[name]!.values, complete.fields[name]!.values, `${name} of ${count} rows`);
  }
}

// A category that a filter hides gives its number to the next one, also when it comes back.
{
  const ROWS = 32_768;
  const kinds = [...Array.from({ length: ROWS }, (_, row) => row % 2 === 0 ? 'a' : 'b'), 'c', 'b'];
  const isShown = Uint8Array.from(kinds, (_, row) => Number(row >= ROWS || row % 2 === 0));
  const readKinds = (rowCount: number): ClientDataSet => ({ fields: { isShown: { kind: 'numeric', values: isShown.subarray(0, rowCount) }, kind: { kind: 'categorical', values: kinds.slice(0, rowCount) } }, rowCount });
  const view = createClientDataView({ dataset: readKinds(ROWS), state: {
    transformations: [{ expression: { args: [field('kind'), { op: 'literal', value: '!' }], op: 'concat' }, id: 'loud', op: 'calculate', output: 'loud' }],
  } });
  const project = (known?: ClientProjection) => projectClientField(view.evaluate().fields.loud!, [], undefined, known);
  const all = project();
  view.addFilter({ id: 'shown', predicate: { field: 'isShown', op: 'eq', value: 1 } });
  const shown = project();
  assert.equal(shown.values, all.values, 'the same numbers behind the filter');
  assert.deepEqual(shown.encoding.categories!.map(({ value }) => value), ['a!']);
  appendClientViewRows(view, readKinds(ROWS + 2).fields, ROWS + 2);
  const next = project(shown);
  assert.deepEqual(next.encoding.categories!.map(({ value }) => value), ['a!', 'c!', 'b!']);
  assert.deepEqual([...next.values.slice(ROWS)], [1, 2]);
}

// A state that a chart refuses leaves nothing behind for the next rows.
{
  const readRows = (rowCount: number): ClientDataSet => ({ fields: { row: { kind: 'numeric', values: Float64Array.from({ length: rowCount }, (_, row) => row) } }, rowCount });
  const view = createClientDataView({ dataset: readRows(64), state: {} });
  const before = view.evaluate();
  view.validateWith((_, { filters }) => { if (filters.length > 0) throw new Error('No filters here.'); });
  assert.throws(() => view.addFilter({ id: 'late', predicate: { field: 'row', op: 'gt', value: 5 } }), /No filters here/u);
  const next = appendClientViewRows(view, readRows(70).fields, 70);
  assert.deepEqual([...next.activeMask], [0xffff_ffff, 0xffff_ffff, 0b11_1111]);
  assert.ok(continues(next, before));
  assert.deepEqual([...createFullRowMask(70, undefined, 64)], [0xffff_ffff, 0xffff_ffff, 0b11_1111]);
}

// Texts of times are the same with and without a stream.
{
  const { fields } = createClientDataView({ dataset: { fields: { time: createListField('datetime-ns', 2, (row) => ['5', 'x'][row]) }, rowCount: 2 }, state: {
    filters: [], styles: [], transformations: [{ expression: { args: [field('time')], op: 'coalesce' }, id: 'same', op: 'calculate', output: 'same' }],
  } }).evaluate();
  assert.deepEqual([...fields.same!.values], ['5', null]);
}

console.log('growing view tests passed');
