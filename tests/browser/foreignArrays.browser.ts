import { createParallelPlotBuffers } from '@matthiaslettl/m-charts/plots';
import { compare, createState, factories, readRest, type Chart } from './streamedViews.browser.ts';

type ArrayType = Float64ArrayConstructor;
const ROWS = 100_000;

/** Numbers that all types can store. */
function createData(type: ArrayType) {
  let seed = 7;
  const random = (max: number) => ((seed = Math.imul(seed, 48_271) >>> 0) % (max * 16)) / 16;
  const [x, y, amount] = [new type(ROWS), new type(ROWS), new type(ROWS)];
  for (let row = 0; row < ROWS; row += 1) {
    x[row] = random(100);
    y[row] = Math.round((50 + 30 * Math.sin(x[row]! / 9)) * 16) / 16 + random(10);
    amount[row] = random(100);
  }
  return { amount, x, y };
}

function createType(name: string): ArrayType {
  if (!name.startsWith('window ')) return (globalThis as unknown as Record<string, ArrayType>)[name]!;
  const frame = document.createElement('iframe');
  document.body.append(frame);
  return (frame.contentWindow as unknown as Record<string, ArrayType>)[name.slice(7)]!;
}

async function show(chart: Chart, type: ArrayType, { hasView, mode, renderer }: { hasView: boolean; mode?: string; renderer: string }, expected?: Uint32Array) {
  const [createView, createPlot] = factories[chart] as unknown as [(options: object) => object, (host: Element, options: object) => Promise<{ dispose(): void }>];
  const { amount, x, y } = createData(type);
  const ids = Array.from(x, (_, row) => String(row));
  const kind = Uint8Array.from(x, (_, row) => row % 8);
  const range = { max: 105, min: -5 };
  const isXy = chart === 'line' || chart === 'scatter';
  const columns = chart === 'table' ? { ids, values: { kind, name: ids, x, y } } : chart === 'histogram' ? { ids, valuesByParameter: { x, y } } : { ids, x, y: { y } };
  const source = chart === 'parallel' ? { buffers: createParallelPlotBuffers({ axisOrder: ['x', 'y'], ids, valuesByAxis: { x, y } } as never) } : { columns, spec: chart === 'table'
    ? { columns: ['x', 'y'].map((key) => ({ key })) } : chart === 'histogram'
      ? { mode: 'histogram', parameters: ['x', 'y'].map((key) => ({ key, label: key })), subplots: ['x', 'y'].map((key) => ({ id: key, label: key, parameterKey: key })) }
      : isXy ? { plots: [{ id: 'a', label: 'A', ...chart === 'line' ? { lines: [{ yKey: 'y' }] } : { yKey: 'y' } }], xLabel: 'X' }
        : { layers: [{ id: 'a', label: 'A', type: chart === 'map' ? 'point' : 'line', yKey: 'y' }] } };
  const fields = { amount: { kind: 'numeric', values: amount }, kind: { kind: 'categorical', values: kind }, name: { kind: 'categorical', values: Array.from(kind, (code) => `n${code % 3}`) } };
  const view = hasView ? createView({ ...source, fields: chart === 'table' ? { amount: fields.amount } : fields, state: createState(0, 'formula', false) }) : undefined;
  const plot = await createPlot(document.querySelector('#host')!, {
    ...source, ...isXy && { axisMode: 'xy', viewport: { x: range, yByPlot: { a: range } }, visualizationMode: mode }, ...chart === 'table' && { sort: [{ columnId: 'y', direction: 'descending' }] },
    ...chart.startsWith('map') || chart === 'paths' ? { viewport: { center: { x: 50, y: 50 }, zoom: 1.2 } } : {}, mode: 'pan', renderer, ...view && { clientView: { view } },
  });
  let pixels = await readRest();
  // A slow computer can still work on the picture.
  for (const endsAt = performance.now() + 10_000; expected !== undefined && compare(pixels, expected) >= 1e-3 && performance.now() < endsAt;) pixels = await readRest();
  const rows = view && (view as { evaluate(): { activeMask: Uint32Array } }).evaluate().activeMask;
  plot.dispose();
  return { pixels, rows };
}

/** Shows the same numbers in different arrays. Returns the share of pixels that differ. */
export async function compareArrays(chart: Chart, names: readonly string[], options: { hasView: boolean; mode?: string; renderer: string }) {
  const expected = await show(chart, Float32Array as unknown as ArrayType, options);
  const results: { colors: number; name: string; other: number; rows: boolean }[] = [];
  for (const name of names) {
    const { pixels, rows } = await show(chart, createType(name), options, expected.pixels);
    results.push({ colors: new Set(pixels).size, name, other: compare(pixels, expected.pixels), rows: rows === undefined || rows.every((word, index) => word === expected.rows![index]) });
  }
  return results;
}
