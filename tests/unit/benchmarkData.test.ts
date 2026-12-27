import assert from 'node:assert/strict';

import { createWebgpuServerStreamResponse } from '../../api/webgpu-stream.ts';
import { benchmarkRowMaker } from '../../apps/demo/src/data/benchmarkRows.ts';
import { loadSecondaryRows } from '../../apps/demo/src/data/benchmarkTables.ts';
import { loadHistogramData, openHistogramStream } from '../../apps/demo/src/data/histogramData.ts';
import {
  createHttpStreamPage, getHttpStreamPath, HTTP_STREAM_COLUMNS, HTTP_STREAM_PAGES, HTTP_STREAM_ROWS,
} from '../../apps/demo/src/data/httpStream.ts';
import { loadRows, makeRowChunks } from '../../apps/demo/src/data/loadRows.ts';
import { getParallelAxes, loadParallelData, openParallelStream } from '../../apps/demo/src/data/parallelData.ts';
import { CHUNK_ROWS, makeRows } from '../../apps/demo/src/data/rowMaker.ts';
import { loadLargeScatterColumns, loadScatterColumns, openScatterStream } from '../../apps/demo/src/data/scatterData.ts';
import { WEBGPU_SERVER_STREAM_COUNT, WEBGPU_SERVER_STREAM_ENDPOINT } from '../../apps/demo/src/data/webgpuServerStreamProtocol.ts';

// The code of the worker runs on this thread, for each worker in a scope of its own.
const { signal } = new AbortController();
let threads = 0;
class TestWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  readonly #scope: Promise<{ onmessage(event: { data: unknown }): void }>;
  constructor(url: URL) {
    const scope = { onmessage: () => undefined, postMessage: (data: unknown) => queueMicrotask(() => this.onmessage?.({ data })) };
    this.#scope = (previous = previous.then(async () => {
      Object.defineProperty(globalThis, 'self', { configurable: true, value: scope, writable: true });
      await import(`${url.href}?thread=${threads += 1}`);
    })).then(() => scope);
  }
  postMessage(data: unknown) { void this.#scope.then((scope) => scope.onmessage({ data })); }
}
let previous: Promise<unknown> = Promise.resolve();
Object.defineProperty(globalThis, 'Worker', { configurable: true, value: TestWorker, writable: true });
const setIsolated = (value: boolean) => Object.defineProperty(globalThis, 'crossOriginIsolated', { configurable: true, value });

const httpRows = makeRows(benchmarkRowMaker, { columns: HTTP_STREAM_COLUMNS, rows: HTTP_STREAM_ROWS });
const { fetch } = globalThis;
globalThis.fetch = async (input) => {
  const path = new URL(String(input), 'https://demo.example').pathname;
  if (path === WEBGPU_SERVER_STREAM_ENDPOINT) return createWebgpuServerStreamResponse(new Request(`https://demo.example${path}`));
  const page = Array.from({ length: HTTP_STREAM_PAGES }, (_, index) => getHttpStreamPath(index)).indexOf(path);
  return page < 0 ? new Response(null, { status: 404 }) : new Response(createHttpStreamPage(httpRows, page));
};

const ROWS = 2 * CHUNK_ROWS + 77;
const COLUMNS = ['timeSteps', 'phase', 'signalValue', 'style'] as const;
const whole = makeRows(benchmarkRowMaker, { columns: COLUMNS, rows: ROWS });

// Shared memory and copied chunks give the same rows, with room for others at the end.
for (const isIsolated of [true, false]) {
  setIsolated(isIsolated);
  const loaded = await loadRows(benchmarkRowMaker, { columns: COLUMNS, rows: ROWS }, signal, { extraRows: 3 });
  for (const key of COLUMNS) {
    assert.equal(loaded[key]!.buffer instanceof SharedArrayBuffer, isIsolated);
    assert.equal(loaded[key]!.length, ROWS + 3);
    assert.deepEqual(loaded[key]!.slice(0, ROWS), whole[key]);
    assert.deepEqual([...loaded[key]!.slice(ROWS)], [0, 0, 0]);
  }
}

// Compact columns tell the same rows. Here one step of the coarse time holds three of them.
{
  const exact = makeRows(benchmarkRowMaker, { columns: ['accepted', 'phase', 'signalSteps', 'timeSteps'], rows: ROWS });
  const { byteLength, columns, look, spec } = await loadLargeScatterColumns(ROWS, signal, () => undefined);
  assert.equal(byteLength, ROWS * 5);
  assert.deepEqual(spec.plots.map(({ yKey }) => yKey), ['signalValue']);
  assert.deepEqual(columns.y.signalValue, exact.signalSteps);
  assert.deepEqual(columns.x, Uint16Array.from(exact.timeSteps!, (step) => step / 3));
  assert.deepEqual(look, Uint8Array.from(exact.phase!, (phase, row) => phase * 2 + exact.accepted![row]!));
  const { timestampNs } = columns.axisByColumn!;
  assert.deepEqual([timestampNs!.encodedScaleMs, timestampNs!.domain], [750, { max: Math.floor(exact.timeSteps![ROWS - 1]! / 3), min: 0 }]);
}

// The chunks of a stream come in order, and somebody may stop reading them.
{
  let row = 0;
  for await (const { timeSteps } of makeRowChunks(benchmarkRowMaker, { columns: COLUMNS, rows: ROWS }, signal)) {
    assert.deepEqual(timeSteps, whole.timeSteps!.slice(row, row + timeSteps!.length));
    row += timeSteps!.length;
  }
  assert.equal(row, ROWS);
  for await (const { phase } of makeRowChunks(benchmarkRowMaker, { columns: COLUMNS, rows: ROWS }, signal)) {
    assert.equal(phase!.length, CHUNK_ROWS);
    break;
  }
  const controller = new AbortController();
  const stopped = makeRowChunks(benchmarkRowMaker, { columns: COLUMNS, rows: ROWS }, controller.signal);
  await stopped.next();
  controller.abort();
  await assert.rejects(stopped.next(), { name: 'AbortError' });
  await assert.rejects(loadRows(benchmarkRowMaker, { columns: COLUMNS, rows: ROWS }, controller.signal), { name: 'AbortError' });
}

const secondary = await loadSecondaryRows(null, signal);
assert.equal(secondary.length, 1000);
assert.equal(secondary[0]!.id, 'sf-b-000000');

const collect = async <Batch, Value>(batches: AsyncIterable<Batch>, read: (batch: Batch) => Iterable<Value>) => {
  const values: Value[] = [];
  for await (const batch of batches) for (const value of read(batch)) values.push(value);
  return values;
};
const numbers = (values: unknown) => values as ArrayLike<number> & Iterable<number>;

// All charts show the same rows, whether they come at once or in batches.
for (const second of [[], secondary]) {
  const count = ROWS + second.length;
  const last = second.at(-1)?.id ?? `sf-${ROWS - 1}`;
  const options = { kind: 'local', rows: ROWS, secondary: second, signal } as const;

  const scatter = await loadScatterColumns(ROWS, second, signal);
  assert.equal(scatter.columns.ids!.length, count);
  assert.equal(scatter.columns.ids!.at(-1), last);
  const scatterStream = await openScatterStream(options);
  assert.equal(scatterStream.source.expectedCount, count);
  assert.equal(scatterStream.source.idAt!(count - 1), last);
  assert.deepEqual(await collect(scatterStream.source.batches, ({ columns }) => numbers(columns.x)), [...numbers(scatter.columns.x)]);
  assert.deepEqual(await collect(scatterStream.source.batches, ({ columns }) => numbers(columns.y.signalValue)), [...numbers(scatter.columns.y.signalValue)]);
  let styled = 0;
  for await (const { data, startPoint } of scatter.packedStyles.createPages()) {
    assert.equal(startPoint, styled);
    styled += data.length;
  }
  assert.equal(styled, count);

  const histogram = await loadHistogramData(ROWS, second, signal);
  const histogramStream = await openHistogramStream(options);
  assert.equal(histogram.metadata.recordCount, count);
  assert.deepEqual(histogramStream.metadata, histogram.metadata);
  assert.deepEqual(histogramStream.spec, histogram.spec);
  assert.equal(histogram.spec.parameters.length, second.length === 0 ? 3 : 5);
  assert.deepEqual(await collect(histogramStream.source.batches, ({ columns }) => numbers(columns.color)), [...numbers(histogram.columns.color)]);

  const parallel = await loadParallelData(ROWS, second, signal);
  const parallelStream = await openParallelStream(options);
  const { axisOrder } = getParallelAxes(second.length === 0 ? 'single' : 'multi');
  assert.deepEqual(parallel.buffers.axisOrder, axisOrder);
  assert.equal(parallel.buffers.recordCount, count);
  assert.deepEqual(parallelStream.tableRecordCounts, parallel.tableRecordCounts);
  assert.deepEqual(
    await collect(parallelStream.streamingSource!.batches, ({ columns }) => numbers(columns.valuesByAxis.signalValue)),
    [...numbers(parallel.buffers.rawValuesByAxis.signalValue)],
  );
  assert.deepEqual(await collect(parallelStream.streamingSource!.batches, ({ packedPage }) => [packedPage!.start]), [
    0, CHUNK_ROWS, 2 * CHUNK_ROWS, ...(second.length === 0 ? [] : [ROWS]),
  ]);
  if (second.length > 0) {
    assert.equal(parallelStream.streamingSource!.missingValueCountByAxis!.secondarySignal, ROWS);
    assert.equal(parallel.buffers.axisMetadataByAxis!.timestampNs!.kind, 'datetime-ns');
    assert.ok(Number.isNaN(parallel.buffers.rawValuesByAxis.secondarySignal![0]));
    assert.equal(parallel.buffers.rawValuesByAxis.secondarySignal![ROWS], Math.fround(secondary[0]!.secondarySignal!));
    assert.deepEqual(parallel.tableRecordCounts, { 'benchmark-primary': ROWS, 'benchmark-secondary': 1000 });
  }
}
assert.deepEqual(getParallelAxes('single').axisOrder, ['timestamp', 'phase', 'accepted', 'signalValue']);
assert.deepEqual(getParallelAxes('multi').axes.map(({ label }) => label), [
  'Timestamp', 'Signal value', 'Process phase', 'Acceptance', 'Secondary signal', 'Secondary drift', 'Table',
]);

// The small samples of the server.
for (const [kind, rows, firstId] of [['function', WEBGPU_SERVER_STREAM_COUNT, 'server-000000'], ['http', HTTP_STREAM_ROWS, 'sf-000000']] as const) {
  const options = { kind, rows: 1_000_000, secondary, signal };
  const scatter = await openScatterStream(options);
  assert.equal(scatter.rows, rows);
  assert.equal(scatter.source.idAt!(0), firstId);
  assert.equal((await collect(scatter.source.batches, ({ columns }) => numbers(columns.x))).length, rows + 1000);
  assert.equal((await collect((await openHistogramStream(options)).source.batches, ({ columns }) => numbers(columns.color))).length, rows + 1000);
  const parallel = await openParallelStream(options);
  assert.equal(parallel.tableRecordCounts['benchmark-primary'], rows);
  assert.equal((await collect(parallel.streamingSource!.batches, ({ columns }) => numbers(columns.valuesByAxis.phase))).length, rows + 1000);
}
{
  const { source } = await openScatterStream({ kind: 'http', rows: 0, secondary: [], signal });
  assert.equal(source.expectedCount, undefined);
  assert.deepEqual(await collect(source.batches, ({ columns }) => numbers(columns.y.signalValue)), [...httpRows.signalSteps!]);
}

// All tests run in one process, and the next ones load files.
globalThis.fetch = fetch;
console.log('Benchmark data tests passed');
