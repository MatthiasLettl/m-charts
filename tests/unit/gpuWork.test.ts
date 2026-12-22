import assert from 'node:assert/strict';

import { waitForGpuWork } from '../../packages/m-charts/src/plot-engine-webgpu/core/gpuWork.js';

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** A queue whose signal arrives like in Firefox: with a submission after the work is done. */
function createQueue({ workMs, reportsOnSubmit }: { workMs: number; reportsOnSubmit: boolean }) {
  const finishedAt = performance.now() + workMs;
  const signal = Promise.withResolvers<void>();
  const queue = {
    submissions: 0,
    onSubmittedWorkDone: () => signal.promise,
    submit(commands: unknown[]) {
      assert.deepEqual(commands, [], 'only empty submissions may ask for the signal');
      queue.submissions += 1;
      if (reportsOnSubmit && performance.now() >= finishedAt) signal.resolve();
    },
  };
  return { ...signal, gpu: queue as unknown as GPUQueue, queue };
}

// Light work reports long before the 100 ms interval of Firefox.
const light = createQueue({ workMs: 0, reportsOnSubmit: true });
const startedAt = performance.now();
await waitForGpuWork(light.gpu);
assert.ok(performance.now() - startedAt < 60);

// The wait still lasts as long as slow work does, with few submissions.
const heavy = createQueue({ workMs: 120, reportsOnSubmit: true });
const heavyStartedAt = performance.now();
await waitForGpuWork(heavy.gpu);
assert.ok(performance.now() - heavyStartedAt >= 119);
assert.ok(heavy.queue.submissions < 14);
const settled = heavy.queue.submissions;
await pause(40);
assert.equal(heavy.queue.submissions, settled, 'nothing is submitted after the signal');

// A browser that reports at once gets no extra submission, and errors pass through.
const prompt = createQueue({ workMs: 0, reportsOnSubmit: false });
prompt.resolve();
await waitForGpuWork(prompt.gpu);
const lost = createQueue({ workMs: 0, reportsOnSubmit: false });
lost.reject(new Error('lost'));
await assert.rejects(waitForGpuWork(lost.gpu), /lost/u);
await pause(20);
assert.deepEqual([prompt.queue.submissions, lost.queue.submissions], [0, 0]);

console.log('GPU work signal tests passed');
