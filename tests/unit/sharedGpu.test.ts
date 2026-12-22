import assert from 'node:assert/strict';

import { createWebgpuContext } from '../../packages/m-charts/src/plot-engine-webgpu/core/context.js';
import { createSharedGpu } from '../../packages/m-charts/src/plot-engine-webgpu/core/sharedGpu.js';

// A shared device outlives its plots and must not hold on to their callbacks.
const lost = Promise.withResolvers<GPUDeviceLostInfo>();
const device = { destroy() {}, features: new Set(), limits: {}, lost: lost.promise } as unknown as GPUDevice;
const adapter = { features: new Set(), limits: {}, requestDevice: async () => device } as unknown as GPUAdapter;
const canvas = {
  getContext: () => ({ configure() {}, unconfigure() {} }),
} as unknown as HTMLCanvasElement;
const navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { gpu: { getPreferredCanvasFormat: () => 'bgra8unorm', requestAdapter: async () => adapter } },
});
try {
  const sharedGpu = createSharedGpu();
  const calls: string[] = [];
  const open = (name: string) => createWebgpuContext({ canvas, onDeviceLost: () => calls.push(name), sharedGpu });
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
