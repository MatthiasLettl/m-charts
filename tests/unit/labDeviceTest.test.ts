import assert from 'node:assert/strict';

import { getLabTexts } from '../../apps/demo/src/intl/texts/lab.ts';
import { easeInOut, fitSpan, getFarthestSpan, getFlightPlace, stayInSky, toPlace, toViewport } from '../../apps/demo/src/routes/lab/camera.ts';
import { createCrashGuard, type TestResult } from '../../apps/demo/src/routes/lab/deviceTest/crashGuard.ts';
import { describeHeadline, describeNotes, writeReport, type DeviceInfo } from '../../apps/demo/src/routes/lab/deviceTest/describeReport.ts';
import { findNextLevels } from '../../apps/demo/src/routes/lab/deviceTest/findNextLevels.ts';
import { findCause, runDeviceTest, type DeviceTestSetup, type Step, type StepResult, type TestReport } from '../../apps/demo/src/routes/lab/deviceTest/runDeviceTest.ts';
import { createFrameMeter, getGaps, isNewPicture, isPicture, quantile, readDrawnPoints } from '../../apps/demo/src/state/frameMeter.ts';
import { moveRange } from '../../apps/demo/src/routes/lab/steering.ts';
import { getColumns, getTiles } from '../../apps/demo/src/routes/lab/wall.ts';

// The camera keeps the shape of the picture, and shows everything on wide and narrow screens.
const wide = { heightCssPx: 500, widthCssPx: 1000 };
const place = { span: 2, x: 0.5, y: -0.25 };
const viewport = toViewport(place, wide, 'sky');
assert.deepEqual(viewport, { x: { max: 2.5, min: -1.5 }, yByPlot: { sky: { max: 0.75, min: -1.25 } } });
assert.deepEqual(toPlace(viewport, wide, 'sky'), place);
// A box of another shape is visible completely.
assert.deepEqual(toPlace({ x: { max: 4, min: 0 }, yByPlot: { sky: { max: 1, min: 0 } } }, wide, 'sky'), { span: 2, x: 2, y: 0.5 });
assert.equal(fitSpan(1, wide), 2);
assert.equal(fitSpan(1, { heightCssPx: 1000, widthCssPx: 500 }), 4);
// The end of the sky never shows, on any screen, and home is always allowed.
for (const rect of [wide, { heightCssPx: 900, widthCssPx: 2700 }, { heightCssPx: 700, widthCssPx: 390 }]) {
  const farthest = getFarthestSpan(fitSpan(1, rect), rect);
  assert.ok(farthest > fitSpan(1, rect) && farthest < 5 && farthest * rect.widthCssPx / rect.heightCssPx < 10);
  const { span, x, y } = stayInSky({ span: 40, x: 9, y: -9 }, fitSpan(1, rect), rect);
  assert.ok(span === farthest && x + span * rect.widthCssPx / rect.heightCssPx / 2 < 5 && y - span / 2 > -2.5);
}
assert.deepEqual([easeInOut(0), easeInOut(0.5), easeInOut(1)], [0, 0.5, 1]);
// On the way in, the target stays in the picture.
const target = { span: 0.01, x: 0.8, y: 0.4 };
assert.deepEqual(getFlightPlace(place, target, 1), target);
for (let share = 0; share <= 1; share += 0.05) {
  const { span, x, y } = getFlightPlace(place, target, share);
  assert.ok(Math.abs(y - target.y) <= span / 2 && Math.abs(x - target.x) <= span, `after ${share}`);
}

assert.deepEqual([quantile([], 0.95), quantile([5], 0.95), quantile([4, 1, 3, 2], 0.5)], [0, 5, 2]);

// What the graphics card took arrives late, and is no second picture.
Object.assign(globalThis, { clearInterval, requestAnimationFrame: (callback: () => void) => setTimeout(callback, 1), window: globalThis });
const meter = createFrameMeter();
const detail = JSON.stringify({ lodPointCount: 7 });
meter.metrics({ detail, durationMs: 1, phase: 'render', visiblePointCount: 9 });
meter.metrics({ detail: JSON.stringify({ profileOnly: true }), gpuDurationMs: 3, phase: 'render', visiblePointCount: 9 });
await new Promise((resolve) => { setTimeout(resolve, 300); });
assert.deepEqual([meter.getStats().gpuMs, meter.getStats().drawnPoints, meter.gaps.length], [3, 7, 0]);
// Until the time is there, nobody knows whether the browser tells it. It counts even when nothing is drawn any more.
meter.reset();
meter.metrics({ durationMs: 1, gpuTimerSupported: true, phase: 'render', visiblePointCount: 9 });
await new Promise((resolve) => { setTimeout(resolve, 800); });
assert.equal(meter.getStats().gpuMs, undefined);
meter.metrics({ detail: JSON.stringify({ profileOnly: true }), gpuDurationMs: 4, gpuTimerSupported: true, phase: 'render' });
assert.equal(meter.getStats().gpuMs, 4);
meter.reset();
meter.metrics({ durationMs: 1, gpuTimerSupported: false, phase: 'render', visiblePointCount: 9 });
await new Promise((resolve) => { setTimeout(resolve, 300); });
assert.equal(meter.getStats().gpuMs, null);
// Two drawings of a chart that starts are no movement.
meter.reset();
meter.draw();
await new Promise((resolve) => { setTimeout(resolve, 20); });
meter.draw();
await new Promise((resolve) => { setTimeout(resolve, 260); });
assert.deepEqual([meter.gaps.length, meter.getStats().isMoving, meter.getStats().fps], [1, false, 0]);
meter.reset();

// Several charts drawn at once are one picture. What they need adds up, and so do their points.
meter.metrics({ durationMs: 2, phase: 'render', visiblePointCount: 9 }, 'a');
meter.metrics({ detail, durationMs: 3, phase: 'render', visiblePointCount: 9 }, 'b');
await new Promise((resolve) => { setTimeout(resolve, 20); });
meter.metrics({ durationMs: 5, gpuDurationMs: 2, phase: 'render', visiblePointCount: 4 }, 'a');
await new Promise((resolve) => { setTimeout(resolve, 260); });
assert.deepEqual([meter.getStats().cpuMs, meter.getStats().visiblePoints, meter.getStats().drawnPoints], [5, 13, 11]);
// While they start one after the other, nothing moves.
meter.reset();
meter.settle(Infinity);
for (const chart of ['a', 'b', 'a', 'b']) {
  meter.metrics({ durationMs: 2, phase: 'render', visiblePointCount: 9 }, chart);
  await new Promise((resolve) => { setTimeout(resolve, 60); });
}
assert.deepEqual([meter.getStats().visiblePoints, meter.getStats().isMoving, meter.getStats().slowestMs, meter.gaps.length], [18, false, 0, 0]);
meter.settle(0);
// What one of them needs from the graphics card is not what the picture needs.
assert.equal(meter.getStats().gpuMs, undefined);
meter.reset();

// A long wait counts, wherever it is. The short ones at both ends only depend on where the clock started.
assert.deepEqual(getGaps([110, 120, 620, 630], 100, 635), [10, 500, 10]);
assert.deepEqual(getGaps([110, 120], 100, 900), [10, 780]);
assert.deepEqual(getGaps([], 100, 2300), [2200]);
// A chart moves the last picture while the next one is not ready, and WebGPU reports each one twice.
const picture = (detail: object) => isNewPicture({ detail: JSON.stringify(detail), phase: 'render' });
assert.deepEqual([picture({ cachedInteractionFrame: false }), picture({ cachedInteractionFrame: true }), picture({ profileOnly: true })], [true, false, false]);
assert.deepEqual([isNewPicture({ phase: 'render' }), isNewPicture({ phase: 'layout' })], [true, false]);
assert.deepEqual([{ cachedInteractionFrame: true }, { profileOnly: true }].map((detail) => isPicture({ detail: JSON.stringify(detail), phase: 'render' })), [true, false]);

// The keyboard never leaves the data.
assert.deepEqual(moveRange({ max: 10, min: 0 }, { by: 0.5 }), { max: 15, min: 5 });
assert.deepEqual(moveRange({ max: 24, min: 12 }, { by: 0.5, limits: { max: 24, min: 0 } }), { max: 24, min: 12 });
assert.deepEqual(moveRange({ max: 20, min: 4 }, { factor: 9, limits: { max: 24, min: 0 } }), { max: 24, min: 0 });
assert.deepEqual(moveRange({ max: 6, min: 5 }, { factor: 0.1, limits: { max: 24, min: 0, shortest: 0.5 } }), { max: 5.75, min: 5.25 });

// The wall has no empty places and never the same chart twice.
for (const count of [6, 12, 24, 48]) {
  assert.equal(new Set(getTiles(count).map(({ id }) => id)).size, count);
  for (const [width, height] of [[1440, 700], [390, 600], [820, 1000]] as const) assert.equal(count % getColumns(count, width, height), 0);
}
assert.ok(getColumns(24, 1440, 700) > getColumns(24, 390, 600));

// The device test.
const result = (step: Step, values: Partial<StepResult> = {}): StepResult => ({
  completeMs: 20, fps: 60, newPointsMs: 40, newPointsPerSecond: 30, selectMs: 5, slowestMs: 17, startMs: 30, ...step, ...values,
});
/** Runs the test with made-up measurements. */
async function test(measure: (step: Step, runs: readonly Step[]) => StepResult | Promise<StepResult>, control = new AbortController(), setup: Partial<DeviceTestSetup> = {}) {
  const runs: Step[] = [];
  const report = await runDeviceTest({
    counts: [1, 10, 100].map((count) => count * 1000), hasOtherRenderer: () => true, explain: (error) => (error instanceof RangeError ? 'memory' : 'failed'),
    measure: async (step) => { runs.push(step); return measure(step, runs); }, onStep: () => {}, screenMs: 1000 / 60, signal: control.signal, ...setup,
  });
  return { report, runs };
}

const fast = await test((step) => result(step));
assert.deepEqual([fast.report.end, fast.report.failedAt, fast.report.cause, fast.report.slowdown], ['top', null, null, 1]);
assert.deepEqual(fast.runs.map(({ count }) => count), [1000, 10_000, 100_000, 1000]);

// One bad run counts for nothing, two in a row do.
const hiccup = await test((step, runs) => result(step, { slowestMs: runs.length === 2 ? 90 : 17 }));
assert.equal(hiccup.report.end, 'top');
const slow = await test((step) => result(step, { slowestMs: step.count >= 100_000 ? (step.isSmall ? 20 : 60) : 17 }));
assert.deepEqual([slow.report.end, slow.report.failedAt, slow.report.steps.length], ['slow', 100_000, 3]);
// A quarter of the points helped a little more, so they are the reason.
assert.equal(slow.report.cause, 'points');
const late = await test((step) => result(step, { completeMs: step.count >= 10_000 && !step.isOtherRenderer ? 1500 : 20 }));
assert.deepEqual([late.report.end, late.report.failedAt, late.report.cause], ['incomplete', 10_000, 'points']);

const full = await test((step) => { if (step.count > 5000) throw new RangeError('Array buffer allocation failed'); return result(step); });
assert.deepEqual([full.report.end, full.report.failedAt, full.report.steps.length], ['memory', 10_000, 1]);
// After that no other chart starts, not even a small one.
const fullLater = await test((step) => { if (step.count > 50_000) throw new RangeError('Array buffer allocation failed'); return result(step); });
assert.deepEqual([fullLater.report.end, fullLater.runs.length], ['memory', 3]);
const fullSearch = await test((step) => { if (step.isSmall) throw new RangeError('Array buffer allocation failed'); return result(step, { slowestMs: step.count > 5000 ? 90 : 17 }); });
assert.deepEqual([fullSearch.report.end, fullSearch.report.failedAt, fullSearch.report.cause, fullSearch.report.later, fullSearch.runs.length], ['slow', 10_000, null, 'memory', 4]);

// A browser that saves power shows 30 pictures per second, whatever the chart does.
const saving = await test((step) => result(step, { fps: 30, slowestMs: 36 }), undefined, { screenMs: 1000 / 30 });
assert.equal(saving.report.end, 'top');
// The next levels belong to the ones before, and the first of those runs again.
const more = await test((step) => result(step), undefined, { before: fast.report.steps, counts: [500_000] });
assert.deepEqual([more.report.steps.length, more.runs.map(({ count }) => count)], [4, [500_000, 1000]]);

// What goes wrong after the last level does not take away what worked.
const lostLater = await test((step, runs) => { if (runs.length === 4) throw new RangeError('Array buffer allocation failed'); return result(step); });
assert.deepEqual([lostLater.report.end, lostLater.report.later, lostLater.report.steps.length], ['top', 'memory', 3]);
assert.equal(describeHeadline(lostLater.report, getLabTexts('en')), 'Smooth up to 100,000 points.');

const broken = await test(() => { throw new Error('no'); });
assert.deepEqual([broken.report.end, broken.report.failedAt], ['failed', 1000]);

for (const reason of ['aborted', 'hidden', 'resized'] as const) {
  const control = new AbortController();
  const stopped = await test((step, runs) => { if (runs.length === 2) { control.abort(reason); throw new Error('stopped'); } return result(step); }, control);
  assert.deepEqual([stopped.report.end, stopped.report.steps.length, stopped.runs.length], [reason, 1, 2]);
}
const warm = await test((step, runs) => result(step, { slowestMs: runs.length === 4 ? 25 : 17 }));
assert.ok(warm.report.slowdown! > 1.4);

const base = result({ count: 1000 }, { slowestMs: 100 });
assert.equal(findCause('slow', base, [result({ count: 1000, isSmall: true }, { slowestMs: 90 }), result({ count: 250 }, { slowestMs: 80 })]), 'unknown');
assert.equal(findCause('slow', base, [result({ count: 1000, isSmall: true }, { slowestMs: 30 }), result({ count: 250 }, { slowestMs: 60 })]), 'pixels');
assert.equal(findCause('slow', base, [result({ count: 1000, isOtherRenderer: true }, { slowestMs: 20 }), result({ count: 250 }, { slowestMs: 60 })]), 'renderer');

// The words say what happened, and that a sample is a sample.
const t = getLabTexts('en');
const device: DeviceInfo = { gpu: 'Test GPU', info: { renderer: 'webgpu' } as DeviceInfo['info'], isSoftware: false, looks: 'points', pixels: [100, 50], renderer: 'webgpu' };
assert.equal(describeHeadline(slow.report, t), 'Limit reached: smooth up to 10,000 points.');
assert.equal(describeHeadline(fast.report, t), 'No limit found up to 100,000 points.');
assert.equal(describeHeadline(broken.report, t), 'Even the smallest level was too much for this device.');
// The end of the test is not the limit of the device, unless the graphics card has no room for more.
const END = 'The test ends here. This is not the limit of the device.';
assert.ok(describeNotes(fast.report, device, t).includes(END) && !describeNotes(slow.report, device, t).includes(END));
const open = await test((step) => result(step), undefined, { lookAhead: async () => ({ blockedAt: null, next: [500_000] }) });
assert.deepEqual([open.report.next, describeHeadline(open.report, t), describeNotes(open.report, device, t).includes(END)], [[500_000], 'No limit found up to 100,000 points.', false]);
const blocked = await test((step) => result(step), undefined, { lookAhead: async () => ({ blockedAt: 500_000, next: [] }) });
assert.equal(describeHeadline(blocked.report, t), 'Limit reached: smooth up to 100,000 points.');
assert.ok(describeNotes(blocked.report, device, t).includes('This browser has no room for 500,000 points on the graphics card.'));
// Strong computers get all levels that fit at once, others one at a time. No room at all is a limit, and no more levels are none.
const levels = [50, 100, 250, 500, 1000];
for (const [isStrong, last, room, blockedAt, next] of [
  [true, 100, 1000, null, [250, 500, 1000]], [true, 100, 600, null, [250, 500]], [true, 100, 100, 250, []], [true, 1000, 1000, null, []],
  [false, 25, 1000, null, [50]], [false, 100, 100, 250, []], [false, 1000, 1000, null, []],
] as const) {
  assert.deepEqual(await findNextLevels({ hasRoom: async (count) => count <= room, isStrong, last, levels, signal: new AbortController().signal }), { blockedAt, next }, `${isStrong} ${last} ${room}`);
}
// After a stop, nobody asks the graphics card again.
const asked: number[] = [];
const stop = new AbortController();
await findNextLevels({ hasRoom: async (count) => { asked.push(count); stop.abort('hidden'); return false; }, isStrong: true, last: 100, levels, signal: stop.signal });
assert.deepEqual(asked, [1000]);
const hidden = new AbortController();
const hiddenLate = await test((step) => result(step), hidden, { lookAhead: async () => { hidden.abort('hidden'); return { blockedAt: null, next: [500_000] }; } });
assert.deepEqual([hiddenLate.report.end, hiddenLate.report.next], ['hidden', []]);
// The browser can close the page while it is asked. The levels before stay.
let whileAsked: TestReport | null = null;
await test((step) => result(step), undefined, { lookAhead: async (getIfClosed) => { whileAsked = getIfClosed(500_000); return { blockedAt: null, next: [] }; } });
assert.equal(describeHeadline(whileAsked!, t), 'Limit reached: smooth up to 100,000 points.');
assert.ok(describeNotes(whileAsked!, device, t).some((note) => note.startsWith('At 500,000 points, the browser closed the page.')));
// Nobody asks for more after a level that did not work.
await test((step) => result(step, { slowestMs: step.count > 50_000 ? 90 : 17 }), undefined, { lookAhead: () => assert.fail('asked') });
assert.ok(describeNotes(warm.report, device, t).some((note) => note.includes('slower')));
// The pictures per second can be fine while single ones take too long. The words name what counted.
assert.ok(describeNotes(slow.report, device, t).some((note) => note.includes('longer than 35\u00A0ms')));
// Two bad runs can be bad in different ways.
const mixed = await test((step, runs) => result(step, step.count < 5000 ? {} : runs.length === 2 ? { slowestMs: 90 } : { completeMs: 2000 }));
assert.deepEqual([mixed.report.end, mixed.report.failedAt, mixed.report.cause], ['mixed', 10_000, null]);
assert.ok(describeNotes(mixed.report, device, t).some((note) => note.includes('in its own way')));
// Moving the last picture is smooth, but not for long without new points.
const behind = await test((step) => result(step, { newPointsMs: step.count > 50_000 ? (step.isSmall ? 100 : 400) : 40 }));
assert.deepEqual([behind.report.end, behind.report.failedAt, behind.report.cause], ['late', 100_000, 'points']);
assert.ok(describeNotes(behind.report, device, t).some((note) => note.includes('movement was smooth')));
// Cancelled before the screen was measured.
assert.ok(!describeNotes({ ...fast.report, screenMs: 0 }, device, t).some((note) => note.includes('This screen')));
// What both runs share decides what is compared, not a second problem of the last one.
const shared = await test((step, runs) => result(step, step.count < 5000 ? {} : step.isSmall ? { completeMs: 100, slowestMs: 90 } : { completeMs: runs.length === 3 ? 1500 : 20, slowestMs: 90 }));
assert.deepEqual([shared.report.end, shared.report.cause], ['slow', 'points']);
// Only what ran is mentioned.
const alone = await test((step) => result(step, { slowestMs: step.count > 50_000 || step.count === 25_000 ? 90 : 17 }), undefined, { hasOtherRenderer: () => false });
assert.equal(alone.report.cause, 'unknown');
assert.ok(!describeNotes(alone.report, device, t).some((note) => note.includes('renderer')));
const uncompared = await test((step) => { if (step.isSmall || step.isOtherRenderer || step.count === 25_000) throw new Error('no'); return result(step, { slowestMs: step.count > 50_000 ? 90 : 17 }); });
assert.deepEqual([uncompared.report.cause, uncompared.report.variants.length], ['unknown', 0]);
assert.ok(describeNotes(uncompared.report, device, t).some((note) => note.includes('cause is unclear')) && !describeNotes(uncompared.report, device, t).some((note) => note.includes('Neither')));
for (const isBetter of [true, false]) {
  const compared = await test((step) => result(step, step.isOtherRenderer ? { slowestMs: isBetter ? 17 : 90 } : { slowestMs: step.count > 50_000 || step.count === 25_000 ? 90 : 17 }));
  assert.equal(compared.report.cause, isBetter ? 'renderer' : 'unknown');
}
assert.match(writeReport(slow.report, device, getLabTexts('de')), /Test GPU · 100 × 50 px/u);

// The browser can close the page at any time. The report until then says where.
const closed: TestReport[] = [];
await test((step) => result(step, { slowestMs: step.count > 50_000 ? 90 : 17 }), undefined, { onStep: (_step, _phase, _results, ifClosed) => { closed.push(structuredClone(ifClosed)); } });
assert.deepEqual(closed.slice(0, 4).map(({ end, failedAt, later, steps }) => [end, failedAt, later, steps.length]), [['closed', 1000, null, 0], ['closed', 10_000, null, 1], ['closed', 100_000, null, 2], ['closed', 100_000, null, 2]]);
assert.deepEqual([describeHeadline(closed[1]!, t), describeNotes(closed[1]!, device, t)[0]], ['Limit reached: smooth up to 1,000 points.', 'At 10,000 points, the browser closed the page. That is probably where its memory ends.']);
// While it looks for the reason or repeats the first level, the limit is already known.
assert.ok(closed.length === 8 && closed.slice(4).every(({ end, failedAt, later }) => end === 'slow' && failedAt === 100_000 && later === 'closed'));

// The result of a test that never finished is there until someone cleared it.
const store = new Map<string, string>();
const guard = createCrashGuard(() => ({ getItem: (key) => store.get(key) ?? null, removeItem: (key) => { store.delete(key); }, setItem: (key, value) => { store.set(key, value); } }));
const unfinished: TestResult = { device, report: closed[1]! };
guard.enter(unfinished);
assert.deepEqual(guard.read(), unfinished);
guard.clear();
assert.equal(guard.read(), null);
store.set('m-charts-lab-test', '25000000');
assert.equal(guard.read(), null);
assert.equal(createCrashGuard(() => { throw new Error('refused'); }).read(), null);

// A sample only counts where points stand for points.
const lod = { detail: '{"lodPointCount":10}', visiblePointCount: 40 };
assert.deepEqual([readDrawnPoints(lod), readDrawnPoints({ ...lod, displayMode: 'points' }), readDrawnPoints({ ...lod, displayMode: 'heatmap' }), readDrawnPoints({ visiblePointCount: 40 })], [10, 10, 40, 40]);
