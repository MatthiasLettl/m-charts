import { createScatterClientDataView, createScatterPlot } from '@matthiaslettl/m-charts/plots';
import type { ClientDataViewState } from '../../packages/m-charts/src/client-data-view/core/types.js';
import { createIds } from './dataCore.browser';
import { createOperationColumns } from './operations.browser';

/** How the rows get their colors: all the same, by codes, by numbers, or from arrays. */
export type DensityLook = 'arrays' | 'codes' | 'numbers' | 'plain';

const ROWS = 1_400_000;
const unit = { max: 1, min: 0 };
const STYLES: Partial<Record<DensityLook, ClientDataViewState['styles']>> = {
  codes: [{ channels: {
    color: { field: 'kind', op: 'categorical', values: { 0: '#16a34a', 1: '#f59e0b', 2: '#7c3aed', 3: '#0ea5e980' } }, opacity: { op: 'constant', value: 0.7 },
  }, id: 'kinds' }],
  numbers: [{ channels: { color: { domain: [0.1, 0.9], field: 'z', op: 'continuous', range: ['#3b82f6', '#e11d48'] } }, id: 'ramp' }],
};

/** The picture of a density after each step, and the most rows that the graphics card had to draw at once for it. */
export async function drawDensity(look: DensityLook, isShared: boolean) {
  const host = document.querySelector<HTMLElement>('#host')!;
  const { x, y, z } = createOperationColumns(ROWS, isShared);
  const create = (Type: typeof Float32Array | typeof Uint32Array | typeof Uint8Array) =>
    new Type((isShared ? new SharedArrayBuffer(ROWS * Type.BYTES_PER_ELEMENT) : new ArrayBuffer(ROWS * Type.BYTES_PER_ELEMENT)) as ArrayBuffer);
  const kind = create(Uint8Array);
  const [color, opacity] = look === 'arrays' ? [create(Uint32Array), create(Float32Array)] : [];
  for (let row = 0; row < ROWS; row += 1) {
    const random = Math.imul(row ^ (row >>> 15), 0x2c1b_3c6d) >>> 0;
    kind[row] = random & 3;
    if (color) color[row] = random | 0x4000_0000;
    if (opacity) opacity[row] = (random >>> 8 & 255) / 255;
  }
  const columns = { ids: createIds(ROWS), x, y: { y }, ...(look === 'arrays' && { color: color as Uint32Array, colorFormat: 'rgba32' as const, opacity: opacity as Float32Array }) };
  const view = createScatterClientDataView({
    columns, fields: { kind: { kind: 'categorical', values: kind as Uint8Array }, z: { kind: 'numeric', values: z } }, state: { filters: [], styles: STYLES[look] ?? [], transformations: [] },
  });
  let mostRows = 0;
  const rowsByStep: Record<string, number> = {};
  let shownAt: number;
  const { drawArrays } = WebGL2RenderingContext.prototype;
  WebGL2RenderingContext.prototype.drawArrays = function (mode, first, count) {
    mostRows = Math.max(mostRows, count);
    shownAt = performance.now();
    drawArrays.call(this, mode, first, count);
  };
  const plot = await createScatterPlot(host, {
    axisMode: 'xy', clientView: { view }, columns, mode: 'select', overviewMode: 'density', preserveDrawingBuffer: true, renderer: 'webgl2',
    spec: { plots: [{ id: 'y', label: 'Y', yKey: 'y' }], xLabel: 'X' }, viewport: { x: unit, yByPlot: { y: unit } },
  } as Parameters<typeof createScatterPlot>[1]);
  const gl = plot.canvas.getContext('webgl2')!;
  const pictures: Record<string, string> = {};
  const steps: Record<string, () => unknown> = {
    start: () => plot.ready,
    select: () => plot.commands.selectRectangle({ bounds: { x: { max: 0.6, min: 0.4 }, y: { max: 0.7, min: 0.3 }, yKey: 'y' }, plotId: 'y' }),
    filter: () => view.addFilter({ id: 'z', predicate: { field: 'z', max: 0.95, min: 0.05, op: 'between' } }),
    clear: () => plot.commands.clearSelection(),
    zoom: () => plot.commands.setViewport({ x: { max: 1, min: 0.02 }, yByPlot: { y: { max: 0.99, min: 0.01 } } }),
    // The sums stay as they are.
    opacity: () => plot.update({ opacityScale: 0.6 }),
  };
  for (const [name, step] of Object.entries(steps)) {
    shownAt = performance.now();
    mostRows = 0;
    await step();
    while (performance.now() - shownAt < 300) await new Promise((done) => { setTimeout(done, 20); });
    const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
    gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let text = '';
    for (let start = 0; start < pixels.length; start += 32_768) text += String.fromCharCode(...pixels.subarray(start, start + 32_768));
    pictures[name] = btoa(text);
    rowsByStep[name] = mostRows;
  }
  const error = gl.getError();
  plot.dispose();
  WebGL2RenderingContext.prototype.drawArrays = drawArrays;
  return { error, pictures, rowCount: ROWS, rowsByStep };
}
