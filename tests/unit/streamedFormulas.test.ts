import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

import { appendClientViewRows, createClientDataView } from '../../packages/m-charts/src/client-data-view/core/controller.ts';
import { calculateCodes } from '../../packages/m-charts/src/client-data-view/core/codeFormula.ts';
import { projectClientField, type ClientProjection } from '../../packages/m-charts/src/client-data-view/core/encoding.ts';
import { evaluateClientDataView } from '../../packages/m-charts/src/client-data-view/core/evaluator.ts';
import { createColumnCache, type ColumnCodes } from '../../packages/m-charts/src/client-data-view/core/fieldAccess.ts';
import { createFieldReader } from '../../packages/m-charts/src/client-data-view/core/fieldDecoding.ts';
import { createListField } from '../../packages/m-charts/src/client-data-view/core/growingFields.ts';
import { isRowMarked } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import type { ClientDataExpression, ClientDataFieldKind, ClientDataPredicate, ClientDataSet, ClientDataValue, ClientDataViewState } from '../../packages/m-charts/src/client-data-view/core/types.ts';
import { createStreamedTableFields } from '../../packages/m-charts/src/m-table/core/clientView.ts';
import type { TableColumns } from '../../packages/m-charts/src/m-table/core/types.ts';
import { continues } from '../../packages/m-charts/src/plot-engine/core/appendedRows.ts';
import { KERNEL_ROWS } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';
import type { XyEncodedAxis } from '../../packages/m-charts/src/xy-plot/core/encodedAxis.ts';

// A batch only calculates a formula for new combinations of categories. It has to be the same as calculating all of them.

let seed = 7;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;

type Category = { readonly encoded: number; readonly label: string; readonly value: string };
const createCategory = (encoded: number, name = `kind ${encoded}`): Category => ({ encoded, label: name, value: name });
const createAxis = (categories: readonly Category[]): XyEncodedAxis =>
  ({ categories, columnKey: 'kind', domain: { max: 1, min: 0 }, kind: 'categorical', parameterName: 'kind', title: 'Kind' });

const kind = { field: 'kind', op: 'field' } as const;
const place = { field: 'place', op: 'field' } as const;
const literal = (value: string) => ({ op: 'literal', value }) as const;
const isHigh: ClientDataPredicate = { field: 'number', op: 'gt', value: 0.5 };
const expressions: Record<string, ClientDataExpression> = {
  // The result of a condition on the field itself.
  answer: { branches: [{ value: literal('few'), when: { field: 'kind', op: 'in', values: ['kind 1', 'other'] } }], fallback: literal('many'), op: 'case' },
  loud: { args: [kind, literal('!')], op: 'concat' },
  // Both fields can have more values later.
  placed: { args: [place, literal(' of '), kind], op: 'concat' },
  placedLast: { args: [kind, literal(' in '), place], op: 'concat' },
  // Different categories with one result.
  same: { input: { input: kind, op: 'upper' }, op: 'trim' },
  sometimes: { branches: [{ value: { input: kind, op: 'upper' }, when: isHigh }], fallback: kind, op: 'case' },
  unchanged: kind,
};
const compare = (left: ClientDataExpression, right: string): ClientDataPredicate => ({ comparison: 'ne', left, op: 'compare', right: literal(right) });
const start: Pick<ClientDataViewState, 'filters' | 'styles' | 'transformations'> = {
  filters: [
    { id: 'compared', predicate: compare(expressions.loud!, 'kind 2!') },
    { id: 'compared high ones', predicate: compare(expressions.sometimes!, 'KIND 3') },
    { id: 'result', predicate: { field: 'same', op: 'ne', value: 'KIND 4' }, stage: 'transformed' },
  ],
  styles: [
    { channels: { color: { field: 'loud', op: 'hashedColor' }, size: { fallback: { op: 'constant', value: 3 }, field: 'kind', op: 'categorical', values: { 'kind 2': 7, other: 9 } } }, id: 'all' },
    { channels: { color: { fallback: { field: 'place', op: 'hashedColor' }, field: 'kind', op: 'categorical', values: { 'kind 1': '#ff0000', 'kind 6': '#00ff00' } } }, id: 'high', when: isHigh },
  ],
  transformations: Object.entries(expressions).map(([id, expression]) => ({ expression, id, op: 'calculate', output: id })),
};

const ROWS = KERNEL_ROWS + 6_000;
const number = Float64Array.from({ length: ROWS }, random);
const place8 = Uint8Array.from({ length: ROWS }, (_, row) => random() * (3 + Math.floor(row / 12_000)));
const readFields = (values: Uint8Array | Uint16Array, categories: readonly Category[], count: number, kinds: Map<string, ClientDataFieldKind>): ClientDataSet => {
  const columns: TableColumns = { axisByColumn: { kind: createAxis(categories) }, rowCount: count, values: { kind: values.subarray(0, count) } };
  const places = Array.from(place8.subarray(0, count), (value) => `place ${value}`);
  return { fields: { ...createStreamedTableFields(columns, kinds, {}), number: { kind: 'numeric', values: number.subarray(0, count) }, place: { kind: 'categorical', values: places } }, rowCount: count };
};

for (const Type of [Uint8Array, Uint16Array]) {
  for (const isInPlace of [true, false]) {
    const encode = (index: number) => isInPlace ? index : index * 3 + 2;
    const values = new Type(ROWS);
    const kinds = new Map<string, ClientDataFieldKind>();
    let state = start;
    let categories = Array.from({ length: Type === Uint8Array ? 5 : 90 }, (_, index) => createCategory(encode(index), `kind ${index}`));
    let count = 0;
    const fill = (next: number) => {
      for (; count < next; count += 1) values[count] = random() < 0.01 ? encode(80) : encode(Math.floor(random() * (categories.length + (random() < 0.01 ? 1 : 0))));
    };
    fill(KERNEL_ROWS - 40);
    const view = createClientDataView({ dataset: readFields(values, categories, count, kinds), state });
    let last = view.evaluate();
    const projections = new Map<string, ClientProjection>();
    while (count < ROWS) {
      if (random() < 0.15) {
        state = { ...state, filters: state.filters.map((filter) => ({ ...filter, enabled: filter.enabled === false })) };
        view.replaceState({ ...view.exportState(), filters: state.filters });
        last = view.evaluate();
        projections.clear();
      }
      const before = categories.length;
      const change = pick(['add', 'add in place', 'none', 'none', 'none', 'rename', 'reorder']);
      const added = Array.from({ length: 1 + Math.floor(random() * 3) }, (_, index) => createCategory(encode(before + index), `kind ${before + index}`)).filter(({ encoded }) => encoded < (Type === Uint8Array ? 240 : 900));
      if (change === 'add') categories = [...categories, ...added];
      if (change === 'add in place') categories.push(...added);
      if (change === 'rename') categories = categories.map((category, index) => index === Math.floor(before / 2) ? createCategory(category.encoded, pick(['other', 'kind 3', category.value])) : category);
      if (change === 'reorder') categories = [...categories].reverse();
      fill(Math.min(ROWS, count + pick([1, 7, 40, 700])));
      const evaluation = appendClientViewRows(view, readFields(values, categories, count, kinds).fields, count);
      const complete = evaluateClientDataView(readFields(values, categories, count, kinds), { ...state, revision: 0, version: 2 });
      const step = `${Type.name}, ${isInPlace ? 'numbers in place' : 'other numbers'}: ${change} with ${count} rows`;
      assert.equal(evaluation.metrics.activeRowCount, complete.metrics.activeRowCount, step);
      for (const key of Object.keys(expressions)) {
        const [read, readExpected] = [evaluation, complete].map(({ fields }) => createFieldReader(fields[key]!)) as [(row: number) => unknown, (row: number) => unknown];
        for (let row = random() < 0.2 ? 0 : count - 900; row < count; row += 1) {
          const isShown = isRowMarked(complete.activeMask, row);
          if (isRowMarked(evaluation.activeMask, row) !== isShown) assert.fail(`${step}: row ${row}`);
          if (isShown && read(row) !== readExpected(row)) assert.fail(`${step}: ${key} is ${String(read(row))} instead of ${String(readExpected(row))} in row ${row}`);
        }
        // What a chart draws. It starts over when a label of the first rows changes.
        if (!continues(evaluation, last)) projections.delete(key);
        const projection = projectClientField(evaluation.fields[key]!, [], undefined, projections.get(key));
        const expected = projectClientField(complete.fields[key]!, []);
        projections.set(key, projection);
        assert.ok(isDeepStrictEqual(projection.encoding, expected.encoding), `${step}: categories of ${key}`);
        const [codes, expectedCodes] = [projection, expected].map((projected) => projected.getCodes!()) as [Uint32Array, Uint32Array];
        for (let row = random() < 0.2 ? 0 : count - 900; row < count; row += 1) {
          if (!isRowMarked(complete.activeMask, row)) continue;
          if (!Object.is(projection.values[row], expected.values[row]) || codes[row] !== expectedCodes[row]) assert.fail(`${step}: number of ${key} in row ${row}`);
        }
      }
      for (const channel of ['color', 'size'] as const) {
        const [style, expected] = [evaluation.styles[channel]!, complete.styles[channel]!];
        for (let row = random() < 0.2 ? 0 : count - 900; row < count; row += 1) {
          if (isRowMarked(complete.activeMask, row) && (style.values[row] !== expected.values[row] || style.assigned[row] !== expected.assigned[row])) assert.fail(`${step}: ${channel} of row ${row}`);
        }
      }
      last = evaluation;
    }
  }
}

// Two views can go on from the same results, each with its own new categories.
{
  const calculate = (names: readonly string[], known?: ColumnCodes | null) => {
    const codes = new Uint16Array(KERNEL_ROWS + names.length);
    names.forEach((_, code) => { codes[KERNEL_ROWS + code] = code; });
    const axis = createAxis(names.map((name, code) => createCategory(code, name)));
    const fields = createStreamedTableFields({ axisByColumn: { kind: axis }, rowCount: codes.length, values: { kind: codes } }, new Map(), {});
    const unused = () => assert.fail();
    const result = calculateCodes(expressions.same!, { cache: createColumnCache(), compileBlocks: unused, compileRows: unused, fields, rowCount: codes.length }, known)!;
    return { result, texts: names.map((_, code) => result.values[result.codes[KERNEL_ROWS + code]!]) };
  };
  const first = calculate(['a', 'b', 'A ']);
  assert.deepEqual(first.texts, ['A', 'B', 'A']);
  assert.deepEqual(calculate(['a', 'b', 'A ', 'c', 'B'], first.result).texts, ['A', 'B', 'A', 'C', 'B']);
  const other = calculate(['a', 'b', 'A ', 'd', 'e'], first.result);
  assert.deepEqual(other.texts, ['A', 'B', 'A', 'D', 'E']);
  assert.deepEqual(other.result.values, ['A', 'B', 'D', 'E']);
  assert.deepEqual(first.result.values, ['A', 'B']);

  // Together, the results before and after a change of all names are more than there are codes.
  const [names, others] = ['name', 'other'].map((name) => Array.from({ length: 40_000 }, (_, code) => `${name} ${code}`)) as [string[], string[]];
  const before = calculate(names);
  const after = calculate(others, before.result);
  assert.ok(after.texts.every((text, code) => text === `OTHER ${code}`));
  assert.equal(after.result.values.length, 40_000);
}

// Names of codes without a row can change for so long that the results of a formula get new codes. The numbers of a chart stay the same.
{
  const NAMES = 30_000;
  const steps = [KERNEL_ROWS, KERNEL_ROWS + 40, KERNEL_ROWS + 90, KERNEL_ROWS + 91, KERNEL_ROWS * 3];
  const used = [29_000, 7, 12_345, 20_001];
  const codes = Uint16Array.from({ length: steps.at(-1)! }, (_, row) => row % 1_000 === 999 ? 500 + row % 7 : used[row % used.length]!);
  for (const isLate of [false, true]) {
    const read = (count: number, step: number): ClientDataSet => {
      // Later, many of them have the same name, so that the ones behind get smaller codes.
      const names = Array.from({ length: NAMES }, (_, code) => used.includes(code) || code >= 500 && code < 507 ? `kind ${code}` : code < 20_000 && step > 2 ? 'same' : `step ${step}, ${code}`);
      const columns: TableColumns = { axisByColumn: { kind: createAxis(names.map((name, code) => createCategory(code, name))) }, rowCount: count, values: { kind: codes.subarray(0, count) } };
      return { fields: createStreamedTableFields(columns, new Map(), {}), rowCount: count };
    };
    const state = { transformations: [{ expression: expressions.loud!, id: 'loud', op: 'calculate', output: 'loud' }] } as const;
    const view = createClientDataView({ dataset: read(steps[0]!, 0), state });
    let last = view.evaluate();
    let projection = projectClientField(last.fields.loud!, []);
    // A chart can read its numbers later.
    if (!isLate) assert.equal(projection.values.length, steps[0]);
    for (const [step, count] of steps.entries()) {
      if (step === 0) continue;
      const evaluation = appendClientViewRows(view, read(count, step).fields, count);
      assert.ok(continues(evaluation, last), 'no row changes');
      projection = projectClientField(evaluation.fields.loud!, [], undefined, projection);
      const { categories } = projection.encoding;
      for (let row = 0; row < count; row += 1) {
        const [number, code] = [projection.values[row]!, projection.getCodes!()[row]!];
        if (number !== code || categories![number]?.value !== `kind ${codes[row]}!`) assert.fail(`row ${row} of ${count} has ${categories![number]?.label} instead of kind ${codes[row]}`);
      }
      last = evaluation;
    }
  }
}

// Differences to the row before only read the new rows of any column that is in order, also with gaps.
{
  const start = 1_700_000_000_000_000_000n;
  const gapAt = (at: number, gap: null | undefined, read: (row: number) => ClientDataValue) => (row: number) => row === at ? gap : read(row);
  const orders: Record<string, readonly [kind: ClientDataFieldKind, read: (row: number) => ClientDataValue, isInOrder: boolean]> = {
    bigints: ['datetime-ns', (row) => start + BigInt(row), true],
    'bigints after null': ['datetime-ns', gapAt(0, null, (row) => start + BigInt(row)), false],
    numbers: ['numeric', (row) => row / 2, true],
    'numbers after null': ['numeric', gapAt(0, null, (row) => row), true],
    'numbers around null': ['numeric', gapAt(9, null, (row) => row), false],
    'numbers before the last ones': ['numeric', (row) => row < KERNEL_ROWS + 60 ? row : row - 50, false],
    texts: ['datetime-ns', (row) => String(start + BigInt(row)), true],
    'texts after null': ['datetime-ns', gapAt(0, null, (row) => String(start + BigInt(row))), true],
    'texts after undefined': ['datetime-ns', gapAt(0, undefined, (row) => String(start + BigInt(row))), false],
    'texts and later bigints after null': ['datetime-ns', gapAt(0, null, (row) => row < KERNEL_ROWS + 60 ? String(start + BigInt(row)) : start + BigInt(row)), false],
    'null and later bigints': ['datetime-ns', (row) => row < KERNEL_ROWS + 60 ? null : start + BigInt(row), false],
    'numbers and later null': ['datetime-ns', gapAt(KERNEL_ROWS + 60, null, (row) => row), false],
  };
  for (const [name, [kind, read, isInOrder]] of Object.entries(orders)) {
    let known = 0;
    let oldReads = 0;
    const createFields = (rowCount: number) => ({
      order: createListField(kind, rowCount, (row) => { if (row < known - 1) oldReads += 1; return read(row); }), value: { kind: 'numeric', values: Float64Array.from({ length: rowCount }, (_, row) => row * row % 1_009) },
    }) as const;
    const state = { transformations: [{ direction: 'backward', id: 'change', input: 'value', op: 'difference', orderBy: 'order', output: 'change' }] } as const;
    const steps = [KERNEL_ROWS, KERNEL_ROWS + 1, KERNEL_ROWS + 2, KERNEL_ROWS + 50, KERNEL_ROWS + 70, KERNEL_ROWS + 71];
    const view = createClientDataView({ dataset: { fields: createFields(steps[0]!), rowCount: steps[0]! }, state });
    view.evaluate();
    for (const [step, rowCount] of steps.entries()) {
      if (step === 0) continue;
      known = steps[step - 1]!;
      const { values } = appendClientViewRows(view, createFields(rowCount), rowCount).fields.change!;
      const complete = createClientDataView({ dataset: { fields: createFields(rowCount), rowCount }, state }).evaluate().fields.change!.values;
      for (let row = 0; row < rowCount; row += 1) if (!Object.is(values[row], complete[row])) assert.fail(`${name}, row ${row} of ${rowCount}: ${String(values[row])} instead of ${String(complete[row])}`);
    }
    known = steps.at(-1)!;
    oldReads = 0;
    appendClientViewRows(view, createFields(known + 1), known + 1);
    if (isInOrder) assert.ok(oldReads < 10, `${name}: ${oldReads} rows were read again`);
  }
}

console.log('streamed formulas: ok');
