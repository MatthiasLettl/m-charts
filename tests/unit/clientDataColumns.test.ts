import assert from 'node:assert/strict';

import type {
  ClientDataPredicate, ClientDataset, ClientDataValue, ClientDataViewState,
} from '../../packages/m-charts/src/client-data-view/index.ts';
import { composeClientRowColors } from '../../packages/m-charts/src/client-data-view/core/chartProjection.ts';
import { createBlockReader, measureColumn } from '../../packages/m-charts/src/client-data-view/core/columnScan.ts';
import { decodeClientField } from '../../packages/m-charts/src/client-data-view/core/encoding.ts';
import {
  createCachedClientDataViewEvaluator, evaluateClientDataPredicate, evaluateClientDataView,
} from '../../packages/m-charts/src/client-data-view/core/evaluator.ts';
import { createRowMask, isRowMaskEmpty, equalRowMasks } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';

let seed = 5;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
const createState = (changes: Partial<ClientDataViewState>): ClientDataViewState =>
  ({ filters: [], revision: 0, styles: [], transformations: [], version: 2, ...changes });
const START = 1_700_000_000_000_000_000n;

/** Rows end within a word and within a block of rows, and blocks have few or no missing values. */
function createDataset(rowCount: number): ClientDataset {
  const list = <T>(create: (row: number) => T) => Array.from({ length: rowCount }, (_, row) => create(row));
  const wild = () => pick([NaN, Infinity, -Infinity, 0, -0, 1, 2, 2.5, -3, 1e300, random() * 9]);
  const encoded = Float32Array.from(list(() => pick([NaN, Math.floor(random() * 50)])));
  return {
    rowCount,
    fields: {
      big: { kind: 'numeric', values: BigInt64Array.from(list(() => BigInt(Math.floor(random() * 9)) - 4n)) },
      bytes: { kind: 'numeric', values: Uint8Array.from(list(() => random() * 9)) },
      decoded: decodeClientField(encoded, { encodedOffset: 3, encodedScale: 0.1, kind: 'numeric' }),
      decodedTime: decodeClientField(encoded, { datetimeOriginNs: String(START), encodedScaleMs: 0.001, kind: 'datetime-ns' }),
      falling: decodeClientField(encoded, { encodedOffset: 1, encodedScale: -0.7, kind: 'numeric' }),
      flag: { kind: 'boolean', values: list(() => pick([true, false, null])) },
      name: { kind: 'categorical', values: list(() => pick(['a', 'b', 'Beta', '', 'ä', null])) },
      sorted: { kind: 'numeric', values: Float64Array.from(list((row) => row / 7)) },
      time: { kind: 'datetime-ns', values: BigInt64Array.from(list(() => START + BigInt(Math.floor(random() * 50_000)))) },
      wild: { kind: 'numeric', values: Float32Array.from(list(wild)) },
      wide: { kind: 'numeric', values: Float64Array.from(list(wild)) },
    },
  };
}

const NUMBERS = ['big', 'bytes', 'decoded', 'falling', 'sorted', 'wide', 'wild'];
const TIMES = ['decodedTime', 'time'];
const COMPARISONS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'] as const;

type RowTest = (row: number) => boolean;

function compare(comparison: typeof COMPARISONS[number], left: number | bigint, right: number | bigint): boolean {
  if (comparison === 'eq') return left === right;
  if (comparison === 'ne') return left !== right;
  if (comparison === 'gt') return left > right;
  if (comparison === 'gte') return left >= right;
  return comparison === 'lt' ? left < right : left <= right;
}

/** A predicate with its plain meaning for one row. */
function createPredicate({ fields }: ClientDataset, depth = 0): [ClientDataPredicate, RowTest] {
  const read = (field: string): ((row: number) => ClientDataValue) => (row) => fields[field]!.values[row] as ClientDataValue;
  const readNumber = (field: string) => (row: number) => {
    const value = read(field)(row);
    return value !== null && Number.isFinite(Number(value)) ? Number(value) : null;
  };
  const readTime = (field: string) => (row: number) => {
    const value = read(field)(row);
    return value == null ? null : BigInt(value);
  };
  const op = pick(depth < 2 ? ['and', 'or', 'not', 'number', 'time', 'text', 'flag', 'words', 'expression', 'polygon', 'valid'] : ['number', 'time', 'text']);
  if (op === 'and' || op === 'or') {
    const args = Array.from({ length: 1 + Math.floor(random() * 3) }, () => createPredicate({ fields, rowCount: 0 }, depth + 1));
    return [{ args: args.map(([predicate]) => predicate), op }, (row) => op === 'and'
      ? args.every(([, test]) => test(row)) : args.some(([, test]) => test(row))];
  }
  if (op === 'not') {
    const [arg, test] = createPredicate({ fields, rowCount: 0 }, depth + 1);
    return [{ arg, op }, (row) => !test(row)];
  }
  const comparison = pick(COMPARISONS);
  if (op === 'number' || op === 'time') {
    const field = pick(op === 'number' ? NUMBERS : TIMES);
    const value = op === 'number' ? readNumber(field) : readTime(field);
    const bound = () => op === 'number' ? pick([0, 1, 2.5, 3.1, 5, 300, 1e300, random() * 9]) : START + BigInt(Math.floor(random() * 50_000));
    const [min, max] = [bound(), bound()];
    const toValue = (limit: number | bigint) => typeof limit === 'bigint' ? String(limit) : limit;
    if (random() < 0.5) {
      return [{ field, op: comparison, value: toValue(min) }, (row) => value(row) !== null && compare(comparison, value(row)!, min)];
    }
    return [{ field, max: toValue(max), min: toValue(min), op: 'between' }, (row) => value(row) !== null && value(row)! >= min && value(row)! <= max];
  }
  if (op === 'text') {
    const values = pick([['a'], ['b', ''], ['ä', 'Beta', 'x']]);
    const isIn = random() < 0.5;
    return [{ field: 'name', op: isIn ? 'in' : 'notIn', values }, (row) => {
      const value = read('name')(row);
      return value !== null && values.includes(String(value)) === isIn;
    }];
  }
  if (op === 'flag') return [{ field: 'flag', op: 'eq', value: true }, (row) => read('flag')(row) === true];
  if (op === 'words') {
    return [{ caseSensitive: false, field: 'name', op: 'startsWith', value: 'B' }, (row) =>
      String(read('name')(row) ?? '-').toLowerCase().startsWith('b')];
  }
  if (op === 'expression') {
    // Sums of 64 bit integers and numbers have no value.
    const numbers = NUMBERS.filter((field) => field !== 'big');
    const [left, right] = [pick(numbers), pick(numbers)];
    return [{
      comparison, left: { left: { field: left, op: 'field' }, op: 'add', right: { op: 'literal', value: 1 } }, op: 'compare',
      right: { input: { field: right, op: 'field' }, op: 'abs' },
    }, (row) => {
      const [a, b] = [readNumber(left)(row), readNumber(right)(row)];
      return a !== null && b !== null && Number.isFinite(a + 1) && compare(comparison, a + 1, Math.abs(b));
    }];
  }
  if (op === 'polygon') {
    // A box without rows on its outline.
    const points = [{ x: 0.3, y: 1.3 }, { x: 5.3, y: 1.3 }, { x: 5.3, y: 6.3 }, { x: 0.3, y: 6.3 }];
    return [{ op: 'pointInPolygon', points, xField: 'wide', yField: 'bytes' }, (row) => {
      const [x, y] = [readNumber('wide')(row), readNumber('bytes')(row)];
      return x !== null && y !== null && x > 0.3 && x < 5.3 && y > 1.3 && y < 6.3;
    }];
  }
  const field = pick([...NUMBERS, 'name', 'flag']);
  return [{ field, op: 'isValid' }, (row) => {
    const value = read(field)(row);
    return value !== null && value !== undefined && !(typeof value === 'number' && !Number.isFinite(value));
  }];
}

const isSet = (mask: Uint32Array, row: number) => (mask[row >>> 5]! >>> (row & 31) & 1) === 1;

for (const rowCount of [1, 31, 33, 2047, 2049, 5000]) {
  const dataset = createDataset(rowCount);
  // Zones and codes of a column are only there from its second use on.
  const { evaluate } = createCachedClientDataViewEvaluator(dataset);
  for (let index = 0; index < 150; index += 1) {
    const filters = Array.from({ length: 1 + index % 3 }, () => createPredicate(dataset));
    const evaluation = evaluate(createState({ filters: filters.map(([predicate], id) => ({ id: String(id), predicate })) }));
    const expected = Array.from({ length: rowCount }, (_, row) => row).filter((row) => filters.every(([, test]) => test(row)));
    const message = JSON.stringify(filters.map(([predicate]) => predicate));
    assert.deepEqual([...evaluation.activeSourceIndices], expected, message);
    assert.equal(evaluation.metrics.activeRowCount, expected.length, message);
    if (index % 25 === 0) {
      for (let row = 0; row < rowCount; row += 1) {
        assert.equal(filters.every(([predicate]) => evaluateClientDataPredicate(predicate, dataset.fields, row)), isSet(evaluation.activeMask, row), message);
      }
    }
  }
}

// Whoever adds, changes, moves, switches off and removes filters and formulas step by step gets the same rows as at once.
for (const rowCount of [3000, 40_000]) {
  const dataset = createDataset(rowCount);
  const { evaluate } = createCachedClientDataViewEvaluator(dataset);
  const outputs = ['sum', 'gap', 'word'];
  type Transformations = ClientDataViewState['transformations'];
  const createTransformations = (): Transformations => [
    { factor: pick([1, 2]), id: 'sum', input: 'wide', offset: pick([0, 3]), op: 'affine', output: 'sum' },
    { direction: 'backward', id: 'gap', input: 'bytes', op: 'difference', output: 'gap' },
    { expression: { input: { field: 'name', op: 'field' }, op: 'upper' }, id: 'word', op: 'calculate', output: 'word' },
  ] as unknown as Transformations;
  type Filter = ClientDataViewState['filters'][number];
  const createFilter = (id: string): Filter => {
    if (random() < 0.6) return { id, predicate: createPredicate(dataset)[0] };
    const field = pick(outputs);
    return { id, predicate: field === 'word' ? { field, op: 'in', values: [pick(['A', 'B', 'Ä'])] } : { field, op: pick(COMPARISONS), value: pick([0, 1, 5]) }, stage: 'transformed' };
  };
  let filters: Filter[] = [];
  let transformations = createTransformations();
  let shown: Uint32Array | undefined;
  for (let step = 0; step < 250; step += 1) {
    const at = Math.floor(random() * filters.length);
    const action = filters.length === 0 ? 'add' : pick(['add', 'change', 'change', 'change', 'move', 'remove', 'transform', 'undo', 'use']);
    if (action === 'add') filters = [...filters, createFilter(`f${step}`)].slice(-5);
    else if (action === 'change') filters = filters.with(at, { ...createFilter(filters[at]!.id) });
    else if (action === 'move') filters = [...filters.slice(at), ...filters.slice(0, at)];
    else if (action === 'remove') filters = filters.toSpliced(at, 1);
    else if (action === 'transform') transformations = createTransformations();
    else if (action === 'use') filters = filters.with(at, { ...filters[at]!, enabled: filters[at]!.enabled === false });
    const state = createState({ filters, transformations });
    const evaluation = evaluate(state);
    const expected = evaluateClientDataView(dataset, state);
    const message = `${rowCount} rows, step ${step} ${action}: ${JSON.stringify(state)}`;
    assert.ok(equalRowMasks(evaluation.activeMask, expected.activeMask), message);
    assert.equal(evaluation.metrics.activeRowCount, expected.metrics.activeRowCount, message);
    if (step % 10 === 0) for (const name of outputs) assert.ok([...evaluation.fields[name]!.values].every((value, row) => Object.is(value, expected.fields[name]!.values[row])), message);
    // The same filters give the same mask, so that charts know it again. Gaps depend on the visible rows, and few rows have no formula columns.
    if (action === 'move' && rowCount > 2 ** 15 && !JSON.stringify(filters).includes('"gap"')) assert.equal(evaluation.activeMask, shown, message);
    shown = evaluation.activeMask;
  }
}

// Styles look the same as with one decision per row, and later rules win.
{
  const rowCount = 2100;
  const dataset = createDataset(rowCount);
  const { fields } = dataset;
  const { styles } = evaluateClientDataView(dataset, createState({ styles: [
    { channels: { color: { op: 'constant', value: '#112233' }, size: { domain: [2, 6], field: 'wide', op: 'continuous', range: [1, 5] } }, id: 'all' },
    { channels: { color: { fallback: { op: 'constant', value: '#00ff0080' }, field: 'name', op: 'categorical', values: { a: '#ff0000' } } }, id: 'some', when: { field: 'bytes', op: 'gte', value: 4 } },
  ] }));
  for (let row = 0; row < rowCount; row += 1) {
    // A row without a name keeps the colour of the rule before.
    const isSome = Number(fields.bytes!.values[row]) >= 4 && fields.name!.values[row] !== null;
    assert.equal(styles.color!.values[row], !isSome ? 0x112233ff : fields.name!.values[row] === 'a' ? 0xff0000ff : 0x00ff0080);
    const value = Number(fields.wide!.values[row]);
    assert.equal(styles.size!.assigned[row], Number(Number.isFinite(value)));
    if (Number.isFinite(value)) assert.equal(styles.size!.values[row], Math.fround(1 + Math.max(0, Math.min(1, (value - 2) / 4)) * 4));
  }
  const colors = composeClientRowColors({
    activeMask: new Uint32Array(1), activeSourceIndices: new Uint32Array(), fields: {},
    metrics: { activeRowCount: 0, evaluationMs: 0, rowCount: 3 }, revision: 0,
    styles: {
      color: { assigned: Uint8Array.of(1, 0, 0), channel: 'color', values: Uint32Array.of(0x11223380, 0, 0) },
      opacity: { assigned: Uint8Array.of(1, 1, 0), channel: 'opacity', values: Float32Array.of(0.5, 0.5, 0) },
    },
  } as unknown as Parameters<typeof composeClientRowColors>[0], false, undefined, false, [1, 2, 3, 200]);
  assert.deepEqual([...colors!], [0x11, 0x22, 0x33, 64, 1, 2, 3, 100, 1, 2, 3, 200]);
}

// A difference looks at the row before within its group, in the order of a column.
{
  const rowCount = 3000;
  const dataset = createDataset(rowCount);
  const { fields } = dataset;
  const { fields: { d: difference } } = evaluateClientDataView(dataset, createState({
    filters: [{ id: 'some', predicate: { field: 'bytes', op: 'gte', value: 2 } }],
    transformations: [{ direction: 'backward', id: 'd', input: 'bytes', op: 'difference', orderBy: 'time', output: 'd', partitionBy: ['big'] }],
  }));
  const groups = new Map<bigint, number[]>();
  for (let row = 0; row < rowCount; row += 1) {
    if (Number(fields.bytes!.values[row]) < 2) continue;
    const key = fields.big!.values[row] as bigint;
    groups.set(key, [...groups.get(key) ?? [], row]);
  }
  for (const rows of groups.values()) {
    const time = (row: number) => fields.time!.values[row] as bigint;
    rows.sort((left, right) => Number(time(left) - time(right)) || left - right);
    rows.forEach((row, index) => {
      const expected = index === 0 ? NaN : Number(fields.bytes!.values[row]) - Number(fields.bytes!.values[rows[index - 1]!]);
      assert.equal(Number(difference!.values[row] ?? NaN), expected);
    });
  }
}

// The range of a column only has the marked rows, with a finite value in both columns.
{
  const values = Float32Array.from({ length: 5000 }, (_, row) => row === 4000 ? Infinity : row === 10 ? NaN : row);
  const other = Float32Array.from({ length: 5000 }, (_, row) => row > 4500 ? NaN : 1);
  const measure = (mask?: Uint32Array) => measureColumn(5000, createBlockReader(values), mask, createBlockReader(other));
  assert.deepEqual(measure(), { max: 4500, min: 0 });
  assert.deepEqual(measure(createRowMask([10, 33, 3999, 4000, 4600], 5000)), { max: 3999, min: 33 });
  assert.equal(measure(createRowMask([10, 4000], 5000)), undefined);
}

assert.equal(isRowMaskEmpty(createRowMask([], 100)), true);
assert.equal(isRowMaskEmpty(createRowMask([99], 100)), false);
assert.equal(equalRowMasks(createRowMask([1, 99], 100), createRowMask([1, 99], 100)), true);
assert.equal(equalRowMasks(createRowMask([1, 99], 100), createRowMask([1, 98], 100)), false);

// The row list of an evaluation is made once, and only when something reads it.
{
  const evaluation = evaluateClientDataView(createDataset(100), createState({ filters: [{ id: 'none', predicate: { field: 'sorted', op: 'lt', value: 1 } }] }));
  assert.equal(typeof Object.getOwnPropertyDescriptor(evaluation, 'activeSourceIndices')!.get, 'function');
  assert.deepEqual([...evaluation.activeSourceIndices], [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(evaluation.activeSourceIndices, evaluation.activeSourceIndices);
  assert.deepEqual([...{ ...evaluation }.activeSourceIndices], [0, 1, 2, 3, 4, 5, 6], 'a copy still has it');
}

console.log('client data column tests passed');
