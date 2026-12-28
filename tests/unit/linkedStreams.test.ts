import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';

import { appendClientViewRows, createClientDataView } from '../../packages/m-charts/src/client-data-view/core/controller.ts';
import { registerLinkAdapter, type LinkGesture, type LinkListener } from '../../packages/m-charts/src/client-data-view/core/linkAdapter.ts';
import { createRowMask, rowMaskToIndices, type RowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { getStreamGate, StreamGate } from '../../packages/m-charts/src/client-data-view/core/streamGate.ts';
import { createPlotLink, type PlotLinkResolution } from '../../packages/m-charts/src/plot-link/index.ts';

Object.assign(globalThis, {
  cancelAnimationFrame: clearTimeout, requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 1),
});

let seed = 5;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const randomInteger = (max: number) => Math.floor(random() * max);

const wait = (ms = 0) => new Promise((resolve) => { setTimeout(resolve, ms); });

type Range = readonly [number, number];

/** A chart of one column that arrives in parts. */
function createStream(values: Float32Array, received: number, isOpen = true) {
  const view = createClientDataView({ dataset: { fields: {}, rowCount: received } });
  const plot = { dispose() { isDisposed = true; listener?.dispose(); }, hostElement: null as unknown as HTMLElement };
  let listener: LinkListener | undefined;
  let selected: LinkGesture | null = null;
  let highlight: RowMask | null = null;
  let isDisposed = false;
  let updates = 0;
  let failure: Error | null = null;
  const find = (range: Range, first: number, rowCount: number) => createRowMask(
    Array.from({ length: rowCount - first }, (_, row) => row).filter((row) => values[first + row]! >= range[0] && values[first + row]! < range[1]), rowCount - first,
  );
  const gate = new StreamGate<null>({
    flush() {
      if (isDisposed) return;
      const { mask, rowCount } = gate.take();
      if (rowCount === view.dataset.rowCount) return;
      if (failure !== null) throw failure;
      updates += 1;
      appendClientViewRows(view, {}, rowCount, mask);
    },
    getReceivedCount: () => stream.received,
    getShownCount: () => view.dataset.rowCount,
    isDisposed: () => isDisposed,
  });
  gate.register(plot);
  registerLinkAdapter(plot, {
    clear() { stream.brush([0, 0]); },
    getSelection: () => selected,
    observe(next) { listener = next; return { dispose() { listener = undefined; } }; },
    get rowCount() { return view.dataset.rowCount; },
    setHighlight(rows) { highlight = rows; },
    showSelection() {},
    view,
  });
  const createGesture = (range: Range, kind: LinkGesture['kind']): LinkGesture => ({
    keepEmpty: range[1] > range[0], kind, rows: () => find(range, 0, view.dataset.rowCount),
    selectNew: (first, rowCount) => find(range, first, rowCount),
  });
  const stream = {
    gate, plot, received, values, view,
    brush(range: Range, kind: LinkGesture['kind'] = 'replace') {
      selected = createGesture(range, kind);
      listener?.commit(selected);
    },
    cancel: () => listener!.cancel(),
    drag: (range: Range) => listener!.preview(createGesture(range, 'replace')),
    end: (signal = new AbortController().signal) => gate.finish(signal),
    fail(error: Error) { failure = error; },
    get highlight() { return highlight && [...rowMaskToIndices(highlight)]; },
    receive(count: number) {
      stream.received = Math.min(values.length, stream.received + count);
      return gate.flush();
    },
    get rows() { return [...view.evaluate().activeSourceIndices]; },
    get shown() { return view.dataset.rowCount; },
    get updates() { return updates; },
  };
  if (!isOpen) gate.close();
  return stream;
}

type Stream = ReturnType<typeof createStream>;

/** Until every stream shows what the link lets through. */
async function settle(streams: readonly Stream[], rowCount: number): Promise<void> {
  for (let tries = 0; streams.some((stream) => stream.shown < Math.min(stream.received, rowCount)); tries += 1) {
    assert.ok(tries < 500, 'the streams show their rows');
    await wait(1);
  }
}

const createValues = (length: number) => Float32Array.from({ length }, () => random() * 100);
const list = (length: number, test: (row: number) => boolean) => Array.from({ length }, (_, row) => row).filter(test);

// New rows wait for the slowest stream, and every selection goes on in them.
{
  const [a, b] = [createStream(createValues(1000), 100), createStream(createValues(1000), 70)];
  const link = createPlotLink();
  const changes: unknown[] = [];
  link.on('change', ({ id }) => changes.push(id));
  link.connect('a', a.plot);
  assert.equal(link.getCount(), 100);
  link.connect('b', b.plot);
  // The first one shows its rows already.
  assert.deepEqual([a.shown, b.shown, link.getCount()], [100, 70, 100]);
  a.brush([20, 60]);
  b.brush([0, 50]);
  const inA = (row: number) => a.values[row]! >= 20 && a.values[row]! < 60;
  const inB = (row: number) => b.values[row]! >= 0 && b.values[row]! < 50;
  assert.deepEqual([a.rows, b.rows], [list(70, inB), list(70, inA)]);
  a.receive(200);
  assert.deepEqual([a.shown, b.shown], [100, 70], 'the first stream waits');
  b.receive(20);
  assert.deepEqual([a.shown, b.shown], [100, 90]);
  assert.deepEqual([a.rows, b.rows], [list(90, inB), list(90, inA)], 'late rows of a brush appear in the other chart');
  const { updates } = a;
  b.receive(160);
  assert.equal(b.shown, 250, 'the chart whose rows were missing shows them at once');
  await settle([a, b], 250);
  assert.deepEqual([a.shown, b.shown, a.updates - updates], [250, 250, 1]);
  assert.deepEqual([a.rows, b.rows], [list(250, inB), list(250, inA)]);
  assert.deepEqual([a.highlight, b.highlight], [list(250, inA), list(250, inB)]);
  assert.deepEqual([...link.getSelection('a')!], list(250, inA));
  assert.deepEqual(changes, ['a', 'b'], 'new rows are no change of a selection');

  // The last rows do not wait for a stream that has ended.
  const done = a.end();
  a.receive(0);
  b.receive(500);
  await done;
  assert.deepEqual([a.shown, b.shown], [300, 750]);
  assert.deepEqual(b.rows, list(300, inA), 'rows that the ended stream does not have stay hidden');
  await b.end();
  link.dispose();
  assert.deepEqual([a.rows.length, b.rows.length], [300, 750]);
}

// An abort also ends the wait for the rows of a slower chart.
{
  const [a, b] = [createStream(createValues(500), 100), createStream(createValues(500), 100)];
  const link = createPlotLink();
  link.connect('a', a.plot);
  link.connect('b', b.plot);
  a.receive(100);
  const controller = new AbortController();
  const done = a.end(controller.signal);
  setTimeout(() => { controller.abort(new Error('stop')); });
  await assert.rejects(Promise.race([done, wait(1_000)]), /stop/u);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  await assert.rejects(a.end(controller.signal), /stop/u, 'an abort before the end');
  link.dispose();
}

// The end of a stream waits until its last rows are there, and a chart that cannot show them says so.
for (const how of ['disconnect', 'dispose', 'fail', 'receive'] as const) {
  const [a, b] = [createStream(createValues(500), 100), createStream(createValues(500), 100)];
  const link = createPlotLink();
  const connections = [link.connect('a', a.plot), link.connect('b', b.plot)];
  a.receive(100);
  let isDone = false;
  const done = a.end().then(() => { isDone = true; });
  await wait(5);
  assert.deepEqual([isDone, a.shown], [false, 100], how);
  if (how === 'disconnect') connections[0]!.dispose();
  else if (how === 'dispose') b.plot.dispose();
  else {
    if (how === 'fail') a.fail(new Error('no room'));
    b.receive(100);
  }
  if (how === 'fail') await assert.rejects(done, /no room/u);
  else {
    await done;
    assert.equal(a.shown, 200, how);
  }
  link.dispose();
}

// A gesture keeps its rows for a while, so that its previews do not start again with every batch.
{
  const [a, b] = [createStream(createValues(5000), 100), createStream(createValues(5000), 100)];
  const link = createPlotLink();
  link.connect('a', a.plot);
  link.connect('b', b.plot);
  const inRange = (row: number) => a.values[row]! >= 10 && a.values[row]! < 30;
  a.receive(100);
  b.receive(100);
  await settle([a, b], 200);
  a.drag([10, 30]);
  await wait(20);
  assert.deepEqual(b.rows, list(200, inRange));
  a.receive(100);
  b.receive(100);
  await wait(20);
  assert.deepEqual([a.shown, b.shown], [200, 200], 'new rows wait');
  await wait(1100);
  assert.deepEqual([a.shown, b.shown], [300, 300], 'but not for long');
  assert.deepEqual(b.rows, list(300, inRange), 'the preview has the new rows');
  a.receive(100);
  b.receive(100);
  a.cancel();
  await settle([a, b], 400);
  assert.deepEqual([b.shown, b.rows.length], [400, 400], 'the end of a gesture lets them in');
  a.drag([10, 30]);
  await wait(20);
  a.receive(100);
  b.receive(100);
  a.brush([10, 30]);
  await settle([a, b], 500);
  assert.deepEqual(b.rows, list(500, inRange));
  link.dispose();
}

// Charts without a stream belong to it as well, and only equal ones without any open stream.
{
  const fixed = createStream(createValues(300), 300, false);
  const stream = createStream(createValues(300), 50);
  const link = createPlotLink();
  link.connect('fixed', fixed.plot);
  link.connect('stream', stream.plot);
  stream.brush([0, 40]);
  const inStream = (row: number) => stream.values[row]! < 40;
  assert.deepEqual(fixed.rows, list(50, inStream));
  await stream.receive(250);
  assert.deepEqual([fixed.rows, link.getCount()], [list(300, inStream), list(300, inStream).length]);
  await stream.end();
  const other = createStream(createValues(300), 299, false);
  assert.throws(() => link.connect('other', other.plot), /The plot has 299 rows, but the link has 300/u);
  link.dispose();

  const next = createPlotLink();
  next.connect('other', other.plot).dispose();
  next.connect('fixed', fixed.plot);
  assert.equal(next.getCount(), 300, 'a link without charts and selections starts again');
  next.dispose();
  // With a number of rows, nothing grows.
  assert.throws(() => createPlotLink({ rowCount: 10 }).connect('fixed', fixed.plot), TypeError);
}
assert.equal(getStreamGate({}), undefined);

// A late chart keeps its rows as they are, and what the application took away stays away.
{
  const [a, b, c] = [2, 2, 2].map((received) => createStream(createValues(100), received)) as [Stream, Stream, Stream];
  const link = createPlotLink();
  for (const [id, { plot }] of Object.entries({ a, b, c })) link.connect(id, plot);
  a.brush([0, 101]);
  for (const stream of [a, b, c]) stream.receive(1);
  assert.deepEqual([a, b, c].map(({ rows, shown }) => [rows, shown]), [[[0, 1], 2], [[0, 1], 2], [[0, 1, 2], 3]]);
  await settle([a, b, c], 3);
  for (const stream of [a, b, c]) stream.receive(1);
  assert.deepEqual([a, b, c].map(({ rows, shown }) => [rows, shown]), [[[0, 1, 2], 3], [[0, 1, 2], 3], [[0, 1, 2, 3], 4]]);
  await settle([a, b, c], 4);
  link.setSelection('a', [1], { kind: 'subtract' });
  for (const stream of [a, b, c]) stream.receive(1);
  await settle([a, b, c], 5);
  assert.deepEqual([a.rows, b.rows, c.rows], [[0, 1, 2, 3, 4], [0, 2, 3, 4], [0, 2, 3, 4]]);
  link.dispose();
}

// Any order of gestures, rows and calls gives the rows of a plain look at all selections.
interface Model { known: number; readonly rows: Set<number>; tests: Range[] }
for (const resolve of ['crossfilter', 'intersect', 'single', 'union'] as readonly PlotLinkResolution[]) {
  for (let round = 0; round < 12; round += 1) {
    const total = 400 + randomInteger(400);
    const streams = Object.fromEntries(['a', 'b', 'c'].map((id) =>
      [id, createStream(createValues(total), 1 + randomInteger(100))])) as Record<string, Stream>;
    const link = createPlotLink({ resolve });
    const linked = new Set<string>();
    const models = new Map<string, Model>();
    let rowCount = 0;
    const test = (id: string, row: number, tests: readonly Range[]) => tests.some(([min, max]) => streams[id]!.values[row]! >= min && streams[id]!.values[row]! < max);
    const grow = () => {
      const received = [...linked].map((id) => streams[id]!.received);
      if (received.length > 0) rowCount = Math.max(rowCount, Math.min(...received));
      for (const [id, model] of models) {
        if (!linked.has(id)) continue;
        const end = Math.min(streams[id]!.received, rowCount);
        for (let row = model.known; row < end; row += 1) if (test(id, row, model.tests)) model.rows.add(row);
        model.known = Math.max(model.known, end);
      }
    };
    const select = (id: string, rows: readonly number[], range: Range | null, kind: 'append' | 'intersect' | 'replace' | 'subtract') => {
      const before = models.get(id);
      const known = linked.has(id) ? streams[id]!.shown : rowCount;
      let next: Model;
      if (kind === 'replace' || (before === undefined && kind === 'append')) next = { known, rows: new Set(rows), tests: range ? [range] : [] };
      else if (before === undefined) next = { known, rows: new Set(), tests: [] };
      else {
        const given = new Set(rows);
        next = {
          known: range === null ? before.known : Math.min(before.known, known),
          rows: kind === 'append' ? new Set([...before.rows, ...rows]) : new Set([...before.rows].filter((row) => given.has(row) === (kind === 'intersect'))),
          tests: kind === 'intersect' ? [] : [...before.tests, ...(range ? [range] : [])],
        };
      }
      models.delete(id);
      if (next.rows.size === 0 && range === null) return;
      if (resolve === 'single') models.clear();
      models.set(id, next);
    };
    for (let step = 0; step < 40; step += 1) {
      const id = 'abc'[randomInteger(3)]!;
      const stream = streams[id]!;
      const action = random();
      let label: string;
      if (!linked.has(id)) {
        if (random() < 0.5) continue;
        rowCount = Math.max(rowCount, stream.shown);
        link.connect(id, stream.plot);
        linked.add(id);
        label = `connect ${id}`;
      } else if (action < 0.6) {
        stream.receive(1 + randomInteger(60));
        label = `receive ${id}`;
      } else if (action < 0.85) {
        const min = randomInteger(80);
        const range = [min, min + 1 + randomInteger(40)] as const;
        const kind = random() < 0.4 ? 'append' : 'replace';
        select(id, list(stream.shown, (row) => test(id, row, [range])), range, kind);
        stream.brush(range, kind);
        label = `${kind} ${id} ${String(range)}`;
      } else {
        const target = random() < 0.5 ? id : 'search';
        const kind = (['append', 'intersect', 'replace', 'subtract'] as const)[randomInteger(4)]!;
        const rows = list(rowCount, () => random() < 0.3);
        select(target, rows, null, kind);
        link.setSelection(target, rows, { kind });
        label = `${kind} rows ${target}`;
      }
      for (const other of linked) {
        const { highlight, rows, shown } = streams[other]!;
        assert.ok([...rows, ...highlight ?? []].every((row) => row < shown), `${resolve}, round ${round}, step ${step} (${label}): no rows of ${other} before their time`);
      }
      grow();
      await settle([...linked].map((other) => streams[other]!), rowCount);
      for (const target of linked) {
        const { rows, shown } = streams[target]!;
        assert.equal(shown, Math.min(streams[target]!.received, rowCount));
        const others = [...models].filter(([other]) => resolve !== 'crossfilter' || other !== target).map(([, model]) => model.rows);
        const matches = (row: number) => others.length === 0 || (resolve === 'union' ? others.some((other) => other.has(row)) : others.every((other) => other.has(row)));
        assert.deepEqual(rows, list(shown, matches), `${resolve}, round ${round}, step ${step} (${label}): the rows of ${target}`);
      }
    }
    link.dispose();
  }
}

// A chart whose rows a view refuses leaves the link as it was, also the number of its rows.
{
  const [a, b] = [createStream(createValues(100), 3), createStream(createValues(100), 5)];
  const link = createPlotLink();
  link.connect('a', a.plot);
  link.setSelection('table', [0, 1]);
  a.view.validateWith(({ activeSourceIndices }) => { if (activeSourceIndices.length < 2) throw new Error('too few rows'); });
  b.brush([200, 300]);
  assert.throws(() => link.connect('b', b.plot), /too few rows/u);
  assert.deepEqual([link.getCount('b'), [...link.getSelection('table')!], link.getRowMask()], [2, [0, 1], Uint32Array.of(3)]);
  link.clear();
  assert.equal(link.getCount(), 3);
}

// A view that refuses to lose its row mask does not keep the stream of its chart waiting for a link that is gone.
{
  const stream = createStream(createValues(7), 3);
  const other = createStream(createValues(7), 3);
  const link = createPlotLink();
  const connection = link.connect('a', stream.plot);
  link.connect('b', other.plot);
  link.setSelection('table', [0]);
  stream.received = 7;
  stream.view.validateWith(({ activeSourceIndices }) => { if (activeSourceIndices.length > 1) throw new Error('too many rows'); });
  assert.throws(() => { connection.dispose(); }, /too many rows/u);
  assert.equal(getStreamGate(stream.plot)!.isLinked, false);
  await stream.end();
  assert.equal(stream.shown, 7);
}

// Rows that a brush finds when another chart joins appear in all charts, also in those that show them already.
{
  const values = createValues(90);
  const [a, b, c] = [createStream(values, 40), createStream(createValues(90), 60), createStream(createValues(90), 80)];
  const link = createPlotLink();
  link.connect('a', a.plot);
  link.connect('b', b.plot);
  a.brush([20, 60]);
  a.received = 70;
  link.connect('c', c.plot);
  const inA = (row: number) => row < 70 && values[row]! >= 20 && values[row]! < 60;
  assert.deepEqual([b.rows, c.rows], [list(60, inA), list(80, inA)]);
  await settle([a], 70);
  assert.deepEqual([a.shown, b.rows, c.rows], [70, list(60, inA), list(80, inA)]);
  link.dispose();
}

// Charts without rows can be linked with each other, but not with others, whichever comes first.
for (const counts of [[0, 3], [3, 0]] as const) {
  const [a, b] = counts.map((count) => createStream(createValues(3), count, false)) as [Stream, Stream];
  const link = createPlotLink();
  link.connect('a', a.plot);
  assert.throws(() => link.connect('b', b.plot), /rows, but the link has/u);
  link.connect('c', createStream(createValues(3), counts[0], false).plot);
}

// The last charts still wait for a frame, and the next test has none.
for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setTimeout(resolve, 2));
