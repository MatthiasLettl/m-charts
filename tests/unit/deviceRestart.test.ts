import assert from 'node:assert/strict';
import { mock } from 'node:test';

import { createDeviceRestart } from '../../packages/m-charts/src/plot-engine-webgpu/core/deviceRestart.js';

const lost = { message: 'No memory', reason: 'unknown' } as GPUDeviceLostInfo;
const flush = async () => { for (let left = 0; left < 20; left += 1) await Promise.resolve(); };

/** `start` and `waitForPicture` are what a chart does after a loss. */
function createChart(start: (starts: number) => Promise<void>, waitForPicture?: () => Promise<void>) {
  const events: string[] = [];
  let starts = 0;
  const restart = createDeviceRestart(() => {
    events.push('start');
    return start(++starts);
  }, {
    onContextLost: () => { events.push('lost'); },
    onContextRestored: () => { events.push('restored'); },
    onError: (error) => { events.push((error as Error).message); },
  }, waitForPicture);
  return { events, restart };
}
const pass = async (ms: number) => {
  await flush();
  mock.timers.tick(ms);
  await flush();
};
const TOO_OFTEN = 'The graphics card was lost several times before the chart was drawn. Its memory may not be enough.';

mock.timers.enable({ apis: ['setTimeout'] });
try {
  const healing = createChart(() => Promise.resolve());
  for (let loss = 0; loss < 10; loss += 1) {
    void healing.restart(lost);
    // The restart, and that the next loss was not on its way.
    await pass(0);
    await pass(0);
  }
  assert.deepEqual(healing.events, Array.from({ length: 10 }, () => ['lost', 'start', 'restored']).flat(), 'Each loss after a picture heals at once.');

  const failing = createChart(async () => { void failing.restart(lost); });
  void failing.restart(lost);
  await pass(0);
  assert.deepEqual(failing.events, ['lost', 'start', 'lost'], 'The second restart waits.');
  await pass(1_000);
  await pass(2_000);
  await pass(60_000);
  assert.deepEqual(failing.events, ['lost', 'start', 'lost', 'start', 'lost', 'start', 'lost', TOO_OFTEN], 'It ends with an error.');

  const blank = createChart(() => Promise.resolve(), () => new Promise(() => undefined));
  for (let loss = 0; loss < 4; loss += 1) {
    void blank.restart(lost);
    await pass(3_000);
    await pass(0);
  }
  assert.deepEqual(blank.events, [...Array.from({ length: 3 }, () => ['lost', 'start', 'restored']).flat(), 'lost', TOO_OFTEN], 'A start without a picture does not count.');

  const { events, restart } = createChart(() => Promise.reject(new Error('No adapter')));
  void restart({ ...lost, reason: 'destroyed' });
  await pass(0);
  assert.deepEqual(events, ['lost'], 'A device that the page destroyed stays away.');
  void restart(lost);
  await pass(0);
  assert.deepEqual(events, ['lost', 'lost', 'start', 'No adapter']);
} finally {
  mock.timers.reset();
}
