import assert from 'node:assert/strict';

import { decodeClientField } from '../../packages/m-charts/src/client-data-view/core/encoding.ts';
import type { ClientDataExpression, ClientDataField, ClientDataPredicate, ClientDataTransformation } from '../../packages/m-charts/src/client-data-view/core/types.ts';
import { createClientDataView } from '../../packages/m-charts/src/client-data-view/index.ts';
import { KERNEL_ROWS } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';

let seed = 9;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const rowCount = KERNEL_ROWS + 777;
const list = <T>(create: (row: number) => T) => Array.from({ length: rowCount }, (_, row) => create(row));
const field = (name: string) => ({ field: name, op: 'field' }) as const;

// The functions of the browser and the remainder give the same numbers as a loop, also for the values at their limits.
const special = [NaN, Infinity, -Infinity, 0, -0, 1, -1, 1e-300, 710, 800, -5.5, 2 ** 53];
const a = Float64Array.from(list(() => random() < 0.05 ? special[Math.floor(random() * special.length)]! : random() * 40 - 10));
const b = Float64Array.from(list(() => random() < 0.05 ? special[Math.floor(random() * special.length)]! : random() * 6 - 3));
const numbers = createClientDataView({ dataset: { fields: { a: { kind: 'numeric', values: a }, b: { kind: 'numeric', values: b } }, rowCount } });
const isFinite = (value: number) => value - value === 0;
const calculate = (expression: ClientDataExpression): ArrayLike<unknown> => {
  const transformation: ClientDataTransformation = { expression, id: 'out', op: 'calculate', output: 'out' };
  numbers.replaceState({ ...numbers.exportState(), transformations: [transformation] });
  return numbers.evaluate().fields.out!.values;
};
const same = (actual: unknown, expected: number, name: string) => {
  assert.ok(Object.is((actual as number) + 0, (isFinite(expected) ? expected : NaN) + 0), `${name}: ${String(actual)} instead of ${expected}`);
};
for (const [op, apply] of [['log', Math.log], ['log10', Math.log10], ['exp', Math.exp], ['sqrt', Math.sqrt], ['round', Math.round]] as const) {
  const values = calculate({ input: field('a'), op });
  a.forEach((value, row) => { same(values[row], isFinite(value) ? apply(value) : NaN, `${op}(${value})`); });
}
for (const [op, apply] of [['power', Math.pow], ['modulo', (x: number, y: number) => x % y]] as const) {
  const values = calculate({ left: field('a'), op, right: field('b') });
  a.forEach((value, row) => { same(values[row], isFinite(value) && isFinite(b[row]!) ? apply(value, b[row]!) : NaN, `${value} ${op} ${b[row]}`); });
  const other = calculate({ left: field('b'), op, right: { op: 'literal', value: 2.5 } });
  b.forEach((value, row) => { same(other[row], isFinite(value) ? apply(value, 2.5) : NaN, `${value} ${op} 2.5`); });
}

// Times keep every nanosecond, however they are stored. Each result is rounded once.
const origins = [0n, 1_766_000_000_123_456_789n, -5n, 1n << 40n];
const epochs = BigInt64Array.from(list(() => origins[1]! + BigInt(Math.floor(random() * 2 ** 50)) * (random() < 0.5 ? 1n : -1n)));
epochs.set([-(2n ** 63n), 2n ** 63n - 1n, 0n, 7n]);
const offsets = Float64Array.from(list((row) => [NaN, Infinity, 0, -0.25, 1e13, 3e16][row] ?? Math.round((random() - 0.3) * 1e9) / 1000));
const steps = Int32Array.from(list(() => Math.floor((random() - 0.5) * 2 ** 32)));
const axis = (origin: bigint, encodedScaleMs: number) => ({ datetimeOriginNs: String(origin), encodedScaleMs, kind: 'datetime-ns' }) as const;
const decode = (values: Float64Array | Int32Array, origin: bigint, scale: number) => (row: number): bigint | null => {
  const value = values[row]!;
  return isFinite(value) ? origin + BigInt(Math.round(value * scale * 1_000_000)) : null;
};
const times: Record<string, readonly [ClientDataField, (row: number) => bigint | null]> = {
  epochs: [{ kind: 'datetime-ns', values: epochs }, (row) => epochs[row]!],
  far: [decodeClientField(offsets, axis(origins[3]!, 1)), decode(offsets, origins[3]!, 1)],
  near: [decodeClientField(offsets, axis(origins[1]!, 1)), decode(offsets, origins[1]!, 1)],
  steps: [decodeClientField(steps, axis(origins[1]!, 0.1)), decode(steps, origins[1]!, 0.1)],
  zero: [decodeClientField(steps, axis(origins[0]!, 1000)), decode(steps, origins[0]!, 1000)],
};
const view = createClientDataView({ dataset: { fields: Object.fromEntries(Object.entries(times).map(([name, [own]]) => [name, own])), rowCount } });
const names = Object.keys(times);
for (const to of names) {
  view.replaceState({ ...view.exportState(), filters: [], styles: [
    { channels: { opacity: { domain: [1.7e18, 1.8e18], field: to, op: 'continuous', range: [0, 1] } }, id: 'opacity' },
  ], transformations: [{ factor: 1e-9, id: 'seconds', input: to, offset: 3, op: 'affine', output: 'seconds' }] });
  const { fields, styles } = view.evaluate();
  const readTo = times[to]![1];
  for (let row = 0; row < rowCount; row += 1) {
    const time = readTo(row);
    same(fields.seconds!.values[row], time === null ? NaN : Number(time) * 1e-9 + 3, `${to} ${row}`);
    assert.equal(styles.opacity!.values[row], time === null ? 0 : Math.fround(Math.max(0, Math.min(1, (Number(time) - 1.7e18) / 1e17))));
  }
  for (const from of names) {
    const readFrom = times[from]![1];
    view.replaceState({ ...view.exportState(), filters: [], styles: [], transformations: [
      { expression: { left: field(to), op: 'subtract', right: field(from) }, id: 'time', op: 'calculate', output: 'time' },
    ] });
    const { values } = view.evaluate().fields.time!;
    for (let row = 0; row < rowCount; row += 1) {
      const [end, start] = [readTo(row), readFrom(row)];
      same(values[row], end === null || start === null ? NaN : Number(end - start), `${to} - ${from}, row ${row}: ${end} ${start}`);
    }
    for (const comparison of ['eq', 'gt', 'gte', 'lt', 'lte', 'ne'] as const) {
      const predicate: ClientDataPredicate = { comparison, left: field(to), op: 'compare', right: field(from) };
      view.replaceState({ ...view.exportState(), filters: [{ id: 'compare', predicate }], transformations: [] });
      const { activeMask } = view.evaluate();
      for (let row = 0; row < rowCount; row += 1) {
        const [end, start] = [readTo(row), readFrom(row)];
        const expected = end !== null && start !== null && { eq: end === start, gt: end > start, gte: end >= start, lt: end < start, lte: end <= start, ne: end !== start }[comparison];
        assert.equal((activeMask[row >>> 5]! >>> (row & 31) & 1) === 1, expected, `${to} ${comparison} ${from}, row ${row}`);
      }
    }
  }
}
// A bound can come first.
const middle = origins[1]!;
view.replaceState({ ...view.exportState(), filters: [
  { id: 'bound', predicate: { comparison: 'lt', left: { op: 'literal', value: String(middle) }, op: 'compare', right: field('epochs') } },
] });
assert.equal(view.evaluate().metrics.activeRowCount, epochs.reduce((count, time) => count + Number(time > middle), 0));
