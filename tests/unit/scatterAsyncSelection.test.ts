import assert from 'node:assert/strict';

import { rowMaskToIndices } from '../../packages/m-charts/src/client-data-view/index.js';
import { encodeScatterSelectionOutline, selectScatterRowsWithGpu } from '../../packages/m-charts/src/m-scatter-webgpu/core/gpuSelection.js';
import {
  rowsToSourceIndices, selectScatterRows, type ScatterSelectionShape,
} from '../../packages/m-charts/src/m-scatter/core/asyncSelection.js';
import { createPolygonGrid } from '../../packages/m-charts/src/xy-plot/core/polygonGrid.js';

const rowCount = 200_000;
let seed = 1;
const random = () => (seed = seed * 48_271 % 2_147_483_647) / 2_147_483_647;
const x = Float64Array.from({ length: rowCount }, random);
const y = Float64Array.from({ length: rowCount }, random);
const columns = { x, y: { y } };
const triangle: ScatterSelectionShape = {
  points: [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.1, y: 0.9 }],
  x: { max: 0.9, min: 0.1 }, y: { max: 0.9, min: 0.1 }, yKey: 'y',
};
const inTriangle = [...x.keys()].filter((row) => x[row]! >= 0.1 && y[row]! >= 0.1 && x[row]! + y[row]! <= 1);
const always = () => true;

// The CPU finds the rows of the shape, also of rows that a view hides.
const cpu = (await selectScatterRows({ ...columns, activeMask: new Uint32Array(rowCount / 32) }, triangle, always))!;
assert.equal(cpu.backend, 'cpu');
assert.deepEqual([...rowMaskToIndices(cpu.rows)], inTriangle);
const rectangle = (await selectScatterRows(columns, { ...triangle, points: undefined }, always))!;
assert.equal(
  rowMaskToIndices(rectangle.rows).length,
  [...x.keys()].filter((row) => x[row]! >= 0.1 && x[row]! <= 0.9 && y[row]! >= 0.1 && y[row]! <= 0.9).length,
);

// A replaced request ends without a result, and never answers with partial rows.
const { now } = performance;
let time = 0;
performance.now = () => (time += 10);
try {
  let checks = 0;
  assert.equal(await selectScatterRows(columns, triangle, () => (checks += 1) < 3), null);
  assert.equal(checks, 3, 'the page got control between the slices');
  // Not even to find out whether the X values are sorted.
  let reads = 0;
  const sorted = new Proxy(Float64Array.from({ length: rowCount }, (_, row) => row / rowCount), {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
      return Reflect.get(target, key, target) as unknown;
    },
  });
  assert.equal(await selectScatterRows({ x: sorted, y: { y } }, triangle, () => false), null);
  assert.ok(reads > 0 && reads < 10_000, `${reads} values read in one go`);
} finally {
  performance.now = now;
}

// Rows that the GPU is unsure about are tested again, and a null means the CPU does the work.
const inside = new Uint32Array(rowCount / 32).fill(0xffff_ffff);
const all = Uint32Array.from(x.keys());
const checked = (await selectScatterRows(columns, triangle, always, () => Promise.resolve({ inside, uncertain: all })))!;
assert.equal(checked.backend, 'webgpu');
assert.deepEqual(checked.rows, cpu.rows);
const fallback = (await selectScatterRows(columns, triangle, always, () => Promise.resolve(null)))!;
assert.deepEqual([fallback.backend, fallback.rows], ['cpu', cpu.rows]);

assert.deepEqual([...rowsToSourceIndices(Uint32Array.of(0b1110), {
  activeMask: Uint32Array.of(0b1011), sourceIndex: [9, 8, 7, 1],
})], [1, 8]);

// The GPU tolerance grows with the rounding error of the columns until the CPU has to take over.
const grid = createPolygonGrid(triangle.points!, 256)!;
const outline = { grid, outlineTolerance: 0, points: triangle.points! };
const unit = { offset: 0, scale: 1 };
const near = encodeScatterSelectionOutline(outline, unit, unit)!;
const far = encodeScatterSelectionOutline(outline, { offset: -200, scale: 1 }, unit)!;
assert.ok(far.tolerance > near.tolerance);
assert.equal(encodeScatterSelectionOutline(outline, { offset: -1e9, scale: 1 }, unit), null);

// A column can get another origin and buffer while the shader compiles. Both have to belong together.
{
  const written = new Map<string, ArrayBufferView | ArrayBuffer>();
  let bound: unknown;
  const column = { buffer: 'old' as unknown as GPUBuffer, encoding: unit, storageMode: 0 as const };
  const pass = { dispatchWorkgroups() {}, end() {}, setBindGroup() {}, setPipeline() {} };
  const device = {
    createBindGroup: ({ entries }: { entries: { resource: { buffer: unknown } }[] }) => { bound = entries[1]!.resource.buffer; },
    createBuffer: ({ label, size }: { label: string; size: number }) =>
      ({ destroy() {}, getMappedRange: () => new ArrayBuffer(size), label, mapAsync: () => Promise.resolve() }),
    createCommandEncoder: () => ({ beginComputePass: () => pass, clearBuffer() {}, copyBufferToBuffer() {}, finish() {} }),
    createComputePipelineAsync() {
      Object.assign(column, { buffer: 'new', encoding: { offset: 0.25, scale: 1 } });
      return Promise.resolve({ getBindGroupLayout() {} });
    },
    createShaderModule() {},
    limits: { maxComputeWorkgroupsPerDimension: 65_535, maxStorageBufferBindingSize: 2 ** 27 },
    popErrorScope: () => Promise.resolve(null), pushErrorScope() {},
    queue: { submit() {}, writeBuffer: ({ label }: { label: string }, _: number, data: ArrayBuffer) => written.set(label, data) },
  } as unknown as GPUDevice;
  Object.assign(globalThis, { GPUBufferUsage: {}, GPUMapMode: {} });
  const request = { ...outline, x, y } as unknown as Parameters<typeof selectScatterRowsWithGpu>[1];
  await selectScatterRowsWithGpu(device, request, column, { ...column }, always);
  const [originX] = new Float32Array(written.get('m-scatter-webgpu/selection-params') as ArrayBuffer);
  assert.equal(bound, 'new');
  assert.equal(originX, Math.fround(grid.minX - 0.25));
}

console.log('scatter async selection tests passed');
