import { createParallelPlotBuffers } from '@matthiaslettl/m-charts/plots';
import { compare, factories, readRest, type Chart } from './streamedViews.browser.ts';

const range = { max: 105, min: -5 };

function createSource(chart: Chart, rowCount: number) {
  let seed = 7;
  const random = () => (seed = Math.imul(seed, 48_271) >>> 0) % 1600 / 16;
  const x = new Float32Array(rowCount);
  const y = new Float32Array(rowCount);
  // Later rows are further to the right, so that every hidden part shows.
  for (let row = 0; row < rowCount; row += 1) [x[row], y[row]] = [row / rowCount * 100, random()];
  const ids = { length: rowCount } as unknown as string[];
  if (chart === 'parallel') {
    const buffers = createParallelPlotBuffers({ axisOrder: ['x', 'y'], ids, valuesByAxis: { x, y } } as never);
    return (activeMask?: Uint32Array) => ({ buffers: { ...buffers, activeMask } });
  }
  const columns = chart === 'table' ? { values: { x, y } } : chart === 'histogram' ? { ids, valuesByParameter: { x, y } } : { ids, x, y: { y } };
  return (activeMask?: Uint32Array) => ({ columns: { ...columns, ...activeMask && { activeMask } } });
}

function createSpec(chart: Chart) {
  if (chart === 'parallel') return {};
  if (chart === 'table') return { sort: [{ columnId: 'x', direction: 'descending' }], spec: { columns: ['x', 'y'].map((key) => ({ key })) } };
  if (chart === 'histogram') {
    return { spec: { mode: 'histogram', parameters: ['x', 'y'].map((key) => ({ key, label: key })), subplots: ['x', 'y'].map((key) => ({ id: key, label: key, parameterKey: key })) } };
  }
  if (chart === 'line' || chart === 'scatter') {
    return { axisMode: 'xy', spec: { plots: [{ id: 'a', label: 'A', ...chart === 'line' ? { lines: [{ yKey: 'y' }] } : { yKey: 'y' } }], xLabel: 'X' }, viewport: { x: range, yByPlot: { a: range } } };
  }
  return { spec: { layers: [{ id: 'a', label: 'A', type: chart === 'map' ? 'point' : 'line', yKey: 'y' }] }, viewport: { center: { x: 50, y: 50 }, zoom: 1.2 } };
}

/** Shows `words` words of a mask, also after a longer one. Returns the share of pixels that differ from a mask of the whole length without marks at the end. */
export async function compareShortMask(chart: Chart, rowCount: number, words: number, { mode, renderer }: { mode?: string; renderer: string }) {
  const [, createPlot] = factories[chart] as unknown as [unknown, (host: Element, options: object) => Promise<{ dispose(): void; update(changes: object): void }>];
  const show = createSource(chart, rowCount);
  const open = (activeMask: Uint32Array) =>
    createPlot(document.querySelector('#host')!, { ...show(activeMask), ...createSpec(chart), mode: 'pan', renderer, ...mode && { visualizationMode: mode } });
  const whole = new Uint32Array(Math.ceil(rowCount / 32)).fill(0xffff_ffff);
  const mask = whole.slice(0, words);
  let plot = await open(whole.map((word, index) => (index < words ? word : 0)));
  const expected = await readRest();
  plot.dispose();
  const read = async () => {
    let pixels = await readRest();
    // A slow computer can still work on the picture.
    for (const endsAt = performance.now() + 10_000; compare(pixels, expected) >= 1e-3 && performance.now() < endsAt;) pixels = await readRest();
    return compare(pixels, expected);
  };
  plot = await open(mask);
  const first = await read();
  plot.update(show());
  await readRest();
  plot.update(show(whole));
  await readRest();
  plot.update(show(mask));
  const later = await read();
  plot.dispose();
  return { colors: new Set(expected).size, first, later };
}
