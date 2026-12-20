import assert from 'node:assert/strict';

import {
  createFastScatterJsonRecordBatchSource,
  createFastScatterWebgpuStreamingPlot,
  createFastScatterWebgpuStreamSourceFromRecordBatches,
  encodeFastScatterSchemaRows,
  loadFastScatterRecordBatchSource,
  streamFastScatterJsonRecordBatches,
  type FastScatterDatasetSchema,
  type FastScatterEncodedSchemaColumns,
  type FastScatterWebgpuStreamSource,
} from '../../packages/m-charts/src/m-scatter-webgpu/index.ts';

const schema: FastScatterDatasetSchema = {
  version: 1,
  columns: [
    { key: 'id', role: 'id' },
    { axisType: 'numeric', key: 'x', role: 'x' },
    { axisType: 'numeric', key: 'value', role: 'y' },
    { key: 'color', role: 'style' },
    { key: 'opacity', role: 'style' },
    { key: 'rotation', role: 'style', unit: 'deg' },
    { key: 'size', role: 'style' },
    { key: 'shape', role: 'style' },
  ],
  plots: [{ id: 'value', y: { column: 'value' } }],
  x: { column: 'x' },
};

const records = [
  { id: 'one', x: 1, value: 4, color: '#112233', opacity: 0.5, rotation: 90, size: 3, shape: 'circle' },
  { id: 'two', x: 2, value: 5, color: '#445566', opacity: 0.6, rotation: 180, size: 4, shape: 'triangle' },
  { id: 'three', x: 3, value: 6, color: '#778899', opacity: 0.7, rotation: 270, size: 5, shape: 'arrow' },
];
const json = JSON.stringify({
  metadata: { count: records.length, label: '"records":[] and brace } in string', records: [] },
  records,
});

const parsedBatches = [];
for await (const batch of streamFastScatterJsonRecordBatches(createChunkedStream(json, 7), 2)) {
  parsedBatches.push(batch);
}
assert.deepEqual(parsedBatches.map((batch) => batch.length), [2, 1]);
assert.deepEqual(parsedBatches.flat(), records);

const progress: number[] = [];
const source = createFastScatterJsonRecordBatchSource(createChunkedStream(json, 5), {
  batchSize: 2,
  count: records.length,
  schema,
});
const loaded = await loadFastScatterRecordBatchSource(source, {
  onProgress: ({ loadedCount }) => progress.push(loadedCount),
});
assert.deepEqual(progress, [2, 3]);
assert.deepEqual(Array.from(loaded.columns.x), [1, 2, 3]);
assert.deepEqual(Array.from(loaded.columns.y.value ?? []), [4, 5, 6]);
assert.deepEqual(loaded.columns.ids, ['one', 'two', 'three']);
assert.deepEqual(Array.from(loaded.columns.color ?? []), [
  0x11, 0x22, 0x33, 0xff,
  0x44, 0x55, 0x66, 0xff,
  0x77, 0x88, 0x99, 0xff,
]);
assert.deepEqual(loaded.spec.plots, [{ id: 'value', label: 'value', yKey: 'value' }]);

const compact = await loadFastScatterRecordBatchSource(
  createFastScatterJsonRecordBatchSource(createChunkedStream(json, 11), {
    batchSize: 1,
    count: records.length,
    idAt: (index) => records[index]!.id,
    schema,
  }),
);
assert.equal(compact.columns.y.value instanceof Float32Array, true);
assert.equal(compact.columns.ids[2], 'three');
assert.deepEqual([...compact.columns.ids], ['one', 'two', 'three']);
assert.deepEqual(compact.columns.ids.map((id) => id.toUpperCase()), ['ONE', 'TWO', 'THREE']);
assert.equal(JSON.stringify(compact.columns.ids), '["one","two","three"]');
assert.equal(compact.columns.rotationDegrees, undefined);
assert.equal(compact.columns.rotation, compact.columns.rotationRadians);

let streamCancelled = false;
const cancelledIterator = streamFastScatterJsonRecordBatches(
  new ReadableStream<Uint8Array>({
    cancel() {
      streamCancelled = true;
    },
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"records":[{"id":"one"}]}'));
    },
  }),
  1,
);
assert.equal((await cancelledIterator.next()).done, false);
await cancelledIterator.return(undefined);
assert.equal(streamCancelled, true);

// A transport can keep the connection open after the array ends or parsing
// fails. Its cleanup must not delay the result or hide the parse error.
for (const valid of [true, false]) {
  let cancelled = 0;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(valid ? json : '{"records":[x'));
    },
    cancel() {
      cancelled++;
      return new Promise<void>(() => {});
    },
  });
  const batches = streamFastScatterJsonRecordBatches(body);
  if (valid) {
    assert.deepEqual((await batches.next()).value, records);
    assert.equal((await batches.next()).done, true);
  } else {
    await assert.rejects(batches.next(), /Unexpected token/);
  }
  assert.equal((await batches.return(undefined)).done, true);
  assert.equal(body.locked, false);
  assert.equal(cancelled, 1);
}

// Neither the JSON parser nor the live encoder can finish a stalled next()
// unless cancellation reaches the underlying reader.
for (const mode of ['live', 'load', 'iterator', 'throw'] as const) {
  let cancelled = 0;
  let stalled!: () => void;
  const waiting = new Promise<void>((resolve) => { stalled = resolve; });
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"records":['));
    },
    pull() { stalled(); },
    cancel() {
      cancelled++;
      throw new Error('Reader cleanup must not mask cancellation');
    },
  }, { highWaterMark: 0 });
  const controller = new AbortController();
  const source = createFastScatterJsonRecordBatchSource(body, { schema, count: 1 });
  assert.equal(body.locked, false);
  const iterator = source.batches[Symbol.asyncIterator]();
  const pending = mode === 'live'
    ? createFastScatterWebgpuStreamingPlot({} as HTMLElement, {
        dataSource: createFastScatterWebgpuStreamSourceFromRecordBatches(source),
        signal: controller.signal, mode: 'select', axisMode: 'xy',
      })
    : mode === 'load'
      ? loadFastScatterRecordBatchSource(source, { signal: controller.signal })
      : iterator.next();
  await waiting;
  assert.equal(body.locked, true);
  const reason = new Error('stop waiting');
  const outcome = mode === 'iterator' || mode === 'throw'
    ? pending.then((result) => assert.ok('done' in result && result.done))
    : assert.rejects(pending, (error) => error === reason);
  if (mode === 'throw') await assert.rejects(iterator.throw!(reason), (error) => error === reason);
  else if (mode === 'iterator') await iterator.return!();
  else controller.abort(reason);
  await outcome;
  assert.equal(cancelled, 1, mode);
  assert.equal(body.locked, false, mode);
}

const liveSource = createFastScatterWebgpuStreamSourceFromRecordBatches({
  batches: (async function* () {
    yield records.slice(0, 1);
    yield records.slice(1);
  })(),
  count: records.length,
  idAt: (index) => `live-${index}`,
  schema,
});
// Untyped JavaScript consumers can also supply sync iterables to for-await.
const syncSource = { ...source, batches: [records] as unknown as typeof source.batches };
const syncLoaded = await loadFastScatterRecordBatchSource(syncSource, { signal: new AbortController().signal });
assert.deepEqual([...syncLoaded.columns.x], [1, 2, 3]);
const syncLive = createFastScatterWebgpuStreamSourceFromRecordBatches(syncSource);
const syncValues = [];
for await (const batch of syncLive.batches) syncValues.push(...batch.columns.x);
assert.deepEqual(syncValues, [1, 2, 3]);

assert.equal(liveSource.expectedCount, records.length);
const liveBatches = [];
for await (const batch of liveSource.batches) liveBatches.push(batch.columns);
assert.deepEqual(liveBatches.map((columns) => columns.x.length), [1, 2]);
assert.deepEqual(liveBatches.flatMap((columns) => [...columns.ids]), [
  'live-0',
  'live-1',
  'live-2',
]);
assert.deepEqual(Array.from(liveBatches[1]!.sourceIndex ?? []), [1, 2]);
assert.equal(liveBatches[0]!.y.value instanceof Float32Array, true);
// A live record batch shares the encoding, but its bounds must describe its
// own data. A singleton's display padding is not an observed range.
const liveAxes = liveBatches.map((batch) => (batch as FastScatterEncodedSchemaColumns).axisByColumn);
assert.deepEqual(liveAxes.map((axes) => axes.x!.domain), [{ min: 1, max: 1 }, { min: 2, max: 3 }]);
assert.deepEqual(liveAxes.map((axes) => axes.value!.domain), [{ min: 4, max: 4 }, { min: 5, max: 6 }]);

const unknownCountSource: FastScatterWebgpuStreamSource = {
  batches: (async function* () {
    yield { columns: liveBatches[0]! };
  })(),
  spec: liveSource.spec,
};
assert.equal(unknownCountSource.expectedCount, undefined);

const unknownCountRecordSource = createFastScatterWebgpuStreamSourceFromRecordBatches(
  createFastScatterJsonRecordBatchSource(createChunkedStream(json, 6), {
    batchSize: 2,
    schema,
  }),
);
assert.equal(unknownCountRecordSource.expectedCount, undefined);
const unknownCountRecordBatches = [];
for await (const batch of unknownCountRecordSource.batches) {
  unknownCountRecordBatches.push(...batch.columns.x);
}
assert.deepEqual(unknownCountRecordBatches, [1, 2, 3]);

const datetimeSchema: FastScatterDatasetSchema = {
  version: 1,
  columns: [
    { key: 'id', role: 'id' },
    { axisType: 'datetime-ns', key: 'timestampNs', role: 'x' },
    { axisType: 'numeric', key: 'value', role: 'y' },
  ],
  plots: [{ id: 'value', y: { column: 'value' } }],
  x: { column: 'timestampNs' },
};
const datetimeRecords = [
  { id: 'a', timestampNs: '1717200000000000000', value: 1 },
  { id: 'b', timestampNs: '1717200001000000000', value: 2 },
  { id: 'c', timestampNs: '1717200002000000000', value: 3 },
];
const datetimeLoaded = await loadFastScatterRecordBatchSource({
  batches: (async function* () {
    yield datetimeRecords.slice(0, 2);
    yield datetimeRecords.slice(2);
  })(),
  count: datetimeRecords.length,
  schema: datetimeSchema,
});
assert.deepEqual(Array.from(datetimeLoaded.columns.x), [0, 1000, 2000]);
const datetimeAxis = (
  datetimeLoaded.columns as typeof datetimeLoaded.columns & {
    axisByColumn: Record<string, { epochNsValues: readonly string[] }>;
  }
).axisByColumn.timestampNs;
assert.equal(datetimeAxis?.epochNsValues[2], datetimeRecords[2]!.timestampNs);

const liveDatetimeSource = createFastScatterWebgpuStreamSourceFromRecordBatches({
  batches: (async function* () {
    yield datetimeRecords.slice(0, 2);
    yield datetimeRecords.slice(2);
  })(),
  count: datetimeRecords.length,
  schema: datetimeSchema,
});
const liveDatetimeBatches = [];
for await (const batch of liveDatetimeSource.batches) {
  liveDatetimeBatches.push(batch.columns);
}
assert.deepEqual(Array.from(liveDatetimeBatches[0]!.x), [0, 1000]);
assert.deepEqual(Array.from(liveDatetimeBatches[1]!.x), [2000]);
const lastAxis = (liveDatetimeBatches[1] as FastScatterEncodedSchemaColumns).axisByColumn.timestampNs!;
assert.deepEqual(lastAxis.domain, { min: 2000, max: 2000 });
assert.ok(lastAxis.kind === 'datetime-ns');
assert.equal(lastAxis.epochNsValues[0], datetimeRecords[2]!.timestampNs);

// Category and datetime encoding must be independent of record page boundaries.
// This also covers a timestamp of zero and rows without an explicit ID.
const mixedSchema: FastScatterDatasetSchema = {
  version: 1,
  columns: [
    { key: 'id', role: 'id' },
    { key: 'region', axisType: 'categorical', role: 'x' },
    { key: 'room', axisType: 'categorical', role: 'y', categories: [
      { value: 'A', label: 'Alpha', order: 2 }, { value: 'B', label: 'Beta', order: 1 },
    ] },
    { key: 't', axisType: 'datetime-ns', role: 'y' },
    { key: 'z', axisType: 'datetime-ns', role: 'y' },
  ],
  x: { column: 'region' },
  plots: ['room', 't', 'z'].map((column) => ({ id: column, y: { column } })),
};
const mixedRows = [
  { region: 'North', t: null, z: '0', room: 'A' },
  { region: 'South', t: '1717200000000000001', z: null, room: 'C', id: 'named' },
  { region: 'North', t: '1717200000000000002', z: '1', room: 'B' },
  { region: null, t: null, z: '-1', room: 'D' },
];
const resident = encodeFastScatterSchemaRows(mixedRows, mixedSchema).columns;
for (const size of [1, 2, 3, 4]) {
  const batches = async function* () {
    for (let i = 0; i < mixedRows.length; i += size) yield mixedRows.slice(i, i + size);
  };
  const options = { schema: mixedSchema, numericStorage: 'float64' as const };
  const loaded = await loadFastScatterRecordBatchSource({
    ...options, count: mixedRows.length, batches: batches(),
  });
  const live: FastScatterEncodedSchemaColumns[] = [];
  for await (const batch of createFastScatterWebgpuStreamSourceFromRecordBatches({
    ...options, batches: batches(),
  }).batches) live.push(batch.columns as FastScatterEncodedSchemaColumns);
  if (size === 1) {
    const first = live[0]!.axisByColumn.region!;
    assert.ok(first.kind === 'categorical');
    assert.deepEqual(first.categories.map((category) => category.value), ['North']);
  }
  assert.deepEqual(live.flatMap((page) => [...page.sourceIndex]), [0, 1, 2, 3]);
  for (const pages of [live, [loaded.columns as FastScatterEncodedSchemaColumns]]) {
    assert.deepEqual(pages.flatMap((page) => [...page.x]), [...resident.x]);
    assert.deepEqual(pages.flatMap((page) => [...page.ids]), ['0', 'named', '2', '3']);
    for (const key of ['room', 't', 'z']) {
      assert.deepEqual(pages.flatMap((page) => [...page.y[key]!]), [...resident.y[key]!]);
    }
    const axes = pages.at(-1)!.axisByColumn;
    for (const key of ['region', 'room']) assert.deepEqual(axes[key], resident.axisByColumn[key]);
    for (const key of ['t', 'z']) {
      const expected = resident.axisByColumn[key]!;
      const actual = axes[key]!;
      assert.ok(expected.kind === 'datetime-ns' && actual.kind === 'datetime-ns');
      assert.equal(actual.datetimeOriginNsBigInt, expected.datetimeOriginNsBigInt);
      assert.deepEqual(pages.flatMap(({ axisByColumn }) => {
        const axis = axisByColumn[key]!;
        assert.ok(axis.kind === 'datetime-ns');
        return [...axis.epochNsValues];
      }), expected.epochNsValues);
    }
  }
}

await assert.rejects(
  loadFastScatterRecordBatchSource(
    createFastScatterJsonRecordBatchSource(createChunkedStream(json, 9), {
      batchSize: 2,
      count: records.length + 1,
      schema,
    }),
  ),
  /Stream ended after 3 records; expected 4/u,
);

function createChunkedStream(value: string, chunkSize: number): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(value);
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(offset, offset + chunkSize));
      offset += chunkSize;
    },
  });
}

console.log('scatterWebgpuStreaming tests passed');
