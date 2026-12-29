import assert from 'node:assert/strict';

import { decodeClientField } from '../../packages/m-charts/src/client-data-view/core/encoding.ts';
import { createFieldReader } from '../../packages/m-charts/src/client-data-view/core/fieldDecoding.ts';
import { calculateDifferences } from '../../packages/m-charts/src/client-data-view/core/differences.ts';
import { datetimeBigInt, finiteNumeric } from '../../packages/m-charts/src/client-data-view/core/expressions.ts';
import { createColumnCache, forgetColumns } from '../../packages/m-charts/src/client-data-view/core/fieldAccess.ts';
import { compareValues } from '../../packages/m-charts/src/client-data-view/core/predicates.ts';
import { createFullRowMask, createRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import type { ClientDataField, ClientDataTransformation } from '../../packages/m-charts/src/client-data-view/core/types.ts';
import { createClientDataView } from '../../packages/m-charts/src/client-data-view/index.ts';
import { createReadonlyArrayView } from '../../packages/m-charts/src/plot-engine/core/growingColumn.ts';
import { KERNEL_ROWS } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';
import { MIN_THREAD_ROWS } from '../../packages/m-charts/src/plot-engine/core/rowKernelThreads.ts';

let seed = 11;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
type Difference = Extract<ClientDataTransformation, { readonly op: 'difference' }>;
const origin = 1_766_000_000_123_456_789n;

function createFields(rowCount: number): Record<string, ClientDataField> {
  const list = <T>(create: (row: number) => T) => Array.from({ length: rowCount }, (_, row) => create(row));
  let time = 0;
  const encodedTimes = Float64Array.from(list(() => random() < 0.01 ? NaN : (time += Math.floor(random() * 3) * 0.25)));
  return {
    category: { kind: 'categorical', values: list(() => pick(['a', 'b', 'c', null, 'd', undefined, 1, '1'])) },
    counter: { kind: 'numeric', values: Uint32Array.from(list((row) => row >>> 2)) },
    encoded: decodeClientField(encodedTimes, { datetimeOriginNs: String(origin), encodedScaleMs: 1, kind: 'datetime-ns' }),
    epoch: { kind: 'datetime-ns', values: BigInt64Array.from(list(() => origin + BigInt(Math.floor(random() * 2 ** 52)) * 3n)) },
    exact: decodeClientField(encodedTimes, {
      datetimeOriginNs: String(origin), encodedScaleMs: 1, epochNsValues: list(() => random() < 0.1 ? undefined : String(origin + BigInt(Math.floor(random() * 2 ** 52)))) as string[], kind: 'datetime-ns',
    }),
    flag: { kind: 'boolean', values: list(() => pick([true, false, null])) },
    group: { kind: 'numeric', values: Uint8Array.from(list(() => 3 + random() * 40)) },
    many: { kind: 'categorical', values: list(() => `${Math.floor(random() * 5000)}`) },
    mixed: { kind: 'numeric', values: list(() => random() < 0.9 ? Math.floor(random() * 50) - 25 : pick([null, undefined, NaN, Infinity])) },
    odd: { kind: 'numeric', values: list(() => random() < 0.9 ? Math.floor(random() * 50) - 25 : pick([-Infinity, 'x', null])) },
    price: { kind: 'numeric', values: Float32Array.from(list(() => random() < 0.02 ? pick([NaN, Infinity, -0]) : random() * 100 - 50)) },
    scaled: decodeClientField(Float32Array.from(list((row) => row % 97 === 0 ? NaN : row)), { encodedOffset: 5, encodedScale: -0.5, kind: 'numeric' }),
    texts: { kind: 'datetime-ns', values: list(() => pick([String(origin + 5n), null, String(origin - 1n), String(origin)])) },
    whole: { kind: 'numeric', values: Float64Array.from(list(() => Math.floor(random() * 1e9))) },
  };
}

/** Sorts the active rows and compares each one with its neighbor. */
function calculate({ direction, input, missingValue, orderBy, partitionBy = [] }: Difference, fields: Record<string, ClientDataField>, active: readonly number[], rowCount: number) {
  const createComparison = (name: string) => {
    const read = createFieldReader(fields[name]!);
    return (row: number, other: number) => compareValues(read(row), read(other), fields[name]!.kind);
  };
  const parts = partitionBy.map(createComparison);
  const comparisons = orderBy === undefined ? parts : [...parts, createComparison(orderBy)];
  const rows = [...active].sort((row, other) => {
    for (const compare of comparisons) if (compare(row, other) !== 0) return compare(row, other);
    return row - other;
  });
  const read = createFieldReader(fields[input]!);
  const isTime = fields[input]!.kind === 'datetime-ns';
  const missing = missingValue === 'zero' ? 0 : NaN;
  const values = new Float64Array(rowCount).fill(NaN);
  rows.forEach((row, index) => {
    const other = rows[index + (direction === 'backward' ? -1 : 1)];
    values[row] = missing;
    if (other === undefined || parts.some((compare) => compare(row, other) !== 0)) return;
    const [later, earlier] = direction === 'backward' ? [row, other] : [other, row];
    const [a, b] = [read(later), read(earlier)].map((value) => isTime ? datetimeBigInt(value) : finiteNumeric(value));
    if (a == null || b == null) return;
    const difference = isTime ? Number((a as bigint) - (b as bigint)) : (a as number) - (b as number);
    if (Number.isFinite(difference)) values[row] = difference;
  });
  return values;
}

for (const rowCount of [700, KERNEL_ROWS * 3 + 99]) {
  const fields = createFields(rowCount);
  const cases: readonly Partial<Difference>[] = [
    {}, { orderBy: 'counter' }, { partitionBy: ['group'] }, { partitionBy: ['category'] }, { partitionBy: ['flag', 'group'] }, { partitionBy: ['many'] },
    { partitionBy: ['whole'] }, { partitionBy: ['mixed', 'many'] }, { partitionBy: ['odd'] }, { partitionBy: ['texts'] },
    { orderBy: 'price' }, { orderBy: 'price', partitionBy: ['category'] }, { orderBy: 'epoch', partitionBy: ['group'] }, { orderBy: 'encoded' }, { orderBy: 'mixed' },
    { orderBy: 'scaled', partitionBy: ['many'] }, { orderBy: 'odd' }, { orderBy: 'category' }, { orderBy: 'flag', partitionBy: ['category'] }, { orderBy: 'texts' }, { orderBy: 'exact', partitionBy: ['group'] },
  ];
  for (const [index, options] of cases.entries()) {
    const inputs = ['price', 'epoch', 'encoded', 'scaled', 'mixed', 'texts', 'exact'];
    // The expected order takes long for many rows.
    for (const input of rowCount > KERNEL_ROWS ? [inputs[index % inputs.length]!] : inputs) {
      const transformation: Difference = {
        direction: (index + input.length) % 2 === 0 ? 'backward' : 'forward', id: 'change', input, missingValue: index % 3 === 0 ? 'zero' : 'null', op: 'difference', output: 'change', ...options,
      };
      // All rows, most of them, some and a few. And the same with most of them twice, as only the second time orders all rows.
      const steps = [[null, 'gt', 'between', 'eq'], ['gt', 'lt', 'between', 'eq']] as const;
      for (const ops of rowCount > KERNEL_ROWS ? [steps[index % 2]!] : steps) {
        const view = createClientDataView({ dataset: { fields, rowCount }, state: { transformations: [transformation] } });
        for (const op of ops) {
          if (op === 'between') view.addFilter({ id: op, predicate: { field: 'group', max: 19, min: 11, op } });
          else if (op !== null) view.addFilter({ id: op, predicate: { field: 'group', op, value: { eq: 12, gt: 9, lt: 38 }[op] } });
          const { activeSourceIndices, fields: { change } } = view.evaluate();
          const expected = calculate(transformation, fields, Array.from(activeSourceIndices), rowCount);
          const at = expected.findIndex((value, row) => !Object.is(value + 0, (change!.values[row] as number) + 0));
          assert.equal(at, -1, `${JSON.stringify(transformation)} ${rowCount} row ${at}: ${String(change!.values[at])} instead of ${expected[at]}`);
        }
      }
    }
  }
}

// After an error in a later step, the rows of a batch continue the same result once more.
{
  const input: ClientDataField = { kind: 'numeric', values: Float64Array.from({ length: 300 }, (_, row) => row * row) };
  const parts: readonly ClientDataField[] = [{ kind: 'categorical', values: Array.from({ length: 300 }, (_, row) => `part ${row % 7}`) }];
  const cache = createColumnCache();
  const add = (count: number, known?: Float64Array) =>
    calculateDifferences({ direction: 'backward', input, order: undefined, parts }, createFullRowMask(count), cache, count, known);
  const second = add(200, add(100));
  add(300, second);
  assert.deepEqual([...add(300, second)], [...add(300)]);
}

/** All of these differences in one view, which remembers the order and the parts of its rows. */
function check(fields: Record<string, ClientDataField>, differences: readonly Partial<Difference>[]): void {
  const rowCount = fields.input!.values.length;
  const transformations = differences.map((options, index): Difference =>
    ({ direction: 'backward', id: `${index}`, input: 'input', op: 'difference', output: `change ${index}`, ...options }));
  const evaluation = createClientDataView({ dataset: { fields, rowCount }, state: { transformations } }).evaluate();
  for (const transformation of transformations) {
    const expected = calculate(transformation, fields, Array.from({ length: rowCount }, (_, row) => row), rowCount);
    const actual = evaluation.fields[transformation.output]!.values;
    const at = expected.findIndex((value, row) => !Object.is(value + 0, (actual[row] as number) + 0));
    assert.equal(at, -1, `${JSON.stringify(transformation)} row ${at}: ${String(actual[at])} instead of ${expected[at]}`);
  }
}
{
  const rows = Array.from({ length: KERNEL_ROWS }, (_, row) => row);
  const input: ClientDataField = { kind: 'numeric', values: Float64Array.from(rows) };
  // The same columns as two parts, and as one part and an order.
  check({
    a: { kind: 'numeric', values: Float64Array.from(rows, (row) => row % 3000) }, b: { kind: 'numeric', values: Float64Array.from(rows, (row) => Number(row < 3000)) }, input,
  }, [{ partitionBy: ['a', 'b'] }, { orderBy: 'b', partitionBy: ['a'] }]);
  // One array has another order as numbers than as texts.
  const values = Uint16Array.from(rows, (row) => row * 7 % 300);
  check({ input, number: { kind: 'numeric', values }, text: { kind: 'categorical', values } }, [{ orderBy: 'number' }, { orderBy: 'text' }]);
}
// Infinite values do not come first or last, and large integers round before anything else happens.
for (const values of [Float64Array.of(-Infinity, -1, 1), Float64Array.of(-1, 1, Infinity), BigInt64Array.of(2n ** 53n + 1n, 2n ** 53n, 5n)]) {
  check({ input: { kind: 'numeric', values: Float64Array.of(10, 20, 40) }, order: { kind: 'numeric', values: values as unknown as readonly bigint[] } }, [{ orderBy: 'order' }]);
}
// A missing value comes before numbers, and after large integers.
for (const values of [[3, 1, null, 2, 4], [3n, 1n, null, 2n, 4n]]) {
  check({ input: { kind: 'numeric', values: Float64Array.of(10, 20, 40, 80, 160) }, order: { kind: 'numeric', values } }, [{ orderBy: 'order' }]);
}

// The same for exact times: bigints come before null, then numbers and texts, and undefined comes last.
for (const rowCount of [50, KERNEL_ROWS + 7]) {
  const input: ClientDataField = { kind: 'numeric', values: Float64Array.from({ length: rowCount }, (_, row) => row * row % 1_009) };
  const group: ClientDataField = { kind: 'categorical', values: Array.from({ length: rowCount }, (_, row) => `part ${row % 3}`) };
  const times = Array.from({ length: rowCount }, (_, row) => 1_700_000_000_000_000_000n + BigInt(row * 7_919 % 10_007));
  const creations: readonly ((time: bigint, row: number) => ClientDataValue)[] = [
    String, (time) => time, (time) => Number(time % 2n ** 40n), (time, row) => row % 2 === 0 ? time : String(time), (time, row) => row === 3 ? 2n ** 63n - 1n : time,
  ];
  for (const [index, create] of creations.entries()) {
    for (const gaps of [[], [null], [undefined], [null, undefined]]) {
      const values = times.map((time, row) => row % 11 === 5 && gaps.length > 0 ? gaps[row % gaps.length] : create(time, row));
      // Null has no clear place between bigints and texts.
      if (index === 3 && gaps.includes(null)) continue;
      check({ group, input, order: { kind: 'datetime-ns', values } }, [
        { orderBy: 'order' }, { orderBy: 'order', partitionBy: ['group'] }, { direction: 'forward', input: 'order', orderBy: 'order' }, { partitionBy: ['order'] }, { direction: 'forward', partitionBy: ['order', 'group'] },
      ]);
    }
  }
}
// Sorting times that are texts reads each of them only a few times.
{
  const rowCount = 20_000;
  let reads = 0;
  const order: ClientDataField = { kind: 'datetime-ns', values: createReadonlyArrayView(rowCount, (row) => {
    reads += 1;
    return row === 70 ? null : String(row * 7_919 % 10_007);
  }) };
  const input: ClientDataField = { kind: 'numeric', values: Float64Array.from({ length: rowCount }, (_, row) => row) };
  calculateDifferences({ direction: 'backward', input, order, parts: [] }, createFullRowMask(rowCount), createColumnCache(), rowCount);
  assert.ok(reads <= rowCount * 3, `${reads} values were read`);
}

// The order of a few rows does not need the ones that a filter hides.
{
  const rowCount = 100_000;
  const active = Uint32Array.from({ length: 40 }, (_, index) => index * 2_311);
  let reads = 0;
  const watch = (kind: ClientDataField['kind'], read: (row: number) => number | string): ClientDataField =>
    ({ kind, values: createReadonlyArrayView(rowCount, (row) => { reads += 1; return read(row); }) });
  const mask = createRowMask(active, rowCount);
  const fields = { input: watch('numeric', (row) => row), order: watch('numeric', (row) => row * 7_919 % 1_009), part: watch('categorical', (row) => `part ${row % 3}`) };
  const values = calculateDifferences({ direction: 'backward', input: fields.input, order: fields.order, parts: [fields.part] }, mask, createColumnCache(), rowCount);
  assert.ok(reads < 40 * 100, `${reads} values were read`);
  const cache = createColumnCache();
  const half = createRowMask(Uint32Array.from({ length: rowCount / 2 }, (_, index) => index * 2), rowCount);
  const orders = [1, 2].map(() => {
    calculateDifferences({ direction: 'backward', input: fields.input, order: fields.order, parts: [fields.part] }, half, cache, rowCount);
    return cache.derived.some(({ name }) => name.startsWith('order'));
  });
  assert.deepEqual(orders, [false, true], 'only the second time orders all rows');
  assert.deepEqual(values, calculate({ direction: 'backward', id: '', input: 'input', op: 'difference', orderBy: 'order', output: '', partitionBy: ['part'] }, fields, [...active], rowCount));
}

// Numbers behind a field are enough to order its rows, as a list of its values takes long.
{
  const rowCount = MIN_THREAD_ROWS;
  const order = decodeClientField(Float32Array.from({ length: rowCount }, (_, row) => row * 7_919 % 65_537), { encodedScale: 0.5, kind: 'numeric' });
  Object.defineProperty(order, 'values', { get() { throw new Error('Nobody needs the list.'); } });
  const input: ClientDataField = { kind: 'numeric', values: Float64Array.from({ length: rowCount }, (_, row) => row * 7_919 % 65_537) };
  const values = calculateDifferences({ direction: 'backward', input, order, parts: [] }, createFullRowMask(rowCount), createColumnCache(), rowCount);
  assert.ok(Float64Array.from({ length: 5_000 }, (_, row) => values[row + 1] as number).every((change) => change === 0 || change === 1));
}

// New values in one field leave the order that follows from the times of another one.
{
  const rowCount = 200;
  const input = { kind: 'numeric', values: Float64Array.from({ length: rowCount }, (_, row) => row) } as const;
  const time: ClientDataField = { kind: 'datetime-ns', values: Array.from({ length: rowCount }, (_, row) => row % 9 === 4 ? null : BigInt((row * 37) % rowCount)) };
  const cache = createColumnCache();
  calculateDifferences({ direction: 'backward', input, order: time, parts: [] }, createFullRowMask(rowCount), cache, rowCount);
  const readOrders = () => cache.derived.filter(({ name }) => name.startsWith('order')).map(({ value }) => value);
  const orders = readOrders();
  assert.equal(orders.length, 1);
  forgetColumns(cache, [{ ...input, values: input.values.slice() }, time]);
  assert.ok(readOrders()[0] === orders[0]);
  forgetColumns(cache, [input]);
  assert.equal(readOrders().length, 0);
}

console.log('Differences passed.');
