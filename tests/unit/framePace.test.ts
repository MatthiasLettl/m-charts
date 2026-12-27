import assert from 'node:assert/strict';

import { createFramePace } from '../../packages/m-charts/src/plot-engine/core/rowWork.js';

const { now } = performance;
const frames = globalThis.requestAnimationFrame;
let time = 1_000;
let asked: FrameRequestCallback[] = [];
const page = { requestAnimationFrame: (callback: FrameRequestCallback) => asked.push(callback) };
const nextFrame = () => { for (const callback of asked.splice(0)) callback(time); };
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const isDone = async (work: Promise<void>) => {
  let done = false;
  void work.then(() => { done = true; });
  await pause(20);
  return done;
};

performance.now = () => time;
try {
  // Workers have no frames.
  Object.assign(globalThis, { requestAnimationFrame: undefined });
  await createFramePace()();

  // Work goes on until a frame is due, and then waits for it.
  Object.assign(globalThis, page);
  const letFramesPass = createFramePace();
  for (let frame = 0; frame < 3; frame += 1) {
    await letFramesPass();
    time += 5;
    await letFramesPass();
    assert.equal(asked.length, 1, 'one request per frame');
    time += 15;
    const late = letFramesPass();
    assert.equal(await isDone(late), false, 'the late frame comes first');
    nextFrame();
    assert.equal(await isDone(late), true);
  }

  // Work that ends after a single frame says nothing about the time between two.
  for (let run = 0; run < 200; run += 1) {
    await createFramePace()();
    time += 16;
    nextFrame();
  }
  await letFramesPass();
  time += 20;
  const afterRuns = letFramesPass();
  assert.equal(await isDone(afterRuns), false);
  nextFrame();
  await afterRuns;

  // A hidden page has no frames, which holds up the work only once.
  await letFramesPass();
  time += 50;
  const hidden = letFramesPass();
  assert.equal(await isDone(hidden), false);
  await hidden;
  time += 50;
  await letFramesPass();
  assert.equal(asked.length, 1, 'no more requests');

  // Its frames come first again once there are some.
  nextFrame();
  await letFramesPass();
  time += 50;
  const shown = letFramesPass();
  assert.equal(await isDone(shown), false);
  nextFrame();
  assert.equal(await isDone(shown), true);
} finally {
  performance.now = now;
  Object.assign(globalThis, { requestAnimationFrame: frames });
  asked = [];
}

console.log('frame pace tests passed');
