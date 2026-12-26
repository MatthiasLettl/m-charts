import assert from 'node:assert/strict';

import { evaluateClientDataView } from '../../packages/m-charts/src/client-data-view/core/evaluator.ts';
import { compileDataExpression } from '../../packages/m-charts/src/client-data-view/core/expressions.ts';
import { createColumnCache, getColumnCodes } from '../../packages/m-charts/src/client-data-view/core/fieldAccess.ts';
import { compileNumberBlocks } from '../../packages/m-charts/src/client-data-view/core/numberBlocks.ts';
import { compileBlockTest } from '../../packages/m-charts/src/client-data-view/core/predicates.ts';
import type { ClientDataExpression, ClientDataField, ClientDataPredicate } from '../../packages/m-charts/src/client-data-view/index.ts';
import { KERNEL_ROWS, writeRows } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';

let seed = 5;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
const rowCount = KERNEL_ROWS + 1003;
const special = [NaN, Infinity, -Infinity, 0, -0, 0.5, 1.5, 2.5, -0.5, -1.5, 0.49999999999999994, 2 ** 52 + 1, -(2 ** 52) - 1, 1e308, -1e308, 5e-324];
const list = (create: () => number) => Array.from({ length: rowCount }, () => random() < 0.2 ? pick(special) : create());
const fields: Readonly<Record<string, ClientDataField>> = {
  bytes: { kind: 'numeric', values: Uint8Array.from({ length: rowCount }, () => random() * 5) },
  narrow: { kind: 'numeric', values: Float32Array.from(list(() => random() * 20 - 10)) },
  signed: { kind: 'numeric', values: Int32Array.from({ length: rowCount }, () => (random() - 0.5) * 2 ** 32) },
  wide: { kind: 'numeric', values: Float64Array.from(list(() => random() * 20 - 10)) },
};

// Calculated columns are the same as the values of single rows, bit by bit except for the kind of NaN.
const createExpression = (depth: number): ClientDataExpression => {
  if (depth === 0 || random() < 0.15) return random() < 0.3 ? { op: 'literal', value: pick([0, 1, -2.5, 3, 1e300]) } : { field: pick(Object.keys(fields)), op: 'field' };
  const create = () => createExpression(depth - 1);
  const kind = random();
  if (kind < 0.35) return { input: create(), op: pick(['abs', 'ceil', 'floor', 'negate', 'round', 'sqrt'] as const) };
  if (kind < 0.8) return { left: create(), op: pick(['add', 'subtract', 'multiply', 'divide', 'min', 'max'] as const), right: create() };
  if (kind < 0.9) return { args: [create(), create(), create()], op: 'coalesce' };
  return { branches: [{ value: create(), when: createPredicate(depth - 1) }, { value: create(), when: { field: 'bytes', op: 'eq', value: 2 } }], fallback: create(), op: 'case' };
};
const createPredicate = (depth: number): ClientDataPredicate =>
  ({ comparison: pick(['eq', 'gt', 'gte', 'lt', 'lte', 'ne'] as const), left: createExpression(depth), op: 'compare', right: createExpression(depth) });

const cache = createColumnCache();
const compileRow = (predicate: ClientDataPredicate) => {
  const test = compileBlockTest(predicate, fields, compileRow as never, createColumnCache());
  const word = new Uint32Array(64);
  return (row: number) => {
    test(row - row % 2048, Math.min(2048, rowCount - (row - row % 2048)), word, 0);
    return (word[row % 2048 >>> 5]! >>> (row & 31) & 1) === 1;
  };
};
const context = {
  compileBlocks: (predicate: ClientDataPredicate) => compileBlockTest(predicate, fields, compileRow as never, cache), compileRows: compileRow as never, fields,
};
const mask = Uint32Array.from({ length: Math.ceil(rowCount / 32) }, () => random() * 2 ** 32);
mask[mask.length - 1]! &= 2 ** (rowCount % 32) - 1;
let calculated = 0;
for (let round = 0; round < 150; round += 1) {
  const expression = createExpression(3);
  const read = compileNumberBlocks(expression, context)!;
  const out = new Float64Array(rowCount);
  if (read.number === undefined || writeRows({ number: read.number, rows: { mask, op: 'mask' } }, rowCount, out) === null) continue;
  calculated += 1;
  const expected = new Float64Array(rowCount);
  for (let start = 0; start < rowCount; start += 2048) read(start, Math.min(2048, rowCount - start), expected.subarray(start, start + 2048));
  const text = JSON.stringify(expression);
  for (let row = 0; row < rowCount; row += 1) {
    const isMarked = (mask[row >>> 5]! >>> (row & 31) & 1) === 1;
    const value = isMarked && Number.isFinite(expected[row]) ? expected[row]! : NaN;
    if (!Object.is(out[row], value)) assert.fail(`${text}, row ${row}: ${out[row]} instead of ${value}`);
  }
  if (expression.op === 'case' || text.includes('"case"')) continue;
  const { read: readRow } = compileDataExpression(expression, fields, compileRow as never);
  for (let row = 0; row < rowCount; row += 97) {
    const value = readRow(row);
    if ((mask[row >>> 5]! >>> (row & 31) & 1) === 1) assert.ok(Object.is(out[row], value ?? NaN), `${text}, row ${row}: ${out[row]} instead of ${String(value)}`);
  }
}
assert.ok(calculated > 100, `${calculated} expressions had a kernel`);

// Comparisons of two calculations, and of one with a number.
for (let round = 0; round < 80; round += 1) {
  const predicate = createPredicate(2);
  if (predicate.op !== 'compare') continue;
  const { activeMask } = evaluateClientDataView({ fields, rowCount }, {
    filters: [{ id: 'f', predicate }], revision: 0, styles: [], transformations: [], version: 2,
  });
  const [left, right] = [predicate.left, predicate.right].map((side) => compileDataExpression(side, fields, compileRow as never).read);
  const compare = { eq: (a: number, b: number) => a === b, gt: (a: number, b: number) => a > b, gte: (a: number, b: number) => a >= b, lt: (a: number, b: number) => a < b, lte: (a: number, b: number) => a <= b, ne: (a: number, b: number) => a !== b }[predicate.comparison];
  for (let row = 0; row < rowCount; row += 13) {
    const [a, b] = [left!(row), right!(row)] as [number | null, number | null];
    const isMatch = a !== null && b !== null && compare(a, b);
    assert.equal((activeMask[row >>> 5]! >>> (row & 31) & 1) === 1, isMatch, `${JSON.stringify(predicate)}, row ${row}: ${a} and ${b}`);
  }
}

// Categories that are stored as numbers are their own codes, unless one of them does not fit.
for (const [values, hasOwnCodes] of [
  [Float32Array.from({ length: 5000 }, (_, row) => row % 7), true], [Float64Array.from({ length: 5000 }, (_, row) => row % 300), true],
  [Int32Array.from({ length: 5000 }, (_, row) => row % 7 - 1), false], [Float32Array.from({ length: 5000 }, (_, row) => row === 4999 ? 0.5 : row % 7), false],
  [Float64Array.from({ length: 5000 }, (_, row) => row === 9 ? NaN : row % 7), false], [Float64Array.from({ length: 5000 }, (_, row) => row === 9 ? 65_536 : row % 7), false],
] as const) {
  const { codes, values: known } = getColumnCodes({ kind: 'categorical', values }, createColumnCache())!;
  assert.deepEqual(Array.from(codes, (code) => known[code]), [...values]);
  if (hasOwnCodes) assert.deepEqual([...codes], [...values]);
}

console.log('Row number tests passed');
