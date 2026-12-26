import assert from 'node:assert/strict';

import { projectClientField } from '../../packages/m-charts/src/client-data-view/core/encoding.ts';
import { compileDataExpression } from '../../packages/m-charts/src/client-data-view/core/expressions.ts';
import { getValueFormula } from '../../packages/m-charts/src/client-data-view/core/formulaColumn.ts';
import { compilePredicate } from '../../packages/m-charts/src/client-data-view/core/predicates.ts';
import type {
  ClientDataExpression, ClientDataField, ClientDataPredicate, ClientDataValue,
} from '../../packages/m-charts/src/client-data-view/core/types.ts';
import { createClientDataView } from '../../packages/m-charts/src/client-data-view/index.ts';
import { createHistogramClientDataView, evaluateHistogramClientView } from '../../packages/m-charts/src/m-histogram/core/clientView.ts';
import { createTableClientDataView, createTableViewReader, viewSources } from '../../packages/m-charts/src/m-table/core/clientView.ts';
import { KERNEL_ROWS } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';
import { createXyClientDataView, evaluateXyClientView } from '../../packages/m-charts/src/xy-plot/core/clientView.ts';

let seed = 5;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const rowCount = KERNEL_ROWS + 1234;
const list = <T>(create: (row: number) => T) => Array.from({ length: rowCount }, (_, row) => create(row));
const field = (name: string) => ({ field: name, op: 'field' }) as const;
const literal = (value: boolean | number | string | null) => ({ op: 'literal', value }) as const;

const cities = ['  Oslo', 'oslo ', 'Ulm', 'ULM', '', 'Köln', null, 'straße', 'İzmir'];
const fields: Record<string, ClientDataField> = {
  a: { kind: 'numeric', values: Float32Array.from(list(() => random() < 0.02 ? NaN : random() * 100)) },
  city: { kind: 'categorical', values: list(() => cities[Math.floor(random() * cities.length)]!) },
  // A column of numbers that uses only some of its 256 or 65,536 codes.
  group: { kind: 'categorical', values: Uint8Array.from(list(() => 3 + random() * 9)) },
  isOpen: { kind: 'boolean', values: list(() => [true, false, null, 1, 0][Math.floor(random() * 5)]!) },
  name: { kind: 'categorical', values: list((row) => `name ${row}`) },
  start: { kind: 'datetime-ns', values: BigInt64Array.from(list((row) => 1_766_000_000_123_456_789n + BigInt(row) * 1000n)) },
  street: { kind: 'categorical', values: list(() => `${Math.floor(random() * 700)}`) },
};
const low: ClientDataPredicate = { field: 'a', op: 'lt', value: 20 };
const isOslo: ClientDataPredicate = { comparison: 'eq', left: { input: { input: field('city'), op: 'trim' }, op: 'lower' }, op: 'compare', right: literal('oslo') };
const expressions: Record<string, ClientDataExpression> = {
  alias: field('city'),
  answer: { branches: [{ value: literal(true), when: low }], fallback: field('isOpen'), op: 'case' },
  both: { args: [field('city'), literal(' in '), field('group')], op: 'concat' },
  // More combinations than there are codes, so each row is calculated.
  many: { args: [field('city'), field('street'), field('group')], op: 'concat' },
  names: { input: field('name'), op: 'upper' },
  nested: {
    branches: [
      { value: literal('low'), when: { args: [low, { field: 'city', op: 'contains', value: 'l' }], op: 'and' } },
      { value: { input: field('city'), op: 'upper' }, when: isOslo },
      { value: literal(null), when: { field: 'isOpen', op: 'eq', value: true } },
    ],
    fallback: { args: [{ branches: [{ value: field('city'), when: isOslo }], fallback: literal(null), op: 'case' }, literal('other')], op: 'coalesce' }, op: 'case',
  },
  same: literal('same'),
  time: { args: [field('start'), field('start')], op: 'coalesce' },
  upper: { input: field('city'), op: 'upper' },
};
const compileNested = (predicate: ClientDataPredicate, own: typeof fields) => compilePredicate(predicate, own, compileNested);
const isActive = (mask: Uint32Array, row: number) => (mask[row >>> 5]! >>> (row & 31) & 1) === 1;
const filter: ClientDataPredicate = { field: 'a', op: 'gt', value: 10 };

for (const [name, expression] of Object.entries(expressions)) {
  const view = createClientDataView({ dataset: { fields, rowCount }, state: { transformations: [{ expression, id: 'out', op: 'calculate', output: 'out' }] } });
  const { read } = compileDataExpression(expression, fields, compileNested);
  const first = view.evaluate().fields.out!;
  assert.deepEqual(first.values, list((row) => read(row) ?? null), name);
  assert.equal(getValueFormula(first)!.column.codes === null, ['many', 'time'].includes(name), `${name} has codes`);

  // A filter leaves the values of the visible rows as they are, and the ones of a chart have no gaps in their numbers.
  view.addFilter({ id: 'filter', predicate: filter });
  const { activeMask, fields: { out } } = view.evaluate();
  const expected = list((row) => isActive(activeMask, row) ? read(row) ?? null : null);
  assert.deepEqual(out!.values, expected, `${name} with a filter`);
  assert.equal(getValueFormula(out!)!.column, getValueFormula(first)!.column);
  const projected = projectClientField(out!, new Float32Array(1));
  const plain = projectClientField({ kind: out!.kind, values: expected }, new Float32Array(1));
  const { epochNsValues, ...encoding } = projected.encoding;
  const { epochNsValues: plainEpochs, ...plainEncoding } = plain.encoding;
  assert.deepEqual(encoding, plainEncoding, name);
  assert.deepEqual(epochNsValues && [...epochNsValues], plainEpochs && [...plainEpochs]);
  for (let row = 0; row < rowCount; row += 1) if (isActive(activeMask, row)) assert.ok(Object.is(projected.values[row], plain.values[row]), `${name} ${row}`);

  // Filters and styles that read the result.
  if (first.kind !== 'categorical') continue;
  const text = String(expected.find((value) => typeof value === 'string' && value !== '')).slice(1, 4);
  view.replaceState({
    ...view.exportState(), filters: [{ id: 'text', predicate: { field: 'out', op: 'contains', value: text }, stage: 'transformed' }],
    styles: [{ channels: { opacity: { fallback: { op: 'constant', value: 0.5 }, field: 'out', op: 'categorical', values: { OSLO: 0.25, low: 0.75 } } }, id: 'opacity' }],
  });
  const { activeMask: found, styles } = view.evaluate();
  for (let row = 0; row < rowCount; row += 1) {
    const value = read(row);
    assert.equal(isActive(found, row), typeof value === 'string' && value.includes(text), `${name} ${row}`);
    if (isActive(found, row)) assert.equal(styles.opacity!.values[row], value === 'OSLO' ? 0.25 : value === 'low' ? 0.75 : 0.5);
  }
}

// Comparisons between texts, conditions and formulas of them.
const comparisons: readonly ClientDataPredicate[] = [
  isOslo,
  { comparison: 'gt', left: field('city'), op: 'compare', right: { input: field('city'), op: 'upper' } },
  { comparison: 'ne', left: expressions.nested!, op: 'compare', right: field('city') },
  { comparison: 'lte', left: field('isOpen'), op: 'compare', right: expressions.answer! },
  { comparison: 'eq', left: field('name'), op: 'compare', right: literal('name 77') },
];
for (const predicate of comparisons) {
  const view = createClientDataView({ dataset: { fields, rowCount }, state: { filters: [{ id: 'filter', predicate }] } });
  const matches = compilePredicate(predicate, fields, compileNested);
  const { activeMask } = view.evaluate();
  let count = 0;
  for (let row = 0; row < rowCount; row += 1) {
    assert.equal(isActive(activeMask, row), matches(row), `${JSON.stringify(predicate)} ${row}`);
    count += Number(matches(row));
  }
  assert.ok(count > 0 && count < rowCount);
}

// Charts draw the results, and keep their numbers when a filter changes none of them.
const a = fields.a!.values as Float32Array;
const ids = list(String);
const transformations = [{ expression: expressions.nested!, id: 'out', op: 'calculate', output: 'out' }] as const;
const nested = compileDataExpression(expressions.nested!, fields, compileNested).read;
const shown = list((row) => nested(row) ?? null);
const names = [...new Set(shown.filter((value) => value !== null))];
const toNumber = (value: ClientDataValue) => value === null ? NaN : names.indexOf(value as string);

const xy = createXyClientDataView({ columns: { ids, x: a, xKey: 'a', y: { a2: a } }, fields, state: { transformations } });
const binding = { view: xy, yFieldByKey: { a2: 'out' } };
const before = evaluateXyClientView(binding, { ids, x: a, xKey: 'a', y: { a2: a } }).renderColumns.y.a2!;
assert.deepEqual(Array.from(before), shown.map(toNumber));
xy.addFilter({ id: 'filter', predicate: { field: 'start', op: 'gt', value: String(1_766_000_000_123_456_789n + BigInt(rowCount - 50) * -1000n) } });
assert.equal(evaluateXyClientView(binding, { ids, x: a, xKey: 'a', y: { a2: a } }).renderColumns.y.a2, before);

const columns = { ids, parameters: [{ key: 'a', label: 'A' }], valuesByParameter: { a } };
const histogram = createHistogramClientDataView({ columns, fields, state: { transformations } });
const values = evaluateHistogramClientView({ fieldByParameter: { a: 'out' }, view: histogram }, columns).columns.valuesByParameter.a!;
assert.deepEqual(Array.from(values), shown.map((value) => value === null ? 0xffff_ffff : names.indexOf(value as string)));

for (const name of ['nested', 'answer', 'names', 'time']) {
  const table = { ids, values: { a } };
  const view = createTableClientDataView({ columns: table, fields, state: { transformations: [{ expression: expressions[name]!, id: 'out', op: 'calculate', output: 'out' }] } });
  const read = createTableViewReader({ fieldByKey: { a: 'out' }, view }, table);
  const spec = { columns: [{ key: 'a' }] };
  const { a: source } = viewSources.get(read(spec).columns)!;
  const { read: calculate } = compileDataExpression(expressions[name]!, fields, compileNested);
  const toAnswer = (value: ClientDataValue) => name === 'answer' && value !== null ? Boolean(value) : value;
  for (let row = 0; row < rowCount; row += 1) assert.equal(source!.read(row), toAnswer(calculate(row) ?? null));
  view.addFilter({ id: 'filter', predicate: filter });
  const { a: next } = viewSources.get(read(spec).columns)!;
  assert.deepEqual([next!.values === source!.values, next!.axis === source!.axis, next!.kind], [true, true, source!.kind]);
}

console.log('Formulas with texts and conditions passed.');
