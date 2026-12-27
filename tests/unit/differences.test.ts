import assert from 'node:assert/strict';

import { decodeClientField } from '../../packages/m-charts/src/client-data-view/core/encoding.ts';
import { createFieldReader } from '../../packages/m-charts/src/client-data-view/core/fieldDecoding.ts';
import { calculateDifferences } from '../../packages/m-charts/src/client-data-view/core/differences.ts';
import { datetimeBigInt, finiteNumeric } from '../../packages/m-charts/src/client-data-view/core/expressions.ts';
import { createColumnCache } from '../../packages/m-charts/src/client-data-view/core/fieldAccess.ts';
import { compareValues } from '../../packages/m-charts/src/client-data-view/core/predicates.ts';
import { createFullRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import type { ClientDataField, ClientDataTransformation } from '../../packages/m-charts/src/client-data-view/core/types.ts';
import { createClientDataView } from '../../packages/m-charts/src/client-data-view/index.ts';
import { KERNEL_ROWS } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';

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
  return {
    category: { kind: 'categorical', values: list(() => pick(['a', 'b', 'c', null, 'd', undefined, 1, '1'])) },
    counter: { kind: 'numeric', values: Uint32Array.from(list((row) => row >>> 2)) },
    encoded: decodeClientField(Float64Array.from(list(() => random() < 0.01 ? NaN : (time += Math.floor(random() * 3) * 0.25))), {
      datetimeOriginNs: String(origin), encodedScaleMs: 1, kind: 'datetime-ns',
    }),
    epoch: { kind: 'datetime-ns', values: BigInt64Array.from(list(() => origin + BigInt(Math.floor(random() * 2 ** 52)) * 3n)) },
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
    { orderBy: 'scaled', partitionBy: ['many'] }, { orderBy: 'odd' }, { orderBy: 'category' }, { orderBy: 'flag', partitionBy: ['category'] }, { orderBy: 'texts' },
  ];
  for (const [index, options] of cases.entries()) {
    const inputs = ['price', 'epoch', 'encoded', 'scaled', 'mixed', 'texts'];
    // The expected order takes long for many rows.
    for (const input of rowCount > KERNEL_ROWS ? [inputs[index % inputs.length]!] : inputs) {
      const transformation: Difference = {
        direction: (index + input.length) % 2 === 0 ? 'backward' : 'forward', id: 'change', input, missingValue: index % 3 === 0 ? 'zero' : 'null', op: 'difference', output: 'change', ...options,
      };
      const view = createClientDataView({ dataset: { fields, rowCount }, state: { transformations: [transformation] } });
      for (const isFiltered of [false, true]) {
        if (isFiltered) view.addFilter({ id: 'filter', predicate: { field: 'group', op: 'gt', value: 9 } });
        const { activeSourceIndices, fields: { change } } = view.evaluate();
        const expected = calculate(transformation, fields, Array.from(activeSourceIndices), rowCount);
        const at = expected.findIndex((value, row) => !Object.is(value + 0, (change!.values[row] as number) + 0));
        assert.equal(at, -1, `${JSON.stringify(transformation)} ${rowCount} row ${at}: ${String(change!.values[at])} instead of ${expected[at]}`);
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

console.log('Differences passed.');
