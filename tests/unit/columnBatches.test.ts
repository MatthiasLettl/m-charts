import assert from 'node:assert/strict';

import { readColumnBatches } from '../../packages/m-charts/src/plot-engine/core/columnBatches.ts';

let state = 9;
const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;
const count = 5_003;
const values = {
  code: Uint8Array.from({ length: count }, () => random() * 256),
  load: Float32Array.from({ length: count }, (_, row) => (row % 11 === 0 ? Number.NaN : random())),
  short: Int16Array.from({ length: count }, () => random() * 6e4 - 3e4),
  time: Float64Array.from({ length: count }, () => random() * 1e12),
  whole: BigInt64Array.from({ length: count }, () => BigInt(Math.floor(random() * 1e15)) - 5n),
};
type Name = keyof typeof values;

/** What a server sends for these columns, written number by number. */
function write(names: readonly Name[], rowsPerBlock: number): Uint8Array {
  const rowBytes = names.reduce((sum, name) => sum + values[name].BYTES_PER_ELEMENT, 0);
  const view = new DataView(new ArrayBuffer(rowBytes * count));
  let place = 0;
  for (let start = 0; start < count; start += rowsPerBlock) {
    for (const name of names) {
      for (let row = start; row < Math.min(count, start + rowsPerBlock); row += 1) {
        if (name === 'code') view.setUint8(place, values.code[row]!);
        else if (name === 'load') view.setFloat32(place, values.load[row]!, true);
        else if (name === 'short') view.setInt16(place, values.short[row]!, true);
        else if (name === 'time') view.setFloat64(place, values.time[row]!, true);
        else view.setBigInt64(place, values.whole[row]!, true);
        place += values[name].BYTES_PER_ELEMENT;
      }
    }
  }
  return new Uint8Array(view.buffer);
}

/** Sends parts that end anywhere, also at uneven places of a larger buffer. */
function send(bytes: Uint8Array, partBytes: number) {
  const state = { cancelled: false, pulls: 0 };
  let place = 0;
  const body = new ReadableStream<Uint8Array>({
    cancel() { state.cancelled = true; },
    pull(controller) {
      state.pulls += 1;
      if (place >= bytes.length) return controller.close();
      const size = Math.max(1, Math.floor(partBytes * (0.5 + random())));
      controller.enqueue(bytes.subarray(place, place += size));
    },
  }, { highWaterMark: 0 });
  return { body, state };
}

const types = { code: Uint8Array, load: Float32Array, short: Int16Array, time: Float64Array, whole: BigInt64Array };
for (const names of [['load'], ['time', 'load'], ['load', 'time'], ['code', 'time', 'short', 'load', 'whole'], ['short', 'load']] as Name[][]) {
  for (const rowsPerBlock of [1, 2, 700, count + 1]) {
    for (const partBytes of [7, 5_000, 1e9]) {
      const { body } = send(write(names, rowsPerBlock), partBytes);
      const columns = Object.fromEntries(names.map((name) => [name, types[name]]));
      const found: Record<string, unknown[]> = Object.fromEntries(names.map((name) => [name, []]));
      let rows = 0;
      for await (const batch of readColumnBatches(body, { columns, rowsPerBlock })) {
        assert.deepEqual(Object.keys(batch.columns), names);
        assert.deepEqual([batch.ids.length, batch.ids[0], batch.ids[batch.count - 1]], [batch.count, String(rows), String(rows + batch.count - 1)]);
        for (const name of names) found[name]!.push(...batch.columns[name]!);
        rows += batch.count;
      }
      for (const name of names) assert.deepEqual(found[name], [...values[name]], `${names.join()} ${rowsPerBlock} ${partBytes}`);
    }
  }
}

// The next part waits until somebody asks for it. Whoever stops also stops the request.
{
  const { body, state } = send(write(['load'], 1), 400);
  const batches = readColumnBatches(body, { columns: { load: Float32Array } });
  const { value } = await batches.next();
  assert.ok(value!.columns.load instanceof Float32Array && state.pulls === 1);
  await batches.return();
  assert.ok(state.cancelled && (await batches.next()).done);
}
for (const count of [0, 1]) {
  const { body, state } = send(write(['load'], 1), 400);
  const batches = readColumnBatches(body, { columns: { load: Float32Array } });
  if (count === 1) await batches.next();
  await assert.rejects(batches.throw(new Error('no')), /no/);
  assert.ok(state.cancelled && !body.locked && (await batches.next()).done, `after ${count} parts`);
}
{
  let isCancelled = false;
  const stalled = new ReadableStream<Uint8Array>({ cancel() { isCancelled = true; } });
  const controller = new AbortController();
  const next = readColumnBatches(stalled, { columns: { load: Float32Array }, signal: controller.signal }).next();
  controller.abort(new Error('stop'));
  await assert.rejects(next, /stop/);
  assert.ok(isCancelled);
  isCancelled = false;
  const late = new ReadableStream<Uint8Array>({ cancel() { isCancelled = true; } });
  await assert.rejects(readColumnBatches(late, { columns: { load: Float32Array }, signal: controller.signal }).next(), /stop/);
  assert.ok(isCancelled);
  const waiting = new ReadableStream<Uint8Array>({ cancel() { isCancelled = true; } });
  isCancelled = false;
  const batches = readColumnBatches(waiting, { columns: { load: Float32Array } });
  const pending = batches.next();
  await batches.return();
  assert.ok(isCancelled && (await pending).done);
}
// Neither does it matter whether a part of a block is there already.
{
  let sent = 0;
  let isCancelled = false;
  const body = new ReadableStream<Uint8Array>({
    cancel() { isCancelled = true; },
    pull(controller) {
      sent += 1;
      if (sent <= 2) controller.enqueue(new Uint8Array(4));
    },
  }, { highWaterMark: 0 });
  const batches = readColumnBatches(body, { columns: { load: Float32Array }, rowsPerBlock: 4 });
  const pending = batches.next();
  while (sent < 2) await Promise.resolve();
  const end = batches.return();
  assert.deepEqual(await Promise.all([pending, end]), [{ done: true, value: undefined }, { done: true, value: undefined }]);
  assert.ok(isCancelled && !body.locked);
}
// Nobody holds the response afterwards.
for (const end of ['all rows', 'some rows', 'no rows', 'an abort', 'an abort while nobody asks', 'an abort before the start', 'an error', 'an error of the memory']) {
  const { body } = send(end === 'an error' ? write(['load'], 1).subarray(0, 41) : write(['load'], 1), 400);
  const controller = new AbortController();
  const batches = readColumnBatches(body, { columns: { load: Float32Array }, rowsPerBlock: end.endsWith('memory') ? 2 ** 50 : 1, signal: controller.signal });
  assert.ok(body.locked);
  const readAll = async () => {
    for await (const { count: rows } of batches) {
      assert.ok(rows > 0);
      if (end === 'some rows') break;
      if (end === 'an abort') controller.abort();
    }
  };
  if (end === 'no rows') await batches.return();
  else if (end.endsWith('asks')) {
    assert.ok(!(await batches.next()).done && body.locked);
    controller.abort();
    assert.equal(body.locked, false, 'nobody may ask for the next rows');
    await assert.rejects(readAll);
    assert.ok((await batches.next()).done);
  }
  else if (end.endsWith('start')) {
    controller.abort();
    assert.equal(body.locked, false, 'nobody has asked for the next rows');
    await assert.rejects(readAll);
  }
  else if (end.startsWith('an ')) await assert.rejects(readAll);
  else await readAll();
  assert.equal(body.locked, false, end);
}

await assert.rejects(async () => {
  for await (const { count: rows } of readColumnBatches(send(write(['load'], 1).subarray(0, 41), 9).body, { columns: { load: Float32Array } })) assert.ok(rows > 0);
}, /middle of a row of 4 bytes/);
assert.throws(() => readColumnBatches(new ReadableStream(), { columns: {} }), /at least one column/);
assert.throws(() => readColumnBatches(new ReadableStream(), { columns: { load: Float32Array }, rowsPerBlock: 0 }), /rowsPerBlock/);
