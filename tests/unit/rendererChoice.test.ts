import assert from 'node:assert/strict';

import { readWebgpuGpuInfo } from '../../packages/m-charts/src/plot-engine/core/gpuInfo.js';
import { createHistogramPlot } from '../../packages/m-charts/src/plots/factories.js';
import { mountPlot, type PlotRenderer } from '../../packages/m-charts/src/plots/renderer.js';

type Webgl = 'hardware' | 'software' | 'unflagged software' | 'missing';
const NAMES = {
  hardware: 'ANGLE (Intel, Mesa Intel HD Graphics 520)', software: 'llvmpipe, or similar',
  'unflagged software': 'Google SwiftShader',
} as const;

const globals = (['document', 'navigator'] as const)
  .map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
const createPlot = () => ({
  commands: { getRenderSnapshot: () => ({ renderState: 'ready' }), render() {} },
  dispose() {},
  getWebgpuDiagnostics: () => ({ aggregationBackend: 'typescript' as const, gpu: 'gpu name', software: false }),
  getGpuInfo: () => ({ gpu: 'gl name', software: true }),
  interactive: Promise.resolve(), ready: Promise.resolve(),
});

async function choose(renderer: PlotRenderer, adapter: object | null, webgl: Webgl) {
  const calls: string[] = [];
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true, value: { gpu: { requestAdapter: async () => {
      calls.push('adapter');
      if (adapter instanceof Error) throw adapter;
      return adapter;
    } } },
  });
  let released = 0;
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    createElement: () => ({ getContext(_: string, options: WebGLContextAttributes) {
      calls.push('probe');
      if (webgl === 'missing' || (webgl === 'software' && options.failIfMajorPerformanceCaveat)) return null;
      return {
        RENDERER: 1, isContextLost: () => false, getParameter: () => NAMES[webgl],
        getExtension: (name: string) => name === 'WEBGL_lose_context' ? { loseContext: () => { released += 1; } } : null,
      };
    } }),
  } });
  const plot = await mountPlot({ renderer }, undefined,
    () => { calls.push('webgpu'); return createPlot(); }, () => { calls.push('webgl2'); return createPlot(); });
  return { calls, plot, released };
}

const hardware = { info: { architecture: 'gen-9', description: '', device: '', isFallbackAdapter: false, vendor: 'intel' } };
const flagged = { info: { architecture: '', description: '', device: '', isFallbackAdapter: true, vendor: '' } };
const named = { info: { architecture: 'swiftshader', description: '', device: '', vendor: 'google' } };
const legacy = { isFallbackAdapter: true };

for (const adapter of [flagged, named, legacy]) {
  const { calls, plot, released } = await choose('auto', adapter, 'hardware');
  assert.deepEqual(calls, ['adapter', 'probe', 'webgl2'], 'software WebGPU never mounts next to a WebGL2 GPU');
  assert.match(plot.fallbackReason!, /software/u);
  assert.equal(released, 1);
  // Without a GPU for either, WebGPU stays the choice.
  for (const webgl of ['software', 'unflagged software', 'missing'] as const) {
    assert.equal((await choose('auto', adapter, webgl)).plot.renderer, 'webgpu');
  }
  assert.deepEqual((await choose('webgpu', adapter, 'hardware')).calls, ['webgpu'], 'an explicit choice is not checked');
}
const normal = await choose('auto', hardware, 'hardware');
assert.deepEqual(normal.calls, ['adapter', 'webgpu'], 'a GPU adapter needs no WebGL2 probe');
assert.deepEqual(normal.plot.getDiagnostics(), {
  aggregationBackend: 'typescript', gpu: 'gpu name', renderer: 'webgpu', software: false,
});
const gl = (await choose('webgl2', hardware, 'hardware')).plot;
assert.deepEqual(gl.getDiagnostics(), {
  aggregationBackend: undefined, gpu: 'gl name', renderer: 'webgl2', software: true,
});
assert.deepEqual((await choose('auto', null, 'hardware')).calls, ['adapter', 'webgl2']);
assert.deepEqual((await choose('auto', new TypeError('lost'), 'hardware')).calls, ['adapter', 'webgl2'],
  'a failing adapter request falls back');

assert.deepEqual(readWebgpuGpuInfo(undefined), {});
assert.deepEqual(readWebgpuGpuInfo(hardware as unknown as GPUAdapter), { gpu: 'intel gen-9', software: false });
assert.deepEqual(readWebgpuGpuInfo(flagged as unknown as GPUAdapter), { software: true });

// A histogram does not look through its columns for nothing.
{
  let reads = 0;
  const columns = { ids: [], get valuesByParameter() { reads += 1; return {}; } };
  const spec = { mode: 'histogram', parameters: [], subplots: [] } as const;
  const host = null as unknown as HTMLElement;
  await assert.rejects(createHistogramPlot(host, { columns, signal: AbortSignal.abort(new Error('too late')), spec }), /too late/u);
  await assert.rejects(createHistogramPlot(host, { columns, renderer: 'other' as PlotRenderer, spec }), /renderer/u);
  assert.equal(reads, 0);
}

// The first look at the columns fills none that nobody has read yet.
{
  let fills = 0;
  const fill = () => { fills += 1; return new Float32Array(4); };
  const buffers = { get color() { return fill(); }, valuesByAxis: { a: new Float32Array(4), get b() { return fill(); } } };
  await mountPlot({ renderer: 'webgl2' }, buffers, createPlot, createPlot);
  assert.equal(fills, 0);
}

for (const [name, descriptor] of globals) {
  if (descriptor) Object.defineProperty(globalThis, name, descriptor);
  else Reflect.deleteProperty(globalThis, name);
}
console.log('renderer choice tests passed');
