import assert from 'node:assert/strict';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { createWebgpuServerStreamResponse } from '../../api/webgpu-stream.ts';
import { benchmarkRowMaker, getTimeSteps, SIGNAL_STEP, TIME_ORIGIN_NS } from '../../apps/demo/src/data/benchmarkRows.ts';
import { loadSecondaryRows, PRIMARY_TABLE } from '../../apps/demo/src/data/benchmarkTables.ts';
import { loadHistogramData, openHistogramStream } from '../../apps/demo/src/data/histogramData.ts';
import {
  createHttpStreamPage, getHttpStreamPath, HTTP_STREAM_COLUMNS, HTTP_STREAM_PAGES, HTTP_STREAM_ROWS,
} from '../../apps/demo/src/data/httpStream.ts';
import { loadRows, makeRowChunks } from '../../apps/demo/src/data/loadRows.ts';
import { getParallelAxes, loadParallelData, openParallelStream } from '../../apps/demo/src/data/parallelData.ts';
import { areColorsSlow, createRowColors, loadRowColors } from '../../apps/demo/src/data/rowColors.ts';
import { CHUNK_ROWS, makeRows } from '../../apps/demo/src/data/rowMaker.ts';
import { loadLargeScatterColumns, loadScatterColumns, openScatterStream } from '../../apps/demo/src/data/scatterData.ts';
import {
  WEBGPU_SERVER_STREAM_COUNT, WEBGPU_SERVER_STREAM_ENDPOINT, WEBGPU_SERVER_STREAM_TIMESTAMP_ORIGIN_NS, type WebgpuServerStreamRecord,
} from '../../apps/demo/src/data/webgpuServerStreamProtocol.ts';
import { getProblemTexts } from '../../apps/demo/src/intl/texts/problems.ts';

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

// Shared memory and copied chunks give the same rows, with room for others at the start.
for (const isIsolated of [true, false]) {
  setIsolated(isIsolated);
  const loaded = await loadRows(benchmarkRowMaker, { columns: COLUMNS, rows: ROWS }, signal, { extraRows: 3 });
  for (const key of COLUMNS) {
    assert.equal(loaded[key]!.buffer instanceof SharedArrayBuffer, isIsolated);
    assert.equal(loaded[key]!.length, ROWS + 3);
    assert.deepEqual(loaded[key]!.slice(3), whole[key]);
    assert.deepEqual([...loaded[key]!.slice(0, 3)], [0, 0, 0]);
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

// The workers forget what the rows of a stream are made from when it ends or somebody stops it.
{
  setFlagsFromString('--expose-gc');
  const collectGarbage = runInNewContext('gc') as () => void;
  const maker = benchmarkRowMaker as { start: typeof benchmarkRowMaker.start };
  const { start } = maker;
  const started: WeakRef<object>[] = [];
  maker.start = (request) => {
    const job = start(request);
    started.push(new WeakRef(job));
    return { ...job, fill: (chunk, columns) => job.fill(chunk, columns) };
  };
  const open = () => makeRowChunks(benchmarkRowMaker, { columns: COLUMNS, rows: ROWS }, signal);
  const stopped = open();
  await stopped.next();
  const next = open();
  await next.next();
  await stopped.return();
  assert.deepEqual((await next.next()).value!.phase, whole.phase!.slice(CHUNK_ROWS, 2 * CHUNK_ROWS));
  await next.return();
  maker.start = start;
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  collectGarbage();
  assert.ok(started.length > 1);
  assert.equal(started.filter((job) => job.deref() !== undefined).length, 0);
}

// The workers color the rows of large tables like the page does the ones of small tables.
{
  const rows = 1_000_001;
  const values = new Float32Array(new SharedArrayBuffer(rows * 4));
  for (let row = 0; row < rows; row += 1) values[row] = row % 7 === 0 ? NaN : row % 1201 - 100;
  const column = { domain: { max: 1000, min: 0 }, key: 'a', kind: 'number', label: 'A', values: values as Float32Array<ArrayBuffer> } as const;
  assert.ok(!areColorsSlow(column));
  setIsolated(true);
  assert.ok(areColorsSlow(column));
  assert.ok(!areColorsSlow({ ...column, values: values.slice() }));
  const colors = createRowColors(column);
  // Missing, less than the smallest, the largest and more than that.
  assert.deepEqual([0, 1, 1100, 1150].map((row) => [...colors.subarray(row * 4, row * 4 + 4)]), [
    [128, 134, 145, 255], [132, 185, 243, 255], [23, 87, 172, 255], [23, 87, 172, 255],
  ]);
  assert.equal(Buffer.compare(colors, await loadRowColors(column, signal)), 0);
  setIsolated(false);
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
  const last = `sf-${ROWS - 1}`;
  const options = { kind: 'local', rows: ROWS, secondary: second, signal } as const;

  const scatter = await loadScatterColumns(ROWS, second, signal);
  assert.equal(scatter.columns.ids!.length, count);
  assert.equal(scatter.columns.ids!.at(-1), last);
  const scatterStream = await openScatterStream(options);
  assert.equal(scatterStream.source.expectedCount, count);
  assert.equal(scatterStream.source.idAt!(count - 1), last);
  assert.deepEqual(await collect(scatterStream.source.batches, ({ columns }) => numbers(columns.x)), [...numbers(scatter.columns.x)]);
  assert.deepEqual(await collect(scatterStream.source.batches, ({ columns }) => numbers(columns.y.signalValue)), [...numbers(scatter.columns.y.signalValue)]);
  // Rows of the second table keep their nanoseconds and signals, and all rows are in the order of time.
  const { axisByColumn, recordIdentityBySourceIndex, x } = scatter.columns;
  const time = axisByColumn!.timestampNs!;
  assert.ok(time.kind === 'datetime-ns');
  assert.ok(numbers(x).every((value, row) => row === 0 || value >= x[row - 1]!));
  assert.deepEqual(time.domain, { max: x[count - 1], min: x[0] });
  const [firsts, seconds]: [number[], number[]] = [[], []];
  for (let row = 0; row < count; row += 1) (recordIdentityBySourceIndex![row]!.table === PRIMARY_TABLE ? firsts : seconds).push(row);
  assert.equal(firsts.length, ROWS);
  for (const row of [0, 1, 1_000, ROWS - 1]) {
    assert.equal(scatter.columns.ids![firsts[row]!], `sf-${String(row).padStart(6, '0')}`);
    assert.equal(time.epochNsValues[firsts[row]!], String(TIME_ORIGIN_NS + BigInt(getTimeSteps(row)) * 250_000_000n));
    assert.equal(x[firsts[row]!]! * time.encodedScaleMs!, getTimeSteps(row) * 250);
  }
  second.forEach((record, index) => {
    const row = seconds[index]!;
    assert.equal(scatter.columns.ids![row], record.id);
    assert.equal(time.epochNsValues[row], record.timestampNs);
    assert.equal(TIME_ORIGIN_NS + BigInt(Math.round(x[row]! * 1e6)), BigInt(record.timestampNs));
    assert.equal(scatter.columns.y.signalValue![row], Math.fround(record.signalValue));
  });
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
    0, CHUNK_ROWS + second.length, 2 * CHUNK_ROWS + second.length,
  ]);
  if (second.length > 0) {
    assert.equal(parallelStream.streamingSource!.missingValueCountByAxis!.secondarySignal, ROWS);
    assert.equal(parallel.buffers.axisMetadataByAxis!.timestampNs!.kind, 'datetime-ns');
    assert.deepEqual(
      seconds.map((row) => parallel.buffers.rawValuesByAxis.secondarySignal![row]), secondary.map(({ secondarySignal }) => Math.fround(secondarySignal!)),
    );
    assert.equal(parallel.buffers.rawValuesByAxis.secondarySignal!.filter(Number.isNaN).length, ROWS);
    assert.equal(parallel.buffers.axisMetadataByAxis!.timestampNs!.epochNsValues[seconds[7]!], secondary[7]!.timestampNs);
    const { max, min } = time.domain;
    assert.deepEqual(
      await collect(parallelStream.streamingSource!.batches, ({ columns }) => numbers(columns.valuesByAxis.timestampNs)),
      [...Float32Array.from(x, (value) => (value - min) / (max - min))],
    );
    assert.deepEqual(parallel.tableRecordCounts, { 'benchmark-primary': ROWS, 'benchmark-secondary': 1000 });
  }
}
assert.deepEqual(getParallelAxes('single').axisOrder, ['timestamp', 'phase', 'accepted', 'signalValue']);
assert.deepEqual(getParallelAxes('multi').axes.map(({ label }) => label), [
  'Timestamp', 'Signal value', 'Process phase', 'Acceptance', 'Secondary signal', 'Secondary drift', 'Table',
]);

async function readServerRecords(): Promise<WebgpuServerStreamRecord[]> {
  const text = await (await globalThis.fetch(WEBGPU_SERVER_STREAM_ENDPOINT)).text();
  const parsed = JSON.parse(text) as WebgpuServerStreamRecord[] | { records: WebgpuServerStreamRecord[] };
  return Array.isArray(parsed) ? parsed : parsed.records;
}

// The small samples of the server.
for (const [kind, rows, firstId] of [['function', WEBGPU_SERVER_STREAM_COUNT, 'server-000000'], ['http', HTTP_STREAM_ROWS, 'sf-000000']] as const) {
  const options = { kind, rows: 1_000_000, secondary, signal };
  const scatter = await openScatterStream(options);
  assert.equal(scatter.rows, rows);
  assert.equal(scatter.source.idAt!(0), firstId);
  const times = await collect(scatter.source.batches, ({ columns }) => numbers(columns.x));
  assert.equal(times.length, rows + 1000);
  assert.ok(times.every((value, row) => row === 0 || value >= times[row - 1]!));
  const signals = await collect(scatter.source.batches, ({ columns }) => numbers(columns.y.signalValue));
  const { originNs, records } = kind === 'http' ? { originNs: TIME_ORIGIN_NS, records: [...httpRows.signalSteps!].map((step, row) => ({
    signalValue: step * SIGNAL_STEP, timestampNs: String(TIME_ORIGIN_NS + BigInt(httpRows.timeSteps![row]!) * 250_000_000n),
  })) } : { originNs: WEBGPU_SERVER_STREAM_TIMESTAMP_ORIGIN_NS, records: await readServerRecords() };
  const sort = (list: readonly string[]) => [...list].sort();
  // Compared as a set, since rows of both tables can have the same time.
  assert.deepEqual(
    sort(times.map((value, row) => `${originNs + BigInt(Math.round(value * 1e6))} ${signals[row]}`)),
    sort([...records, ...secondary].map(({ signalValue, timestampNs }) => `${timestampNs} ${Math.fround(signalValue)}`)),
  );
  assert.equal((await collect((await openHistogramStream(options)).source.batches, ({ columns }) => numbers(columns.color))).length, rows + 1000);
  const parallel = await openParallelStream(options);
  assert.equal(parallel.tableRecordCounts['benchmark-primary'], rows);
  assert.equal((await collect(parallel.streamingSource!.batches, ({ columns }) => numbers(columns.valuesByAxis.phase))).length, rows + 1000);
}
{
  const { source } = await openScatterStream({ kind: 'function', rows: 0, secondary: [], signal });
  assert.deepEqual(
    await collect(source.batches, ({ columns }) => numbers(columns.y.signalValue)), (await readServerRecords()).map(({ signalValue }) => Math.fround(signalValue)),
  );
}
{
  const { source } = await openScatterStream({ kind: 'http', rows: 0, secondary: [], signal });
  assert.equal(source.expectedCount, undefined);
  assert.deepEqual(await collect(source.batches, ({ columns }) => numbers(columns.y.signalValue)), [...httpRows.signalSteps!]);
}

// A server that fails is explained in words that the page can translate.
for (const answer of [async () => new Response(null, { status: 503 }), async () => { throw new TypeError('Failed to fetch'); }]) {
  globalThis.fetch = answer;
  for (const kind of ['function', 'http'] as const) {
    await assert.rejects(openScatterStream({ kind, rows: 0, secondary: [], signal }), /^Error: The server did not send the rows/u);
  }
}
assert.match(getProblemTexts('de').known('The server did not send the rows. Try again later or choose another source.'), /^Der Server/u);

// All tests run in one process, and the next ones load files.
globalThis.fetch = fetch;
console.log('Benchmark data tests passed');
