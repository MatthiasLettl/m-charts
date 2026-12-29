import assert from 'node:assert/strict';
import { CountSpeed } from '../../packages/m-charts/src/m-scatter-webgpu/core/countSpeed.js';
import { WorkRun } from '../../packages/m-charts/src/plot-engine/core/workRun.js';
import type { RowWork } from '../../packages/m-charts/src/plot-engine/core/rowWork.js';

// The processor only gets its chance when the graphics card is slow twice in a row, and keeps the work when it is not much slower.
{
  const speed = new CountSpeed();
  const rows = 3_000_000;
  assert.equal(speed.prefersProcessor(rows), false);
  speed.addGpuCount(rows, 90);
  assert.equal(speed.prefersProcessor(rows), false);
  speed.addGpuCount(rows, 40);
  assert.equal(speed.prefersProcessor(rows), true);
  // Fewer rows are quick, and too many would take an unknown processor too long.
  assert.equal(speed.prefersProcessor(rows / 4), false);
  assert.equal(speed.prefersProcessor(rows * 20), false);
  for (const durationMs of [130, 90, 80, 70]) {
    assert.equal(speed.prefersProcessor(rows), true);
    speed.addProcessorCount(rows, durationMs);
  }
  assert.equal(speed.prefersProcessor(rows), false);
  speed.addProcessorCount(rows, 55);
  assert.equal(speed.prefersProcessor(rows), true);
  assert.equal(speed.prefersProcessor(rows * 20), true);
}

// Work that does not end at once is slow, and the next one can start after the frame.
{
  const run = new WorkRun<{ steps: number }>();
  function* work(steps: number, answer?: Promise<void>): RowWork<{ steps: number }> {
    for (let step = 0; step < steps; step += 1) {
      const startedAt = performance.now();
      while (performance.now() - startedAt < 1) { /* A step takes a moment. */ }
      yield answer;
    }
    return { steps };
  }
  const start = (own: RowWork<{ steps: number }>, maxMs?: number) => new Promise<boolean>((resolve) => {
    if (run.start(own, () => { resolve(false); }, maxMs) !== null) resolve(true);
  });
  assert.equal(await start(work(1)), true);
  assert.equal(run.isSlow, false);
  assert.equal(await start(work(20)), false);
  assert.equal(run.isSlow, true);
  assert.ok(run.workMs >= 20);
  assert.equal(await start(work(1), 0), false);
  assert.equal(run.isSlow, false);
  assert.ok(run.workMs < 20);
  // Whoever waits for the graphics card needs the frame first as well.
  assert.equal(await start(work(1, Promise.resolve())), false);
  assert.equal(run.isSlow, true);
}
