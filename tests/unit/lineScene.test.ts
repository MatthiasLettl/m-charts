import assert from 'node:assert/strict';

import { defineRows, RowList } from '../../packages/m-charts/src/client-data-view/core/rowList.ts';
import { rowMaskLength } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { calculateLineDomain, DEFAULT_LINE_COLORS, resolveLineSpec } from '../../packages/m-charts/src/m-line/core/spec.ts';
import { LineScene, type LineFrame, type LineSceneOptions } from '../../packages/m-charts/src/m-line/core/lineScene.ts';
import { packLineColor } from '../../packages/m-charts/src/m-line/core/linePoints.ts';
import type { LineColumns, LinePlotSpec } from '../../packages/m-charts/src/m-line/core/types.ts';

const spec: LinePlotSpec = { plots: [{ id: 'p', label: 'P', lines: [{ yKey: 'a' }] }], xLabel: 'X' };
const range = (min: number, max: number) => ({ max, min });
const toIds = (count: number) => Array.from({ length: count }, (_, row) => `row-${row}`);

function createScene(columns: Partial<LineColumns> & Pick<LineColumns, 'x' | 'y'>, options: Partial<Omit<LineSceneOptions, 'spec'>> & { spec?: LinePlotSpec } = {}) {
  const scene = new LineScene({
    columns: { ids: toIds(columns.x.length), ...columns },
    viewport: { x: range(0, 10), yByPlot: { p: range(0, 10) } },
    ...options,
    spec: resolveLineSpec(options.spec ?? spec),
  });
  scene.resize(1_000, 400, 1_000);
  return scene;
}

/** Runs of connected points as [x, y] in data coordinates, and what they look like. */
function readLines({ draws }: LineFrame, kind: 'line' | 'mark' = 'line', viewport = { x: range(0, 10), y: range(0, 10) }) {
  return draws.filter((draw) => draw.kind === kind).flatMap(({ count, first, points, scissor }) => {
    const lines: { color: number; points: number[][]; style: number }[] = [];
    let open: (typeof lines)[number] | null = null;
    for (let point = first; point < first + count; point += 1) {
      const style = points.words[point * 5 + 3]!;
      const x = (points.floats[point * 5]! - scissor.x) / scissor.width * (viewport.x.max - viewport.x.min) + viewport.x.min;
      const y = viewport.y.max - (points.floats[point * 5 + 1]! - scissor.y) / scissor.height * (viewport.y.max - viewport.y.min);
      if (open === null) lines.push(open = { color: points.words[point * 5 + 2]!, points: [], style });
      open.points.push([Math.round(x * 100) / 100, Math.round(y * 100) / 100]);
      if ((style & 8191) === 0) open = null;
    }
    return lines;
  });
}

// Missing and filtered rows leave gaps, and a row without neighbors becomes a dot.
{
  const x = Float64Array.of(1, 2, 3, 4, 5, 6, 7);
  const a = Float64Array.of(1, 2, Number.NaN, 4, Number.NaN, 6, 7);
  const scene = createScene({ x, y: { a } });
  assert.deepEqual(readLines(scene.getFrame()).map(({ points }) => points), [[[1, 1], [2, 2]], [[6, 6], [7, 7]]]);
  assert.deepEqual(readLines(scene.getFrame(), 'mark')[0]!.points, [[4, 4], [4, 4]]);

  scene.update({ connectGaps: true });
  assert.deepEqual(readLines(scene.getFrame()).map(({ points }) => points), [[[1, 1], [2, 2], [4, 4], [6, 6], [7, 7]]]);

  // Row 1 is filtered.
  scene.update({ columns: { activeMask: Uint32Array.of(0b1111101), ids: toIds(7), x, y: { a } }, connectGaps: false });
  assert.deepEqual(readLines(scene.getFrame()).map(({ points }) => points), [[[6, 6], [7, 7]]]);
  assert.deepEqual(readLines(scene.getFrame(), 'mark').map(({ points }) => points[0]), [[1, 1], [4, 4]]);
}

// Unsorted rows and a series column give one sorted line per series, each with its own color.
{
  const scene = createScene({
    series: Uint8Array.of(1, 0, 1, 0), x: Float64Array.of(6, 4, 2, 1), y: { a: Float64Array.of(3, 4, 5, 6) },
  }, { spec: { ...spec, series: [{ label: 'One' }, { color: [1, 2, 3, 255], width: 3 }] } });
  assert.deepEqual(readLines(scene.getFrame()), [
    { color: packLineColor(DEFAULT_LINE_COLORS[0]!), points: [[1, 6], [4, 4]], style: (1 << 16) | 48 },
    { color: packLineColor([1, 2, 3, 255]), points: [[2, 5], [6, 3]], style: (2 << 16) | 96 },
  ]);
  assert.deepEqual(scene.getLines().map(({ label, lineId, series, width }) => [label, lineId, series, width]),
    [['One', 'a:0', 0, 1.5], ['Series 1', 'a:1', 1, 3]]);
}

// Styles per row win over the line, and a color without alpha leaves the line as it is.
{
  const scene = createScene({
    color: Uint32Array.of(0, 0xff0000ff, 0), opacity: Float32Array.of(1, 0.5, 1),
    width: Float32Array.of(0, 4, 0), x: Float64Array.of(1, 2, 3), y: { a: Float64Array.of(1, 1, 1) },
  });
  const { first, points } = scene.getFrame().draws.find(({ kind }) => kind === 'line')!;
  const line = packLineColor(DEFAULT_LINE_COLORS[0]!);
  assert.deepEqual([0, 1].map((point) => points.words[(first + point) * 5 + 2]), [line, packLineColor([255, 0, 0, 255], 0.5)]);
  assert.deepEqual([0, 1].map((point) => (points.words[(first + point) * 5 + 3]! & 8191) / 32), [1.5, 4]);
}

// Many rows keep the first, smallest, largest and last value of every pixel column.
{
  let state = 5;
  const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;
  const count = 200_000;
  const x = Float64Array.from({ length: count }, (_, row) => row / count * 10);
  const a = Float64Array.from({ length: count }, () => 4 + random());
  a[123_456] = 9;
  a[77_777] = 1;
  const scene = createScene({ x, y: { a } });
  const frame = scene.getFrame();
  const [line, ...rest] = readLines(frame);
  assert.equal(rest.length, 0);
  assert.ok(scene.pointCount < 4 * 1_000 + 10, `${scene.pointCount} points`);
  assert.equal(Math.max(...line!.points.map(([, y]) => y!)), 9);
  assert.equal(Math.min(...line!.points.map(([, y]) => y!)), 1);
  for (let point = 1; point < line!.points.length; point += 1) {
    assert.ok(line!.points[point]![0]! >= line!.points[point - 1]![0]!, 'A line goes from left to right.');
  }
  // The extremes of any pixel column are the ones of its rows.
  const { count: drawn, first, points: { floats }, scissor } = frame.draws.find(({ kind }) => kind === 'line')!;
  for (const column of [100, 333, 700]) {
    const inColumn = Array.from({ length: drawn }, (_, point) => first + point)
      .filter((point) => Math.floor(floats[point * 5]! - scissor.x) === column).map((point) => floats[point * 5 + 1]!);
    const from = Math.ceil(column / scissor.width * count);
    const to = Math.ceil((column + 1) / scissor.width * count);
    const values = Array.from(a.subarray(from, to));
    const toPixel = (value: number) => scissor.y + (10 - value) / 10 * scissor.height;
    assert.ok(Math.abs(Math.max(...inColumn) - toPixel(Math.min(...values))) < 0.01);
    assert.ok(Math.abs(Math.min(...inColumn) - toPixel(Math.max(...values))) < 0.01);
  }
  // Hovering finds the peak and not a neighbor of it.
  const peakX = scissor.x + 123_456 / count * scissor.width;
  assert.equal(scene.lookup({ pointerCssX: peakX + 1, pointerCssY: scissor.y + 30, source: 'shift-hover' })?.point.sourceIndex, 123_456);
}

// Hiding every line in one subplot leaves its background and the other subplot's scales intact.
for (const length of [10, 10_000]) {
  const x = Float64Array.from({ length }, (_, i) => 10 * i / length);
  const scale = range(0, 10);
  const scene = createScene({ x, y: { a: x, b: x.map((v) => 10 - v) } }, {
    selectedSourceIndices: Uint32Array.from(x, (_, i) => i),
    spec: { xLabel: 'X', plots: [
      { id: 'empty', label: 'Empty', yKey: 'a', lines: [] },
      { id: 'p', label: 'P', yAxes: [{ id: 'a' }, { id: 'b' }], lines: [{ yKey: 'a' }, { yKey: 'b', yAxisId: 'b' }] },
    ] },
    viewport: { x: scale, yByPlot: { empty: scale, p: scale }, yByAxis: { p: { b: scale } } },
  });
  const { draws, views } = scene.getFrame();
  assert.deepEqual(views.map(({ id }) => id), ['empty', 'p']);
  assert.equal(draws.filter(({ kind }) => kind === 'area').length, 2);
  assert.ok(draws.filter(({ kind }) => kind === 'line').length >= 4);
  scene.dispose();
}

// A gap stays open where many rows share a pixel column.
{
  const count = 200_000;
  const x = Float64Array.from({ length: count }, (_, row) => row / count * 10);
  const a = Float64Array.from({ length: count }, (_, row) => (row < 100_090 ? 1 : 9));
  a[100_090] = Number.NaN;
  const scene = createScene({ x, y: { a } });
  const heights = () => readLines(scene.getFrame()).map(({ points }) => [...new Set(points.map(([, y]) => y))]);
  assert.deepEqual(heights(), [[1], [9]]);
  scene.update({ connectGaps: true });
  assert.deepEqual(heights(), [[1, 9]]);
}

// Lines that are almost reduced stay within the points of an image together.
{
  const [seriesCount, rowCount] = [250, 10_000];
  const count = seriesCount * rowCount;
  const scene = createScene({
    series: Uint8Array.from({ length: count }, (_, row) => row / rowCount),
    x: Float64Array.from({ length: count }, (_, row) => row % rowCount / rowCount * 10), y: { a: new Float64Array(count).map((_, row) => row % 7) },
  });
  scene.resize(1_500, 400, 1_500);
  scene.getFrame();
  assert.ok(scene.pointCount < 1_510_000, `${scene.pointCount} points`);
}

// Gaps and cut lines count as well.
for (const [name, value] of [['gaps', (row: number) => (row % 2 ? 5 : Number.NaN)], ['cut', (row: number) => (row % 2 ? 1e6 : -1e6)]] as const) {
  const [seriesCount, rowCount] = [250, 10_000];
  const count = seriesCount * rowCount;
  const scene = createScene({
    series: Uint8Array.from({ length: count }, (_, row) => row / rowCount),
    x: Float64Array.from({ length: count }, (_, row) => row % rowCount / rowCount * 10), y: { a: Float64Array.from({ length: count }, (_, row) => value(row)) },
  });
  scene.resize(1_500, 400, 1_500);
  scene.getFrame();
  assert.ok(scene.pointCount < 1_650_000, `${name}: ${scene.pointCount} points`);
}

// Thousands of selected lines get wider pixel columns instead of more points. The lines behind them stay as they are.
{
  const [seriesCount, rowCount] = [10_000, 256];
  const count = seriesCount * rowCount;
  const scene = createScene({
    series: Uint16Array.from({ length: count }, (_, row) => row / rowCount),
    x: Float64Array.from({ length: count }, (_, row) => row % rowCount / rowCount * 10), y: { a: Float64Array.from({ length: count }, (_, row) => [4, 8, 2, 6][row % 4]!) },
  }, { selectedSourceIndices: Uint32Array.from({ length: count }, (_, row) => row) });
  scene.getFrame();
  assert.ok(scene.pointCount < 2_400_000, `${scene.pointCount} points`);
}

// Several rows at the end of the view keep their peak.
{
  const scene = createScene({ x: Float64Array.of(0, 5, 10, 10, 11), y: { a: Float64Array.of(2, 2, 2, 9, 2) } });
  const [line] = readLines(scene.getFrame());
  assert.equal(Math.max(...line!.points.map(([, y]) => y!)), 9);
}

// The selected part of a line has no segment that the line does not have.
{
  const x = Float64Array.of(1, 2, 3, 4, 5);
  const scene = createScene({ x, y: { a: Float64Array.of(9, 5, 1, Number.NaN, 9) } }, {
    connectGaps: true, selectedSourceIndices: Uint32Array.of(0, 2, 4),
  });
  const lines = readLines(scene.getFrame()).map(({ points }) => points);
  assert.deepEqual(lines, [[[1, 9], [2, 5], [3, 1], [5, 9]], [[3, 1], [5, 9]], [[3, 1], [5, 9]]]);
}

// Lines that leave the plot are cut close to it, so that they stay exact.
{
  const scene = createScene({ x: Float64Array.of(-1e9, 1e9), y: { a: Float64Array.of(-1e9, 1e9) } });
  const [line] = readLines(scene.getFrame());
  const [start, end] = [line!.points[0]!, line!.points.at(-1)!];
  assert.ok(Math.abs(start[0]!) < 100 && Math.abs(end[0]!) < 100);
  assert.ok(Math.abs(start[0]! - start[1]!) < 0.02 && Math.abs(end[0]! - end[1]!) < 0.02, 'The line keeps its slope.');
}

// A hover describes every line at the same position.
{
  const lines: LinePlotSpec = {
    plots: [
      { id: 'p', label: 'P', lines: [{ label: 'First', yKey: 'a' }, { id: 'second', yKey: 'b' }] },
      { id: 'q', label: 'Q', yKey: 'c' },
    ],
    xLabel: 'X',
  };
  const scene = createScene({
    x: Float64Array.of(1, 5, 9),
    y: { a: Float64Array.of(1, 2, 3), b: Float64Array.of(8, Number.NaN, 8), c: Float64Array.of(4, 5, 6) },
  }, { spec: lines, viewport: { x: range(0, 10), yByPlot: { p: range(0, 10), q: range(0, 10) } } });
  const hover = scene.getRowHover(0, 'p')!;
  assert.equal(hover.line.label, 'First');
  assert.deepEqual(hover.values.map(({ lineId, plotId, y }) => [lineId, plotId, y]), [['a', 'p', 1], ['second', 'p', 8], ['c', 'q', 4]]);
  // The second line has no value in the middle.
  assert.deepEqual(scene.getRowHover(1, 'p')!.values.map(({ lineId }) => lineId), ['a', 'c']);
  scene.update({ hoverSourceIndex: 0 });
  assert.equal(scene.getFrame().hoverDraws.length, 2);
  scene.update({ hoverSourceIndex: null });
  assert.equal(scene.getFrame().hoverDraws.length, 0);
}

// The pointer, the legend and the line itself share the projected position and report the original values.
{
  const scene = createScene({
    x: Float64Array.of(1, 5, 9), y: { a: Float64Array.of(2, 2, 2), b: Float64Array.of(170, 180, 190) },
  }, {
    spec: { ...spec, plots: [{ id: 'p', label: 'P', yAxes: [{ id: 'small' }, { id: 'large' }], lines: [{ yKey: 'a' }, { yKey: 'b', yAxisId: 'large' }] }] },
    viewport: { x: range(0, 10), yByPlot: { p: range(0, 10) }, yByAxis: { p: { large: range(100, 200) } } },
  });
  const frame = scene.getFrame();
  assert.deepEqual(readLines(frame).map(({ points }) => points), [[[1, 2], [5, 2], [9, 2]], [[1, 7], [5, 8], [9, 9]]]);
  assert.deepEqual(scene.getLines().map(({ yAxisId }) => yAxisId), ['small', 'large']);
  const { height, width, x, y } = frame.draws[0]!.scissor;
  for (const [index, fraction] of [0.8, 0.2].entries()) {
    const pointerCssY = y + height * fraction;
    const hover = scene.lookup({ pointerCssX: x + width / 2, pointerCssY, source: 'shift-hover' })!;
    assert.deepEqual(hover.values.map(({ y, yAxisId }) => [yAxisId, y]), [['small', 2], ['large', 180]]);
    assert.equal(hover.point.yAxisId, ['small', 'large'][index]);
    assert.equal(hover.line.yAxisId, hover.point.yAxisId);
    assert.ok(Math.abs(hover.line.canvasPoint.canvasY - pointerCssY) < 1);
  }
  scene.update({ visualizationMode: 'area', areaBaseline: 0 });
  const areas = scene.getFrame().draws.map(({ kind }) => kind);
  // One background, followed by both fills and finally the strokes.
  assert.deepEqual(areas, ['area', 'area', 'area', 'line', 'line']);
  // Both axes draw into one depth buffer. All lines precede the selected lines and their halos.
  scene.update({ selectedSourceIndices: Uint32Array.of(0, 1, 2) });
  assert.deepEqual(readLines(scene.getFrame()).map(({ style }) => style >>> 16), [1, 2, 3, 4, 5, 6]);
}

// Two series can share a source row. Highlight all of its visible occurrences, for sparse and dense selections.
for (const count of [4, 100]) {
  const scene = createScene({
    x: Float64Array.from({ length: count }, (_, i) => (i + 1) / count * 10),
    series: Uint8Array.from({ length: count }, (_, i) => i % 2),
    y: { a: Float64Array.from({ length: count }, (_, i) => i % 2 ? 175 : 3) },
    sourceIndex: Uint32Array.from({ length: count }, (_, i) => Math.floor(i / 2)),
  }, {
    spec: { ...spec, plots: [{ id: 'p', label: 'P', yKey: 'a', yAxes: [{ id: 'a' }, { id: 'b' }] }], series: [{}, { yAxisId: 'b' }] },
    viewport: { x: range(0, 10), yByPlot: { p: range(0, 10) }, yByAxis: { p: { b: range(100, 200) } } },
    selectedSourceIndices: Uint32Array.of(0),
  });
  assert.deepEqual(readLines(scene.getFrame(), 'mark').map(({ points }) => points[0]![1]), [3, 3, 7.5, 7.5]);
  const { height, width, x, y } = scene.getFrame().draws[0]!.scissor;
  const hover = scene.lookup({ pointerCssX: x + width * 2 / count, pointerCssY: y + height / 4, source: 'shift-hover' })!;
  assert.equal(hover.point.yAxisId, 'b');
  scene.update({ hoverSourceIndex: hover.point.sourceIndex });
  assert.ok(Math.abs(scene.getFrame().hoverDraws[0]!.points.floats[0]! - hover.canvasPoint.canvasX) < 1);
  scene.dispose();
}

// A line without a row close to the hovered one has no value there.
{
  const scene = createScene({
    series: Uint8Array.of(0, 0, 0, 1, 1), x: Float64Array.of(1, 5, 9, 1, 9), y: { a: Float64Array.of(1, 1, 1, 9, 9) },
  });
  assert.deepEqual(scene.getRowHover(0, 'p')!.values.map(({ series }) => series), [0, 1]);
  assert.deepEqual(scene.getRowHover(1, 'p')!.values.map(({ series }) => series), [0]);
  // Pointing at the middle of a segment finds its line, although a row of the other one is closer.
  const { height, width, x, y } = scene.getFrame().draws[0]!.scissor;
  const hover = scene.lookup({ pointerCssX: x + width * 0.5, pointerCssY: y + height * 0.4, source: 'shift-hover' })!;
  assert.equal(hover.line.series, 1);
}

// A steep segment between two close rows counts as well.
{
  const scene = createScene({
    series: Uint8Array.of(0, 1, 0, 1), x: Float64Array.of(4.98, 4.98, 5.02, 5.02), y: { a: Float64Array.of(1, 6, 9, 6) },
  });
  const { height, width, x, y } = scene.getFrame().draws[0]!.scissor;
  assert.equal(scene.lookup({ pointerCssX: x + width * 0.5, pointerCssY: y + height * 0.5, source: 'shift-hover' })!.line.series, 0);
}

// So does a steep segment next to the pointer.
{
  const scene = createScene({
    series: Uint8Array.of(0, 0, 1, 1), x: Float64Array.of(5.02, 5.021, 1, 9), y: { a: Float64Array.of(1, 9, 6, 6) },
  });
  const { height, width, x, y } = scene.getFrame().draws[0]!.scissor;
  assert.equal(scene.lookup({ pointerCssX: x + width * 0.5, pointerCssY: y + height * 0.5, source: 'shift-hover' })!.line.series, 0);
}

// The pointer is on a noisy line everywhere between its peaks, although another line has a row closer by.
for (const count of [2_000, 200_000]) {
  const x = Float64Array.from({ length: count }, (_, row) => row / count * 10);
  const scene = createScene({
    x, y: { a: Float64Array.from(x, (_, row) => 5 + 2 * Math.sin(row * 12.9898)), b: new Float64Array(count).fill(4.5) },
  }, { spec: { plots: [{ id: 'p', label: 'P', lines: [{ yKey: 'a' }, { yKey: 'b' }] }], xLabel: 'X' } });
  const { height, width, x: left, y: top } = scene.getFrame().draws[0]!.scissor;
  for (let share = 0.1; share < 0.9; share += 0.007) {
    const hover = scene.lookup({ pointerCssX: left + width * share, pointerCssY: top + height * 0.45, source: 'shift-hover' })!;
    assert.equal(hover.line.lineId, 'a');
  }
}

// The closer end of a segment can lie outside of the view.
{
  const scene = createScene({
    series: Uint8Array.of(0, 0, 1), x: Float64Array.of(-0.1, 4, 3), y: { a: Float64Array.of(5, 5, 4) },
  });
  const { height, width, x, y } = scene.getFrame().draws[0]!.scissor;
  assert.equal(scene.lookup({ pointerCssX: x + width * 0.1, pointerCssY: y + height * 0.5, source: 'shift-hover' })!.line.series, 0);
}

// A selected row without neighbors keeps its halo at every line width.
for (const lineWidthScale of [1, 2, 4]) {
  const scene = createScene({ x: Float64Array.of(5), y: { a: Float64Array.of(5) } }, { lineWidthScale, selectedSourceIndices: Uint32Array.of(0) });
  const [, halo, dot] = readLines(scene.getFrame(), 'mark').map(({ style }) => (style & 8191) / 32);
  assert.equal(halo! - dot!, 4);
}

// Missing rows below the pointer do not hide a line that connects across them.
for (const count of [5, 32, 33, 1000]) {
  const missing = Array.from({ length: count }, () => Number.NaN);
  const scene = createScene({
    series: Uint8Array.of(0, ...missing.map(() => 0), 0, 1),
    x: Float64Array.of(1, ...missing.map((_, row) => 4.99 + 0.02 * row / count), 9, 5),
    y: { a: Float64Array.of(9, ...missing, 9, 1) },
  }, { connectGaps: true });
  const { height, width, x, y } = scene.getFrame().draws[0]!.scissor;
  assert.equal(scene.lookup({ pointerCssX: x + width * 0.5, pointerCssY: y + height * 0.1, source: 'shift-hover' })!.line.series, 0);
}

// A gap below the pointer belongs to no line, however many rows are around it.
for (const count of [6, 32, 34, 1000]) {
  const scene = createScene({
    series: Uint8Array.from({ length: count + 3 }, (_, row) => row < count + 1 ? 0 : 1),
    x: Float64Array.from({ length: count + 3 }, (_, row) => row < count + 1 ? 4.99 + 0.02 * row / count : row === count + 1 ? 1 : 9),
    y: { a: Float64Array.from({ length: count + 3 }, (_, row) =>
      row < count / 2 ? 1 : row === count / 2 ? Number.NaN : row < count + 1 ? 9 : 5) },
  });
  scene.update({ viewport: { x: range(1, 9), yByPlot: { p: range(0, 10) } } });
  const { height, width, x, y } = scene.getFrame().draws[0]!.scissor;
  assert.equal(scene.lookup({ pointerCssX: x + width / 2, pointerCssY: y + height / 2, source: 'shift-hover' })!.line.series, 1);
}

// Hover finds every peak that is drawn, also a lower one next to a higher one.
{
  const count = 100_000;
  const [low, high] = [50_000, 50_200];
  const scene = createScene({
    x: Float64Array.from({ length: count }, (_, row) => row / count * 10),
    y: { a: Float64Array.from({ length: count }, (_, row) => row === low ? 6 : row === high ? 9 : 1) },
  });
  const { height, width, x, y } = scene.getFrame().draws[0]!.scissor;
  assert.equal(scene.lookup({ pointerCssX: x + width / 2 - 0.2, pointerCssY: y + height * 0.4, source: 'shift-hover' })!.line.sourceIndex, low);
}

// Many rows with the same X are all drawn, so each of them can be hovered.
{
  const count = 41;
  const scene = createScene({ x: new Float64Array(count).fill(5), y: { a: Float64Array.from({ length: count }, (_, row) => 1 + row / 5) } });
  const { height, width, x, y } = scene.getFrame().draws[0]!.scissor;
  for (let row = 0; row < count; row += 1) {
    const hover = scene.lookup({ pointerCssX: x + width / 2, pointerCssY: y + height * (1 - (1 + row / 5) / 10), source: 'shift-hover' })!;
    assert.equal(hover.line.sourceIndex, row);
    assert.ok(hover.distancePx < 0.01);
  }
}

// The values of the other lines come from the view as well, even if a row outside of it is closer.
for (const [inside, expected] of [[0.05, [0, 1]], [10.1, [0]]] as const) {
  const scene = createScene({
    series: Uint8Array.of(0, 1, 1), x: Float64Array.of(0.01, -0.01, inside), y: { a: Float64Array.of(5, 4, 3) },
  });
  const { height, x, y } = scene.getFrame().draws[0]!.scissor;
  const { values } = scene.lookup({ pointerCssX: x + 1, pointerCssY: y + height / 2, source: 'shift-hover' })!;
  assert.deepEqual(values.map(({ series }) => series), expected);
  assert.ok(values.every((value) => value.x >= 0));
}

// A higher peak just outside of the view does not hide one inside of it.
{
  const x = Float64Array.from({ length: 40_000 }, (_, row) => row / 20);
  const a = new Float64Array(x.length).fill(1);
  const [outside, inside] = [500.05 * 20, 500.75 * 20].map(Math.round) as [number, number];
  a[outside] = 9;
  a[inside] = 6;
  const scene = createScene({ x, y: { a } }, { viewport: { x: range(500.5, 1384.5), yByPlot: { p: range(0, 10) } } });
  const { height, x: left, y } = scene.getFrame().draws[0]!.scissor;
  assert.equal(scene.lookup({ pointerCssX: left + 0.1, pointerCssY: y + height * 0.4, source: 'shift-hover' })!.line.sourceIndex, inside);
}

// Dashes start again with a block of rows, also when its first row is missing.
{
  const count = 3_000;
  const x = Float64Array.from({ length: count }, (_, row) => row);
  const a = Float64Array.from(x, (row) => row === 1024 ? Number.NaN : 5);
  const scene = createScene({ x, y: { a } }, {
    spec: { plots: [{ id: 'p', label: 'P', lines: [{ dash: 'dashed', yKey: 'a' }] }], xLabel: 'X' },
  });
  const phases = [1024, 1025, 1026].map((min) => {
    scene.update({ viewport: { x: range(min, min + 100), yByPlot: { p: range(0, 10) } } });
    const { count: pointCount, first, points, scissor } = scene.getFrame().draws.find(({ kind }) => kind === 'line')!;
    const at = Array.from({ length: pointCount }, (_, point) => first + point)
      .find((point) => Math.abs((points.floats[point * 5]! - scissor.x) / scissor.width * 100 + min - 1030) < 0.01)!;
    return points.floats[at * 5 + 4]!;
  });
  for (const phase of phases) assert.ok(Math.abs(phase - phases[0]!) < 0.01, phases.join());
}

// Dashes move with the data, whatever the width of a row is.
{
  const count = 2_000;
  const x = Float64Array.from({ length: count }, (_, row) => row / count * 10);
  const scene = createScene({ width: new Float32Array(count).fill(4), x, y: { a: new Float64Array(count).fill(5) } }, {
    spec: { plots: [{ id: 'p', label: 'P', lines: [{ dash: 'dashed', yKey: 'a' }] }], xLabel: 'X' },
  });
  const phases = [0, 0.1].map((min) => {
    scene.update({ viewport: { x: range(min, min + 5), yByPlot: { p: range(0, 10) } } });
    const { first, points, scissor } = scene.getFrame().draws.find(({ kind }) => kind === 'line')!;
    // Phase that the axis had at 0, since the first drawn row changes.
    const px = points.floats[first * 5]! - scissor.x + min / 5 * scissor.width;
    return ((points.floats[first * 5 + 4]! - px) % 24 + 24) % 24;
  });
  assert.ok(Math.abs((phases[0]! - phases[1]! + 36) % 24 - 12) < 0.01, phases.join());
}

// Hover has the color of the row, or the one of its line.
{
  const x = Float64Array.of(4, 6);
  const scene = createScene({ color: Uint32Array.of(0xff0000ff, 0), colorFormat: 'rgba32', x, y: { a: x } });
  assert.deepEqual([0, 1].map((row) => scene.getRowHover(row, 'p')!.line.color), [[255, 0, 0, 255], DEFAULT_LINE_COLORS[0]]);
}

// The dash pattern stops in a gap, also when the gap has left the view.
{
  const a = Float64Array.of(1, 1, Number.NaN, 3, 3, 3);
  const scene = createScene({ x: Float64Array.of(1, 2, 3, 4, 5, 6), y: { a } }, {
    spec: { plots: [{ id: 'p', label: 'P', lines: [{ dash: 'dashed', yKey: 'a' }] }], xLabel: 'X' },
  });
  const [before, after] = [1.9, 3.9].map((min) => {
    scene.update({ viewport: { x: range(min, min + 5), yByPlot: { p: range(0, 10) } } });
    const last = scene.getFrame().draws.find(({ kind }) => kind === 'line')!;
    return last.points.floats[(last.first + last.count - 2) * 5 + 4]!;
  });
  assert.ok(Math.abs(before! - after!) < 0.01);
}

// With many lines, the hovered one has a dot in every subplot.
{
  const series = Uint8Array.from({ length: 80 }, (_, row) => row);
  const scene = createScene({ series, x: new Float64Array(80).fill(5), y: { a: new Float64Array(80).fill(5), b: new Float64Array(80).fill(5) } }, {
    spec: { plots: [{ id: 'p', label: 'P', yKey: 'a' }, { id: 'q', label: 'Q', yKey: 'b' }], xLabel: 'X' },
    viewport: { x: range(0, 10), yByPlot: { p: range(0, 10), q: range(0, 10) } },
  });
  scene.getRowHover(3, 'p');
  scene.update({ hoverSourceIndex: 3 });
  // Guide, ring and dot are two points each.
  assert.deepEqual(scene.getFrame().hoverDraws.map(({ count }) => count), [6, 6]);
}

// Appended rows continue a line, also when they arrive before the last ones.
for (const next of [Float64Array.of(1, 2, 3, 4), Float64Array.of(1, 2, 4, 3)]) {
  const scene = createScene({ x: next.subarray(0, 2), y: { a: next.subarray(0, 2) } });
  scene.getFrame();
  scene.append({ ids: toIds(4), x: next, y: { a: next } });
  assert.deepEqual(readLines(scene.getFrame())[0]!.points, [[1, 1], [2, 2], [3, 3], [4, 4]]);
}

// A row without a position on X is not drawn, so it does not stretch Y either.
{
  const domain = calculateLineDomain({ ids: toIds(3), x: Float64Array.of(1, Number.NaN, 2), y: { a: Float64Array.of(2, 1e8, 3) } }, spec);
  assert.ok(domain.yByPlot.p!.max < 4);
  // Values on the edge of an area still need some height.
  const flat = calculateLineDomain({ ids: toIds(2), x: Float64Array.of(1, 2), y: { a: Float64Array.of(0, 0) } }, spec, { areaBaseline: 0 });
  assert.ok(flat.yByPlot.p!.max > 0 && flat.yByPlot.p!.min === 0);
}

// Pictures of a subplot go with it.
{
  const x = Float64Array.from({ length: 40_000 }, (_, row) => row / 4_000);
  const plots = ['p', 'q', 'r'].map((id) => ({ id, label: id, yKey: 'a' }));
  const scene = createScene({ x, y: { a: x } }, { spec: { plots, xLabel: 'X' } });
  // Too many points for a single frame.
  Object.assign(scene, { countPoints: () => Infinity });
  const { pictures } = scene as unknown as { pictures: ReadonlyMap<string, unknown> };
  for (let count = 3; count > 0; count -= 1) {
    const spec = resolveLineSpec({ plots: plots.slice(0, count), xLabel: 'X' });
    scene.update({ selectedSourceIndices: Uint32Array.of(7, 8), spec, viewport: { x: range(0, 10), yByPlot: { p: range(0, 10), q: range(0, 10), r: range(0, 10) } } });
    assert.ok(pictures.size <= count * 2);
    scene.getFrame();
    assert.equal(pictures.size, count * 2);
  }
}

// The selected rows of a large table are found over several frames, and until then the lines are there without them.
{
  const count = 1_000_000;
  const x = Float64Array.from({ length: count }, (_, row) => row / count * 10);
  const createSelected = () => {
    const scene = createScene({ x, y: { a: x } });
    Object.assign(scene, { countPoints: () => Infinity });
    scene.getFrame();
    const mask = new Uint32Array(count / 32).fill(-1, count / 64, count / 64 + count / 320);
    scene.update({ selectedSourceIndices: new RowList(mask, count) });
    return scene;
  };
  const scene = createSelected();
  const sizes: number[] = [];
  for (let frame = 0; frame === 0 || scene.isCoarse; frame += 1) sizes.push(scene.getFrame(0).views[0]!.contents.length);
  assert.ok(sizes.length > 10 && sizes[0] === 1 && sizes.at(-1) === 2, sizes.join());
  assert.equal(JSON.stringify(readLines(scene.getFrame())), JSON.stringify(readLines(createSelected().getFrame())));
}

/** Rows in the wrong order, which take a while to sort. */
const LARGE = 200_000;
const largeColumns = (count = LARGE) => ({
  ids: toIds(0), series: Uint8Array.from({ length: count }, (_, row) => row % 5), x: Float64Array.from({ length: count }, (_, row) => (count - row) / count * 10),
  y: { a: Float64Array.from({ length: count }, (_, row) => 5 + 4 * Math.sin(row * 0.37)) },
});

/** The first picture of a large table, on a computer that is too slow for all rows. */
function getSampleFrame(scene: LineScene): LineFrame {
  const { now } = performance;
  let time = now.call(performance);
  performance.now = () => time += 5;
  try { return scene.getFrame(0); } finally {
    performance.now = now;
    assert.ok(scene.isCoarse);
  }
}

// A series that comes with the next rows of a stream is a line at once, also before the first frame and while the rows are sorted.
for (const count of [2, LARGE]) {
  const { ids, series, x, y: { a } } = largeColumns(count + 1);
  series.fill(6, count);
  const scene = createScene({ series: series.subarray(0, count), x: x.subarray(0, count), y: { a: a.subarray(0, count) } });
  if (count === LARGE) getSampleFrame(scene);
  assert.equal(scene.getLines().length, count === 2 ? 2 : 5);
  scene.append({ ids, series, x, y: { a } });
  assert.equal(scene.getLines().length, 7);
  assert.equal(scene.getRowHover(count, 'p')?.line.lineId, 'a:6');
  const [lines, expected] = [scene, createScene({ series, x, y: { a } })].map((own) => JSON.stringify(readLines(own.getFrame())));
  assert.ok(lines === expected, 'The lines are the same as with all rows from the start.');
}

// Nothing finds a wrong row while the picture shows only some of them. Pointers wait for the others, and who asks gets them at once.
{
  const columns = largeColumns();
  let tableCount = 0;
  const createLarge = () => {
    const scene = new LineScene({ columns, navigatorCssPx: 0, spec: resolveLineSpec(spec), viewport: { x: range(0, 10), yByPlot: { p: range(0, 10) } } }, () => { tableCount += 1; });
    scene.resize(1_000, 400, 1_000);
    return scene;
  };
  const complete = createLarge();
  complete.getFrame();
  const omit = (hover: ReturnType<LineScene['lookup']>) => ({ ...hover, durationMs: 0 });
  const request = { pointerCssX: 503, pointerCssY: 120, source: 'shift-hover' } as const;
  for (const ask of [(scene: LineScene) => scene.lookup(request), (scene: LineScene) => scene.getRowHover(123_457, 'p')]) {
    const scene = createLarge();
    assert.equal(scene.waitForRows(), null);
    getSampleFrame(scene);
    assert.notEqual(scene.waitForRows(), null);
    tableCount = 0;
    assert.deepEqual(omit(ask(scene)), omit(ask(complete)));
    assert.deepEqual([scene.waitForRows(), tableCount], [null, 1]);
  }
  const waiting = createLarge();
  getSampleFrame(waiting);
  tableCount = 0;
  await waiting.waitForRows();
  assert.deepEqual([waiting.waitForRows(), tableCount], [null, 1]);
  assert.deepEqual(omit(waiting.lookup(request)), omit(complete.lookup(request)));
}

// Few rows in place of many leave nothing of these behind.
{
  const scene = createScene(largeColumns());
  const getPoints = () => scene.getFrame().draws.slice(1).map(({ points }) => points);
  const { pictures } = scene as unknown as { pictures: ReadonlyMap<string, unknown> };
  const early = getSampleFrame(scene).draws.slice(1).map(({ points }) => points);
  const shown = getPoints();
  assert.ok(pictures.size === 1 && !shown.some(({ isReleased }) => isReleased));
  // Closer to the lines, single frames show them. The picture is there for the way back.
  scene.update({ viewport: { x: range(0, 0.1), yByPlot: { p: range(0, 10) } } });
  scene.getFrame();
  assert.ok(pictures.size === 1 && !shown.some(({ isReleased }) => isReleased));
  // Stands in for a filter that changes faster than all rows are read.
  const sample = (scene as unknown as { getSampleFrame(): LineFrame }).getSampleFrame().draws.map(({ points }) => points);
  scene.update({ columns: { ids: toIds(2), x: Float64Array.of(1, 2), y: { a: Float64Array.of(3, 4) } }, viewport: { x: range(0, 10), yByPlot: { p: range(0, 10) } } });
  assert.deepEqual(readLines(scene.getFrame()).map(({ points }) => points), [[[1, 3], [2, 4]]]);
  assert.equal(pictures.size, 0);
  assert.ok([...early, ...sample, ...shown].every(({ isReleased }) => isReleased));
}

// Many selected rows stay a mask when more rows arrive.
{
  const { ids, series, x, y: { a } } = largeColumns(LARGE + 40);
  const mask = new Uint32Array(rowMaskLength(LARGE)).fill(0x7fff_fff0);
  const selected = new RowList(mask, LARGE);
  const scene = createScene({ series: series.subarray(0, LARGE), x: x.subarray(0, LARGE), y: { a: a.subarray(0, LARGE) } });
  scene.update(defineRows({}, 'selectedSourceIndices', selected));
  scene.getFrame();
  scene.append({ ids, series, x, y: { a } });
  const { draws } = scene.getFrame();
  assert.ok((selected as unknown as { list: Uint32Array | null }).list === null, 'Nothing has written the list.');
  const reference = createScene({ series, x, y: { a } }, { selectedSourceIndices: selected.read() });
  assert.deepEqual(draws.map(({ count }) => count), reference.getFrame().draws.map(({ count }) => count));
}

assert.throws(() => createScene({ x: Float64Array.of(1), y: {} }), /needs the column "a"/u);
assert.throws(() => createScene({ x: Float64Array.of(1), y: { a: Float64Array.of(1, 2) } }), /has 2 rows for 1 points/u);
assert.throws(
  () => resolveLineSpec({ plots: [{ id: 'p', label: 'P', lines: [{ yKey: 'a' }, { yKey: 'a' }] }], xLabel: 'X' }),
  /two lines with the ID "a"/u,
);

// New rows at the end of a moving view are there at once while a stream runs, however little time the frame has.
{
  const keys = Array.from({ length: 10 }, (_, line) => `line${line}`);
  const read = (count: number) => {
    const x = Float64Array.from({ length: count }, (_, row) => row);
    const y = Object.fromEntries(keys.map((key, line) => [key, x.map((row) => line + 0.9 * Math.sin(row * 12.9898))]));
    return { ids: toIds(count), x, y };
  };
  const move = (max: number) => ({ viewport: { x: range(max - 20_000, max), yByPlot: { p: range(0, 10) } } });
  const select = (start: number, count: number) => ({ selectedSourceIndices: Uint32Array.from({ length: count }, (_, row) => start + row * 20) });
  const lines = { ...spec, plots: [{ id: 'p', label: 'P', lines: keys.map((yKey) => ({ yKey })) }] };
  const getEnd = ({ draws }: LineFrame) => Math.max(...draws.filter(({ kind }) => kind === 'line').map(({ scissor }) => scissor.x + scissor.width));
  const { now } = performance;
  // Time stands still, so that only the time that a frame may take counts.
  performance.now = () => 0;
  for (const isStreaming of [false, true]) {
    const scene = createScene(read(20_000), { ...move(20_000), spec: lines });
    const end = getEnd(scene.getFrame());
    scene.append(read(24_000));
    scene.update(move(24_000));
    const frame = scene.getFrame(0, false, isStreaming);
    assert.equal(scene.isCoarse, !isStreaming);
    assert.equal(getEnd(frame) === end, isStreaming);
    // Pictures of other rows or with another look only replace the ones that are there, and get no more time.
    scene.getFrame();
    for (const change of [select(5_000, 900), select(6_000, 800), { lineWidthScale: 2 }]) {
      scene.update(change);
      scene.getFrame(0, false, isStreaming);
      assert.equal(scene.isCoarse, true);
      scene.getFrame();
    }
  }

  // On a slow computer, another selection shows as soon as without the time for the new rows.
  const [selectedAfter, selectedAfterNow] = [false, true].map((isStreaming) => {
    let time = 0;
    performance.now = () => time += 0.3;
    const scene = createScene(read(20_000), { ...move(20_000), ...select(10_000, 350), spec: lines });
    const end = getEnd(scene.getFrame());
    const { pictures } = scene as unknown as { pictures: ReadonlyMap<string, { readonly shown: object | null }> };
    const getSelected = () => [...pictures].find(([key]) => key.startsWith('selection'))![1].shown;
    const before = getSelected();
    scene.update(select(18_000, 50));
    for (let turn = 1; turn <= 20; turn += 1) {
      const count = 20_000 + turn * 1_000;
      scene.append(read(count));
      scene.update(move(count));
      const frame = scene.getFrame(time + 4, false, isStreaming);
      if (isStreaming) assert.equal(getEnd(frame), end);
      if (getSelected() !== before) return turn;
    }
    return Infinity;
  });
  assert.ok(selectedAfterNow! <= selectedAfter! && selectedAfter! < 10);

  // Neither does a subplot with a new scale wait for the new rows of another one.
  const plots = [8, 10].map((count, plot) => ({ id: `p${plot}`, label: 'P', lines: keys.slice(0, count).map((yKey) => ({ yKey })) }));
  const view = (min: number, max: number) => ({ viewport: { x: range(min, max), yByPlot: { p0: range(0, 10), p1: range(0, 10) } } });
  const [changedAfter, changedAfterNow] = [false, true].map((isStreaming) => {
    let time = 0;
    performance.now = () => time += 0.2;
    const scene = createScene(read(20_000), { ...view(-1_000, 21_000), spec: { ...spec, plots } });
    scene.getFrame();
    const { pictures } = scene as unknown as { pictures: ReadonlyMap<string, { readonly shown: object | null }> };
    const getShown = () => [...pictures.values()].map(({ shown }) => shown);
    const before = getShown();
    const changed = before.map(() => Infinity);
    for (let turn = 1; turn <= 30; turn += 1) {
      const count = 20_000 + turn * 1_000;
      scene.append(read(count));
      scene.update(view(count - 20_000, count));
      scene.getFrame(time + 4, false, isStreaming);
      getShown().forEach((shown, index) => {
        if (shown !== before[index]) changed[index] = Math.min(changed[index]!, turn);
      });
    }
    return changed;
  });
  assert.equal(changedAfterNow!.length, 2);
  changedAfterNow!.forEach((turn, index) => assert.ok(turn <= changedAfter![index]! + 1 && turn <= 10));
  performance.now = now;
}

console.log('line scene tests passed');
