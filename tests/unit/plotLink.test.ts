import assert from 'node:assert/strict';

import {
  createClientDataView, rowMaskToIndices, type ClientDataView, type RowMask,
} from '../../packages/m-charts/src/client-data-view/index.js';
import { createPlotLink, type PlotLinkResolution } from '../../packages/m-charts/src/plot-link/index.js';
import { PreviewFrames } from '../../packages/m-charts/src/plot-link/previewFrames.js';
import {
  registerLinkAdapter, type LinkGesture, type LinkListener, type LinkTileRequest,
} from '../../packages/m-charts/src/client-data-view/core/linkAdapter.js';
import { createRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.js';
import type { RowWork } from '../../packages/m-charts/src/plot-engine/core/rowWork.js';

const rowCount = 40;

function* toWork<T>(result: T): RowWork<T> {
  yield;
  return result;
}

let frames: FrameRequestCallback[] = [];
const originalFrames = {
  cancelAnimationFrame: globalThis.cancelAnimationFrame,
  requestAnimationFrame: globalThis.requestAnimationFrame,
};
Object.assign(globalThis, {
  cancelAnimationFrame: () => { frames = []; },
  requestAnimationFrame: (callback: FrameRequestCallback) => frames.push(callback),
});
const nextFrame = () => { for (const frame of frames.splice(0)) frame(0); };

function createFakePlot(
  view = createClientDataView({ dataset: { fields: {}, rowCount } }), selected?: LinkGesture, fail: 'clear' | 'show' | null = null,
) {
  let listener: LinkListener | undefined;
  const calls = { cleared: 0, highlight: null as RowMask | null, shown: [] as number[][], tiles: [] as LinkTileRequest[] };
  const tileShows: unknown[] = [];
  let previews = 0;
  const plot = { dispose() { listener?.dispose(); }, hostElement: null as unknown as HTMLElement };
  registerLinkAdapter(plot, {
    clear() {
      calls.cleared += 1;
      listener?.commit(gesture([]));
      if (fail === 'clear') throw new Error('clear');
    },
    getSelection: () => selected ?? null,
    observe(next) { listener = next; return { dispose() { listener = undefined; } }; },
    rowCount,
    setHighlight(rows) { calls.highlight = rows; },
    showSelection(rows) {
      calls.shown.push([...rowMaskToIndices(rows)]);
      if (fail === 'show') throw new Error('show');
    },
    tiles: {
      clearPreview() { previews = 0; },
      createTile(request) {
        calls.tiles.push(request);
        return { cellCount: 1, show(steps) { previews += 1; tileShows.push(steps); } };
      },
      getLayoutKey: () => 'bins',
    },
    view,
  });
  return {
    calls, plot, tileShows, view,
    get listener() { return listener!; },
    get previews() { return previews; },
    get rows() { return visible(view); },
  };
}

/** An adapter for a plot that only shows single rows. */
function withoutTiles(view: ClientDataView) {
  return {
    clear() {}, getSelection: () => null, observe: () => ({ dispose() {} }), rowCount, setHighlight() {}, showSelection() {}, view,
  };
}

function gesture(rows: number[], kind: LinkGesture['kind'] = 'replace'): LinkGesture {
  return { kind, rows: () => createRowMask(rows, rowCount) };
}
const visible = (view: ClientDataView) => [...view.evaluate().activeSourceIndices];
const all = Array.from({ length: rowCount }, (_, row) => row);

function connect(resolve?: PlotLinkResolution, previewRowLimit?: number) {
  const link = createPlotLink({ previewRowLimit, resolve, rowCount });
  const plots = [createFakePlot(), createFakePlot(), createFakePlot()] as const;
  plots.forEach((plot, index) => link.connect('abc'[index]!, plot.plot));
  return { link, plots };
}

// A crossfilter leaves out the plot's own selection.
{
  const { link, plots: [a, b, c] } = connect();
  const changes: (string | null)[] = [];
  link.on('change', ({ id }) => changes.push(id));
  a.listener.commit(gesture([1, 2, 3, 39]));
  b.listener.commit(gesture([2, 3, 4]));
  assert.deepEqual([a.rows, b.rows, c.rows], [[2, 3, 4], [1, 2, 3, 39], [2, 3]]);
  assert.deepEqual([...link.getSelection('a')!], [1, 2, 3, 39], 'a hidden row stays selected');
  assert.deepEqual([link.getCount('a'), link.getCount('b'), link.getCount()], [3, 4, 2]);
  assert.deepEqual([link.hasSelection('b'), link.hasSelection('c')], [true, false]);
  b.listener.commit(gesture([39], 'append'));
  assert.deepEqual(c.rows, [2, 3, 39]);
  // An empty gesture removes the selection.
  b.listener.commit(gesture([]));
  assert.deepEqual([link.getSelection('b'), link.hasSelection('b')], [null, false]);
  assert.deepEqual([a.rows, c.rows], [all, [1, 2, 3, 39]]);
  assert.deepEqual(changes, ['a', 'b', 'b', 'b']);
  link.clear();
  assert.equal(a.calls.cleared, 1, 'clearing resets the marks of the plot');
  assert.deepEqual([a.rows, b.rows, c.rows], [all, all, all]);
}

for (const [resolve, expected] of [
  ['intersect', [2, 3]], ['union', [1, 2, 3, 4]], ['single', [2, 3, 4]],
] as const) {
  const { link, plots } = connect(resolve);
  plots[0].listener.commit(gesture([1, 2, 3]));
  plots[1].listener.commit(gesture([2, 3, 4]));
  for (const plot of plots) assert.deepEqual(plot.rows, expected, resolve);
  assert.equal(plots[0].calls.cleared, resolve === 'single' ? 1 : 0);
  assert.equal(link.getSelection('a') === null, resolve === 'single');
}

// Application code uses the same selections, without any pointer event.
{
  const { link, plots: [a, b] } = connect();
  link.setSelection('table', [5, 6, 7]);
  link.setSelection('table', new Uint32Array([6]), { kind: 'subtract' });
  assert.deepEqual(a.rows, [5, 7]);
  link.setSelection('table', { mask: createRowMask([7, 8], rowCount) }, { kind: 'intersect' });
  assert.deepEqual(b.rows, [7]);
  link.setSelection('a', [7, 9]);
  assert.deepEqual(a.calls.shown, [[7, 9]]);
  assert.deepEqual([...rowMaskToIndices(a.calls.highlight!)], [7, 9]);
  link.setSelection('table', null);
  assert.deepEqual(b.rows, [7, 9]);
  assert.throws(() => link.setSelection('table', [rowCount]), TypeError);
}

// A cancelled gesture leaves every selection as it was.
{
  const { link, plots: [a, b, c] } = connect();
  a.listener.commit(gesture([1, 2, 3]));
  b.listener.preview(gesture([3]));
  b.listener.preview(gesture([2]));
  assert.deepEqual(c.rows, [1, 2, 3], 'previews wait for the next frame');
  nextFrame();
  assert.deepEqual([a.rows, b.rows, c.rows], [[2], [1, 2, 3], [2]]);
  b.listener.cancel();
  assert.deepEqual([a.rows, b.rows, c.rows], [all, [1, 2, 3], [1, 2, 3]]);
  assert.equal(link.getSelection('b'), null);
  // A frame that was still pending must not arrive after the cancel.
  link.preview('table', [1]);
  link.cancelPreview();
  nextFrame();
  assert.deepEqual(c.rows, [1, 2, 3]);
}

// A plot that ends its search late does not end the preview of another plot.
{
  const { plots: [a, b, c] } = connect();
  a.listener.preview(gesture([1, 2]));
  b.listener.preview(gesture([3]));
  a.listener.cancel();
  nextFrame();
  assert.deepEqual(c.rows, [3]);
  a.listener.cancel();
  assert.deepEqual(c.rows, [3]);
  b.listener.cancel();
  assert.deepEqual(c.rows, all);
}

// A selection from elsewhere, such as a late search, does not end a running preview.
{
  const { link, plots: [a, b, c] } = connect();
  b.listener.preview(gesture([1, 2, 3]));
  nextFrame();
  a.listener.commit(gesture([2, 3, 4]));
  nextFrame();
  assert.deepEqual(c.rows, [2, 3]);
  b.listener.cancel();
  nextFrame();
  assert.deepEqual([c.rows, link.getSelection('b')], [[2, 3, 4], null]);
}

// The latest selection clears the others, and with them a gesture in one of these plots.
{
  const { link, plots: [a, b, c] } = connect('single');
  const changes: (string | null)[] = [];
  link.on('change', ({ id }) => changes.push(id));
  b.listener.commit(gesture([1, 2]));
  b.listener.preview(gesture([1]));
  a.listener.commit(gesture([2, 3]));
  nextFrame();
  assert.deepEqual(changes, ['b', null], 'the second change also removed the selection of b');
  assert.deepEqual([b.rows, c.rows], [[2, 3], [2, 3]]);
}

// Rows selected for an id before its plot, and an empty selection, both reach the plot.
{
  const link = createPlotLink({ rowCount });
  link.setSelection('a', [3, 5]);
  const plot = createFakePlot();
  link.connect('a', plot.plot);
  assert.deepEqual(plot.calls.shown, [[3, 5]]);
  link.setSelection('a', []);
  assert.deepEqual([plot.calls.cleared, link.getSelection('a')], [1, null]);
}

// A brush without rows stays visible in its plot, so it filters until it is cleared.
{
  const { link, plots: [a, b] } = connect();
  a.listener.commit({ ...gesture([]), keepEmpty: true });
  assert.deepEqual([a.rows, b.rows, link.getCount()], [all, [], 0]);
  assert.deepEqual([...link.getSelection('a')!], []);
  link.clear('a');
  assert.deepEqual([b.rows, link.getSelection('a')], [all, null]);
}

// Ranges use counts prepared once, at any row count.
{
  const { link, plots: [a, b, c] } = connect('crossfilter', 0);
  const range = (steps: [number, number][]): LinkGesture => ({
    ...gesture([1, 2, 3]),
    range: { dimension: { createSteps: () => toWork(new Int16Array(rowCount)), key: 'axis', stepCount: 4 }, steps },
  });
  c.listener.commit(gesture([2, 3, 4]));
  a.listener.preview(range([[0, 1]]));
  nextFrame();
  a.listener.preview(range([[0, 2]]));
  nextFrame();
  assert.equal(b.calls.tiles.length, 1);
  assert.deepEqual([...rowMaskToIndices(b.calls.tiles[0]!.base!)], [2, 3, 4], 'other selections apply');
  assert.deepEqual([...rowMaskToIndices(c.calls.tiles[0]!.base!)], all, 'without the own one of the target');
  assert.deepEqual(b.tileShows, [[[0, 1]], [[0, 2]]]);
  a.listener.cancel();
  assert.equal(b.previews, 0);
  a.listener.commit(range([[0, 2]]));
  assert.deepEqual(b.rows, [2, 3], 'the commit is exact');
  // Without prepared counts, a plot above the limit waits for the end.
  a.listener.preview(gesture([4]));
  nextFrame();
  assert.deepEqual(b.rows, [2, 3]);
  link.dispose();
  assert.deepEqual([a.rows, b.rows, c.rows], [all, all, all]);
}

// In a union, the rows of other selections count for every range.
{
  const { link, plots: [a, b] } = connect('union', 0);
  const range: LinkGesture = {
    ...gesture([1]),
    range: { dimension: { createSteps: () => toWork(new Int16Array(rowCount)), key: 'axis', stepCount: 4 }, steps: [[0, 1]] },
  };
  link.setSelection('table', [2, 3]);
  a.listener.preview(range);
  nextFrame();
  assert.equal(b.previews, 1);
  assert.deepEqual([...rowMaskToIndices(b.calls.tiles[0]!.always!)], [2, 3]);
  assert.deepEqual([...rowMaskToIndices(b.calls.tiles[0]!.base!)], all);
  link.setSelection('a', [5]);
  a.listener.preview({ ...range, kind: 'append' });
  nextFrame();
  assert.deepEqual([...rowMaskToIndices(b.calls.tiles.at(-1)!.always!)], [2, 3, 5]);
}

// A clear reaches plots without a stored selection, for example with a running search.
{
  const { link, plots: [a, b] } = connect();
  a.listener.commit(gesture([1]));
  link.clear();
  assert.deepEqual([a.calls.cleared, b.calls.cleared], [1, 1]);
  link.clear('b');
  assert.equal(b.calls.cleared, 2);
}

// Clearing another plot keeps a running preview, clearing all ends it.
{
  const { link, plots: [a, b, c] } = connect();
  b.listener.preview(gesture([2, 3]));
  nextFrame();
  link.clear('a');
  assert.deepEqual(c.rows, [2, 3]);
  link.clear('b');
  assert.deepEqual(c.rows, all);
  a.listener.commit(gesture([1, 2]));
  b.listener.preview(gesture([2, 3]));
  nextFrame();
  assert.deepEqual(c.rows, [2]);
  link.clear();
  nextFrame();
  assert.deepEqual([a.rows, c.rows], [all, all]);
}

// A preview from another plot takes the place of the one before.
{
  const { link, plots: [a, b, c] } = connect();
  c.listener.commit(gesture([1, 2, 3]));
  a.listener.preview(gesture([1]));
  nextFrame();
  b.listener.preview(gesture([2]));
  nextFrame();
  assert.deepEqual([a.rows, b.rows, c.rows], [[2], [1, 2, 3], [2]]);
  const range = {
    dimension: { createSteps: () => toWork(new Int16Array(rowCount)), key: 'axis', stepCount: 4 }, steps: [[0, 1]],
  } as const;
  b.listener.preview({ ...gesture([2]), range });
  nextFrame();
  assert.deepEqual([a.previews, a.rows, c.rows], [1, [1, 2, 3], all], 'counts apply to the committed rows');
  c.listener.preview({ ...gesture([3]) });
  nextFrame();
  assert.deepEqual([a.previews, a.rows, b.rows, c.rows], [0, [3], [3], all]);
  link.cancelPreview();
  assert.deepEqual([a.rows, b.rows, c.rows], [[1, 2, 3], [1, 2, 3], all]);
}

// Two plots that count for a gesture in turns with the page look up its steps once. Later gestures on the column do as well.
{
  const link = createPlotLink({ rowCount });
  let listener!: LinkListener;
  let stepCalls = 0;
  const shown: string[] = [];
  const views = [0, 1, 2].map(() => createClientDataView({ dataset: { fields: {}, rowCount } }));
  views.forEach((view, index) => {
    registerLinkAdapter(view, {
      ...withoutTiles(view), observe(next) { if (index === 0) listener = next; return { dispose() {} }; },
      tiles: {
        clearPreview() {}, getLayoutKey: () => 'layout',
        createTile({ dimension }) {
          let steps: ArrayLike<number> | null = null;
          return {
            cellCount: 1, show([range]) { shown.push(`${index}: ${range} of ${steps?.length}`); },
            work: (function* () { steps = yield* dimension.createSteps(); })(),
          };
        },
      },
    });
    link.connect(String(index), view as unknown as Parameters<typeof link.connect>[1]);
  });
  const dimension = { createSteps: () => { stepCalls += 1; return toWork(new Int16Array(rowCount)); }, key: 'axis', stepCount: 4, values: [] };
  for (const steps of [[0, 1], [1, 3]] as const) {
    listener.preview({ ...gesture([1]), range: { dimension, steps: [steps] } });
    for (let frame = 0; frame < 5; frame += 1) {
      nextFrame();
      await new Promise((done) => setTimeout(done, 5));
    }
  }
  assert.deepEqual([stepCalls, shown.sort()], [1, ['1: 0,1 of 40', '1: 1,3 of 40', '2: 0,1 of 40', '2: 1,3 of 40']]);
  link.dispose();
}

// The link leaves views alone that it no longer owns.
{
  const { link, plots: [a, b, c] } = connect();
  c.listener.commit(gesture([1, 2]));
  a.plot.dispose();
  a.view.dispose();
  b.plot.dispose();
  const mask = createRowMask([7], rowCount);
  b.view.setRowMask(mask);
  await Promise.resolve();
  assert.deepEqual(b.rows, [7]);
  link.dispose();
}

// A plot that takes the view of a disposed one keeps its rows, with and without a mask.
for (const selected of [true, false]) {
  const { link, plots: [a, b] } = connect();
  a.listener.commit(gesture([1, 2]));
  b.plot.dispose();
  if (!selected) link.clear();
  const next = createFakePlot(b.view);
  link.connect('b', next.plot);
  await Promise.resolve();
  assert.deepEqual(next.rows, selected ? [1, 2] : all);
}

// A listener of a view can change the link while it applies a selection.
{
  const { link, plots: [a] } = connect();
  a.view.on('filterchange', () => { if (link.getSelection('table') !== null) link.clear('table'); });
  link.setSelection('table', [3]);
  assert.deepEqual([a.rows, link.getCount()], [all, rowCount]);
}

// A preview without rows shows what its commit will show.
for (const resolve of ['crossfilter', 'single'] as const) {
  const { link, plots: [a, , c] } = connect(resolve);
  a.listener.commit(gesture([1, 2]));
  const [id, kind, rows] = resolve === 'single' ? ['b', 'replace', []] as const : ['a', 'subtract', [1, 2]] as const;
  link.preview(id, rows, { kind });
  nextFrame();
  const previewed = c.rows;
  link.setSelection(id, rows, { kind });
  assert.deepEqual([previewed, c.rows], resolve === 'single' ? [[1, 2], [1, 2]] : [all, all]);
}

// A plot whose view refuses the rows is not linked, and can be linked later.
{
  const { link, plots: [a] } = connect();
  a.listener.commit(gesture([1]));
  const plot = createFakePlot();
  const allow = plot.view.validateWith(({ activeSourceIndices }) => {
    if (activeSourceIndices.length < 2) throw new Error('too few rows');
  });
  assert.throws(() => link.connect('d', plot.plot), /too few rows/);
  assert.deepEqual([plot.rows, plot.calls.highlight, plot.listener], [all, null, undefined]);
  allow();
  link.connect('d', plot.plot);
  assert.deepEqual(plot.rows, [1]);
}

// Then no other selection is lost either, also with `single`.
for (const resolve of ['crossfilter', 'intersect', 'single', 'union'] as const) {
  const { link, plots: [a] } = connect(resolve);
  link.setSelection('table', [0, 1]);
  const changes: unknown[] = [];
  link.on('change', (event) => changes.push(event));
  const plot = createFakePlot(undefined, gesture([3]));
  plot.view.validateWith(({ activeSourceIndices }) => {
    if (activeSourceIndices.length < 4) throw new Error('too few rows');
  });
  // The other plots do not even see the attempt.
  const seen = a.view.on('change', (event) => changes.push(event));
  assert.throws(() => link.connect('d', plot.plot), /too few rows/);
  seen();
  assert.deepEqual([a.rows, [...rowMaskToIndices(link.getRowMask()!)]], [[0, 1], [0, 1]], resolve);
  assert.deepEqual([changes, plot.rows, plot.calls.highlight], [[], all, null]);
  // The selection of a plot that fits is taken over as before.
  const fits = createFakePlot(undefined, gesture([3]));
  link.connect('d', fits.plot);
  assert.deepEqual(changes, [{ id: resolve === 'single' ? null : 'd' }]);
  assert.deepEqual([...fits.calls.highlight!], [...createRowMask([3], rowCount)]);
}

// A search without hits shows no rows, while a table without a selection shows all.
for (const resolve of ['crossfilter', 'intersect', 'single', 'union'] as const) {
  const { link, plots: [a, b] } = connect(resolve);
  link.setSelection('search', [], { keepEmpty: true });
  assert.deepEqual([a.rows, link.getCount(), link.getSelection('search')?.length], [[], 0, 0], resolve);
  link.setSelection('search', []);
  assert.deepEqual([a.rows, link.getCount(), link.getSelection('search')], [all, rowCount, null]);
  link.preview('search', [], { keepEmpty: true });
  nextFrame();
  assert.deepEqual(a.rows, []);
  link.cancelPreview();
  assert.deepEqual(a.rows, all);
  link.setSelection('a', [1, 2]);
  link.setSelection('a', [3], { keepEmpty: true, kind: 'intersect' });
  assert.deepEqual([b.rows, [...a.calls.highlight!]], [[], [...createRowMask([], rowCount)]]);
  link.setSelection('a', null);
  assert.deepEqual([b.rows, a.calls.highlight], [all, null]);
}

async function collectErrors(action: () => void): Promise<unknown[]> {
  const { error } = console;
  const errors: unknown[] = [];
  console.error = (_message: unknown, reported: unknown) => { errors.push((reported as Error).message); };
  try {
    action();
    await Promise.resolve();
  } finally { console.error = error; }
  return errors;
}

// Rows that do not exist leave a plot unlinked. A failing listener does not concern it.
for (const resolve of ['crossfilter', 'single'] as const) {
  const { link, plots: [a] } = connect(resolve);
  const wrong = createFakePlot(undefined, gesture([rowCount]));
  assert.throws(() => link.connect('d', wrong.plot), TypeError);
  assert.equal(wrong.listener, undefined);
  a.listener.commit(gesture([1, 2, 3]));
  const stop = link.on('change', () => { throw new Error('listener'); });
  const plot = createFakePlot(undefined, gesture([3]));
  let connection: { dispose(): void } | undefined;
  assert.deepEqual(await collectErrors(() => { connection = link.connect('d', plot.plot); }), ['listener']);
  stop();
  assert.deepEqual([link.getSelection('d'), a.rows], [Uint32Array.of(3), [3]]);
  connection!.dispose();
  assert.deepEqual([link.getSelection('d'), plot.rows, plot.listener], [null, all, undefined]);
}

// A view that refuses to show more rows again must not stop the cleanup.
{
  const { link, plots: [a, b, c] } = connect();
  a.listener.commit(gesture([1]));
  const refuse = ({ activeSourceIndices }: { activeSourceIndices: Uint32Array }) => {
    if (activeSourceIndices.length > 1) throw new Error('too many rows');
  };
  b.view.validateWith(refuse);
  assert.deepEqual(await collectErrors(() => a.plot.dispose()), ['too many rows']);
  assert.deepEqual([link.getSelection('a'), c.rows], [null, all]);
  // Also not the one of its own mask.
  link.setSelection('table', [1]);
  assert.deepEqual(await collectErrors(() => b.plot.dispose()), ['too many rows']);
  const last = createFakePlot();
  link.connect('last', last.plot);
  last.view.validateWith(refuse);
  assert.throws(() => link.dispose(), /too many rows/);
  assert.deepEqual([c.rows, c.listener], [all, undefined]);
}

// A view that refuses a preview ends it everywhere.
{
  const { link, plots: [a, b, c] } = connect();
  b.view.validateWith(({ activeSourceIndices }) => {
    if (activeSourceIndices.length < 2) throw new Error('too few rows');
  });
  link.preview('table', [1]);
  assert.deepEqual(await collectErrors(nextFrame), ['too few rows']);
  assert.deepEqual([a.rows, b.rows, c.rows], [all, all, all]);
}

// A plot that fails while it is cleared does not stop the selection that replaces it.
{
  const { link, plots: [a] } = connect('single');
  const failing = createFakePlot(undefined, undefined, 'clear');
  link.connect('failing', failing.plot);
  failing.listener.commit(gesture([5]));
  const plot = createFakePlot(undefined, gesture([3]));
  assert.deepEqual(await collectErrors(() => link.connect('d', plot.plot)), ['clear']);
  assert.deepEqual([a.rows, failing.rows, link.getSelection('failing'), link.getCount()], [[3], [3], null, 1]);
  link.setSelection('failing', [6]);
  assert.throws(() => link.setSelection('table', [7]), /clear/);
  assert.deepEqual([a.rows, link.getSelection('table')], [[7], Uint32Array.of(7)]);
}

// A plot that cannot show the selection of the application leaves it alone.
{
  const { link, plots: [a] } = connect();
  link.setSelection('d', [1]);
  const plot = createFakePlot(undefined, undefined, 'show');
  assert.throws(() => link.connect('d', plot.plot), /show/);
  assert.deepEqual([link.getSelection('d'), a.rows, plot.listener, plot.rows], [Uint32Array.of(1), [1], undefined, all]);
  link.connect('d', createFakePlot().plot);
  assert.deepEqual(a.rows, [1]);
}

// A view that refuses the rows from before the preview can be asked again.
{
  const { link, plots: [a, b] } = connect();
  link.preview('table', [1, 2]);
  nextFrame();
  const allowA = a.view.validateWith(({ activeSourceIndices }) => {
    if (activeSourceIndices.length > 2) throw new Error('too many rows');
  });
  const allowB = b.view.validateWith(({ activeSourceIndices }) => {
    if (activeSourceIndices.length < 2) throw new Error('too few rows');
  });
  link.preview('table', [1]);
  assert.deepEqual(await collectErrors(nextFrame), ['too few rows', 'too many rows']);
  assert.deepEqual([a.rows, b.rows], [[1], all]);
  allowA();
  allowB();
  link.cancelPreview();
  assert.deepEqual([a.rows, b.rows], [all, all]);
}

// One array can serve every step of a preview.
{
  const { link, plots: [a] } = connect();
  const mask = createRowMask([1], rowCount);
  link.preview('table', { mask });
  nextFrame();
  mask[0] = 1 << 2;
  link.preview('table', { mask });
  nextFrame();
  assert.deepEqual(a.rows, [2]);
  link.setSelection('table', { mask });
  assert.deepEqual(a.rows, [2]);
}

// A view that ends the preview while it is shown.
{
  const { link, plots: [a, b, c] } = connect();
  const stop = b.view.on('change', () => link.cancelPreview());
  link.preview('table', [1]);
  nextFrame();
  stop();
  assert.deepEqual([a.rows, b.rows, c.rows], [all, all, all]);
}

assert.throws(() => createPlotLink({ rowCount: 2 ** 32 }), TypeError);

// Linking and unlinking.
{
  const { link, plots: [a, b, c] } = connect();
  assert.throws(() => link.connect('a', createFakePlot().plot), /already linked/);
  assert.throws(() => link.connect('d', a.plot), /already uses this client view/);
  assert.throws(() => link.connect('d', { dispose() {}, hostElement: null as unknown as HTMLElement }), /clientView/);
  link.setSelection('a', null);
  const closed = createFakePlot();
  const first = link.connect('d', closed.plot);
  closed.plot.dispose();
  link.connect('d', createFakePlot().plot);
  a.listener.commit(gesture([1]));
  b.listener.commit(gesture([1, 2]));
  a.plot.dispose();
  assert.deepEqual([b.rows, c.rows], [all, [1, 2]], 'a removed plot no longer filters');
  await Promise.resolve();
  assert.deepEqual(a.rows, all);
  const again = createFakePlot(a.view);
  const connection = link.connect('a', again.plot);
  assert.deepEqual(again.rows, [1, 2]);
  // The handle of a removed plot does not reach the next one with its id.
  first.dispose();
  assert.deepEqual(again.rows, [1, 2]);
  connection.dispose();
  assert.deepEqual(again.rows, all);
}

// With a million rows, a range with a test for its outer steps soon finds its rows without `rows()`.
{
  const count = 1_000_001;
  const link = createPlotLink({ rowCount: count });
  const stepOf = Int16Array.from({ length: count }, (_, row) => row % 11 === 10 ? -1 : row % 10);
  let stepCalls = 0;
  let reads = 0;
  const dimension = { createSteps: () => { stepCalls += 1; return toWork(stepOf); }, key: 'exact', stepCount: 10, values: stepOf };
  let listener!: LinkListener;
  const [source, target] = [0, 1].map(() => createClientDataView({ dataset: { fields: {}, rowCount: count } })) as [ClientDataView, ClientDataView];
  registerLinkAdapter(source, { ...withoutTiles(source), observe(next) { listener = next; return { dispose() {} }; }, rowCount: count });
  registerLinkAdapter(target, { ...withoutTiles(target), rowCount: count });
  link.connect('a', source as unknown as Parameters<typeof link.connect>[1]);
  link.connect('b', target as unknown as Parameters<typeof link.connect>[1]);
  for (const [first, end] of [[2, 6], [3, 6], [0, 10], [7, 9]] as const) {
    const expected = new Uint32Array(Math.ceil(count / 32));
    stepOf.forEach((step, row) => { if (step >= first && step < end && (step !== first || row % 2 === 0)) expected[row >>> 5]! |= 1 << (row & 31); });
    listener.preview({
      kind: 'replace', range: { dimension, exact: { matches: (row) => row % 2 === 0, partialSteps: [first] }, steps: [[first, end]] },
      rows() { reads += 1; return expected; },
    });
    // On a busy computer, the target can only follow in a later frame.
    const isShown = () => target.evaluate().activeMask.every((word, index) => word === expected[index]);
    for (let frame = 0; frame < 20 && !isShown(); frame += 1) {
      nextFrame();
      await Promise.resolve();
    }
    // A comparison of the masks themselves would write a text of many megabytes.
    assert.ok(isShown(), `rows of the steps ${first} to ${end}`);
    if (reads === 1) await new Promise((done) => setTimeout(done, 300));
  }
  assert.deepEqual([reads, stepCalls], [1, 1], 'one gesture looks up the steps once');
  link.dispose();
}

// A frame without time left goes on in the next one. All plots get one shape before the next one, and the last one reaches them all.
{
  const { link, plots } = connect();
  const [a, b, c] = plots;
  const now = performance.now;
  let time = 0;
  performance.now = () => time;
  try {
    const next = async () => {
      nextFrame();
      await Promise.resolve();
    };
    for (const plot of [b, c]) plot.view.on('change', () => { time += 20; });
    let reads = 0;
    a.listener.preview({ kind: 'replace', rows: () => { reads += 1; return createRowMask([1, 2], rowCount); } });
    await next();
    assert.deepEqual([b.rows, c.rows], [[1, 2], all], 'one plot per frame');
    a.listener.preview(gesture([1]));
    await next();
    assert.deepEqual([b.rows, c.rows], [[1, 2], [1, 2]], 'the plot that waits gets the same rows');
    assert.equal(reads, 1, 'one look at the rows serves all plots');
    await next();
    assert.deepEqual([b.rows, c.rows], [[1], [1, 2]]);
    await next();
    assert.deepEqual([b.rows, c.rows], [[1], [1]]);
    await next();
    assert.equal(frames.length, 0, 'nothing is left to do');
    a.listener.preview(gesture([3]));
    await next();
    a.listener.commit(gesture([4]));
    assert.deepEqual([b.rows, c.rows], [[4], [4]], 'a commit reaches all plots at once');
    await next();
    assert.deepEqual([b.rows, c.rows], [[4], [4]]);
  } finally { performance.now = now; }
  link.dispose();
}

// Plots that draw in the next frame leave less time for others there.
{
  const now = performance.now;
  let time = 0;
  performance.now = () => time;
  let timestamp = 0;
  /** Runs a frame of the page, in which the plots draw before the link goes on. */
  const run = (draw: number, look: (frame: PreviewFrames) => void) => {
    time += 100;
    timestamp += 1;
    for (const frame of frames.splice(0)) frame(timestamp);
    time += draw;
    timing.begin(timestamp);
    look(timing);
  };
  const timing = new PreviewFrames(() => 1_000_000);
  const [slow, quick] = [{}, {}];
  try {
    for (let step = 0; step < 8; step += 1) {
      run(0, () => { assert.ok(timing.hasTime(slow), 'a free frame has time for any plot'); timing.run(slow, () => { time += 5; }); });
      run(20, () => assert.equal(timing.hasTime(slow), false));
      run(0, () => timing.run(quick, () => { time += 0.1; }));
      run(1, () => { assert.ok(timing.hasTime(quick)); timing.run(quick, () => undefined); });
    }
    run(1, () => {
      timing.run(quick, () => undefined);
      assert.equal(timing.hasTime(slow), false, 'both would draw in the next frame');
    });
  } finally { performance.now = now; }
}

console.log('plot link tests passed');

// All unit files share one process.
Object.assign(globalThis, originalFrames);
