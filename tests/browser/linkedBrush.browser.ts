import {
  createHistogramClientDataView, createHistogramPlot, createLineClientDataView, createLinePlot, createParallelClientDataView,
  createParallelPlot, createParallelPlotBuffers, createPlotLink, createScatterClientDataView, createScatterPlot,
  type HistogramViewport, type ResolvedPlotRenderer, type RowMask,
} from '@matthiaslettl/m-charts';
import { createColumns, createIds, frame } from './dataCore.browser.js';

declare global {
  interface Window {
    /** A picture of the page as a base64 PNG, from the test runner. */
    takePicture(): Promise<string>;
  }
}

type Name = 'histogram' | 'line' | 'parallel' | 'scatter';
type Test = (row: number) => boolean;
interface Options { calculated?: boolean; colored?: boolean; filtered?: boolean; gestures: number; renderer: ResolvedPlotRenderer; rows: number; seed: number }

const NAMES: readonly Name[] = ['scatter', 'line', 'histogram', 'parallel'];
const WIDTH = 320;
const HEIGHT = 300;
/** The own filters of charts hide the rows below this value, which many brushes reach. */
const FIRST_SHOWN = 0.3;
const unit = { max: 1, min: 0 };
const wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

function createCell(column: number, line: number) {
  const host = document.createElement('div');
  Object.assign(host.style, {
    height: `${HEIGHT}px`, left: `${column * WIDTH}px`, position: 'absolute', top: `${line * HEIGHT}px`, width: `${WIDTH}px`,
  });
  document.querySelector('#host')!.append(host);
  return host;
}

/** The four charts of the same rows. Each view starts with the rows of `like`, if there are some. */
async function createPlots(
  columns: ReturnType<typeof createColumns>, line: number, options: Options, like?: { mask: RowMask; viewport: HistogramViewport },
) {
  const { renderer, rows } = options;
  const { x, y, z } = columns;
  const time = Float32Array.from({ length: rows }, (_, row) => row / rows);
  const ids = createIds(rows);
  const styles = options.colored
    ? { color: Uint32Array.from({ length: rows }, (_, row) => row % 3 === 0 ? 0xd04020ff : 0x2040d0ff), colorFormat: 'rgba32' as const }
    : {};
  const xyColumns = { ...styles, ids, x, y: { y } };
  const lineColumns = { ids, x: time, y: { y } };
  const parameters = [{ domain: unit, key: 'z', kind: 'numeric' as const, label: 'Z' }];
  const histogramColumns = { ...styles, ids, parameters, valuesByParameter: { z } };
  const buffers = createParallelPlotBuffers({ axisOrder: ['x', 'y', 'z'], ids, valuesByAxis: { x, y, z } });
  /** Formulas with the same numbers. */
  const calculate = (...inputs: string[]) => options.calculated
    ? { state: { transformations: inputs.map((input) => ({ factor: 1, id: input, input, offset: 0, op: 'affine' as const, output: `${input} calculated` })) } } : {};
  const views = {
    histogram: createHistogramClientDataView({ columns: histogramColumns, ...calculate('z') }),
    line: createLineClientDataView({ columns: lineColumns, ...calculate('y') }),
    parallel: createParallelClientDataView({ buffers, ...calculate('x', 'z') }),
    scatter: createScatterClientDataView({ columns: xyColumns, ...calculate('x') }),
  };
  const calculated = options.calculated ? {
    histogram: { fieldByParameter: { z: 'z calculated' } }, line: { yFieldByKey: { y: 'y calculated' } },
    parallel: { fieldByAxis: { x: 'x calculated', z: 'z calculated' } }, scatter: { xField: 'x calculated' },
  } : {};
  if (options.filtered) {
    views.histogram.addFilter({ id: 'own', predicate: { field: 'z', op: 'gte', value: FIRST_SHOWN } });
    views.scatter.addFilter({ id: 'own', predicate: { field: 'x', op: 'gte', value: FIRST_SHOWN } });
    views.parallel.addFilter({ id: 'own', predicate: { field: 'x', op: 'gte', value: FIRST_SHOWN } });
  }
  if (like) for (const view of Object.values(views)) view.setRowMask(like.mask);
  const xy = {
    axisMode: 'xy' as const, mode: 'select' as const, renderer,
    spec: { plots: [{ id: 'y', label: 'Y', yKey: 'y' }], xLabel: 'X' }, viewport: { x: unit, yByPlot: { y: unit } },
  };
  const [scatter, linePlot, histogram, parallel] = await Promise.all([
    createScatterPlot(createCell(0, line), { ...xy, clientView: { view: views.scatter, ...calculated.scatter }, columns: xyColumns }),
    createLinePlot(createCell(1, line), { ...xy, clientView: { view: views.line, ...calculated.line }, columns: lineColumns }),
    createHistogramPlot(createCell(2, line), {
      clientView: { view: views.histogram, ...calculated.histogram }, columns: histogramColumns, renderer,
      spec: { mode: 'histogram', parameters, subplots: [{ id: 'z', label: 'Z', parameterKey: 'z' }] },
      // A chart keeps its axis when a link filters it.
      viewport: like?.viewport,
    }),
    createParallelPlot(createCell(3, line), { buffers, clientView: { view: views.parallel, ...calculated.parallel }, renderer }),
  ]);
  const plots = { histogram, line: linePlot, parallel, scatter };
  return {
    bins: () => histogram.commands.getStateSnapshot().aggregation.subplots[0]!.bins,
    plots, time, views,
    async finish() {
      for (let round = 0; round < 3; round += 1) {
        await frame();
        for (const plot of Object.values(plots)) await (plot as { waitForGpuIdle?(): Promise<void> }).waitForGpuIdle?.();
      }
    },
    dispose() {
      for (const plot of Object.values(plots)) {
        const { hostElement } = plot;
        plot.dispose();
        hostElement.remove();
      }
    },
  };
}

async function readPicture() {
  const bytes = Uint8Array.from(atob(await window.takePicture()), (char) => char.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  return (column: number, line: number) => context.getImageData(column * WIDTH, line * HEIGHT, WIDTH, HEIGHT).data;
}

/** Share of the pixels that differ clearly. `ink` is the share that differs from the first pixel of the left picture. */
function comparePixels(left: Uint8ClampedArray, right: Uint8ClampedArray) {
  const differs = (a: Uint8ClampedArray, b: Uint8ClampedArray, at: number, other: number) =>
    Math.max(...[0, 1, 2].map((channel) => Math.abs(a[at + channel]! - b[other + channel]!))) > 24;
  let different = 0;
  let ink = 0;
  for (let index = 0; index < left.length; index += 4) {
    if (differs(left, right, index, index)) different += 1;
    if (differs(left, left, index, 0)) ink += 1;
  }
  return { different: different / (left.length / 4), ink: ink / (left.length / 4) };
}

/**
 * Brushes one chart after the other in random steps. While a gesture rests and after it ends, the charts that
 * follow must look like new charts of the same rows, and the rows must be those of a plain loop.
 */
export async function compareLinkedBrushes(options: Options) {
  const { rows } = options;
  let { seed } = options;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const columns = createColumns(rows);
  const linked = await createPlots(columns, 0, options);
  const { plots, time, views } = linked;
  const shown: Partial<Record<Name, RowMask | null>> = {};
  let updates = 0;
  for (const name of NAMES) {
    const view = views[name];
    const { setRowMask } = view;
    view.setRowMask = (mask) => { shown[name] = mask; updates += 1; setRowMask(mask); };
  }
  const link = createPlotLink({ previewRowLimit: rows, rowCount: rows });
  for (const name of NAMES) link.connect(name, plots[name]);
  await linked.finish();
  const bins = linked.bins().map((bin) => bin.descriptor);

  /** A formula has no value for the rows that a filter of its own chart hides, so a brush on it does not select them. */
  const hides = (values: ArrayLike<number>, row: number) => options.calculated && options.filtered && values[row]! < FIRST_SHOWN;

  const brush = (source: Name, min: number, max: number, phase: 'end' | 'preview'): Test => {
    const target = { axisMode: 'xy', parameterKey: 'y', plotId: 'y', yKey: 'y' } as const;
    const event = {
      defaultAction: 'select', modifiers: { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false }, phase: 'preview', reason: 'pointer',
      selectionKind: 'replace', shape: 'rectangle', source: 'pointer',
    } as const;
    if (source === 'scatter' || source === 'line') {
      const y = source === 'scatter' ? { max: 0.8, min: 0.15 } : unit;
      const values = source === 'scatter' ? columns.x : time;
      const { commands } = plots[source];
      if (phase === 'end') commands.selectRectangle({ bounds: { x: { max, min }, y, yKey: 'y' }, plotId: 'y' });
      else commands.emitBrushEvent({ ...event, range: { x: { max, min }, y }, target });
      return (row) => !(source === 'scatter' && hides(values, row)) && values[row]! >= min && values[row]! <= max && columns.y[row]! >= y.min && columns.y[row]! <= y.max;
    }
    if (source === 'parallel') {
      if (phase === 'end') plots.parallel.commands.commitBrushIntervals({ x: [{ max, min }] });
      else plots.parallel.commands.previewBrushIntervals({ x: [{ max, min }] });
      // The limits of a brush are rounded like the values of the axis.
      const [from, to] = options.calculated ? [min, max] : [Math.fround(min), Math.fround(max)];
      return (row) => !hides(columns.x, row) && columns.x[row]! >= from && columns.x[row]! <= to;
    }
    const inside = bins.flatMap((bin, index) => bin.min >= min && bin.max <= max ? [index] : []);
    if (inside.length === 0) return () => false;
    if (phase === 'end') plots.histogram.commands.selectBins({ binIndices: inside, subplotId: 'z' });
    else {
      plots.histogram.commands.emitBrushEvent({
        ...event, range: { bins: inside.map((index) => bins[index]!) }, target: { parameterKey: 'z', subplotId: 'z' },
      });
    }
    const first = bins[inside[0]!]!;
    const last = bins[inside.at(-1)!]!;
    return (row) => !hides(columns.z, row) && columns.z[row]! >= first.min && columns.z[row]! < last.max;
  };

  let selections: ReadonlyMap<Name, Test> = new Map();
  const toMask = (tests: readonly Test[]) => {
    const mask = new Uint32Array(Math.ceil(rows / 32));
    for (let row = 0; row < rows; row += 1) if (tests.every((test) => test(row))) mask[row >>> 5]! |= 1 << (row & 31);
    return mask;
  };
  /** The selections after a gesture. One without rows ends the selection of its chart, except for the interval of an axis. */
  const addSelection = (source: Name, test: Test) => new Map(
    [...selections, [source, test] as const].filter(([name, other]) => name !== source || (other === test && (name === 'parallel' || toMask([test]).some((word) => word !== 0)))),
  );
  const countDifferentRows = (left: RowMask, right: RowMask) => {
    let count = 0;
    for (let row = 0; row < rows; row += 1) if (((left[row >>> 5]! ^ right[row >>> 5]!) >>> (row & 31) & 1) === 1) count += 1;
    return count;
  };
  const atEnd: Partial<Record<Name, number>> = {};
  const atRest: Partial<Record<Name, number>> = {};
  const result = { atEnd, atRest, bars: 0, compared: 0, inkless: 0, rows: 0, updates: 0 };
  /** Compares every chart without an own selection with a new one of the same rows. */
  const compare = async (mask: RowMask, marked: ReadonlySet<Name>, ended: boolean) => {
    const { viewport } = plots.histogram.commands.getStateSnapshot();
    const fresh = await createPlots(columns, 1, options, { mask, viewport });
    await fresh.finish();
    await wait(50);
    const pixels = await readPicture();
    for (const [column, name] of NAMES.entries()) {
      if (marked.has(name)) continue;
      const { different, ink } = comparePixels(pixels(column, 0), pixels(column, 1));
      result.compared += 1;
      if (ink === 0 && fresh.views[name].evaluate().metrics.activeRowCount > 0) result.inkless += 1;
      const largest = ended ? atEnd : atRest;
      largest[name] = Math.max(largest[name] ?? 0, different);
    }
    // During a gesture the snapshot can still hold the bars from before it.
    if (ended && !marked.has('histogram')) {
      const [left, right] = [linked.bins(), fresh.bins()];
      result.bars += right.reduce((sum, bin, index) => sum + Math.abs(bin.totalCount - (left[index]?.totalCount ?? 0)), 0);
    }
    fresh.dispose();
  };

  for (let gesture = 0; gesture < options.gestures; gesture += 1) {
    const source = NAMES[Math.floor(random() * NAMES.length)]!;
    let min = random() * 0.5;
    let max = min + 0.15 + random() * 0.3;
    const steps = 10;
    const rest = Math.floor(random() * steps);
    for (let step = 0; step < steps; step += 1) {
      // Mostly small steps, where only a few rows change, and sometimes a jump.
      const size = random() < 0.15 ? 0.4 : 0.02;
      min = Math.max(0, Math.min(0.8, min + (random() - 0.5) * size));
      max = Math.max(min + 0.1, Math.min(1, max + (random() - 0.5) * size));
      const test = brush(source, min, max, 'preview');
      for (let frames = Math.floor(random() * 3); frames >= 0; frames -= 1) await frame();
      if (step !== rest) continue;
      await wait(500);
      await linked.finish();
      const marked = new Set([...selections.keys(), source]);
      const follower = NAMES.find((name) => name !== 'histogram' && !marked.has(name));
      if (!follower || !shown[follower]) continue;
      result.rows += countDifferentRows(shown[follower], toMask([...addSelection(source, test).values()]));
      await compare(shown[follower], marked, false);
    }
    if (random() < 0.2) {
      link.cancelPreview();
      // The link does not end the brush of the chart itself, which shows its rows as well.
      plots.parallel.commands.cancelBrushPreview();
    }
    else selections = addSelection(source, brush(source, min, max, 'end'));
    await wait(300);
    await linked.finish();
    const mask = toMask([...selections.values()]);
    const follower = NAMES.find((name) => !selections.has(name));
    if (follower && selections.size > 0) result.rows += countDifferentRows(shown[follower]!, mask);
    await compare(mask, new Set(selections.keys()), true);
    if (selections.size > 2 || random() < 0.3) {
      link.clear();
      selections = new Map();
    }
  }
  result.updates = updates;
  link.dispose();
  linked.dispose();
  return result;
}
