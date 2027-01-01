import assert from 'node:assert/strict';

import type { ParallelBuffers } from '../../packages/m-charts/src/m-parallel/core/buffers.ts';
import { setRowMaskCount } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { boundParallelBuffers } from '../../packages/m-charts/src/m-parallel/core/keptLineCounts.ts';
import type { AsideCounts, LineCountRequest, LineRows } from '../../packages/m-charts/src/m-parallel/core/lineCounting.ts';
import { LINE_PAUSE_MS, ParallelLineField, type LineBackend, type LineTable } from '../../packages/m-charts/src/m-parallel/core/lineField.ts';
import { lineTableSize } from '../../packages/m-charts/src/m-parallel/core/lineTables.ts';
import { LineFieldLoop } from '../../packages/m-charts/src/m-parallel/core/lineFieldLoop.ts';

interface Table extends LineTable { id: number; kind: string; motion: boolean; pair: string }
interface Image { source: string }

const { now } = performance;
let time = 1_000;
performance.now = () => time;

const axisOrder = ['a', 'b', 'c', 'd'];
const buffers = {
  axisCount: 4, axisOrder, domainsByAxis: Object.fromEntries(axisOrder.map((axis) => [axis, { max: 100, min: 0, span: 100 }])),
  recordCount: 100_000_000,
} as unknown as ParallelBuffers;
const rows = (version: number, count = 1_000_000): LineRows => ({ buffers, count, styled: false, version });

function createField(cells = Infinity) {
  const log: string[] = [];
  const live = new Set<Table>();
  let id = 0;
  let duration = 1;
  let countMs = 4;
  let continues = false;
  let hasQuickDraft = false;
  let isBehind = false;
  let drawMs = 0;
  const drawn: string[] = [];
  const backend: LineBackend<Table, Image> = {
    tableLimits: (channels) => ({ cells: cells / channels, side: 8_192 }),
    isBehind: () => isBehind,
    countMs: () => countMs,
    continues: () => continues,
    hasQuickDraft: () => hasQuickDraft,
    count({ a, axisA, axisB, b, layer, motion, share }: LineCountRequest) {
      const kind = share !== undefined ? 'draft' : motion ? 'motion' : 'exact';
      if (share !== undefined) assert.ok(share > 0 && share <= 1 / 4);
      assert.ok(lineTableSize(a) * lineTableSize(b) * (layer.styled ? 4 : 1) <= cells, `a table of ${a.count} and ${b.count} steps`);
      let left = share === undefined ? duration : 1;
      let started = false;
      return {
        get started() { return started; },
        cancel() { log.push(`cancel ${axisA}${axisB}`); },
        run(deadline) {
          started = true;
          const spent = Math.min(left, deadline - time);
          time += spent;
          left -= spent;
          if (left > 0) return null;
          log.push(`${kind} ${axisA}${axisB}${layer.version > 1 ? ` v${layer.version}` : ''}`);
          const table = { a, b, id: id++, kind, motion, pair: axisA + axisB, version: layer.version };
          live.add(table);
          return table;
        },
      };
    },
    drawLines: (_image, _layer, axisA, axisB, _rangeA, _rangeB, { fine }) => {
      log.push(`${fine ? '' : 'quick '}lines ${axisA}${axisB}`);
      return { source: `lines ${axisA}${axisB}` };
    },
    drawTable: (_image, table, layer, _edges, { coarse, fine }) => {
      time += drawMs;
      drawn.push(`${table.pair} v${layer.version} ${fine ? 'fine' : 'quick'} ${coarse}`);
      return { source: `${table.kind} ${table.pair} v${table.version}` };
    },
    releaseImage() {},
    releaseTable: (table) => { assert.ok(live.delete(table), 'a table is released once'); },
    releaseWorkspace: () => { log.push('rest'); },
  };
  const field = new ParallelLineField(backend);
  field.setAxes(buffers, {});
  field.resize(900, 600);
  const take = () => log.splice(0);
  const sources = () => {
    const { changed, complete, exact, pictures } = field.update();
    return { changed, complete, exact, sources: pictures.map(({ images }) => images[0]?.source ?? null) };
  };
  return {
    field, live, sources, take, setDuration: (next: number) => { duration = next; },
    setDrawing: (next: { drawMs?: number; isBehind?: boolean }) => { ({ drawMs = drawMs, isBehind = isBehind } = next); },
    /** Other threads count, and take `duration` for each table. */
    setAside: (duration: number) => {
      const running: { readonly request: LineCountRequest; readonly doneAt: number }[] = [];
      const { count } = backend;
      backend.count = (request) => {
        const taken = find(request);
        if (taken !== undefined) running.splice(running.indexOf(taken), 1);
        return count(request);
      };
      const keyOf = ({ a, axisA, axisB, b, layer }: LineCountRequest) => JSON.stringify([axisA, axisB, a, b, layer.version]);
      const find = (request: LineCountRequest) => running.find((entry) => keyOf(entry.request) === keyOf(request));
      backend.countAside = (requests): AsideCounts => {
        for (const entry of [...running]) {
          if (requests.some((request) => find(request) === entry)) continue;
          running.splice(running.indexOf(entry), 1);
          log.push(`stop ${entry.request.axisA}${entry.request.axisB}`);
        }
        for (const request of requests) if (find(request) === undefined) running.push({ doneAt: time + duration, request });
        const isReady = (request: LineCountRequest) => find(request)!.doneAt <= time;
        return {
          known: running.map(({ request }) => request), news: null,
          open: new Set(requests.filter((request) => !isReady(request))), ready: requests.find(isReady) ?? null,
        };
      };
    },
    takeDrawn: () => drawn.splice(0),
    setSpeed: (next: { continues?: boolean; countMs: number; hasQuickDraft?: boolean }) => { ({ continues = false, countMs, hasQuickDraft = false } = next); },
  };
}

// All pairs are counted once, and only pairs next to a zoomed axis again.
{
  const { field, sources, take } = createField();
  field.setLayer(0, rows(1));
  assert.equal(sources().complete, false);
  field.work(Infinity);
  assert.deepEqual(take(), ['exact ab', 'exact bc', 'exact cd']);
  assert.deepEqual(sources(), { changed: true, complete: true, exact: true, sources: ['exact ab v1', 'exact bc v1', 'exact cd v1'] });
  assert.equal(sources().changed, false);
  assert.equal(field.countedPairs, 3);
  field.setAxes(buffers, { a: { max: 70, min: 30 } });
  assert.equal(sources().exact, false);
  field.work(Infinity);
  assert.deepEqual(take(), ['exact ab']);
  assert.equal(field.countedPairs, 1);
  assert.equal(sources().exact, true);
}

// Going back to an earlier view or to earlier rows takes no count, until there is no room for more tables.
{
  const { field, live, setSpeed, sources, take } = createField();
  setSpeed({ countMs: 20 });
  const count = () => {
    field.work(Infinity);
    sources();
    field.work(Infinity);
    assert.equal(sources().exact, true);
    return take().filter((entry) => entry.startsWith('exact'));
  };
  const zoomed = { a: { max: 70, min: 30 } };
  const step = (viewports = {}) => { time += 1_000; field.setAxes(buffers, viewports); };
  field.setLayer(0, rows(1));
  assert.equal(count().length, 3);
  step(zoomed);
  assert.deepEqual(count(), ['exact ab']);
  step();
  assert.deepEqual(count(), []);
  step(zoomed);
  assert.deepEqual(count(), []);
  step();
  const mask = (word: number) => Uint32Array.from({ length: 32 }, () => word);
  const view = (activeMask: Uint32Array) => {
    const bound = { ...buffers, activeMask, rawValuesByAxis: {}, recordCount: 1_024 } as unknown as ParallelBuffers;
    boundParallelBuffers.add(bound);
    return bound;
  };
  const [half, other] = [mask(0x5555_5555), mask(0x3333_3333)];
  field.setLayer(0, { ...rows(2), buffers: view(half) });
  assert.equal(count().length, 3);
  field.setLayer(0, { ...rows(3), buffers: view(other) });
  assert.equal(count().length, 3);
  // Tables of 1,024 rows have no room.
  field.setLayer(0, { ...rows(4), buffers: view(half) });
  assert.equal(count().length, 3);
  field.dispose();
  assert.equal(live.size, 0);
}
{
  const { field, live, setSpeed, sources, take } = createField();
  setSpeed({ countMs: 20 });
  const recordCount = 100_000_000;
  const view = (activeMask: Uint32Array, own = {}) => {
    const bound = { ...buffers, activeMask, rawValuesByAxis: {}, recordCount, ...own } as unknown as ParallelBuffers;
    boundParallelBuffers.add(bound);
    return bound;
  };
  const full = () => setRowMaskCount(new Uint32Array(4), recordCount);
  const half = Uint32Array.of(5, 5, 5, 5);
  let version = 0;
  const show = (own: ParallelBuffers, rest: Partial<LineRows> = {}) => {
    field.setLayer(0, { ...rows(++version), buffers: own, ...rest });
    field.work(Infinity);
    sources();
    field.work(Infinity);
    assert.deepEqual(sources().sources, ['ab', 'bc', 'cd'].map((pair) => `exact ${pair} v${version}`));
    return take().filter((entry) => entry.startsWith('exact')).length;
  };
  const [red, blue] = [{}, {}];
  assert.equal(show(view(full())), 3);
  assert.equal(show(view(half)), 3);
  assert.equal(show(view(full())), 0, 'another mask without hidden rows shows the same');
  assert.equal(show(view(half)), 0);
  assert.equal(show(view(Uint32Array.of(5, 5, 5, 4))), 3);
  assert.equal(show(view(half, { styleBuffers: red }), { styled: true }), 3);
  assert.equal(show(view(half, { styleBuffers: blue }), { styled: true }), 3);
  assert.equal(show(view(half, { styleBuffers: red }), { styled: true }), 0);
  assert.equal(show(view(half, { styleBuffers: blue })), 0, 'colors do not matter without them');
  assert.equal(show(view(half), { brushes: { a: { max: 5, min: 1 } } }), 3);
  assert.equal(show(view(half), { brushes: { a: { max: 6, min: 1 } } }), 3);
  assert.equal(show(view(half), { brushes: { a: { max: 5, min: 1 } } }), 0);
  assert.equal(show(view(half, { rawValuesByAxis: { b: new Float32Array(1) } })), 2, 'only pairs next to the changed axis');
  // An app can change the arrays of its own buffers in place.
  assert.equal(show({ ...view(half) }), 3);
  assert.equal(show({ ...view(half) }), 3);
  field.dispose();
  assert.equal(live.size, 0);
}

// Newer rows can have the same lines between some axes. Their earlier table is exact for these rows too.
{
  const { field, live, setSpeed, sources, take } = createField();
  setSpeed({ countMs: 20 });
  const columns = Object.fromEntries(axisOrder.map((axis) => [axis, new Float32Array(1)]));
  const show = (version: number, rawValuesByAxis: Record<string, Float32Array>) => {
    const own = { ...buffers, rawValuesByAxis, recordCount: 4_000_000 } as unknown as ParallelBuffers;
    boundParallelBuffers.add(own);
    field.setLayer(0, { ...rows(version, 100_000), buffers: own });
    for (let turn = 0; turn < 3; turn++) {
      field.work(Infinity);
      sources();
    }
    return take().filter((entry) => entry.startsWith('exact'));
  };
  assert.equal(show(1, columns).length, 3);
  assert.deepEqual(show(2, { ...columns, c: new Float32Array(1) }), ['exact bc v2', 'exact cd v2']);
  assert.equal(sources().exact, true);
  field.dispose();
  assert.equal(live.size, 0);
}

// No table is larger than what the graphics card can bind, not even for very tall pictures or with two moving axes.
for (const height of [600, 2_160, 9_000]) {
  for (const styled of [false, true]) {
    const { field, sources, take } = createField(2 ** 25);
    const resolution = () => field.resolution;
    field.resize(1_000, height);
    field.setLayer(0, { ...rows(1), styled });
    // Large tables wait for their pictures.
    for (let turn = 0; turn < 3; turn++) {
      field.work(Infinity);
      sources();
    }
    assert.equal(sources().exact, true);
    const steps = Math.floor(Math.sqrt(2 ** 25 / (styled ? 4 : 1))) - 6;
    assert.ok(resolution() <= steps && (height > 3_000 ? resolution() === steps : resolution() > height * 0.8), `${resolution()} steps for ${height} rows of pixels`);
    take();
    field.setAxes(buffers, { b: { max: 70, min: 30 }, c: { max: 60, min: 30 } }, true);
    for (let turn = 0; turn < 3; turn++) field.work(Infinity);
    assert.deepEqual(take(), ['motion ab', 'motion bc', 'motion cd']);
  }
}

// The same two axes can be neighbors twice. Each time they have a picture of their own.
{
  const { field, live, sources, take } = createField();
  field.setAxes({ ...buffers, axisOrder: ['a', 'b', 'a', 'b'] } as ParallelBuffers, {});
  field.setLayer(0, rows(1));
  field.work(Infinity);
  sources();
  field.work(Infinity);
  assert.deepEqual(sources(), { changed: false, complete: true, exact: true, sources: ['exact ab v1', 'exact ba v1', 'exact ab v1'] });
  take();
  field.work(Infinity);
  assert.deepEqual([take(), sources().changed], [[], false], 'nothing is left to do');
  // Names of axes can contain any character.
  const names = ['a\nb', 'c', 'a', 'b\nc'];
  field.setAxes({ ...buffers, axisOrder: names, domainsByAxis: Object.fromEntries(names.map((name) => [name, buffers.domainsByAxis.a])) } as ParallelBuffers, {});
  field.work(Infinity);
  sources();
  field.work(Infinity);
  assert.deepEqual(sources().sources, ['exact a\nbc v1', 'exact ca v1', 'exact ab\nc v1']);
  field.dispose();
  assert.equal(live.size, 0);
}

// A drag counts both neighbors once, stays complete without new counts and gets exact after a pause.
{
  const { field, live, sources, take } = createField();
  field.setLayer(0, rows(1));
  field.work(Infinity);
  sources();
  take();
  for (let step = 0; step < 20; step++) {
    time += 8;
    field.setAxes(buffers, { b: { max: 70 + step / 2, min: 30 + step / 2 } }, true);
    const before = sources();
    assert.equal(before.complete, true, 'an older table bridges the time until the first count');
    assert.equal(before.sources[2], 'exact cd v1');
    field.work(time + 4);
    assert.deepEqual(sources().sources.slice(0, 2), ['motion ab v1', 'motion bc v1']);
  }
  assert.deepEqual(take(), ['motion ab', 'motion bc'], 'moving the range costs no new counts');
  assert.ok(field.hurries());
  time += LINE_PAUSE_MS + 1;
  assert.ok(!field.hurries());
  field.work(Infinity);
  assert.deepEqual(take(), ['exact ab', 'exact bc'], 'a paused drag gets its exact picture');
  assert.equal(sources().exact, true);
  field.setAxes(buffers, { b: { max: 79.5, min: 39.5 } }, false);
  sources();
  assert.deepEqual([...live].filter(({ motion }) => motion), [], 'tables of a gesture are released after it');
}

// Other threads finish the tables they count while an axis zooms with every frame, and only start again for the exact ones.
{
  const { field, setAside, setSpeed, sources, take } = createField();
  field.setLayer(0, rows(1));
  field.work(Infinity);
  sources();
  setSpeed({ countMs: 50 });
  setAside(30);
  take();
  for (let step = 0; step < 24; step++) {
    time += 8;
    field.setAxes(buffers, { b: { max: 90 - step * 1.6, min: 10 + step * 1.6 } }, true);
    field.work(time + 4);
    sources();
  }
  const log = take();
  assert.deepEqual(log.filter((entry) => entry.startsWith('stop')), []);
  assert.ok(log.filter((entry) => entry === 'motion bc').length >= 2, log.join());
  time += LINE_PAUSE_MS + 1;
  field.work(time + 4);
  time += 31;
  field.work(time + 4);
  assert.deepEqual(take().filter((entry) => !entry.startsWith('stop')), ['exact ab', 'exact bc']);
  assert.equal(sources().exact, true);
}

// An app that moves an axis step by step names no gesture and gets the same pictures. The end frees them.
{
  const { field, live, sources, take } = createField();
  field.setLayer(0, rows(1));
  field.work(Infinity);
  sources();
  time += 1_000;
  take();
  for (let step = 0; step < 20; step++) {
    field.setAxes(buffers, { b: { max: 70 + step / 2, min: 30 + step / 2 } });
    assert.equal(field.hurries(), step >= 2, 'one or two changes are exact at once');
    field.work(Infinity);
    sources();
    time += 8;
  }
  assert.deepEqual(take(), ['exact ab', 'exact bc', 'exact ab', 'exact bc', 'motion ab', 'motion bc']);
  time += LINE_PAUSE_MS;
  field.work(Infinity);
  assert.equal(sources().exact, true);
  assert.deepEqual(take(), ['exact ab', 'exact bc']);
  field.rest();
  assert.deepEqual([...live].filter(({ motion }) => motion), []);
}

// Work for a range that is gone stops. New rows replace a picture only once they are counted.
{
  const { field, setDuration, sources, take } = createField();
  field.setLayer(0, rows(1));
  field.work(Infinity);
  sources();
  take();
  setDuration(20);
  field.setAxes(buffers, { a: { max: 50, min: 0 } });
  field.work(time + 8);
  field.setAxes(buffers, { a: { max: 40, min: 0 } });
  field.work(time + 8);
  assert.deepEqual(take(), ['cancel ab']);
  field.work(Infinity);
  assert.deepEqual(take(), ['exact ab']);
  sources();
  field.setLayer(0, rows(2));
  field.work(time + 8);
  assert.deepEqual(sources(), { changed: false, complete: true, exact: false, sources: ['exact ab v1', 'exact bc v1', 'exact cd v1'] });
  // Rows that keep changing still get pictures of a version in between.
  field.setLayer(0, rows(3));
  field.work(time + 14);
  assert.deepEqual(take(), ['exact ab v2']);
  assert.equal(sources().sources[0], 'exact ab v2');
  field.work(Infinity);
  assert.deepEqual(take(), ['exact ab v3', 'exact bc v3', 'exact cd v3']);
  assert.equal(sources().exact, true);
}

// Counts of about a frame only need a sample first while the rows change again and again, and only if it is quick.
for (const [countMs, hasQuickDraft, expected] of [[8, true, 'draft'], [8, false, 'exact'], [5, true, 'exact']] as const) {
  const { field, setSpeed, take } = createField();
  setSpeed({ countMs, hasQuickDraft });
  const change = (version: number) => {
    field.setLayer(0, rows(version));
    field.work(time + 3);
    const log = take();
    field.work(Infinity);
    take();
    time += 16;
    return log;
  };
  for (const version of [1, 2]) assert.deepEqual(change(version), ['ab', 'bc', 'cd'].map((pair) => `exact ${pair}${version > 1 ? ' v2' : ''}`));
  for (const version of [3, 4]) assert.deepEqual(change(version), ['ab', 'bc', 'cd'].map((pair) => `${expected} ${pair} v${version}`));
  time += 400;
  assert.deepEqual(change(5), ['exact ab v5', 'exact bc v5', 'exact cd v5']);
}

// When counting takes long, a sample of the rows gives all pairs their first picture, until each has its exact one.
{
  const { field, live, setDuration, setSpeed, sources, take } = createField();
  setSpeed({ countMs: 100 });
  setDuration(100);
  field.setLayer(0, rows(1));
  field.work(time + 12);
  assert.deepEqual(take(), ['draft ab', 'draft bc', 'draft cd']);
  assert.deepEqual(sources(), { changed: true, complete: true, exact: false, sources: ['draft ab v1', 'draft bc v1', 'draft cd v1'] });
  assert.equal(field.countedPairs, 0);
  field.work(time + 100);
  assert.deepEqual(take(), ['exact ab']);
  assert.deepEqual(sources().sources, ['exact ab v1', 'draft bc v1', 'draft cd v1']);
  field.work(Infinity);
  assert.equal(sources().exact, true);
  assert.deepEqual([...live].map(({ kind }) => kind), ['exact', 'exact', 'exact'], 'the samples are gone');
  take();
  // Another part of an axis has all rows already, only less sharp.
  field.setAxes(buffers, { a: { max: 50, min: 0 } });
  field.work(time + 8);
  assert.deepEqual([take(), sources().sources[0]], [[], 'exact ab v1']);
  // New rows need samples again, for the new range.
  field.setLayer(0, rows(2));
  assert.equal(field.update().current, false);
  field.work(time + 8);
  assert.deepEqual(take(), ['cancel ab', 'draft ab v2', 'draft bc v2', 'draft cd v2']);
  assert.equal(field.update().current, true, 'a sample has the latest rows as well');
  assert.equal(sources().sources[0], 'draft ab v2');
  field.setAxes(buffers, { a: { max: 60, min: 0 } });
  field.work(time + 8);
  assert.deepEqual(take().filter((entry) => entry.startsWith('draft')), ['draft ab v2'], 'a sample of a smaller range does not fit');
  field.setAxes(buffers, { a: { max: 40, min: 10 } });
  field.work(time + 8);
  assert.deepEqual(take().filter((entry) => entry.startsWith('draft')), []);
  field.work(Infinity);
  assert.equal(sources().exact, true);
  // A few changed rows are counted at once.
  take();
  setSpeed({ continues: true, countMs: 100 });
  field.setLayer(0, rows(3));
  field.work(Infinity);
  assert.deepEqual(take(), ['exact ab v3', 'exact bc v3', 'exact cd v3']);
  field.dispose();
  assert.equal(live.size, 0);
}

// Pairs that stay neighbors keep their counts when the axes change places.
{
  const { field, sources, take } = createField();
  field.setLayer(0, rows(1));
  field.work(Infinity);
  sources();
  take();
  field.setAxes({ ...buffers, axisOrder: ['c', 'd', 'a', 'b'] }, {});
  field.work(Infinity);
  assert.deepEqual(take(), ['exact da']);
  assert.deepEqual(sources().sources, ['exact cd v1', 'exact da v1', 'exact ab v1']);
}

// A few rows are drawn line by line, and an empty layer has no picture.
{
  const { field, live, take } = createField();
  field.setLayer(0, rows(1));
  field.setLayer(2, rows(5, 40));
  field.work(Infinity);
  assert.deepEqual(take(), ['exact ab', 'exact bc', 'exact cd']);
  assert.ok(field.update().pictures.every(({ images }) => images[1] === null && images[2]!.source.startsWith('lines')));
  take();
  field.setLayer(2, null);
  assert.ok(field.update().pictures.every(({ images }) => images[2] === null));
  field.dispose();
  assert.equal(live.size, 0);
}

// Rows of a cleared layer never come back, even while other rows are still being counted.
{
  const { field, live, setDuration, setSpeed } = createField();
  setSpeed({ countMs: 3 });
  const images = () => field.update().pictures.map(({ images: [, , brush] }) => brush?.source ?? null);
  field.setLayer(0, rows(1));
  field.setLayer(2, rows(5, 500_000));
  field.work(Infinity);
  assert.deepEqual(images(), ['exact ab v5', 'exact bc v5', 'exact cd v5']);
  setDuration(20);
  field.setLayer(0, rows(2));
  field.work(time + 8);
  field.setLayer(2, null);
  assert.deepEqual([...live].filter(({ version }) => version === 5), [], 'its tables are released');
  assert.deepEqual(images(), [null, null, null]);
  field.setLayer(2, rows(6, 400_000));
  assert.deepEqual(images(), [null, null, null], 'the new rows have not been counted');
  field.work(Infinity);
  assert.deepEqual(images(), ['exact ab v6', 'exact bc v6', 'exact cd v6']);
}

// Colored lines get their exact colors when a gesture pauses, others are complete right away.
for (const styled of [false, true]) {
  const { field, sources, take } = createField();
  field.setLayer(0, { ...rows(1, 40), styled });
  assert.equal(sources().exact, true);
  take();
  field.setAxes(buffers, { a: { max: 70, min: 30 } }, true);
  assert.equal(sources().exact, !styled);
  assert.deepEqual(take(), [styled ? 'quick lines ab' : 'lines ab']);
  time += LINE_PAUSE_MS + 1;
  assert.equal(sources().exact, true);
  assert.deepEqual(take(), styled ? ['lines ab'] : []);
}

// On narrow plots, more lines than a pixel can hold are counted in tables.
for (const [count, expected] of [[60_000, 'lines ab'], [70_000, 'exact ab']] as const) {
  const { field, sources, take } = createField();
  field.resize(150, 600);
  field.setLayer(0, rows(1, count));
  sources();
  field.work(Infinity);
  assert.equal(take()[0], expected);
}

// Tables stay in memory only if they are much smaller than the values they were counted from.
for (const [count, tables] of [[1_000_000, 3], [200_000, 0]] as const) {
  const { field, live, sources } = createField();
  field.setLayer(0, { ...rows(1, count), buffers: { ...buffers, recordCount: count } as ParallelBuffers });
  field.work(Infinity);
  assert.equal(sources().exact, true);
  assert.equal(live.size, tables);
}

// Rows that change again and again get coarse pictures while drawing cannot keep up, and good ones after a pause.
for (const { grows, isBehind } of [{ grows: false, isBehind: true }, { grows: true, isBehind: true }, { grows: false, isBehind: false }]) {
  const { field, setDrawing, sources, takeDrawn } = createField();
  setDrawing({ isBehind });
  const drag = (version: number) => {
    time += 100;
    field.setLayer(0, { ...rows(version), grows });
    field.work(time + 50);
    sources();
    return takeDrawn();
  };
  const all = (version: number, quality: string) => ['ab', 'bc', 'cd'].map((pair) => `${pair} v${version} ${quality}`);
  assert.deepEqual([drag(1), drag(2)], [all(1, 'fine 1'), all(2, 'fine 1')], 'one change is no gesture');
  const quick = isBehind && !grows ? 'quick 2' : 'fine 1';
  assert.deepEqual([drag(3), drag(4)], [all(3, quick), all(4, quick)]);
  assert.equal(sources().exact, quick === 'fine 1');
  assert.equal(field.waiting() !== null, quick !== 'fine 1');
  time += LINE_PAUSE_MS;
  assert.equal(sources().exact, true);
  assert.deepEqual(takeDrawn(), quick === 'fine 1' ? [] : all(4, 'fine 1'));
  time += 1_000;
  assert.deepEqual(drag(5), all(5, 'fine 1'), 'a pause ends the gesture');
}

// Pictures that take long to draw leave the page free between them.
{
  const { field, setDrawing, sources, takeDrawn } = createField();
  field.setLayer(0, rows(1));
  field.work(Infinity);
  sources();
  setDrawing({ drawMs: 20 });
  field.setLayer(0, rows(2));
  field.work(Infinity);
  takeDrawn();
  assert.deepEqual(sources(), { changed: true, complete: true, exact: false, sources: ['exact ab v2', 'exact bc v1', 'exact cd v1'] });
  assert.equal(sources().exact, false);
  assert.equal(sources().exact, true);
  assert.deepEqual(takeDrawn(), ['ab v2 fine 1', 'bc v2 fine 1', 'cd v2 fine 1']);
  // Another range has to show at once.
  field.setAxes(buffers, { b: { max: 70, min: 30 } });
  field.work(Infinity);
  assert.equal(sources().complete, true);
  assert.deepEqual(takeDrawn(), ['ab v2 fine 1', 'bc v2 quick 1']);
  assert.equal(sources().exact, true);
}

// The loop frees working memory once nothing has changed for a while.
{
  const { field, take } = createField();
  const loop = new LineFieldLoop(field, () => 1);
  field.setLayer(0, rows(1));
  assert.equal(loop.draw(), 1);
  await loop.interactive;
  take();
  await new Promise((resolve) => setTimeout(resolve, 700));
  loop.draw();
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.deepEqual(take(), [], 'a new picture starts the wait again');
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.deepEqual(take(), ['rest']);
  loop.draw();
  loop.dispose();
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  assert.deepEqual(take(), [], 'nothing runs after disposal');

  const unseen = new LineFieldLoop(field, () => 1);
  unseen.skip();
  await unseen.interactive;
  assert.equal(unseen.complete, false, 'a hidden plot does not hold up its start');
}

// Something new does not wait for the work on what was there before, and somebody can wait for the first picture of it alone.
{
  const state = { changed: false, complete: true, current: false, exact: false, pictures: [] };
  const never = new Promise<void>(() => {});
  let works = 0;
  const loop = new LineFieldLoop({ hurries: () => false, rest() {}, update: () => state, waiting: () => never, work: () => { works++; return false; } }, () => 1);
  const pause = () => new Promise((resolve) => setTimeout(resolve, 20));
  loop.draw();
  const done: string[] = [];
  void loop.settle(true).then(() => { done.push('first'); });
  void loop.settle().then(() => { done.push('all'); });
  works = 0;
  await pause();
  assert.deepEqual([works, done], [0, []], 'it waits for work that is under way');
  loop.refresh();
  loop.refresh();
  await pause();
  assert.deepEqual([works, done], [1, []]);
  state.current = true;
  loop.refresh();
  await pause();
  assert.deepEqual([works, done], [2, ['first']]);
  state.exact = true;
  loop.refresh();
  await pause();
  assert.deepEqual([works, done], [3, ['first', 'all']]);
  loop.dispose();
}

// The picture of other rows stays until there is a complete one that may replace it. After that, all of them show.
{
  const state = { changed: true, complete: false, current: true, exact: false, pictures: [] };
  let isAllowed = false;
  let shown = 0;
  const loop = new LineFieldLoop(
    { hurries: () => false, rest() {}, update: () => state, waiting: () => null, work: () => true }, () => ++shown, (isComplete) => isComplete && isAllowed,
  );
  const pause = () => new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(loop.draw(), null);
  Object.assign(state, { complete: true, exact: true });
  await pause();
  assert.deepEqual([shown, loop.complete], [0, false]);
  isAllowed = true;
  // One pair of axes still has the rows of an earlier selection.
  Object.assign(state, { current: false });
  loop.refresh();
  await pause();
  assert.deepEqual([shown, loop.complete], [0, false]);
  Object.assign(state, { current: true });
  loop.refresh();
  await loop.interactive;
  assert.deepEqual([shown, loop.complete], [1, true]);
  Object.assign(state, { complete: false });
  isAllowed = false;
  loop.refresh();
  await pause();
  assert.equal(shown, 2);
  loop.dispose();
}

// Nobody waits for ever for a picture that an error prevents.
{
  const loop = new LineFieldLoop({
    hurries: () => false, rest() {}, update: () => { throw new Error('failed'); }, waiting: () => null, work: () => true,
  }, () => 1);
  assert.throws(() => loop.draw(), /failed/);
  await loop.interactive;
  assert.equal(loop.complete, false);
  loop.dispose();
}

// All unit files share one process.
performance.now = now;

console.log('parallel line field tests passed');
