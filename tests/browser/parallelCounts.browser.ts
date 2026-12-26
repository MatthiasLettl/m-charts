import { boundParallelBuffers } from '../../packages/m-charts/src/m-parallel/core/keptLineCounts.js';
import { CpuLineCount, type LineCountRequest } from '../../packages/m-charts/src/m-parallel/core/lineCounting.js';
import { createRowGrid, createRowSteps } from '../../packages/m-charts/src/m-parallel/core/lineTables.js';
import { GpuLineImages } from '../../packages/m-charts/src/m-parallel-webgpu/core/gpuLineImages.js';
import { ParallelGpuPages } from '../../packages/m-charts/src/m-parallel-webgpu/core/gpuPages.js';
import { createParallelPlotBuffers } from '../../packages/m-charts/src/plots/index.js';

/**
 * Counts colored rows with shaders and on the CPU, and once more after some rows were hidden and others shown.
 * Returns how many words of the tables and of the cells drawn as lines differ.
 */
export async function compareCounts({ rows }: { rows: number }) {
  const device = await (await navigator.gpu.requestAdapter())!.requestDevice();
  const errors: string[] = [];
  device.onuncapturederror = ({ error }) => { errors.push(error.message); };
  const a = new Uint16Array(rows);
  const b = new Uint8Array(rows);
  const color = new Uint32Array(rows);
  const masks = [new Uint32Array(Math.ceil(rows / 32)), new Uint32Array(Math.ceil(rows / 32))] as const;
  for (let row = 0; row < rows; row++) {
    const random = Math.imul(row ^ (row >>> 15), 0x2c1b3c6d) >>> 0;
    a[row] = random >>> 16;
    // Some cells have so many lines that their bytes run over again and again.
    b[row] = row % 3 === 0 ? 77 : random & 255;
    color[row] = Math.imul(random ^ (random >>> 13), 0x297a2d39) | (row % 5 === 0 ? 0 : 0xff00_0000);
    if (row % 11 !== 0) masks[0][row >>> 5]! |= 1 << (row & 31);
    if (row % 11 !== 0 ? row % 97 !== 0 : row % 2 === 0) masks[1][row >>> 5]! |= 1 << (row & 31);
  }
  const buffers = createParallelPlotBuffers({
    axisOrder: ['a', 'b'], color: new Uint8Array(color.buffer), colorFormat: 'rgba8', ids: { length: rows } as unknown as string[], valuesByAxis: { a, b },
  });
  const pages = new ParallelGpuPages(device, buffers, () => new Promise((resolve) => { setTimeout(resolve); }));
  await pages.load();
  const images = new GpuLineImages(device, 'rgba8unorm');
  images.pages = pages;
  const grid = createRowGrid(500);
  const read = async (source: GPUBuffer) => {
    const copy = device.createBuffer({ size: source.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(source, 0, copy, 0, source.size);
    device.queue.submit([encoder.finish()]);
    await copy.mapAsync(GPUMapMode.READ);
    return new Uint32Array(copy.getMappedRange());
  };
  const results = [];
  for (const [version, activeMask] of masks.entries()) {
    const own = { ...buffers, activeMask };
    boundParallelBuffers.add(own);
    const request: LineCountRequest = {
      a: createRowSteps({ max: 60_000, min: 9_000 }, grid), axisA: 'a', axisB: 'b', b: createRowSteps({ max: 255, min: 0 }, grid),
      layer: { buffers: own, count: rows, layer: 0, styled: true, version }, motion: false,
    };
    const isKept = images.continues(request);
    const task = images.count(request);
    let table = task.run(Infinity);
    for (; table === null; table = task.run(Infinity)) await task.waiting;
    const expected = new CpuLineCount(request);
    while (!expected.run(Infinity));
    const drawn = await read(table.buffer);
    const [, lines, , , ...cells] = await read(table.heavy);
    const listed = (words: ArrayLike<number>, count: number) => Array.from({ length: count }, (_, index) => Array.from(words).slice(index * 5, index * 5 + 5).join()).sort();
    const heavy = [listed(cells, lines!), listed(expected.heavy.cells.map((word) => word >>> 0), expected.heavy.cells.length / 5)] as const;
    results.push({
      cells: expected.table.length, differs: expected.table.reduce((sum, word, at) => sum + Number(word >>> 0 !== drawn[at]), 0),
      heavy: heavy[1].length, heavyDiffers: Number(heavy[0].join('\n') !== heavy[1].join('\n')), isKept, lines: expected.table.at(-1)! >>> 0,
    });
  }
  images.dispose();
  pages.dispose();
  device.destroy();
  return { errors, results };
}
