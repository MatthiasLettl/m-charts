import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';

import { pumpStream } from '../../packages/m-charts/src/plot-engine/core/streamPump.ts';

/** Two batches that are there at once, and then none for a long time. */
function createSource(): AsyncIterator<number> {
  let sent = 0;
  return { next: () => sent === 2 ? new Promise(() => undefined) : Promise.resolve({ done: false, value: sent += 1 }) };
}
const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

// The second batch waits a moment for others. An abort counts at any time from then on, also while the chart takes the rows.
for (const moment of ['before the flush', 'during the flush', 'after the flush', 'while the flush starts']) {
  const controller = new AbortController();
  const stop = () => { controller.abort(new Error('stop')); };
  let flushes = 0;
  const pump = pumpStream({
    async flush() {
      flushes += 1;
      if (flushes === 1) {
        if (moment === 'before the flush') setTimeout(stop);
        return;
      }
      if (moment === 'while the flush starts') stop();
      setTimeout(stop, moment === 'after the flush' ? 30 : 0);
      await wait(10);
    },
    iterator: createSource(), onStored() {}, signal: controller.signal, store: () => 1,
  });
  await assert.rejects(Promise.race([pump, wait(1_000)]), /stop/, `an abort ${moment}`);
  assert.equal(flushes, 2, 'the last rows stay useful');
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
}

// A signal that lives long does not collect a listener for each batch.
{
  const { signal } = new AbortController();
  let listeners = 0;
  async function* read() {
    for (let batch = 0; batch < 20; batch += 1) {
      await wait(batch % 4 * 6);
      listeners = Math.max(listeners, getEventListeners(signal, 'abort').length);
      yield 1;
    }
  }
  let rows = 0;
  let shown = 0;
  await pumpStream({ flush() { shown = rows; }, iterator: read(), onStored() {}, signal, store: (count) => { rows += count; return count; } });
  assert.deepEqual([rows, shown], [20, 20]);
  assert.ok(listeners <= 1 && getEventListeners(signal, 'abort').length === 0, `${listeners} listeners`);
}

console.log('Stream pump passed.');
