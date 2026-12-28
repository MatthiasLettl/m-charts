import assert from 'node:assert/strict';

import { createParallelBatchBuffers } from '../../packages/m-charts/src/m-parallel/core/buffers.ts';
import {
  createParallelWebgpuBuffers,
  selectParallelRecordIdsByBrushes,
  type ParallelFastColumns,
} from '../../packages/m-charts/src/m-parallel-webgpu/index.ts';

const count = 1_001;
const timestamp = new Float32Array(count);
const phase = new Uint8Array(count);
const accepted = new Uint8Array(count);
const signal = new Float32Array(count);
const color = new Uint8Array(count * 4);
for (let index = 0; index < count; index += 1) {
  timestamp[index] = index / (count - 1);
  phase[index] = index % 4;
  accepted[index] = index % 2;
  signal[index] = index * 0.25;
  color[index * 4] = index % 256;
  color[index * 4 + 3] = 255;
}
const columns: ParallelFastColumns = {
  axes: [
    { key: 'timestamp', kind: 'numeric' },
    {
      categories: [0, 1, 2, 3].map((value) => ({ value })),
      key: 'phase',
      kind: 'categorical',
    },
    { key: 'accepted', kind: 'boolean' },
    { key: 'signal', kind: 'numeric' },
  ],
  axisOrder: ['timestamp', 'phase', 'accepted', 'signal'],
  color,
  colorFormat: 'rgba8',
  ids: { length: count } as readonly string[],
  valuesByAxis: { accepted, phase, signal, timestamp },
};

const buffers = createParallelWebgpuBuffers(columns);

assert.equal(buffers.lineSeriesBuffers.sampleCount, 0);
assert.strictEqual(buffers.rawValuesByAxis.timestamp, timestamp);
assert.strictEqual(buffers.rawValuesByAxis.phase, phase);
assert.strictEqual(buffers.rawValuesByAxis.accepted, accepted);
assert.strictEqual(buffers.rawValuesByAxis.signal, signal);
assert.equal(buffers.normalizedValuesDerivedFromRaw, true);
assert.equal(buffers.normalizedValuesByAxis.timestamp.length, 0);
assert.equal(buffers.normalizedValuesByAxis.phase.length, 0);
assert.strictEqual(buffers.styleBuffers?.color, color);
assert.equal(buffers.styleBuffers?.opacity.length, 0);

const packedData = {
  async *createPages() {
    yield {
      count,
      densityStyles: new Uint32Array(Math.ceil(count / 2)),
      start: 0,
      values: new Uint32Array(Math.ceil((count * 4) / 2)),
    };
  },
};
const prepared = createParallelWebgpuBuffers(columns, {
  packedData,
  preparedDomainsByAxis: {
    accepted: { max: 1.5, min: -0.5, span: 2 },
    phase: { max: 3.5, min: -0.5, span: 4 },
    signal: { max: 999, min: -1, span: 1_000 },
    timestamp: { max: 1, min: 0, span: 1 },
  },
  preparedMissingValueCountByAxis: {
    accepted: 0,
    phase: 0,
    signal: 7,
    timestamp: 0,
  },
  trustedEncodedTypedColumns: true,
});
assert.strictEqual(prepared.webgpuPackedData, packedData);
assert.deepEqual(prepared.domainsByAxis.signal, { max: 999, min: -1, span: 1_000 });
assert.equal(prepared.missingValueCountByAxis?.signal, 7);

// Batches of a stream come with their domains, and in any kind of array.
const batch = createParallelWebgpuBuffers({
  axes: [{ key: 'double', kind: 'numeric' }, { key: 'list', kind: 'numeric' }, {
    categories: [{ value: 'low' }, { value: 'high' }], key: 'level', kind: 'categorical',
  }],
  axisOrder: ['double', 'list', 'level'],
  ids: ['a', 'b', 'c'],
  valuesByAxis: { double: new Float64Array([0.25, 0.5, Number.NaN]), level: ['high', 'low', 'high'], list: [1, null, 3] },
}, {
  preparedDomainsByAxis: {
    double: { max: 1, min: 0, span: 1 }, level: { max: 1.5, min: -0.5, span: 2 }, list: { max: 4, min: 0, span: 4 },
  },
  trustedEncodedTypedColumns: true,
});
assert.deepEqual([...batch.rawValuesByAxis.double!], [0.25, 0.5, Number.NaN]);
assert.deepEqual([...batch.rawValuesByAxis.list!], [1, Number.NaN, 3]);
assert.deepEqual([...batch.rawValuesByAxis.level!], [1, 0, 1]);

// Trusted codes keep their numbers in every kind of array and bring no names of their own, unless the names are numbers.
for (const Type of [Uint8Array, Uint16Array, Uint32Array, Int8Array, Int16Array, Int32Array, Float32Array, Float64Array]) {
  const read = (names: readonly string[], codes: readonly number[], isPrepared: boolean) => {
    const { axisMetadataByAxis, domainsByAxis, rawValuesByAxis } = createParallelWebgpuBuffers({
      axes: [{ categories: names.map((value) => ({ value })), key: 'level', kind: 'categorical' }], axisOrder: ['level'], ids: codes.map(String), valuesByAxis: { level: Type.from(codes) },
    }, { ...isPrepared && { preparedDomainsByAxis: { level: { max: 2.5, min: -0.5, span: 3 } } }, trustedEncodedTypedColumns: true });
    const metadata = axisMetadataByAxis!.level!;
    assert.ok(metadata.kind === 'categorical');
    return [Array.from(rawValuesByAxis.level!), metadata.categories.map(({ value }) => value), domainsByAxis.level!.max];
  };
  for (const isPrepared of [false, true]) {
    assert.deepEqual(read(['low', 'mid', 'high'], [2, 0, 1, 2], isPrepared), [[2, 0, 1, 2], ['low', 'mid', 'high'], 2.5]);
    assert.deepEqual(read(['0', '1', '2'], [2, 0, 1, 2], isPrepared), [[2, 0, 1, 2], ['0', '1', '2'], 2.5]);
  }
  for (const isPrepared of [false, true]) assert.deepEqual(read(['low'], [2, 0], isPrepared), [[2, 0], ['low'], 2.5]);
  if (['Int8Array', 'Int16Array', 'Int32Array', 'Float64Array'].includes(Type.name)) assert.deepEqual(read(['10', '20'], [20, 10], false), [[1, 0], ['10', '20'], 1.5]);
}

// Without names, the numbers themselves become the names, and each number belongs to its name.
for (const compactTypedColumns of [false, true]) {
  const codes = Uint8Array.of(0, 2, 1, 2);
  const { axisMetadataByAxis, rawValuesByAxis } = createParallelWebgpuBuffers({
    axes: [{ categories: [], key: 'level', kind: 'categorical' }], axisOrder: ['level'], ids: ['a', 'b', 'c', 'd'], valuesByAxis: { level: codes },
  }, { compactTypedColumns, trustedEncodedTypedColumns: true });
  const metadata = axisMetadataByAxis!.level!;
  assert.ok(metadata.kind === 'categorical');
  assert.deepEqual(Array.from(rawValuesByAxis.level!, (code) => metadata.categories.find(({ encoded }) => encoded === code)?.value), [...codes].map(String));
}

// Codes of a stream have their places on the axis before their names arrive.
for (const preparedDomainsByAxis of [undefined, { level: { max: 1.5, min: -0.5, span: 2 } }]) {
  const encoders: Parameters<typeof createParallelBatchBuffers>[2] = new Map();
  const read = (names: readonly string[], codes: readonly number[]) => createParallelBatchBuffers({
    axes: [{ categories: names.map((value) => ({ value })), key: 'level', kind: 'categorical' }], axisOrder: ['level'], ids: codes.map(String), valuesByAxis: { level: Uint8Array.from(codes) },
  }, { preparedDomainsByAxis, trustedEncodedTypedColumns: true }, encoders).domainsByAxis.level;
  if (!preparedDomainsByAxis) assert.deepEqual(read([], []), { max: 0, min: 0, span: 0 });
  assert.deepEqual(read([], [1, 0]), { max: 1.5, min: -0.5, span: 2 });
  assert.deepEqual(read(['off', 'on'], [0, 0]), { max: 1.5, min: -0.5, span: 2 });
}

// Trusted booleans are only read once, and other numbers are still an error.
for (const Type of [Uint8Array, Float32Array]) {
  const read = (values: readonly number[]) => createParallelWebgpuBuffers({
    axes: [{ key: 'flag', kind: 'boolean' }], axisOrder: ['flag'], ids: values.map(String), valuesByAxis: { flag: Type.from(values) },
  }, { compactTypedColumns: true, trustedEncodedTypedColumns: true });
  const { domainsByAxis, missingValueCountByAxis, rawValuesByAxis } = read([1, 0, 0]);
  assert.deepEqual([[...rawValuesByAxis.flag!], domainsByAxis.flag, missingValueCountByAxis.flag], [[1, 0, 0], { max: 1.5, min: -0.5, span: 2 }, 0]);
  assert.throws(() => read([1, 0, 2]), /row 2 must be boolean/u);
}

const selected = selectParallelRecordIdsByBrushes(buffers, {
  accepted: { min: 1, max: 1 },
  phase: { min: 2, max: 2 },
});
assert.equal(selected.selectedCount, 0);
const matching = selectParallelRecordIdsByBrushes(buffers, {
  accepted: { min: 0, max: 0 },
  phase: { min: 2, max: 2 },
});
assert.ok(matching.selectedCount > 0);
for (const sourceIndex of matching.sourceIndices) {
  assert.equal(accepted[sourceIndex], 0);
  assert.equal(phase[sourceIndex], 2);
}

console.log('parallel WebGPU compact buffer tests passed');
