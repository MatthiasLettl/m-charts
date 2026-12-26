import {
  createHistogramClientDataView, createHistogramPlot, createLineClientDataView, createLinePlot, createDefaultHistogramBindings,
  createDefaultParallelBindings, createDefaultScatterBindings,
  createParallelClientDataView, createParallelPlot, createParallelPlotBuffers, createPlotLink,
  createScatterClientDataView, createScatterPlot, createSharedGpu,
  type PlotLinkResolution, type ResolvedPlotRenderer, type SharedGpu,
} from '@matthiaslettl/m-charts';

const unit = { max: 1, min: 0 };
export const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
export const settle = async () => { for (let i = 0; i < 6; i += 1) await frame(); };

export function createHost(width = 400, height = 300) {
  const host = document.createElement('div');
  Object.assign(host.style, { height: `${height}px`, position: 'relative', width: `${width}px` });
  document.querySelector('#host')!.append(host);
  return host;
}

/** Ids that take no memory. */
export const createIds = (length: number) => new Proxy([] as string[], {
  get: (target, key) => key === 'length' ? length
    : typeof key === 'string' && /^\d+$/.test(key) ? key : Reflect.get(target, key) as unknown,
});

export function createColumns(rowCount: number) {
  let seed = 11;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const x = new Float32Array(rowCount);
  const y = new Float32Array(rowCount);
  const z = new Float32Array(rowCount);
  for (let row = 0; row < rowCount; row += 1) {
    x[row] = random();
    y[row] = random();
    z[row] = random();
  }
  return { x, y, z };
}

/** Scatter, histogram and parallel plot of the same rows. */
export async function createLinkedPlots(
  renderer: ResolvedPlotRenderer, rowCount: number,
  { resolve, sharedGpu, bindings = false }: { bindings?: boolean; resolve?: PlotLinkResolution; sharedGpu?: SharedGpu } = {},
) {
  const { x, y, z } = createColumns(rowCount);
  const ids = createIds(rowCount);
  const color = Uint32Array.from({ length: rowCount }, (_, row) => row % 2 === 0 ? 0xd04020ff : 0x2040d0ff);
  const scatterColumns = { color, colorFormat: 'rgba32' as const, ids, x, y: { y } };
  const scatterSpec = { plots: [{ id: 'y', label: 'Y', yKey: 'y' }], xLabel: 'X' };
  const scatterView = createScatterClientDataView({ columns: scatterColumns });
  const scatter = await createScatterPlot(createHost(), {
    axisMode: 'xy', clientView: { view: scatterView }, columns: scatterColumns, mode: 'select', renderer, sharedGpu,
    spec: scatterSpec, viewport: { x: unit, yByPlot: { y: unit } },
  });
  const parameters = [{ domain: unit, key: 'z', kind: 'numeric' as const, label: 'Z' }];
  const histogramColumns = { color, colorFormat: 'rgba32' as const, ids, parameters, valuesByParameter: { z } };
  const histogramView = createHistogramClientDataView({ columns: histogramColumns });
  const histogram = await createHistogramPlot(createHost(), {
    clientView: { view: histogramView }, columns: histogramColumns, renderer, sharedGpu,
    spec: { mode: 'histogram', parameters, subplots: [{ id: 'z', label: 'Z', parameterKey: 'z' }] },
  });
  const buffers = createParallelPlotBuffers({ axisOrder: ['x', 'y', 'z'], ids, valuesByAxis: { x, y, z } });
  const parallelView = createParallelClientDataView({ buffers });
  const parallel = await createParallelPlot(createHost(), {
    buffers, clientView: { view: parallelView }, renderer, sharedGpu,
  });
  const link = createPlotLink({ resolve, rowCount });
  link.connect('scatter', scatter);
  link.connect('histogram', histogram);
  link.connect('parallel', parallel);
  if (bindings) {
    scatter.use(createDefaultScatterBindings({ asyncSelection: true }));
    histogram.use(createDefaultHistogramBindings());
    parallel.use(createDefaultParallelBindings());
  }
  return {
    columns: { x, y, z }, histogram, histogramView, link, parallel, parallelView, scatter, scatterView,
    dispose() {
      for (const plot of [scatter, histogram, parallel]) {
        const { hostElement } = plot;
        plot.dispose();
        hostElement.remove();
      }
      link.dispose();
    },
  };
}

function countBars(plot: { commands: { getStateSnapshot(): { aggregation: { subplots: readonly { bins: readonly { totalCount: number }[] }[] } } } }) {
  return plot.commands.getStateSnapshot().aggregation.subplots[0]!.bins.reduce((sum, bin) => sum + bin.totalCount, 0);
}

/** Crossfilter all three plots through their public commands and compare with a plain loop. */
export async function exerciseLink(renderer: ResolvedPlotRenderer) {
  const rowCount = 3000;
  const plots = await createLinkedPlots(renderer, rowCount);
  const { columns: { x, y, z }, histogram, histogramView, link, parallel, parallelView, scatter, scatterView } = plots;
  const count = (test: (row: number) => boolean) => {
    let total = 0;
    for (let row = 0; row < rowCount; row += 1) if (test(row)) total += 1;
    return total;
  };
  const inLasso = (row: number) => y[row]! < x[row]!;
  const inBins = (row: number) => z[row]! < 0.5;
  const inBrush = (row: number) => x[row]! >= Math.fround(0.25) && x[row]! <= 0.75;
  const lasso = () => scatter.commands.selectLasso({
    plotId: 'y', points: [{ x: -1, y: -1 }, { x: 2, y: 2 }, { x: 2, y: -1 }], yKey: 'y',
  });
  const read = () => ({
    bars: countBars(histogram),
    histogram: histogramView.evaluate().metrics.activeRowCount,
    parallel: parallelView.evaluate().metrics.activeRowCount,
    scatter: scatterView.evaluate().metrics.activeRowCount,
  });
  try {
    const { bins } = histogram.commands.getStateSnapshot().aggregation.subplots[0]!;
    histogram.commands.selectBins({
      binIndices: bins.flatMap((bin, index) => bin.descriptor.max <= 0.5 + 1e-9 ? [index] : []), subplotId: 'z',
    });
    const afterBins = read();
    // The lasso only sees rows of the selected bins, but it selects all rows inside.
    lasso();
    parallel.commands.commitBrushIntervals({ x: [{ max: 0.75, min: 0.25 }] });
    await settle();
    const all = read();
    // The highlight follows later, at its own time on a busy machine.
    const readHighlighted = () => parallel.commands.getStateSnapshot().selectedSourceIndices.length;
    for (let wait = 0; wait < 20 && readHighlighted() === 0; wait += 1) await settle();
    const highlighted = readHighlighted();
    // A cancelled brush changes neither the selections nor the visible rows.
    parallel.commands.previewBrushIntervals({ x: [{ max: 0.3, min: 0.25 }] });
    await settle();
    const preview = read();
    parallel.commands.cancelBrushPreview();
    await settle();
    const cancelled = read();
    link.clear('histogram');
    await settle();
    const cleared = read();
    link.clear();
    await settle();
    return {
      actual: { afterBins, all, cancelled, cleared, highlighted, preview: preview.scatter, reset: read() },
      expected: {
        afterBins: { bars: rowCount, histogram: rowCount, parallel: count(inBins), scatter: count(inBins) },
        all: {
          bars: count((row) => inLasso(row) && inBrush(row)),
          histogram: count((row) => inLasso(row) && inBrush(row)),
          parallel: count((row) => inBins(row) && inLasso(row)),
          scatter: count((row) => inBins(row) && inBrush(row)),
        },
        cancelled: null as unknown,
        cleared: {
          bars: count((row) => inLasso(row) && inBrush(row)),
          histogram: count((row) => inLasso(row) && inBrush(row)),
          parallel: count(inLasso),
          scatter: count(inBrush),
        },
        highlighted: count((row) => inBins(row) && inLasso(row) && inBrush(row)),
        preview: count((row) => inBins(row) && x[row]! >= 0.25 && x[row]! <= 0.3),
        reset: { bars: rowCount, histogram: rowCount, parallel: rowCount, scatter: rowCount },
      },
      selections: ['scatter', 'histogram', 'parallel'].map((id) => link.getSelection(id)),
    };
  } finally {
    plots.dispose();
  }
}

/** Every way to change a selection keeps the plots and the link in step. */
export async function exerciseLinkSync(renderer: ResolvedPlotRenderer) {
  const rowCount = 120_000;
  const plots = await createLinkedPlots(renderer, rowCount);
  const { columns: { x, y, z }, histogram, link, parallel, parallelView, scatter } = plots;
  const rowsWhere = (test: (row: number) => boolean) =>
    Uint32Array.from({ length: rowCount }, (_, row) => row).filter(test);
  const linked = (id: string) => [...link.getSelection(id) ?? []].join();
  const rectangle = (max: number) => ({ bounds: { x: { max, min: 0 }, y: unit, yKey: 'y' }, plotId: 'y' });
  const filters = () => [scatter, histogram].map((plot) => plot.commands.getStateSnapshot().selectionFilters.length);
  const result: Record<string, unknown> = {};
  try {
    // A preview of another plot is temporary, so the filters stay.
    scatter.commands.selectRectangle(rectangle(0.2));
    histogram.commands.selectBins({ binIndices: [0, 1], subplotId: 'z' });
    const rows = scatter.commands.getStateSnapshot().selectedSourceIndices.join();
    link.preview('table', [1, 2, 3]);
    await settle();
    link.cancelPreview();
    await settle();
    result.filters = filters();
    result.sameRows = scatter.commands.getStateSnapshot().selectedSourceIndices.join() === rows;
    link.clear();

    // Clearing a plot counts even when other plots hide all of its selected rows.
    scatter.commands.selectRectangle(rectangle(0.2));
    link.setSelection('table', rowsWhere((row) => x[row]! > 0.5).slice(0, 1));
    await settle();
    scatter.commands.clearSelection();
    result.clearedWhileHidden = link.getSelection('scatter');
    link.clear();

    // Rows from the application replace a brush, whichever side they come from.
    const brush = { y: [{ max: 0.5, min: 0 }] };
    const inBrush = rowsWhere((row) => y[row]! <= 0.5).join();
    const brushes = () => Object.values(parallel.commands.getStateSnapshot().brush.brushIntervals).flat().length;
    parallel.commands.commitBrushIntervals(brush);
    link.setSelection('parallel', [7]);
    result.linkOverBrush = [brushes(), linked('parallel')];
    parallel.commands.commitBrushIntervals(brush);
    result.brushAgain = linked('parallel') === inBrush;
    parallel.commands.setSelectedSourceIndices(new Uint32Array([4, 9]));
    result.commandOverBrush = [brushes(), linked('parallel')];
    link.setSelection('table', [9]);
    await settle();
    result.commandAfterFilter = linked('parallel');
    parallel.commands.clearBrushes();
    result.commandCleared = link.getSelection('parallel');
    link.clear();

    // The plot only reports the rows that it shows, also after they change.
    const reported = () => parallel.commands.getStateSnapshot().selectedSourceIndices.join();
    link.setSelection('table', [0]);
    link.setSelection('parallel', [0, 1]);
    const shown = [reported()];
    link.setSelection('table', [1]);
    await settle();
    shown.push(reported(), linked('parallel'));
    result.parallelShown = shown;
    link.clear();

    // A command counts, also with the rows that a brush or an option marks already.
    parallel.commands.commitBrushIntervals(brush);
    // WebGPU finds the rows in the background.
    while (parallel.commands.getStateSnapshot().selectedSourceIndices.length === 0) await frame();
    parallel.commands.setSelectedSourceIndices(parallel.commands.getStateSnapshot().selectedSourceIndices.slice());
    result.commandLikeBrush = [brushes(), linked('parallel') === inBrush];
    link.clear();
    parallel.update({ selectedSourceIndices: Uint32Array.of(1) });
    result.controlled = link.getSelection('parallel');
    parallel.commands.setSelectedSourceIndices(Uint32Array.of(1));
    result.commandLikeOption = linked('parallel');
    link.clear();

    // A brush without rows stays visible, and so does its effect.
    parallel.commands.commitBrushIntervals({ y: [{ max: 3, min: 2 }] });
    result.emptyBrush = [brushes(), link.getCount('scatter')];
    link.clear();

    // A commit without brushes removes rows from any source.
    link.setSelection('parallel', [1]);
    parallel.commands.commitBrushIntervals({});
    result.emptyCommit = [link.getSelection('parallel')];
    parallel.commands.setSelectedSourceIndices(Uint32Array.of(1));
    parallel.commands.commitBrushIntervals({});
    (result.emptyCommit as unknown[]).push(link.getSelection('parallel'));

    // Brushes count next to a new theme as well, and rows still replace them.
    const theme = {
      backgroundColor: [1, 1, 1, 1], lineColor: [0.1, 0.4, 0.7, 1],
      preselectedColor: [0.5, 0.5, 0.5, 1], selectedColor: [0.9, 0.7, 0, 1],
    } as const;
    parallel.update({ brushIntervals: brush, theme });
    const themed = [linked('parallel') === inBrush];
    await settle();
    parallel.update({ brushIntervals: {}, theme: { ...theme } });
    await settle();
    result.themed = [...themed, link.getSelection('parallel'), brushes()];

    // Brushes stay on the axis when its values change.
    parallel.commands.commitBrushIntervals(brush);
    parallelView.updateFields({ y: { kind: 'numeric', values: y.map((value) => 1 - value) } });
    await settle();
    result.newValues = linked('parallel') === rowsWhere((row) => Math.fround(1 - y[row]!) <= 0.5).join();
    parallelView.updateFields({ y: { kind: 'numeric', values: y } });
    link.clear();
    await settle();

    // A preview marks selected rows that were hidden before.
    const previewBars = async (selected: Uint32Array) => {
      histogram.commands.selectBins({ sourceIndices: selected });
      parallel.commands.commitBrushIntervals({ x: [{ max: 0.5, min: 0 }] });
      parallel.commands.previewBrushIntervals({ x: [{ max: 1, min: 0 }] });
      await settle();
      histogram.commands.render();
      const bitmap = await createImageBitmap(histogram.hostElement.querySelector('canvas')!);
      const copy = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
      copy.drawImage(bitmap, 0, 0);
      parallel.commands.cancelBrushPreview();
      link.clear();
      await settle();
      return copy.getImageData(0, 0, bitmap.width, bitmap.height).data;
    };
    const plain = await previewBars(new Uint32Array(0));
    const marks = await previewBars(rowsWhere((row) => x[row]! > 0.8));
    result.previewMarks = [new Set(plain).size > 3, plain.some((channel, index) => channel !== marks[index])];

    // Rows appended to bins.
    histogram.commands.selectBins({ binIndices: [0], subplotId: 'z' });
    const inBin = link.getSelection('histogram')!;
    const other = rowsWhere((row) => z[row]! > 0.9).slice(0, 2);
    histogram.commands.selectBins({ kind: 'append', sourceIndices: other });
    result.appended = linked('histogram') === [...inBin, ...other].sort((a, b) => a - b).join();
    // The rows of a bin stay the same when the bins get another width.
    histogram.update({ binSizes: [{ binSize: 0.3, mode: 'continuous', parameterKey: 'z', subplotId: 'z' }] });
    histogram.commands.materializeSelectionSourceIndices();
    const third = rowsWhere((row) => z[row]! > 0.8 && z[row]! < 0.9).slice(0, 1);
    histogram.commands.selectBins({ kind: 'append', sourceIndices: third });
    result.appendedAfterResize = linked('histogram') === [...inBin, ...other, ...third].sort((a, b) => a - b).join();
    link.clear();

    // The ids of an event belong to its rows.
    histogram.commands.selectBins({ sourceIndices: Uint32Array.of(3, 4) });
    link.setSelection('table', [4]);
    result.sampleIds = histogram.commands.materializeSelectionSourceIndices()?.sampleIds?.join();
    link.clear();

    // Rows of a command take the place of its bins, and marks of the application stay out of the link.
    const [first] = inBin;
    histogram.commands.selectBins({ binIndices: [0], sourceIndices: Uint32Array.of(first!), subplotId: 'z' });
    result.explicitRows = linked('histogram') === String(first);
    link.clear();
    const [marked, below] = [rowsWhere((row) => x[row]! > 0.5).slice(0, 1), rowsWhere((row) => x[row]! <= 0.1).join()];
    for (const select of ['selectRectangle', 'selectRectangleAsync'] as const) {
      scatter.update({ selectedSourceIndices: marked });
      await scatter.commands[select]({ ...rectangle(0.1), kind: 'append' });
      result[select] = linked('scatter') === below;
      link.clear();
    }
    // Rows that the histogram has not looked up yet go away with an empty selection.
    const area = histogram.commands.getLayout().plotRects[0]!;
    const drag = () => histogram.commands.selectRectangle({
      bounds: { maxX: area.xCssPx + 60, maxY: area.yCssPx + area.heightCssPx, minX: area.xCssPx, minY: area.yCssPx },
      subplotId: 'z',
    });
    drag();
    link.setSelection('histogram', []);
    histogram.commands.selectBins({ kind: 'append', sourceIndices: Uint32Array.of(3) });
    result.afterEmpty = [linked('histogram'), histogram.commands.getStateSnapshot().selectedSourceIndices.join()];
    link.clear();
    // A preview of another plot keeps marks of the application.
    histogram.update({ selectedSourceIndices: Uint32Array.of(0) });
    link.preview('table', [1, 2]);
    await settle();
    const markedRows = () => histogram.commands.getStateSnapshot().aggregation.subplots[0]!.bins
      .reduce((sum, bin) => sum + (bin.selectedCount ?? 0), 0);
    const duringPreview = markedRows();
    link.cancelPreview();
    await settle();
    result.marks = [duringPreview, markedRows(), link.getSelection('histogram')];
    link.clear();

    // `clear` also ends what the link does not know yet.
    const pending = scatter.commands.selectRectangleAsync(rectangle(0.5));
    parallel.commands.commitBrushIntervals({ y: [{ max: 3, min: 2 }] });
    link.clear();
    result.pending = await pending;
    result.afterClear = [brushes(), link.getSelection('scatter')];

    // Another filter meanwhile does not end a running search.
    scatter.commands.selectRectangle(rectangle(0.1));
    const running = scatter.commands.selectRectangleAsync(rectangle(0.5));
    link.setSelection('table', rowsWhere((row) => row % 2 === 0));
    await running;
    result.searchAfterFilter = linked('scatter') === rowsWhere((row) => x[row]! <= 0.5).join();
    link.clear();

    // A heat map selects whole cells, also the rows that are hidden.
    scatter.update({ visualizationMode: 'heatmap' });
    await settle();
    scatter.commands.selectRectangle(rectangle(0.503));
    const cells = linked('scatter');
    link.clear();
    link.setSelection('table', rowsWhere((row) => row % 2 === 0));
    await settle();
    scatter.commands.selectRectangle(rectangle(0.503));
    result.heatmap = cells !== '' && linked('scatter') === cells;
    return result;
  } finally {
    plots.dispose();
  }
}

/** Lines join a link and share a GPU device like every other chart. */
export async function exerciseLineLink(renderer: ResolvedPlotRenderer) {
  const rowCount = 3000;
  const sharedGpu = createSharedGpu();
  const plots = await createLinkedPlots(renderer, rowCount, { sharedGpu });
  const { columns: { x, y, z }, link, scatter, scatterView } = plots;
  const count = (test: (row: number) => boolean) => x.reduce((sum, _, row) => sum + (test(row) ? 1 : 0), 0);
  // The rows of the link are not in order of time.
  const lineColumns = { ids: createIds(rowCount), x, y: { y } };
  const view = createLineClientDataView({ columns: lineColumns });
  const line = await createLinePlot(createHost(), {
    axisMode: 'xy', clientView: { view }, columns: lineColumns, mode: 'select', renderer, sharedGpu,
    spec: { plots: [{ id: 'y', label: 'Y', yKey: 'y' }], xLabel: 'X' }, viewport: { x: unit, yByPlot: { y: unit } },
  });
  try {
    link.connect('line', line);
    const rectangle = (id: string, max: number) => ({ bounds: { x: { max, min: 0 }, y: unit, yKey: 'y' }, plotId: id });
    line.commands.selectRectangle(rectangle('y', 0.5));
    await settle();
    const selected = link.getSelection('line')?.length ?? null;
    const shownByOthers = scatterView.evaluate().metrics.activeRowCount;
    // A selection somewhere else hides rows of the lines, which stay in the selection.
    link.setSelection('table', Uint32Array.from({ length: rowCount }, (_, row) => row).filter((row) => z[row]! < 0.5));
    await settle();
    const shownInLines = view.evaluate().metrics.activeRowCount;
    const kept = link.getSelection('line')?.length ?? null;
    scatter.commands.selectRectangle(rectangle('y', 0.25));
    await settle();
    const all = link.getCount();
    link.clear();
    await settle();
    return {
      actual: { all, cleared: view.evaluate().metrics.activeRowCount, kept, selected, shownByOthers, shownInLines },
      expected: {
        all: count((row) => x[row]! <= 0.25 && z[row]! < 0.5), cleared: rowCount, kept: count((row) => x[row]! <= 0.5),
        selected: count((row) => x[row]! <= 0.5), shownByOthers: count((row) => x[row]! <= 0.5),
        shownInLines: count((row) => z[row]! < 0.5),
      },
      state: line.commands.getRenderSnapshot().renderState,
    };
  } finally {
    line.dispose();
    line.hostElement.remove();
    plots.dispose();
  }
}

/** A link takes over what gestures and commands selected before, but no marks of an option. */
export async function exerciseConnect(renderer: ResolvedPlotRenderer) {
  const plots = await createLinkedPlots(renderer, 3000);
  const { histogram, parallel, scatter } = plots;
  const entries = { histogram, parallel, scatter };
  const reconnect = () => {
    const link = createPlotLink({ rowCount: 3000 });
    for (const [id, plot] of Object.entries(entries)) link.connect(id, plot);
    const sizes = Object.keys(entries).map((id) => link.getSelection(id)?.length ?? null);
    link.clear();
    link.dispose();
    return sizes;
  };
  try {
    plots.link.dispose();
    const marked = Uint32Array.of(0);
    for (const plot of Object.values(entries)) plot.update({ selectedSourceIndices: marked });
    const controlled = reconnect();
    for (const plot of Object.values(entries)) plot.update({ selectedSourceIndices: new Uint32Array(0) });
    histogram.commands.selectBins({ sourceIndices: Uint32Array.of(1, 2) });
    parallel.commands.setSelectedSourceIndices(Uint32Array.of(1, 2, 3));
    scatter.commands.selectRectangle({ bounds: { x: unit, y: unit, yKey: 'y' }, plotId: 'y' });
    const commands = reconnect();
    parallel.commands.commitBrushIntervals({ y: [{ max: 3, min: 2 }] });
    const emptyBrush = reconnect();

    // Marks of an option that a command extends, and bins that get another width before the link.
    const { columns: { x, z } } = plots;
    const rowsOf = (values: Float32Array, max: number) => values.reduce((sum, value) => sum + (value <= max ? 1 : 0), 0);
    const outside = Uint32Array.of(x.findIndex((value) => value > 0.5), x.findLastIndex((value) => value > 0.5));
    scatter.update({ selectedSourceIndices: outside });
    scatter.commands.selectRectangle({ bounds: { x: { max: 0.1, min: 0 }, y: unit, yKey: 'y' }, kind: 'append', plotId: 'y' });
    histogram.update({ selectedSourceIndices: Uint32Array.of(z.findIndex((value) => value > 0.5)) });
    const { max } = histogram.commands.getStateSnapshot().aggregation.subplots[0]!.bins[0]!.descriptor;
    histogram.commands.selectBins({ binIndices: [0], kind: 'append', subplotId: 'z' });
    histogram.update({ binSizes: [{ binSize: 0.3, mode: 'continuous', parameterKey: 'z', subplotId: 'z' }] });
    histogram.commands.materializeSelectionSourceIndices();
    const appended = reconnect().join() === [rowsOf(z, max), null, rowsOf(x, 0.1)].join();
    // An option that replaces the selection also takes its commands out.
    scatter.commands.selectRectangle({ bounds: { x: { max: 0.1, min: 0 }, y: unit, yKey: 'y' }, plotId: 'y' });
    scatter.update({ selectedSourceIndices: outside });
    const replaced = reconnect();
    // Rows that another plot hides go away with the link's selections as well.
    histogram.commands.selectBins({ sourceIndices: Uint32Array.of(1) });
    scatter.commands.selectRectangle({ bounds: { x: { max: 3, min: 2 }, y: unit, yKey: 'y' }, plotId: 'y' });
    parallel.commands.setSelectedSourceIndices(Uint32Array.of(2));
    reconnect();
    const hidden = reconnect();
    // Rows of a command count, not the brush before them, and a preview does not count at all.
    parallel.commands.commitBrushIntervals({ y: [{ max: 0.5, min: 0 }] });
    parallel.commands.setSelectedSourceIndices(Uint32Array.of(1, 2));
    const rowsAfterBrush = reconnect();
    parallel.commands.previewBrushIntervals({ y: [{ max: 0.5, min: 0 }] });
    const duringPreview = reconnect();
    return { appended, commands, controlled, duringPreview, emptyBrush, hidden, replaced, rowsAfterBrush };
  } finally {
    plots.dispose();
  }
}

/** Columns of small integers must look like the same values as floats. */
export async function exerciseCompactX(renderer: ResolvedPlotRenderer) {
  const difference: Record<string, number> = {};
  // The density starts above a million visible points.
  for (const [overviewMode, rowCount] of [['points', 5000], ['density', 1_200_000]] as const) {
    const { x, y } = createColumns(rowCount);
    for (const [ArrayType, max] of [[Uint8Array, 255], [Uint16Array, 65_535]] as const) {
      const compact = new ArrayType(x.map((value) => value * max));
      const images: Uint8ClampedArray[] = [];
      for (const values of [compact, Float32Array.from(compact)]) {
        const host = createHost();
        const plot = await createScatterPlot(host, {
          axisMode: 'xy', mode: 'select', columns: { ids: createIds(rowCount), x: values, y: { y } }, overviewMode, renderer,
          spec: { plots: [{ id: 'y', label: 'Y', yKey: 'y' }], xLabel: 'X' },
          viewport: { x: { max, min: 0 }, yByPlot: { y: unit } },
        });
        await settle();
        plot.commands.render();
        if (renderer === 'webgpu') await frame();
        const bitmap = await createImageBitmap(host.querySelector('canvas')!);
        const copy = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
        copy.drawImage(bitmap, 0, 0);
        images.push(copy.getImageData(0, 0, bitmap.width, bitmap.height).data);
        plot.dispose();
        host.remove();
      }
      const [left, right] = images as [Uint8ClampedArray, Uint8ClampedArray];
      if (new Set(left).size < 4) throw new Error('The canvas was read without a frame.');
      difference[`${overviewMode} ${ArrayType.name}`] = left.reduce((sum, value, i) => sum + (value === right[i] ? 0 : 1), 0);
    }
  }
  return difference;
}

/** Two scatter plots of the same columns, a histogram and a parallel plot on one device. */
export async function exerciseSharedGpu() {
  const sharedGpu = createSharedGpu();
  let devices = 0;
  const requestDevice = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = function (...args) {
    devices += 1;
    return requestDevice.apply(this, args);
  };
  const { x, y, z } = createColumns(5000);
  const ids = createIds(x.length);
  const create = (yKey: string, shared: SharedGpu | undefined) => createScatterPlot(createHost(), {
    axisMode: 'xy', mode: 'select', columns: { ids, x, y: { y, z } }, renderer: 'webgpu', sharedGpu: shared,
    spec: { plots: [{ id: yKey, label: yKey, yKey }], xLabel: 'X' }, viewport: { x: unit, yByPlot: { [yKey]: unit } },
  });
  const pixels = async (plot: Awaited<ReturnType<typeof create>>) => {
    const canvas = plot.hostElement.querySelector('canvas')!;
    plot.commands.render();
    await frame();
    const bitmap = await createImageBitmap(canvas);
    const copy = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    copy.drawImage(bitmap, 0, 0);
    const { data } = copy.getImageData(0, 0, bitmap.width, bitmap.height);
    if (new Set(data).size < 4) throw new Error('The canvas was read without a frame.');
    return data.reduce((sum, value) => (sum * 31 + value) >>> 0, 0);
  };
  const dispose = (plot: { hostElement: HTMLElement; dispose(): void }) => {
    const { hostElement } = plot;
    plot.dispose();
    hostElement.remove();
  };
  try {
    const own = await create('y', undefined);
    const ownPixels = await pixels(own);
    dispose(own);
    devices = 0;
    const [first, second] = await Promise.all([create('y', sharedGpu), create('z', sharedGpu)]);
    const third = await create('y', sharedGpu);
    const linked = await createLinkedPlots('webgpu', 500, { sharedGpu });
    await settle();
    const running = { devices, ...sharedGpu.getDiagnostics() };
    const sharedPixels = [await pixels(first), await pixels(third)];
    // The remaining plots keep the device and their columns.
    dispose(first);
    linked.dispose();
    await settle();
    const afterFirst = { pixels: await pixels(third), plotCount: sharedGpu.getDiagnostics().plotCount };
    // A cancelled start must release its columns again.
    const controller = new AbortController();
    const cancelled = createScatterPlot(createHost(), {
      axisMode: 'xy', mode: 'select', columns: { ids, x: x.slice(), y: { y } }, renderer: 'webgpu', sharedGpu, signal: controller.signal,
      spec: { plots: [{ id: 'y', label: 'y', yKey: 'y' }], xLabel: 'X' }, viewport: { x: unit, yByPlot: { y: unit } },
    }).then(() => 'started', () => 'cancelled');
    controller.abort();
    const start = await cancelled;
    document.querySelector('#host')!.lastElementChild!.remove();
    await settle();
    const afterCancel = sharedGpu.getDiagnostics();
    dispose(second);
    dispose(third);
    await settle();
    const closed = sharedGpu.getDiagnostics();
    const reopened = await create('y', sharedGpu);
    const reopenedPixels = await pixels(reopened);
    const total = devices;
    dispose(reopened);
    return { afterCancel, afterFirst, closed, ownPixels, reopenedPixels, running, sharedPixels, start, total };
  } finally {
    GPUAdapter.prototype.requestDevice = requestDevice;
  }
}

/** Background selections must equal the blocking ones, and must never touch a newer selection. */
export async function exerciseAsyncSelection(renderer: ResolvedPlotRenderer) {
  const rowCount = 250_000;
  let seed = 5;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const start = Date.UTC(2026, 0, 1);
  const day = 86_400_000;
  const float = Float32Array.from({ length: rowCount }, (_, row) => row % 1001 === 0 ? NaN : random() * 1000 - 500);
  const float64 = Float64Array.from({ length: rowCount }, (_, row) => row % 997 === 0 ? Infinity : random() * 10);
  const time = Float64Array.from({ length: rowCount }, () => start + random() * day);
  const bytes = Uint8Array.from({ length: rowCount }, () => random() * 256);
  const words = Uint16Array.from({ length: rowCount }, () => random() * 65536);
  // The renderer computes both kinds of row numbers instead of storing them.
  const overlap = Uint32Array.from({ length: rowCount }, (_, row) => {
    const offset = row % 24;
    return offset >= 2 && offset < 5 ? row - offset + 2 : offset >= 14 && offset < 16 ? row - offset + 14 : row;
  });
  const ids = createIds(rowCount);
  const cases = {
    bytes: { x: float, xRange: [-500, 500], y: bytes, yRange: [0, 256] },
    floats: { x: float, xRange: [-500, 500], y: float64, yRange: [0, 10] },
    index: { x: Uint32Array.from({ length: rowCount }, (_, row) => row), xRange: [0, rowCount], y: float64, yRange: [0, 10] },
    repeatedIndex: { x: overlap, xRange: [0, rowCount], y: bytes, yRange: [0, 256] },
    time: { x: time, xRange: [start, start + day], y: words, yRange: [0, 65536] },
  } as const;
  const results: Record<string, { backends: string[]; equal: boolean; selected: number }> = {};
  for (const [name, { x, xRange, y, yRange }] of Object.entries(cases)) {
    const toX = (value: number) => xRange[0] + value * (xRange[1] - xRange[0]);
    const toY = (value: number) => yRange[0] + value * (yRange[1] - yRange[0]);
    const activeMask = Uint32Array.from({ length: Math.ceil(rowCount / 32) }, () => random() * 2 ** 32);
    activeMask[activeMask.length - 1]! &= 0xffff_ffff >>> ((32 - rowCount % 32) % 32);
    const plot = await createScatterPlot(createHost(), {
      axisMode: 'xy', mode: 'select', columns: { activeMask, ids, x, y: { y } }, renderer,
      spec: { plots: [{ id: 'y', label: 'Y', yKey: 'y' }], xLabel: 'X' },
      viewport: { x: { max: xRange[1], min: xRange[0] }, yByPlot: { y: { max: yRange[1], min: yRange[0] } } },
    });
    const backends = new Set<string>();
    plot.on('metrics', ({ detail }) => {
      const backend = detail?.includes('"asynchronous"') ? JSON.parse(detail).backend as string : undefined;
      if (backend !== undefined) backends.add(backend);
    });
    let equal = true;
    let selected = 0;
    const compare = (left: ArrayLike<number> | undefined, right: ArrayLike<number> | undefined) => {
      if (left === undefined || right === undefined || left.length !== right.length) equal = false;
      else for (let i = 0; i < left.length; i += 1) if (left[i] !== right[i]) equal = false;
      selected += left?.length ?? 0;
    };
    const outlines = [
      Array.from({ length: 150 }, (_, i) => {
        const angle = i / 150 * Math.PI * 2;
        const radius = 0.2 + random() * 0.15;
        return { x: 0.5 + radius * Math.cos(angle), y: 0.5 + radius * Math.sin(angle) };
      }),
      Array.from({ length: 12 }, () => ({ x: random(), y: random() })),
      [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.9, y: 0.9002 }],
    ];
    for (const outline of outlines) {
      const request = { plotId: 'y', points: outline.map((point) => ({ x: toX(point.x), y: toY(point.y) })), yKey: 'y' };
      const expected = plot.commands.selectLasso(request)?.sourceIndices;
      compare((await plot.commands.selectLassoAsync(request))?.sourceIndices, expected);
    }
    // Sides on stored values, where the bounds are inclusive.
    const bounds = { x: { max: x[5]!, min: x[4]! }, y: { max: y[7]!, min: y[6]! }, yKey: 'y' };
    const expected = plot.commands.selectRectangle({ bounds, plotId: 'y' })?.sourceIndices;
    compare((await plot.commands.selectRectangleAsync({ bounds, plotId: 'y' }))?.sourceIndices, expected);
    results[name] = { backends: [...backends], equal, selected };
    const { hostElement } = plot;
    plot.dispose();
    hostElement.remove();
  }

  const { x, y, z } = createColumns(rowCount);
  const plot = await createScatterPlot(createHost(), {
    axisMode: 'xy', mode: 'select', columns: { ids, x, y: { y, z } }, renderer,
    spec: { plots: [{ id: 'y', label: 'Y', yKey: 'y' }], xLabel: 'X' }, viewport: { x: unit, yByPlot: { y: unit } },
  });
  const rectangle = (max: number) => ({ bounds: { x: { max, min: 0 }, y: unit, yKey: 'y' }, plotId: 'y' });
  const count = (test: (row: number) => boolean) => x.reduce((sum, _, row) => sum + (test(row) ? 1 : 0), 0);
  const selection = () => plot.commands.getStateSnapshot().selectedSourceIndices.length;
  const changes: number[] = [];
  plot.on('selectionchange', ({ selectedCount }) => changes.push(selectedCount));

  plot.commands.selectRectangle(rectangle(0.1));
  const controller = new AbortController();
  const pending = plot.commands.selectRectangleAsync({ ...rectangle(0.9), signal: controller.signal });
  controller.abort();
  const aborted = [await pending, await plot.commands.selectRectangleAsync({ ...rectangle(0.9), signal: controller.signal })];
  const afterAbort = selection();
  // The later selection wins, whether it runs in the background or not.
  const outdated = await Promise.all([
    plot.commands.selectRectangleAsync(rectangle(0.9)), plot.commands.selectRectangleAsync(rectangle(0.2)),
  ]);
  const superseded = plot.commands.selectRectangleAsync(rectangle(0.9));
  plot.commands.selectRectangle(rectangle(0.3));
  const afterSync = [await superseded, selection()];
  const replaced = plot.commands.selectRectangleAsync(rectangle(0.9));
  plot.update({ selectedSourceIndices: Uint32Array.of(1, 2) });
  const afterUpdate = [await replaced, selection()];
  const appended = (await plot.commands.selectRectangleAsync({ ...rectangle(0.1), kind: 'append' }))?.kind;
  const afterAppend = selection();
  const movedCount = count((row) => z[row]! <= 0.5);
  // Rows that change meanwhile are selected as they are in the end.
  const moved = plot.commands.selectRectangleAsync(rectangle(0.5));
  plot.update({ columns: { ids, x: z, y: { y, z } } });
  await moved;
  const afterMove = selection();
  // The same arrays with new content, as an application without a client view can pass them.
  const refilled = plot.commands.selectRectangleAsync(rectangle(0.5));
  z.set(x);
  plot.update({ columns: { ids, x: z, y: { y, z } } });
  await refilled;
  const afterRefill = [selection()];
  z.fill(2);
  plot.update({ columns: { ids, x: z, y: { y, z } } });
  await plot.commands.selectRectangleAsync(rectangle(0.5));
  afterRefill.push(selection());
  const disposed = plot.commands.selectRectangleAsync(rectangle(0.9));
  const { hostElement } = plot;
  plot.dispose();
  hostElement.remove();
  return {
    actual: {
      aborted, afterAbort, afterAppend, afterMove, afterRefill, afterSync, afterUpdate, appended, changes: changes.length,
      disposed: await disposed, outdated: [outdated[0], outdated[1]?.selectedCount],
    },
    expected: {
      aborted: [null, null],
      afterAbort: count((row) => x[row]! <= 0.1),
      afterAppend: count((row) => x[row]! <= 0.1 || row === 1 || row === 2),
      afterMove: movedCount,
      afterRefill: [count((row) => x[row]! <= 0.5), 0],
      afterSync: [null, count((row) => x[row]! <= 0.3)],
      afterUpdate: [null, 2],
      appended: 'append',
      changes: 7,
      disposed: null,
      outdated: [null, count((row) => x[row]! <= 0.2)],
    },
    results,
  };
}

/** Clusters of different colors and sizes, background noise and a few outliers. */
export function createClusters(rowCount: number) {
  let seed = 3;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const normal = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
  const clusters = [
    { color: 0x2563ebff, share: 0.5, size: 0.09, x: 0.35, y: 0.55 },
    { color: 0xdc2626ff, share: 0.3, size: 0.04, x: 0.65, y: 0.4 },
    { color: 0x059669ff, share: 0.15, size: 0.02, x: 0.75, y: 0.75 },
  ];
  const x = new Float32Array(rowCount);
  const y = new Float32Array(rowCount);
  const color = new Uint32Array(rowCount);
  for (let row = 0; row < rowCount; row += 1) {
    let pick = random();
    const cluster = clusters.find(({ share }) => (pick -= share) < 0);
    x[row] = cluster === undefined ? random() : cluster.x + normal() * cluster.size;
    y[row] = cluster === undefined ? random() : cluster.y + normal() * cluster.size;
    color[row] = cluster?.color ?? 0x7c3aedff;
  }
  return { color, x, y };
}

export async function createDensityPlot(
  renderer: ResolvedPlotRenderer, rowCount: number,
  { columns = createClusters(rowCount), overviewMode = 'density', sharedGpu, sorted = false, theme }: {
    columns?: ReturnType<typeof createClusters>; overviewMode?: 'density' | 'points'; sharedGpu?: SharedGpu;
    sorted?: boolean; theme?: Parameters<typeof createScatterPlot>[1]['theme'];
  } = {},
) {
  const { color, x, y } = columns;
  if (sorted) x.sort();
  const host = createHost(600, 400);
  const frames: { overview?: string } = {};
  const plot = await createScatterPlot(host, {
    axisMode: 'xy',
    mode: 'select',
    onMetrics({ detail, phase }) {
      if (phase === 'render') frames.overview = (JSON.parse(detail!) as typeof frames).overview ?? frames.overview;
    },
    columns: { color, colorFormat: 'rgba32', ids: createIds(rowCount), x, y: { y } },
    navigatorCssPx: 0, overviewMode, renderer, sharedGpu, theme,
    spec: { plots: [{ id: 'y', label: 'Y', yKey: 'y' }], xLabel: 'X' }, viewport: { x: unit, yByPlot: { y: unit } },
  });
  return { frames, host, plot, x, y };
}

/** The overview must show every point, and glyphs again after zooming in. */
export async function exerciseDensity(renderer: ResolvedPlotRenderer) {
  const rowCount = 1_200_000;
  const { frames, host, plot, x, y } = await createDensityPlot(renderer, rowCount);
  const layout = plot.commands.getLayout().plotRects[0]!;
  const readPlot = async () => {
    for (let i = 0; i < 3; i += 1) {
      plot.commands.render();
      await settle();
    }
    plot.commands.render();
    // WebGPU draws in the next animation frame, WebGL2 at once.
    if (renderer === 'webgpu') await frame();
    const bitmap = await createImageBitmap(host.querySelector('canvas')!);
    const copy = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    copy.drawImage(bitmap, 0, 0);
    const { data } = copy.getImageData(
      Math.round(layout.xCssPx), Math.round(layout.yCssPx), Math.floor(layout.widthCssPx), Math.floor(layout.heightCssPx),
    );
    let filled = 0;
    let selected = 0;
    for (let i = 0; i < data.length; i += 4) {
      // The plot background is a light gray.
      if (Math.max(...data.slice(i, i + 3)) - Math.min(...data.slice(i, i + 3)) > 12) filled += 1;
      if (data[i]! > 200 && data[i + 1]! > 140 && data[i + 1]! < 215 && data[i + 2]! < 140) selected += 1;
    }
    return { filled, overview: frames.overview, selected };
  };
  const covered = new Set<number>();
  const width = Math.floor(layout.widthCssPx);
  for (let row = 0; row < rowCount; row += 1) {
    if (x[row]! < 0 || x[row]! > 1 || y[row]! < 0 || y[row]! > 1) continue;
    covered.add(Math.floor(y[row]! * layout.heightCssPx) * width + Math.floor(x[row]! * layout.widthCssPx));
  }
  try {
    const density = await readPlot();
    // Fewer rows than a glyph sample would need to become visible.
    plot.commands.selectRectangle({ bounds: { x: { max: 0.75, min: 0.7 }, y: { max: 0.95, min: 0.9 }, yKey: 'y' }, plotId: 'y' });
    const withSelection = await readPlot();
    plot.commands.clearSelection();
    plot.update({ overviewMode: 'points' });
    const points = await readPlot();
    plot.update({ overviewMode: 'density' });
    plot.commands.setViewport({ x: { max: 0.1, min: 0 }, yByPlot: { y: { max: 0.1, min: 0 } } });
    const zoomed = await readPlot();
    return { covered: covered.size, density, points, withSelection, zoomed };
  } finally {
    plot.dispose();
    host.remove();
  }
}

/** Pixels of a point that is alone, next to a million at another place. */
export async function measureLonePoint(renderer: ResolvedPlotRenderer) {
  const rowCount = 1_200_000;
  const columns = { color: new Uint32Array(rowCount).fill(0x2563ebff), x: new Float32Array(rowCount).fill(0.2), y: new Float32Array(rowCount).fill(0.2) };
  columns.x[7] = 0.7;
  columns.y[7] = 0.7;
  // 16 points in four rows, 4 pixels apart at most.
  for (let index = 0; index < 16; index += 1) {
    columns.x[20 + index] = 0.45 + (index % 4) * 0.006;
    columns.y[20 + index] = 0.45 + Math.floor(index / 4) * 0.006;
  }
  const { frames, host, plot } = await createDensityPlot(renderer, rowCount, { columns });
  try {
    await settle();
    plot.commands.render();
    if (renderer === 'webgpu') await frame();
    const bitmap = await createImageBitmap(host.querySelector('canvas')!);
    const copy = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    copy.drawImage(bitmap, 0, 0);
    const { heightCssPx, widthCssPx, xCssPx, yCssPx } = plot.commands.getLayout().plotRects[0]!;
    const count = (at: number) => {
      const { data } = copy.getImageData(Math.round(xCssPx + at * widthCssPx) - 10, Math.round(yCssPx + (1 - at) * heightCssPx) - 10, 20, 20);
      let filled = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i + 2]! - data[i]! > 40) filled += 1;
      return filled;
    };
    return { group: count(0.459), lone: count(0.7), overview: frames.overview, stack: count(0.2) };
  } finally {
    plot.dispose();
    host.remove();
  }
}

/** Distance in pixels between a row of a year in milliseconds and its place in views of a few seconds. */
export async function measureDeepPoint(renderer: ResolvedPlotRenderer) {
  const rowCount = 20_000;
  const step = 365 * 864e5 / rowCount;
  const x = Float64Array.from({ length: rowCount }, (_, row) => 1.7e12 + row * step + 0.25);
  const host = createHost(600, 400);
  const plot = await createScatterPlot(host, {
    axisMode: 'xy', columns: { ids: createIds(rowCount), x, y: { y: new Float32Array(rowCount).fill(0.5) } }, mode: 'select',
    navigatorCssPx: 0, preserveDrawingBuffer: true, renderer,
    spec: { plots: [{ id: 'y', label: 'Y', yKey: 'y' }], xLabel: 'X' },
    viewport: { x: { max: 1.7e12 + rowCount * step, min: 1.7e12 }, yByPlot: { y: unit } },
  });
  try {
    const { heightCssPx, widthCssPx, xCssPx, yCssPx } = plot.commands.getLayout().plotRects[0]!;
    const errors: number[] = [];
    for (const row of [19_003, 7001, 12_345]) {
      plot.commands.setViewport({ x: { max: x[row]! + 700, min: x[row]! - 300 }, yByPlot: { y: unit } });
      await settle();
      plot.commands.render();
      if (renderer === 'webgpu') await frame();
      const bitmap = await createImageBitmap(host.querySelector('canvas')!);
      const copy = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
      copy.drawImage(bitmap, 0, 0);
      const { data } = copy.getImageData(Math.round(xCssPx), Math.round(yCssPx + heightCssPx / 2), Math.floor(widthCssPx), 1);
      const columns = Array.from({ length: data.length / 4 }, (_, index) => index).filter((index) => data[index * 4]! < 160);
      const middle = columns.reduce((sum, index) => sum + index + 0.5, 0) / columns.length;
      errors.push(Math.abs(middle - (0.3 * widthCssPx + xCssPx - Math.round(xCssPx))));
    }
    return errors;
  } finally {
    plot.dispose();
    host.remove();
  }
}

export async function createGesturePlots(renderer: ResolvedPlotRenderer) {
  const plots = await createLinkedPlots(renderer, 120_000, { bindings: true });
  const events: string[] = [];
  for (const type of ['brushstart', 'brushcommit', 'brushcancel', 'selectionchange'] as const) {
    plots.scatter.on(type, () => events.push(type));
  }
  const read = () => ({
    events: events.splice(0),
    histogram: plots.histogramView.evaluate().metrics.activeRowCount,
    selection: plots.link.getSelection('scatter')?.length ?? 0,
  });
  const rect = plots.scatter.commands.getLayout().plotRects[0]!;
  const host = plots.scatter.hostElement.getBoundingClientRect();
  const state = { box: { x: host.x + rect.xCssPx, y: host.y + rect.yCssPx, height: rect.heightCssPx, width: rect.widthCssPx }, read, settle, ...plots };
  Object.assign(globalThis, { gesture: state });
  return state.box;
}

/** Counts and pixels of the same view, before and after the rows are in order. */
export async function exerciseHistogramOrder(renderer: ResolvedPlotRenderer) {
  const rowCount = 1_000_000;
  const { x, z } = createColumns(rowCount);
  const palette = [0x2563ebff, 0x059669ff, 0xd97706ff];
  const color = Uint32Array.from(x, (value) => palette[Math.floor(value * 3)]!);
  const host = createHost();
  const plot = await createHistogramPlot(host, {
    aggregationBackend: 'auto', columns: { color, colorFormat: 'rgba32', ids: createIds(rowCount), valuesByParameter: { z } }, renderer,
    spec: {
      mode: 'histogram', parameters: [{ domain: unit, key: 'z', kind: 'numeric', label: 'Z' }],
      subplots: [{ id: 'z', label: 'Z', parameterKey: 'z' }],
    },
  });
  const { y } = plot.commands.getStateSnapshot().viewport.subplotById.z!;
  const show = async (view: { max: number; min: number }) => {
    plot.commands.setViewport({ subplotById: { z: { x: view, y } } });
    plot.commands.render();
    const bitmap = await createImageBitmap(host.querySelector('canvas')!);
    const copy = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    copy.drawImage(bitmap, 0, 0);
    const { bins } = plot.commands.getStateSnapshot().aggregation.subplots[0]!;
    return { bins, pixels: copy.getImageData(0, 0, bitmap.width, bitmap.height).data };
  };
  const view = { max: 0.7, min: 0.2 };
  try {
    const early = await show(view);
    for (let i = 0; i < 600 && plot.getAggregationDiagnostics!().indexedRowCount < rowCount; i += 1) await frame();
    await settle();
    await show(unit);
    const late = await show(view);
    const stacks = late.bins.map(() => palette.map(() => 0));
    for (let row = 0; row < rowCount; row += 1) {
      if (z[row]! < view.min || z[row]! > view.max) continue;
      const bin = late.bins.findLastIndex(({ descriptor }) => descriptor.min <= z[row]!);
      stacks[bin]![palette.indexOf(color[row]!)]! += 1;
    }
    const read = (bins: typeof late.bins) => bins.map(({ stack }) =>
      palette.map((entry) => stack.find((segment) => segment.color === entry)?.count ?? 0));
    const event = plot.commands.selectBins({ binIndices: [3], subplotId: 'z' });
    return {
      hasSameCounts: [early, late].map(({ bins }) => read(bins).join() === stacks.join()),
      hasSamePixels: early.pixels.every((channel, index) => channel === late.pixels[index]),
      indexed: plot.getAggregationDiagnostics!().indexedRowCount,
      isDrawn: new Set(late.pixels).size > 20,
      selected: event!.selectedSourceCount === stacks[3]!.reduce((sum, count) => sum + count, 0),
    };
  } finally {
    plot.dispose();
    host.remove();
  }
}
