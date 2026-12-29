import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

import { appendClientViewRows, createClientDataView } from '../../packages/m-charts/src/client-data-view/core/controller.ts';
import { projectClientField, type ClientProjection } from '../../packages/m-charts/src/client-data-view/core/encoding.ts';
import { evaluateClientDataView } from '../../packages/m-charts/src/client-data-view/core/evaluator.ts';
import { hasSomeCode, LargestCode } from '../../packages/m-charts/src/client-data-view/core/fieldAccess.ts';
import { isRowMarked } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import type { ClientDataFieldKind, ClientDataSet, ClientDataViewState } from '../../packages/m-charts/src/client-data-view/core/types.ts';
import { createStreamedTableFields } from '../../packages/m-charts/src/m-table/core/clientView.ts';
import type { TableColumns } from '../../packages/m-charts/src/m-table/core/types.ts';
import { continues } from '../../packages/m-charts/src/plot-engine/core/appendedRows.ts';
import type { XyEncodedAxis } from '../../packages/m-charts/src/xy-plot/core/encodedAxis.ts';

// A batch only reads the new part of a long list of categories. It has to be the same as reading all of it.

let seed = 11;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;

type Category = { readonly encoded: number; readonly label: string; readonly value: string };
type Codes = Float32Array | Uint8Array | Uint16Array | Uint32Array | number[];

const createCategory = (encoded: number, name = `kind ${encoded}`): Category => ({ encoded, label: name, value: name });
const createAxis = (categories: readonly Category[]): XyEncodedAxis =>
  ({ categories, columnKey: 'kind', domain: { max: 1, min: 0 }, kind: 'categorical', parameterName: 'kind', title: 'Kind' });

const states: Record<string, Pick<ClientDataViewState, 'filters' | 'styles' | 'transformations'>> = {
  'all rows': { filters: [], styles: [], transformations: [] },
  'filter and formula': {
    filters: [
      { id: 'some', predicate: { field: 'kind', op: 'notIn', values: ['kind 1', 'kind 5', 'kind 40'] } },
      { id: 'known', predicate: { field: 'kind', op: 'isValid' } },
    ],
    styles: [{ channels: { color: { op: 'constant', value: '#ff0000' } }, id: 'red', when: { field: 'kind', op: 'in', values: ['kind 0', 'kind 7', 'other'] } }],
    transformations: [{ expression: { args: [{ field: 'kind', op: 'field' }, { op: 'literal', value: '!' }], op: 'concat' }, id: 'loud', op: 'calculate', output: 'loud' }],
  },
  'one kind': { filters: [{ id: 'one', predicate: { field: 'kind', op: 'eq', value: 'kind 3' } }], styles: [], transformations: [] },
};

const readNumber = (values: ArrayLike<unknown>, row: number) => values[row];
function assertSame(actual: ArrayLike<unknown>, expected: ArrayLike<unknown>, name: string, mask?: Uint32Array): void {
  assert.equal(actual.length, expected.length, name);
  for (let row = 0; row < expected.length; row += 1) {
    if (mask !== undefined && !isRowMarked(mask, row)) continue;
    if (!Object.is(readNumber(actual, row), readNumber(expected, row))) assert.fail(`${name} differs at ${row}: ${String(actual[row])} instead of ${String(expected[row])}`);
  }
}

const readFields = (values: Codes, axis: XyEncodedAxis, count: number, kinds: Map<string, ClientDataFieldKind>): ClientDataSet => {
  const columns: TableColumns = { axisByColumn: { kind: axis }, rowCount: count, values: { kind: Array.isArray(values) ? values.slice(0, count) : values.subarray(0, count) } };
  return { fields: createStreamedTableFields(columns, kinds, {}), rowCount: count };
};

for (const [name, start] of Object.entries(states)) {
  for (const Type of [Uint8Array, Uint16Array, Uint32Array, Float32Array, Array]) {
    for (const isInPlace of [true, false]) {
      const label = `${name}, ${Type.name}, ${isInPlace ? 'numbers in place' : 'other numbers'}`;
      const encode = (index: number) => isInPlace ? index : index * 3 + 2;
      const ROWS = 9_000;
      const values = Type.from({ length: ROWS } as ArrayLike<number>, () => 0) as Codes;
      const kinds = new Map<string, ClientDataFieldKind>();
      let state = start;
      let categories: Category[] = [0, 1, 2, 3].map((index) => createCategory(encode(index), `kind ${index}`));
      let count = 0;
      const fill = (next: number) => {
        // Some rows come before their category, and some never get one.
        for (; count < next; count += 1) values[count] = random() < 0.01 ? encode(80) : encode(Math.floor(random() * (categories.length + (random() < 0.01 ? 1 : 0))));
      };
      fill(3_000);
      const view = createClientDataView({ dataset: readFields(values, createAxis(categories), count, kinds), state });
      let evaluation = view.evaluate();
      const projections = new Map<string, ClientProjection>();
      while (count < ROWS) {
        // Values of rows that a filter hides later are still there, but do not count.
        if (random() < 0.2) {
          state = { ...state, filters: state.filters.map((filter) => ({ ...filter, enabled: filter.enabled === false })) };
          view.replaceState({ ...view.exportState(), filters: state.filters });
          evaluation = view.evaluate();
          projections.clear();
          for (const [key, field] of Object.entries(evaluation.fields)) projections.set(key, projectClientField(field, []));
        }
        const before = categories.length;
        const change = pick(['add', 'add', 'add in place', 'none', 'none', 'none', 'rename', 'reorder']);
        const added = Array.from({ length: 1 + Math.floor(random() * 3) }, (_, index) => createCategory(encode(before + index), `kind ${before + index}`)).filter(({ encoded }) => encoded < 240);
        if (change === 'add') categories = [...categories, ...added];
        if (change === 'add in place') categories.push(...added);
        if (change === 'rename') categories = categories.map((category, index) => index === Math.floor(before / 2) ? createCategory(category.encoded, pick(['other', 'kind 3', category.value])) : category);
        if (change === 'reorder') categories = [...categories].reverse();
        fill(Math.min(ROWS, count + pick([1, 7, 40, 700])));
        const dataset = readFields(values, createAxis(categories), count, kinds);
        const last = evaluation;
        evaluation = appendClientViewRows(view, dataset.fields, count);
        const complete = evaluateClientDataView(readFields(values, createAxis(categories), count, kinds), { ...state, revision: 0, version: 2 });
        const step = `${label}: ${change} with ${count} rows`;
        assertSame(evaluation.activeMask, complete.activeMask, `${step}: rows`);
        assert.equal(evaluation.metrics.activeRowCount, complete.metrics.activeRowCount, step);
        if (complete.styles.color) assertSame(evaluation.styles.color!.assigned, complete.styles.color.assigned, `${step}: red`);
        if (change === 'none') assert.ok(continues(evaluation, last), step);
        for (const [key, field] of Object.entries(evaluation.fields)) {
          for (let row = 0; row < count; row += 97) assert.equal(field.values[row], complete.fields[key]!.values[row], `${step}: value of ${key}`);
          // Only the first rows decide about the numbers of a stream, so a chart starts over after another label.
          if (!continues(evaluation, last)) projections.delete(key);
          const known = projections.get(key);
          const expected = projectClientField(complete.fields[key]!, []);
          // Two charts can go on from the same numbers.
          for (const projection of [projectClientField(field, [], undefined, known), projectClientField(field, [], undefined, known)]) {
            projections.set(key, projection);
            assert.ok(isDeepStrictEqual(projection.encoding, expected.encoding), `${step}: categories of ${key}`);
            if (random() < 0.3) continue;
            assertSame(projection.values, expected.values, `${step}: numbers of ${key}`, evaluation.activeMask);
            if (expected.getCodes) assertSame(projection.getCodes!(), expected.getCodes(), `${step}: codes of ${key}`, evaluation.activeMask);
          }
        }
      }
    }
  }
}

// Two charts with the same first rows can get other rows after them, each with its own new categories.
{
  const kinds = ['a', 'b', 'a', 'c'];
  const project = (values: readonly string[], known?: ClientProjection) =>
    projectClientField(evaluateClientDataView({ fields: { kind: { kind: 'categorical', values } }, rowCount: values.length }, { filters: [], revision: 0, styles: [], transformations: [], version: 2 }).fields.kind!, [], undefined, known);
  const first = project(kinds);
  const left = project([...kinds, 'd', 'e'], first);
  const right = project([...kinds, 'e', 'f', 'd'], first);
  const next = project([...kinds, 'd', 'e', 'f'], left);
  assert.deepEqual(first.encoding.categories!.map(({ value }) => value), ['a', 'b', 'c']);
  assert.deepEqual([...left.values], [0, 1, 0, 2, 3, 4]);
  assert.deepEqual(left.encoding.categories!.map(({ value }) => value), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual([...right.values], [0, 1, 0, 2, 3, 4, 5]);
  assert.deepEqual(right.encoding.categories!.map(({ value }) => value), ['a', 'b', 'c', 'e', 'f', 'd']);
  assert.deepEqual([...next.values], [0, 1, 0, 2, 3, 4, 5]);
  assert.deepEqual(next.encoding.categories!.map(({ value }) => value), ['a', 'b', 'c', 'd', 'e', 'f']);
}

// The largest number tells without a look at the rows that a new category has none of them.
{
  const largest = new LargestCode();
  let reads = 0;
  const codes = new Proxy(Array.from({ length: 5_000 }, (_, row) => row % 7), { get: (target, key) => {
    if (typeof key === 'string' && /^\d+$/u.test(key)) reads += 1;
    return Reflect.get(target, key) as unknown;
  } });
  assert.equal(hasSomeCode(codes, 4_000, new Set([7]), largest), false);
  reads = 0;
  assert.equal(hasSomeCode(codes, 5_000, new Set([7, 8]), largest), false);
  assert.ok(reads <= 2_000, `${reads} reads`);
  assert.equal(hasSomeCode(codes, 5_000, new Set([6, 8]), largest), true);
}

console.log('streamed categories: ok');
