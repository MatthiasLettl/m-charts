import { createParallelClientDataView, createParallelPlot, createParallelPlotBuffers } from '@matthiaslettl/m-charts/plots';
import { countBins } from '../../packages/m-charts/src/m-histogram/core/binCounts.ts';
import { MIN_ROWS_TO_WAIT } from '../../packages/m-charts/src/m-histogram/core/binRows.ts';
import { GpuCounter } from '../../packages/m-charts/src/m-histogram-webgpu/core/gpuCounter.ts';
import type { BubbleQuery } from '../../packages/m-charts/src/m-scatter/core/bubbles.ts';
import { createPixelGrid } from '../../packages/m-charts/src/m-scatter/core/bubbles.ts';
import { BubbleGpuMemory, countBubblesWithGpu } from '../../packages/m-charts/src/m-scatter-webgpu/core/bubbleCounter.ts';
import type { HeatmapGpuRows } from '../../packages/m-charts/src/m-scatter-webgpu/core/heatmapCounter.ts';
import { countHeatmapWithGpu, findCellRowsWithGpu } from '../../packages/m-charts/src/m-scatter-webgpu/core/heatmapCounter.ts';
import { findRepeatedRowsWithGpu } from '../../packages/m-charts/src/m-scatter-webgpu/core/repeatedRows.ts';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';

/** The next buffer whose label matches gets no memory after `skipped` others. A browser returns an invalid one then, like this. */
let refused: { label: RegExp; skipped: number } | null = null;
const createBuffer = Object.getOwnPropertyDescriptor(GPUDevice.prototype, 'createBuffer')!.value as GPUDevice['createBuffer'];
GPUDevice.prototype.createBuffer = function (this: GPUDevice, descriptor) {
  if (refused === null || !refused.label.test(descriptor.label ?? '') || refused.skipped-- > 0) return createBuffer.call(this, descriptor);
  refused = null;
  this.pushErrorScope('validation');
  const buffer = createBuffer.call(this, { ...descriptor, mappedAtCreation: false, usage: 0 });
  void this.popErrorScope();
  return buffer;
};

/**
 * Calculates again and again, each time without memory for another buffer. Returns how often the graphics card gave up, and
 * how often it gave another result than with enough memory, also for the next time.
 */
async function refuseEach(label: RegExp, calculate: () => Promise<unknown>, start = () => {}) {
  const toText = async () => {
    const result = await calculate().catch(() => null);
    return result && JSON.stringify(result, (_, value: unknown) => ArrayBuffer.isView(value) ? Array.from(value as Uint32Array).join() : value);
  };
  start();
  const expected = await toText();
  const result = { gaveUp: 0, isKnown: expected !== null, wrong: 0 };
  for (let skipped = 0; ; skipped += 1) {
    start();
    refused = { label, skipped };
    const found = await toText();
    const wasRefused = refused === null;
    refused = null;
    if (found === null) result.gaveUp += 1;
    else if (found !== expected) result.wrong += 1;
    if (await toText() !== expected) result.wrong += 1;
    if (!wasRefused) return result;
  }
}

/** All calculations whose results come from the graphics card. */
export async function calculateWithoutMemory(rowCount: number) {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const device = await adapter!.requestDevice();
  const upload = (words: Float32Array | Uint32Array) => {
    const buffer = device.createBuffer({ size: words.byteLength, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE });
    device.queue.writeBuffer(buffer, 0, words as Uint32Array<ArrayBuffer>);
    return buffer;
  };
  const [x, y] = [7919, 104_729].map((step) => Float32Array.from({ length: rowCount }, (_, row) => row * step % 1000 / 8)) as [Float32Array, Float32Array];
  const [gpuX, gpuY] = [x, y].map((values): HeatmapGpuRows['x'] => ({ buffer: upload(values), encoding: { offset: 0, scale: 1 }, storageMode: 0, values })) as [HeatmapGpuRows['x'], HeatmapGpuRows['x']];
  const bitset = Uint32Array.from({ length: Math.ceil(rowCount / 32) }, (_, word) => word * 0x9e37_79b9);
  bitset[bitset.length - 1]! &= 2 ** (rowCount % 32) - 1;
  const [selected, visible] = [upload(bitset), upload(new Uint32Array(bitset.length).fill(-1))];
  const rows = { end: rowCount, start: 0, x: gpuX, y: gpuY };
  const range = { max: 100, min: 10 };
  const heatmap = { xBinCount: 40, xRange: range, yBinCount: 30, yRange: range };
  const isCurrent = () => true;
  const filter = {};
  const countBubbles = async (limit: number, memory?: BubbleGpuMemory) => {
    const view = { hoverRows: [], limit, plotHeightPx: 300, plotId: 'y', plotWidthPx: 400, xRange: range, yKey: 'y', yRange: range };
    const query: BubbleQuery = {
      bounds: { xMax: 100, xMin: 10, yMax: 100, yMin: 10 }, filter, grid: createPixelGrid(view, true), isFiltered: false, limit, rowEstimate: rowCount,
      selection: { bitset } as unknown as BubbleQuery['selection'], visibleEstimate: rowCount, x, yKey: 'y', yValues: y,
    };
    const found = await countBubblesWithGpu(device, query, { selected, visible, x: gpuX, y: gpuY }, isCurrent, { memory });
    // They come in any order.
    return found && [found.total, ...Array.from(found.firstRows, (row, index) => `${row} ${found.counts[index]} ${found.selectedCounts![index]}`).sort()];
  };
  let memory: BubbleGpuMemory | undefined;
  // Histograms count fewer rows on the processor.
  const values = Float32Array.from({ length: MIN_ROWS_TO_WAIT }, (_, row) => row * 7919 % 1000 / 8);
  const counter = new GpuCounter({ device }, 1 << 23);
  const grid = { binCount: 20, firstBin: 0, last: 100, max: 100, min: 0, origin: 0, size: 5 };
  const counted = { colors: null, marks: Uint32Array.from({ length: values.length / 32 }, (_, word) => word * 0x9e37_79b9), mask: null };
  counter.prepare([values]);
  while (await counter.count(values, grid, counted) === null) await new Promise((resolve) => setTimeout(resolve, 10));
  const results: Record<string, unknown> = {
    bubbles: await refuseEach(/bubbles/u, () => countBubbles(1e6)),
    // Their places stay for the next view.
    'bubbles with memory': await refuseEach(/bubbles/u, () => countBubbles(1e6, memory), () => {
      memory?.dispose();
      memory = new BubbleGpuMemory();
    }),
    'fewer bubbles': await refuseEach(/bubbles/u, () => countBubbles(2000)),
    heatmap: await refuseEach(/heatmap/u, () => countHeatmapWithGpu(device, heatmap, { ...rows, selected, visible }, isCurrent)),
    histogram: await refuseEach(/^$/u, () => counter.count(values, grid, counted)),
    'places of bubbles': await refuseEach(/repeated-rows/u, () => findRepeatedRowsWithGpu(device, { rowCount, x: gpuX, y: gpuY }, isCurrent)),
    'rows of cells': await refuseEach(/heatmap/u, () => findCellRowsWithGpu(device, heatmap, Uint8Array.from({ length: 1200 }, (_, cell) => cell % 3 === 0 ? 1 : 0), { ...rows, rowCount }, isCurrent)),
  };
  const isRight = JSON.stringify([...(await counter.count(values, grid, counted))!.counts]) === JSON.stringify([...runNow(countBins(values, grid, counted, false)).counts]);
  device.destroy();
  return { isRight, results };
}

/** Hovers over lines and selects some with a brush. Without memory for one of the buffers, the processor finds the same rows. */
export async function useParallelPlotWithoutMemory(rowCount: number) {
  const valuesByAxis = Object.fromEntries([7919, 104_729, 1_299_709].map((step, axis) => [`v${axis}`, Uint16Array.from({ length: rowCount }, (_, row) => row * step % 10_007)]));
  const buffers = createParallelPlotBuffers({ axisOrder: Object.keys(valuesByAxis), ids: { length: rowCount } as unknown as string[], valuesByAxis });
  const results: Record<string, unknown[]> = { brush: [], hover: [] };
  for (let round = -1; round < 4; round += 1) {
    const plot = await createParallelPlot(document.querySelector<HTMLElement>('#host')!, { buffers, clientView: { view: createParallelClientDataView({ buffers }) }, renderer: 'webgpu' });
    await plot.ready;
    for (const [name, label] of [['hover', /parallel hover [^o]/u], ['brush', /parallel row counts/u]] as const) {
      refused = round < 0 ? null : { label, skipped: name === 'hover' ? round : round % 2 };
      if (name === 'hover') {
        const hit = await plot.commands.resolveInspectionAtPoint({ axisPosition: 0.5, maxDistancePx: 6, normalizedValue: 0.4, plotHeightPx: 400, plotWidthPx: 800 });
        results.hover!.push([hit?.recordIndex, hit?.sourceIndices?.length, refused === null]);
      } else {
        plot.commands.commitBrushIntervals({ v0: { max: 5000, min: 100 } });
        await new Promise((resolve) => setTimeout(resolve, 700));
        results.brush!.push([plot.commands.getStateSnapshot().selection.selectedCount, refused === null]);
      }
      refused = null;
    }
    plot.dispose();
  }
  return results;
}
