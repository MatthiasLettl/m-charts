import assert from 'node:assert/strict';

import { leaseWebgpuContext } from '../../packages/m-charts/src/plot-engine-webgpu/core/context.js';
import { createSharedGpu } from '../../packages/m-charts/src/plot-engine-webgpu/core/sharedGpu.js';

// A shared device outlives its plots and must not hold on to their callbacks.
const lost = Promise.withResolvers<GPUDeviceLostInfo>();
const device = { destroy() {}, features: new Set(), limits: {}, lost: lost.promise } as unknown as GPUDevice;
const limits = { maxBufferSize: 4e9, maxStorageBufferBindingSize: 2e9, maxTextureDimension2D: 16_384 };
const requested: (GPUDeviceDescriptor | undefined)[] = [];
const adapter = { features: new Set(), limits, requestDevice: async (descriptor?: GPUDeviceDescriptor) => {
  requested.push(descriptor);
  return device;
} } as unknown as GPUAdapter;
const canvas = {
  // The host of a plot can still be hidden when it starts.
  width: 0,
  height: 0,
  getContext() {
    return { configure: () => { assert.ok(this.width > 0 && this.height > 0, 'Browsers refuse a canvas without a size.'); }, unconfigure() {} };
  },
} as unknown as HTMLCanvasElement;
const navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { gpu: { getPreferredCanvasFormat: () => 'bgra8unorm', requestAdapter: async () => adapter } },
});
try {
  // Later data can have more rows than the first.
  (await leaseWebgpuContext({ canvas, requiredBufferSize: 1_000, requiredStorageBufferBindingSize: 1_000 })).release();
  assert.deepEqual(requested.map((descriptor) => descriptor?.requiredLimits), [limits]);
  // A device that comes too late must not take the canvas from the one that has it by then.
  let isDestroyed = false;
  const free = device.destroy;
  device.destroy = () => { isDestroyed = true; };
  const untouched = { getContext() { assert.fail('The canvas belongs to another device.'); } } as unknown as HTMLCanvasElement;
  await assert.rejects(leaseWebgpuContext({ canvas: untouched }, () => false), /could not create a WebGPU context/);
  assert.equal(isDestroyed, true);
  device.destroy = free;
  const sharedGpu = createSharedGpu();
  const calls: string[] = [];
  const open = (name: string) => leaseWebgpuContext({ canvas, onDeviceLost: () => calls.push(name), sharedGpu });
  const [closed] = [await open('closed'), await open('open')];
  closed.release();
  assert.equal(sharedGpu.getDiagnostics().plotCount, 1);
  // A plot that fails to start returns its columns with the device.
  const failed = await open('failed');
  let destroyed = 0;
  await failed.shareColumn!(new Float32Array(4), '', async () => (
    { buffer: { destroy: () => { destroyed += 1; }, size: 16 } as unknown as GPUBuffer }
  ));
  assert.equal(sharedGpu.getDiagnostics().columnCount, 1);
  failed.release();
  await Promise.resolve();
  assert.deepEqual([sharedGpu.getDiagnostics().columnCount, destroyed], [0, 1]);
  lost.resolve({ message: '', reason: 'unknown' } as GPUDeviceLostInfo);
  await lost.promise;
  await Promise.resolve();
  assert.deepEqual(calls, ['open']);
} finally {
  if (navigator === undefined) Reflect.deleteProperty(globalThis, 'navigator');
  else Object.defineProperty(globalThis, 'navigator', navigator);
}

console.log('shared gpu tests passed');
