import assert from 'node:assert/strict';

import { appendClientViewRows, createClientDataView } from '../../packages/m-charts/src/client-data-view/core/controller.ts';
import { createClientDataFingerprint } from '../../packages/m-charts/src/client-data-view/core/fingerprint.ts';
import { createColumnCache, getExactTimes } from '../../packages/m-charts/src/client-data-view/core/fieldAccess.ts';
import type { ClientDataViewState } from '../../packages/m-charts/src/client-data-view/core/types.ts';
import { getAxisTimes } from '../../packages/m-charts/src/m-parallel/core/axisTimes.ts';
import { createParallelFastBuffers, createParallelWebgpuBuffers, formatParallelFastAxisValue } from '../../packages/m-charts/src/m-parallel/core/buffers.ts';
import { createParallelClientDataSet, createParallelClientDataView, evaluateParallelClientView } from '../../packages/m-charts/src/m-parallel/core/clientView.ts';
import type { ParallelFastColumns } from '../../packages/m-charts/src/m-parallel/core/types.ts';
import { KERNEL_ROWS } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';
import { ParallelStreamStorage } from '../../packages/m-charts/src/m-parallel-webgpu/adapters/streamStorage.ts';

const origin = 1_766_000_000_123_456_789n;
const ROWS = 9_000;
const list = <T>(create: (row: number) => T) => Array.from({ length: ROWS }, (_, row) => create(row));
const epochs = list((row) => origin + BigInt(row * 37 % ROWS) * 1_000_003n);
const domain = { max: 1, min: 0, span: 1 };
const filter = (value: string): Pick<ClientDataViewState, 'filters'> => ({ filters: [{ id: 'late', predicate: { field: 'time', op: 'gt', value } }] });
const countRows = (mask: Uint32Array, rowCount: number) => Array.from({ length: rowCount }, (_, row) => mask[row >>> 5]! >>> (row & 31) & 1).reduce((sum, bit) => sum + bit, 0);

// The numbers and exact times of an axis do not depend on the type of its column.
{
  const columns: Record<string, readonly (bigint | null)[]> = {
    'a few missing': epochs.map((epoch, row) => row % 7 === 0 ? null : epoch),
    'all missing': epochs.map(() => null),
    'beyond 64 bits': epochs.map((epoch, row) => row === 5 ? 2n ** 63n : epoch),
    complete: epochs,
    'one time': epochs.map(() => origin),
    'the first 64-bit number': epochs.map((epoch, row) => row === 5 ? -(2n ** 63n) : epoch),
  };
  for (const [name, exact] of Object.entries(columns)) {
    const first = exact.find((epoch) => epoch !== null) ?? null;
    const values = exact.map((epoch) => epoch === null ? NaN : Number(epoch - first!) / 1_000_000);
    const inputs: Record<string, unknown> = {
      bigints: exact, texts: exact.map((epoch) => epoch?.toString() ?? undefined),
      ...(!exact.includes(null) && !exact.includes(2n ** 63n) && { BigInt64Array: BigInt64Array.from(exact as bigint[]) }),
    };
    for (const [type, input] of Object.entries(inputs)) for (const create of [createParallelFastBuffers, createParallelWebgpuBuffers]) {
      const label = `${name}, ${type}, ${create.name}`;
      const time = input instanceof BigInt64Array ? input.slice() : input;
      const buffers = create({ axes: [{ key: 'time', kind: 'datetime-ns' }], axisOrder: ['time'], ids: { length: ROWS } as unknown as string[], valuesByAxis: { time } } as ParallelFastColumns);
      const raw = buffers.rawValuesByAxis.time!;
      if (time instanceof BigInt64Array) time.fill(1n);
      const metadata = buffers.axisMetadataByAxis!.time!;
      assert.ok(metadata.kind === 'datetime-ns');
      assert.equal(metadata.datetimeOriginNsBigInt, first ?? 0n, label);
      assert.equal(buffers.missingValueCountByAxis.time, exact.filter((epoch) => epoch === null).length, label);
      const finite = values.filter(Number.isFinite);
      assert.deepEqual(metadata.domain, finite.length === 0 ? { max: 0, min: 0 } : { max: Math.max(...finite), min: Math.min(...finite) }, label);
      for (let row = 0; row < ROWS; row += 1) {
        assert.ok(Object.is(raw[row], raw instanceof Float32Array ? Math.fround(values[row]!) : values[row]), `${label}: ${raw[row]} instead of ${values[row]} in row ${row}`);
      }
      assert.ok(Array.isArray(metadata.epochNsValues));
      assert.deepEqual(structuredClone(metadata).epochNsValues, exact.map((epoch) => epoch?.toString()), `${label}: somebody can copy the times`);
      const { datasetVersion, fields } = createParallelClientDataSet({ buffers, fingerprint: true });
      const asList = createClientDataFingerprint({ fields: { time: { kind: 'datetime-ns', values: exact } }, rowCount: ROWS }, buffers.ids);
      assert.equal(datasetVersion, asList, `${label}: saved views still belong to the data`);
      assert.equal(fields.time!.values.length, ROWS);
      const view = createParallelClientDataView({ buffers, state: filter(String(origin + 5_000_015n)) });
      const evaluation = evaluateParallelClientView({ view }, buffers);
      assert.equal(evaluation.metrics.activeRowCount, exact.filter((epoch) => epoch !== null && epoch > origin + 5_000_015n).length, label);
      assert.equal(evaluation.buffers.rawValuesByAxis.time, raw, 'a view without other times keeps the axis');
      const shown = evaluation.buffers.axisMetadataByAxis!.time!;
      assert.deepEqual(structuredClone(shown), structuredClone({ ...metadata, domain: shown.domain }), label);
      for (const row of [0, 5, 8]) assert.equal(formatParallelFastAxisValue(shown, raw[row]!, row), formatParallelFastAxisValue({ ...metadata }, raw[row]!, row), label);
      for (const row of [0, 5, 8]) assert.equal(evaluation.fields.time!.values[row], exact[row], label);
    }
  }
  const create = (time: ParallelFastColumns['valuesByAxis'][string]) =>
    createParallelFastBuffers({ axes: [{ key: 'time', kind: 'datetime-ns' }], axisOrder: ['time'], ids: ['a', 'b'], valuesByAxis: { time } });
  assert.throws(() => create(Float64Array.of(1, NaN)), /at row 1 must be datetime-ns/u);
  assert.throws(() => create(['1', 'x']), /at row 1 must be datetime-ns/u);
  // Parts of a nanosecond do not count.
  for (const [value, time] of [[-1.5, '-1'], [2 ** 40 + 0.5, String(2 ** 40)], [-(2 ** 40) - 0.5, String(-(2 ** 40))], [2 ** 62, String(2n ** 62n)], [1e19, '10000000000000000000']] as const) {
    const metadata = create(Float64Array.of(value, 0)).axisMetadataByAxis!.time!;
    assert.deepEqual([...metadata.kind === 'datetime-ns' ? metadata.epochNsValues : []], [time, '0']);
  }
}

// All batches of a stream count from the same time, and share their categories.
for (const [type, readTimes] of Object.entries({
  BigInt64Array: (from: number, to: number) => BigInt64Array.from(epochs.slice(from, to)),
  Float64Array: (from: number, to: number) => Float64Array.from(epochs.slice(from, to), Number),
})) {
  const kinds = Float64Array.from(list((row) => 7 - Math.floor(row / 1_500)));
  const read = (from: number, to: number) => ({
    axes: [{ key: 'time', kind: 'datetime-ns' as const }, { key: 'kind', kind: 'categorical' as const }],
    axisOrder: ['time', 'kind'], ids: { length: to - from } as unknown as string[], valuesByAxis: { kind: kinds.slice(from, to), time: readTimes(from, to) },
  }) as unknown as ParallelFastColumns;
  const storage = new ParallelStreamStorage({ columns: read(0, 1_000) }, { batches: [] as never, domainsByAxis: { kind: domain, time: { max: 9_000, min: 0, span: 9_000 } } });
  const readFields = () => createParallelClientDataSet({ buffers: storage.getBuffers() }).fields;
  const late = String(origin + 5_000_000_000n);
  const state: Pick<ClientDataViewState, 'filters'> = { filters: [...filter(late).filters, { id: 'kind', predicate: { field: 'kind', op: 'in', values: ['5', '2'] } }] };
  const view = createClientDataView({ dataset: { fields: readFields(), rowCount: 1_000 }, state });
  view.evaluate();
  while (storage.count < ROWS) {
    storage.append({ columns: read(storage.count, storage.count + 1_000) });
    const { count } = storage;
    const buffers = storage.getBuffers();
    const complete = createParallelWebgpuBuffers(read(0, count), { trustedEncodedTypedColumns: true });
    for (const axis of ['time', 'kind']) {
      const [own, expected] = [buffers, complete].map((all) => all.axisMetadataByAxis![axis]!);
      assert.deepEqual([...buffers.rawValuesByAxis[axis] as Float32Array], [...complete.rawValuesByAxis[axis] as Float32Array], `${type}: ${axis}`);
      if (own!.kind === 'categorical' && expected!.kind === 'categorical') assert.deepEqual(own.categories, expected.categories);
      if (own!.kind === 'datetime-ns' && expected!.kind === 'datetime-ns') {
        assert.equal(own.datetimeOriginNs, expected.datetimeOriginNs);
        assert.deepEqual([...own.epochNsValues], [...expected.epochNsValues]);
      }
    }
    const evaluation = appendClientViewRows(view, readFields(), count);
    const isShown = Array.from(readTimes(0, count), (time, row) => BigInt(time) > BigInt(late) && [5, 2].includes(kinds[row]!));
    assert.equal(evaluation.metrics.activeRowCount, isShown.filter(Boolean).length, `${type}: ${count} rows`);
    assert.equal(countRows(evaluation.activeMask, count), evaluation.metrics.activeRowCount);
    assert.equal(evaluateParallelClientView({ view }, buffers).buffers.rawValuesByAxis.time, buffers.rawValuesByAxis.time);
  }
}

// Codes get their names from any batch, also after their first rows. Buffers of earlier batches stay as they are.
for (const Type of [Uint8Array, Int8Array, Int16Array, Int32Array, Float32Array, Float64Array]) {
  const batches: readonly (readonly [codes: readonly number[], names?: readonly string[]])[] = [[[0, 1, 0], ['a', 'b']], [[2, 2, 1], ['a', 'b', 'c']], [[3, 0]], [[3, 4], ['d', 'e']]];
  const read = ([codes, names]: typeof batches[number]) => ({ columns: {
    axes: [{ categories: names?.map((value, order) => ({ label: value.toUpperCase(), order, value })), key: 'kind', kind: 'categorical' as const }], axisOrder: ['kind'],
    ids: codes.map(String), valuesByAxis: { kind: Type.from(codes) },
  } }) as unknown as ConstructorParameters<typeof ParallelStreamStorage>[0];
  const storage = new ParallelStreamStorage(read(batches[0]!), { batches: [] as never, domainsByAxis: { kind: { max: 4.5, min: -0.5, span: 5 } } });
  const readCategories = () => {
    const metadata = storage.getBuffers().axisMetadataByAxis!.kind!;
    assert.ok(metadata.kind === 'categorical');
    return metadata.categories;
  };
  const readFields = () => createParallelClientDataSet({ buffers: storage.getBuffers() }).fields;
  const view = createClientDataView({ dataset: { fields: readFields(), rowCount: 3 }, state: { filters: [{ id: 'kind', predicate: { field: 'kind', op: 'in', values: ['c', 'd'] } }] } });
  const first = readCategories();
  const counts = [view.evaluate(), ...batches.slice(1).map((batch) => {
    storage.append(read(batch));
    return appendClientViewRows(view, readFields(), storage.count);
  })].map(({ metrics }) => metrics.activeRowCount);
  assert.deepEqual(counts, [0, 2, 2, 4]);
  assert.deepEqual(readCategories().map(({ encoded, label, value }) => [encoded, label, value]), ['a', 'b', 'c', 'd', 'e'].map((value, encoded) => [encoded, value.toUpperCase(), value]));
  assert.equal(first.length, 2);
  assert.deepEqual(Array.from({ length: storage.count }, (_, row) => storage.getBuffers().rawValuesByAxis.kind![row]), batches.flatMap(([codes]) => codes));
  assert.equal(formatParallelFastAxisValue(storage.getBuffers().axisMetadataByAxis!.kind!, 2, 3), 'C');
}

// An empty list says that the names come later. Until then a chart shows the numbers.
for (const Type of [Uint8Array, Int8Array, Int16Array, Int32Array, Float32Array, Float64Array]) {
  for (const names of [['a', 'b'], ['1', '0']]) {
    const read = (codes: readonly number[], categories: readonly string[]) => ({ columns: {
      axes: [{ categories: categories.map((value) => ({ value })), key: 'kind', kind: 'categorical' as const }], axisOrder: ['kind'], ids: codes.map(String), valuesByAxis: { kind: Type.from(codes) },
    } }) as unknown as ConstructorParameters<typeof ParallelStreamStorage>[0];
    const storage = new ParallelStreamStorage(read([1, 0], []), { batches: [] as never, domainsByAxis: { kind: { max: 1.5, min: -0.5, span: 2 } } });
    const readLabels = () => {
      const { axisMetadataByAxis, rawValuesByAxis } = storage.getBuffers();
      return Array.from({ length: storage.count }, (_, row) => formatParallelFastAxisValue(axisMetadataByAxis!.kind!, rawValuesByAxis.kind![row]!, row));
    };
    assert.deepEqual(readLabels(), ['1', '0']);
    storage.append(read([0, 1], names));
    assert.deepEqual(readLabels(), [names[1], names[0], names[0], names[1]], `${Type.name} ${names.join()}`);
  }
}

// Without a list, numbers are the names in every batch, not only in the first one.
for (const Type of [Uint8Array, Int8Array, Uint16Array, Int32Array, Float32Array, Float64Array]) {
  const read = (names: readonly number[]) => ({ columns: {
    axes: [{ key: 'kind', kind: 'categorical' as const }], axisOrder: ['kind'], ids: names.map(String), valuesByAxis: { kind: Type.from(names) },
  } }) as unknown as ConstructorParameters<typeof ParallelStreamStorage>[0];
  const readNumbers = (batches: readonly (readonly number[])[]) => {
    const storage = new ParallelStreamStorage(read(batches[0]!), { batches: [] as never, domainsByAxis: { kind: { max: 2.5, min: -0.5, span: 3 } } });
    for (const batch of batches.slice(1)) storage.append(read(batch));
    const { axisMetadataByAxis, rawValuesByAxis } = storage.getBuffers();
    return Array.from({ length: storage.count }, (_, row) => [rawValuesByAxis.kind![row], formatParallelFastAxisValue(axisMetadataByAxis!.kind!, rawValuesByAxis.kind![row]!, row)]);
  };
  const expected = [[0, '1'], [1, '0'], [0, '1'], [1, '0'], [2, '2'], [0, '1']];
  assert.deepEqual(readNumbers([[1, 0, 1, 0, 2, 1]]), expected, Type.name);
  assert.deepEqual(readNumbers([[1, 0], [1, 0], [2, 1]]), expected, Type.name);
}

// Batches with the same list of names do not go through it again, unless it got longer.
{
  let reads = 0;
  const names = [{ get value() { reads += 1; return 'a'; } }, { value: 'b' }];
  const read = (codes: readonly number[]) => ({ columns: {
    axes: [{ categories: names, key: 'kind', kind: 'categorical' as const }], axisOrder: ['kind'], ids: codes.map(String), valuesByAxis: { kind: Uint8Array.from(codes) },
  } }) as unknown as ConstructorParameters<typeof ParallelStreamStorage>[0];
  const storage = new ParallelStreamStorage(read([0, 1]), { batches: [] as never, domainsByAxis: { kind: { max: 2.5, min: -0.5, span: 3 } } });
  const readNames = () => {
    const metadata = storage.getBuffers().axisMetadataByAxis!.kind!;
    return metadata.kind === 'categorical' && metadata.categories.map(({ value }) => value);
  };
  const before = reads;
  storage.append(read([1, 0]));
  assert.equal(reads, before);
  names.push({ value: 'c' });
  storage.append(read([2]));
  assert.deepEqual(readNames(), ['a', 'b', 'c']);
}

// Filters and axes take the times with gaps as the chart has them.
{
  const values = Array.from({ length: KERNEL_ROWS + 5 }, (_, row) => row % 7 === 3 ? null : origin + BigInt(row));
  const buffers = createParallelFastBuffers({ axes: [{ key: 'time', kind: 'datetime-ns' }], axisOrder: ['time'], ids: { length: values.length } as unknown as string[], valuesByAxis: { time: values as never } });
  const field = createParallelClientDataSet({ buffers }).fields.time!;
  assert.equal(getExactTimes(field, createColumnCache())?.epochs, getAxisTimes(buffers.axisMetadataByAxis!.time)?.epochs);
  values.forEach((value, row) => { assert.ok(Object.is(buffers.rawValuesByAxis.time![row], value === null ? NaN : row / 1_000_000) || value !== null && buffers.rawValuesByAxis.time instanceof Float32Array); });
}

// Times beyond 64 bits stay exact as well.
{
  const read = (times: readonly number[]) => ({ columns: {
    axes: [{ key: 'time', kind: 'datetime-ns' as const }], axisOrder: ['time'], ids: times.map(String), valuesByAxis: { time: Float64Array.from(times) },
  } });
  const storage = new ParallelStreamStorage(read([1e15, 2e15]), { batches: [] as never, domainsByAxis: { time: domain } });
  storage.append(read([1e19]));
  storage.append(read([3e15]));
  const { values } = createParallelClientDataSet({ buffers: storage.getBuffers() }).fields.time!;
  assert.deepEqual(Array.from({ length: 4 }, (_, row) => values[row]), [10n ** 15n, 2n * 10n ** 15n, 10n ** 19n, 3n * 10n ** 15n]);
}

// A formula can turn times into numbers. The axis says nothing about times then.
{
  const buffers = createParallelFastBuffers({
    axes: [{ key: 'time', kind: 'datetime-ns', label: 'Start', unit: 's' }], axisOrder: ['time'], ids: { length: ROWS } as unknown as string[], valuesByAxis: { time: epochs.map(String) },
  });
  const view = createParallelClientDataView({ buffers, state: { transformations: [{ factor: 1e-9, id: 'seconds', input: 'time', offset: 0, op: 'affine', output: 'seconds' }] } });
  const { axisMetadataByAxis } = evaluateParallelClientView({ fieldByAxis: { time: 'seconds' }, view }, buffers).buffers;
  const { domain: { max, min }, ...metadata } = axisMetadataByAxis!.time!;
  assert.deepEqual({ ...metadata }, { key: 'time', kind: 'numeric', label: 'Start', source: buffers.axisMetadataByAxis!.time!.source, unit: 's' });
  assert.ok(min >= 1.7e9 && max > min);
}

console.log('parallel axis times: ok');
