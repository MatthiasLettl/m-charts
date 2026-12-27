import assert from 'node:assert/strict';

import { FastScatterWebgpuRenderer } from '../../packages/m-charts/src/m-scatter-webgpu/core/renderer.js';
import type { FastScatterPointColumns } from '../../packages/m-charts/src/m-scatter/core/types.js';

/** How many bytes a device has in each buffer, by its label. */
type Written = Map<string, number>;

const devices: { lose: () => void; written: Written }[] = [];
/** Runs with every buffer that a device creates. */
let onBuffer: (label: string) => void = () => {};
/** Runs when a chart has its rows and wants to draw them. */
let onFrame: () => void = () => {};

const abilities = {
  features: new Set(), limits: { maxBufferSize: 2 ** 30, maxStorageBufferBindingSize: 2 ** 30, maxTextureDimension2D: 8_192 },
};

function createDevice() {
  const lost = Promise.withResolvers<GPUDeviceLostInfo>();
  const written: Written = new Map();
  const device = {
    createBindGroup: () => ({}),
    createBindGroupLayout: () => ({}),
    createBuffer({ label = '', size }: GPUBufferDescriptor) {
      onBuffer(label);
      return { destroy() {}, label, size };
    },
    createCommandEncoder: () => ({ copyBufferToBuffer() {}, finish: () => ({}) }),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => ({}),
    createRenderPipelineAsync: async () => ({}),
    createSampler: () => ({}),
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createTexture: () => ({ createView: () => ({}), destroy() {} }),
    destroy() {},
    ...abilities,
    lost: lost.promise,
    queue: {
      onSubmittedWorkDone: async () => undefined,
      submit() {},
      writeBuffer({ label }: { label: string }, at: number, data: ArrayBuffer | Uint8Array, from = 0, size = data.byteLength - from) {
        written.set(label, Math.max(written.get(label) ?? 0, at + size));
      },
    },
  };
  devices.push({ lose: () => { lost.resolve({ message: '', reason: 'unknown' } as GPUDeviceLostInfo); }, written });
  return device;
}

Object.assign(globalThis, {
  cancelAnimationFrame() {}, GPUBufferUsage: {}, GPUShaderStage: {}, GPUTextureUsage: {}, requestAnimationFrame: () => { onFrame(); return 1; },
});
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
  gpu: {
    getPreferredCanvasFormat: () => 'bgra8unorm',
    requestAdapter: async () => ({ ...abilities, requestDevice: async () => createDevice() }),
  },
  userAgent: '',
} });

const spec = { plots: [{ id: 'p', label: 'y', yKey: 'y' }], xLabel: 'x' };
const X = [0, 1, 7, 9];
const getColumns = (count: number, styles: Partial<FastScatterPointColumns> = {}): FastScatterPointColumns => ({
  ids: [], x: Uint32Array.from(X.slice(0, count)), y: { y: Float32Array.from(X.slice(0, count)) }, ...styles,
});

async function open(columns: FastScatterPointColumns, visualizationMode: 'heatmap' | 'points') {
  devices.length = 0;
  const canvas = { dataset: {}, getContext: () => ({ configure() {}, unconfigure() {} }), height: 100, width: 100 } as unknown as HTMLCanvasElement;
  const isDrawn = new Promise<void>((resolve) => { onFrame = resolve; });
  const renderer = new FastScatterWebgpuRenderer({
    canvas, columns, pointCapacity: 8, spec, viewport: { x: { max: 10, min: 0 }, yByPlot: { p: { max: 10, min: 0 } } }, visualizationMode,
  });
  await Promise.race([isDrawn, renderer.interactive]);
  return renderer;
}

// Rows of a stream stay when the device is lost while the GPU gets ready for them. The new device has all of them.
for (const [mode, label] of [['points', 'm-scatter-webgpu/x-stream-materialized'], ['heatmap', '']] as const) {
  // A row that is no longer at its index needs X on the GPU. The colors come later for a heatmap.
  const colors = (count: number) => mode === 'heatmap' ? { color: new Uint8Array(count * 4).fill(200) } : {};
  const renderer = await open(getColumns(2, colors(2)), mode);
  let losses = 0;
  onBuffer = (name) => {
    if (losses > 0 || (label !== '' && name !== label)) return;
    losses += 1;
    devices[0]!.lose();
  };
  await renderer.appendData({ capacity: 8, columns: getColumns(3, colors(3)), startPoint: 2 });
  onBuffer = () => {};
  assert.equal(losses, 1, mode);
  for (let work = renderer.settle(); work !== null; work = renderer.settle()) await work;
  assert.equal(devices.length, 2, mode);
  assert.deepEqual(['x', 'y/y'].map((name) => devices[1]!.written.get(`m-scatter-webgpu/${name}`)), [12, 12], mode);
  await renderer.appendData({ capacity: 8, columns: getColumns(4, colors(4)), startPoint: 3 });
  assert.deepEqual(['x', 'y/y'].map((name) => devices[1]!.written.get(`m-scatter-webgpu/${name}`)), [16, 16], mode);
  renderer.dispose();
}

console.log('scatter webgpu device loss tests passed');
