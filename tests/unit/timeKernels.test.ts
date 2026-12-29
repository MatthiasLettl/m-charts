import assert from 'node:assert/strict';

import { decodeClientField, projectClientField } from '../../packages/m-charts/src/client-data-view/core/encoding.ts';
import { appendClientViewRows } from '../../packages/m-charts/src/client-data-view/core/controller.ts';
import { markCalculatedTimes } from '../../packages/m-charts/src/client-data-view/core/fieldDecoding.ts';
import { createListField } from '../../packages/m-charts/src/client-data-view/core/growingFields.ts';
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
const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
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
// Lists have the times of an application, with gaps or without. The numbers of an encoded column are only used where it has no exact time.
// The smallest number with 64 bits stands for a gap, so that a list with this time would need a loop.
const fitting = epochs.with(0, 1n);
const texts = list((row) => random() < 0.02 ? pick([null, undefined, '', 'soon', NaN, 1.5]) : pick([String(fitting[row]!), fitting[row]!, Math.floor(random() * 1e9)]));
const readText = (row: number): bigint | null => {
  const value = texts[row];
  return typeof value === 'bigint' || typeof value === 'number' && Number.isInteger(value) || typeof value === 'string' && /^\d+$|^-\d+$/.test(value) ? BigInt(value!) : null;
};
const exact = list((row) => random() < 0.3 ? undefined : random() < 0.01 ? 'soon' : String(fitting[row]!));
const readRounded = decode(offsets, origins[1]!, 1);
// They only repeat what the numbers say, so nothing reads them.
const calculated = markCalculatedTimes(new Proxy<string[]>([], { get: (_, key) => key === 'length' ? rowCount : assert.fail(`${String(key)} is not needed.`) }));
const times: Record<string, readonly [ClientDataField, (row: number) => bigint | null]> = {
  calculated: [decodeClientField(offsets, { ...axis(origins[1]!, 1), epochNsValues: calculated }), readRounded],
  complete: [{ kind: 'datetime-ns', values: list((row) => String(epochs[row]! / 2n)) }, (row) => epochs[row]! / 2n],
  epochs: [{ kind: 'datetime-ns', values: epochs }, (row) => epochs[row]!],
  exact: [decodeClientField(offsets, { ...axis(origins[1]!, 1), epochNsValues: exact as string[] }), (row) =>
    !isFinite(offsets[row]!) || exact[row] === 'soon' ? null : exact[row] === undefined ? readRounded(row) : BigInt(exact[row])],
  far: [decodeClientField(offsets, axis(origins[3]!, 1)), decode(offsets, origins[3]!, 1)],
  near: [decodeClientField(offsets, axis(origins[1]!, 1)), decode(offsets, origins[1]!, 1)],
  steps: [decodeClientField(steps, axis(origins[1]!, 0.1)), decode(steps, origins[1]!, 0.1)],
  texts: [{ kind: 'datetime-ns', values: texts }, readText],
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
    // A scale only knows numbers.
    const isShown = time !== null && typeof fields[to]!.values[row] !== 'string';
    assert.equal(styles.opacity!.values[row], isShown ? Math.fround(Math.max(0, Math.min(1, (Number(time) - 1.7e18) / 1e17))) : 0, `${to} ${row}`);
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

// Lists of times get longer in a stream, and their first gap can come late.
{
  const first = KERNEL_ROWS + 5;
  const steps = [first + 39, first + 60, first + 61, first + 700, KERNEL_ROWS * 2 + 50];
  const list = <T>(create: (row: number) => T) => Array.from({ length: steps.at(-1)! }, (_, row) => create(row));
  const text = list((row) => row === first + 40 || row === first + 300 ? null : String(origins[1]! + BigInt(row) * 1_000_003n));
  const encoded = Float64Array.from(list((row) => row === first + 41 ? NaN : row));
  const own = list((row) => row === first + 42 ? 'soon' : row % 2 === 0 ? String(origins[1]! + BigInt(row) * (row % 4 === 0 ? 1_000_001n : 1_000_004n)) : undefined);
  const createFields = (count: number): Record<string, ClientDataField> => ({
    encoded: decodeClientField(encoded.subarray(0, count), { ...axis(origins[1]!, 1), epochNsValues: own.slice(0, count) as string[] }),
    text: { kind: 'datetime-ns', values: text.slice(0, count) },
  });
  const compare = (comparison: 'gt' | 'lt') => ({ id: 'later', predicate: { comparison, left: field('text'), op: 'compare', right: field('encoded') } }) as const;
  const state = {
    filters: [compare('gt')],
    transformations: [
      { expression: { left: field('text'), op: 'subtract', right: field('encoded') }, id: 'time', op: 'calculate', output: 'time' },
      { direction: 'backward', id: 'step', input: 'text', op: 'difference', output: 'step' },
      { factor: 1e-9, id: 'seconds', input: 'encoded', offset: 0, op: 'affine', output: 'seconds' },
    ],
  } as const;
  const stream = createClientDataView({ dataset: { fields: createFields(first), rowCount: first }, state });
  stream.evaluate();
  for (const count of steps) {
    appendClientViewRows(stream, createFields(count), count);
    // Another filter reads all rows again, from the times that the stream has collected.
    for (const [index, comparison] of (['gt', 'lt', 'gt'] as const).entries()) {
      if (index > 0) stream.updateFilter('later', compare(comparison));
      const { activeMask, fields } = stream.evaluate();
      const complete = createClientDataView({ dataset: { fields: createFields(count), rowCount: count }, state: { ...state, filters: [compare(comparison)] } }).evaluate();
      for (let row = first - 100; row < count; row += 1) {
        const start = own[row] === undefined ? origins[1]! + BigInt(row) * 1_000_000n : own[row] === 'soon' || Number.isNaN(encoded[row]) ? null : BigInt(own[row]);
        const end = text[row] === null ? null : BigInt(text[row]!);
        const expected = end !== null && start !== null && !Number.isNaN(encoded[row]) && (comparison === 'gt' ? end > start : end < start);
        for (const mask of [activeMask, complete.activeMask]) assert.equal((mask[row >>> 5]! >>> (row & 31) & 1) === 1, expected, `${comparison} in row ${row} of ${count}`);
        if (expected) for (const key of ['time', 'step', 'seconds']) assert.ok(Object.is(fields[key]!.values[row], complete.fields[key]!.values[row]), `${key} of row ${row} of ${count}`);
      }
    }
  }
}

// The lists of a stream give the same as the lists of an application, however many rows there are.
for (const count of [50, KERNEL_ROWS - 1, KERNEL_ROWS]) {
  const times = Array.from({ length: count }, (_, row) => row % 9 === 4 ? null : String(origins[1]! + BigInt(row)));
  const integers = Array.from({ length: count }, (_, row) => row % 5 === 2 ? BigInt(row) : row % 7 === 3 ? null : row);
  const state = {
    filters: [{ id: 'late', predicate: { field: 'seconds', op: 'gt', value: 0 }, stage: 'transformed' }],
    styles: [{ channels: { size: { field: 'integer', op: 'field' } }, id: 'size' }],
    transformations: [{ factor: 1e-9, id: 'seconds', input: 'time', offset: 1, op: 'affine', output: 'seconds' }],
  } as const;
  let reads = 0;
  const [streamed, complete] = [true, false].map((isStream) => {
    const create = (kind: ClientDataField['kind'], values: ClientDataField['values'], read = (row: number) => values[row]): ClientDataField =>
      isStream ? createListField(kind, count, read) : { kind, values };
    const time = create('datetime-ns', times, (row) => {
      reads += 1;
      return times[row];
    });
    const view = createClientDataView({ dataset: { fields: { integer: create('numeric', integers), time }, rowCount: count }, state });
    const { activeSourceIndices, fields, styles } = view.evaluate();
    const { encoding, values } = projectClientField(time, []);
    return { origin: encoding.datetimeOriginNs, rows: [...activeSourceIndices], seconds: [...fields.seconds!.values], size: styles.size!, values: [...values] };
  });
  assert.equal(streamed!.rows.length, times.filter((time) => time !== null).length);
  assert.deepEqual(streamed, complete);
  // The axis of a chart takes the times that the view has read.
  if (count >= KERNEL_ROWS) assert.ok(reads < count * 1.1, `${reads} times were read for ${count} rows`);
}
