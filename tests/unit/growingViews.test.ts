import assert from 'node:assert/strict';

import { appendClientViewRows, createClientDataView } from '../../packages/m-charts/src/client-data-view/core/controller.ts';
import { evaluateClientDataView } from '../../packages/m-charts/src/client-data-view/core/evaluator.ts';
import type {
  ClientDataSet, ClientDataTransformation, ClientDataView, ClientDataViewEvaluation, ClientDataViewState,
} from '../../packages/m-charts/src/client-data-view/core/types.ts';
import { continues } from '../../packages/m-charts/src/plot-engine/core/appendedRows.ts';
import { createReadonlyArrayView } from '../../packages/m-charts/src/plot-engine/core/growingColumn.ts';

let seed = 3;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const ROWS = 150_000;
const list = <T>(create: (row: number) => T) => Array.from({ length: ROWS }, (_, row) => create(row));

// Reading an old row of these again would cost more with every batch.
let firstReadable = 0;
const watch = <T>(values: readonly T[], length: number) => createReadonlyArrayView(length, (row) => {
  assert.ok(row >= firstReadable, `row ${row} was read again, new rows start behind ${firstReadable}`);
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
  plain: { filters: [], styles: [{ channels: { color: { op: 'constant', value: '#123456' } }, id: 'color' }], transformations: [] },
};

/** `assert.deepEqual` would list all rows of long arrays. */
function assertSame(actual: ArrayLike<unknown>, expected: ArrayLike<unknown>, name: string): void {
  assert.equal(actual.length, expected.length, name);
  for (let row = 0; row < expected.length; row += 1) if (!Object.is(actual[row], expected[row])) assert.fail(`${name} differs at ${row}: ${String(actual[row])} instead of ${String(expected[row])}`);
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
  const evaluation = appendClientViewRows(view, read(count, true).fields, count);
  firstReadable = 0;
  return evaluation;
};

// A view that grows says the same as one of all rows, and reads only the new ones.
for (const [name, state] of Object.entries(states)) {
  let count = 1_000;
  const view = createClientDataView({ dataset: read(count, true), state });
  let previous = view.evaluate();
  // Later results of the formulas have to be right also when nobody has read the earlier ones.
  for (const next of [1_001, 5_000, 40_000, 40_020, 77_777, 125_000, ROWS]) {
    count = next;
    // The table of the names is full in this step, and only then are all rows written once.
    const evaluation = append(view, count, name === 'own styles' && count === 77_777);
    assert.ok(continues(evaluation, previous), name);
    assert.ok(continues(evaluation.activeMask, previous.activeMask), name);
    assert.equal(view.evaluate(), evaluation);
    if (count !== 40_020) assertComplete(evaluation, count, state, `${name} with ${count} rows`);
    previous = evaluation;
  }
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
  append(view, 50_000);
  assert.equal(events, 0);
  view.updateFilter('source', { id: 'source', predicate: { field: 'byte', op: 'ne', value: 1 } });
  const { filters, styles, transformations } = view.getState();
  assertComplete(view.evaluate(), 50_000, { filters, styles, transformations }, 'changed filter');
  assertComplete(append(view, 90_000), 90_000, { filters, styles, transformations }, 'rows after a changed filter');
  view.addStyle({ channels: { color: { op: 'constant', value: '#010203' } }, id: 'last', when: { field: 'flag', op: 'eq', value: true } });
  assertComplete(append(view, 91_000), 91_000, { filters, styles: view.getStyles(), transformations }, 'rows after a new style');
  assert.throws(() => view.updateFields({}), /come with its batches/u);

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

console.log('growing view tests passed');
