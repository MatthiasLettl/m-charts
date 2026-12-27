import assert from 'node:assert/strict';

import type { ClientStyleRule } from '../../packages/m-charts/src/client-data-view/index.ts';
import { markAppended } from '../../packages/m-charts/src/plot-engine/core/appendedRows.ts';
import { createParallelWebgpuBuffers, type ParallelBuffers } from '../../packages/m-charts/src/m-parallel/core/buffers.ts';
import { createParallelClientDataView, evaluateParallelClientView } from '../../packages/m-charts/src/m-parallel/core/clientView.ts';
import { boundParallelBuffers } from '../../packages/m-charts/src/m-parallel/core/keptLineCounts.ts';
import { GpuLineImages } from '../../packages/m-charts/src/m-parallel-webgpu/core/gpuLineImages.ts';
import { GpuLinePipelines } from '../../packages/m-charts/src/m-parallel-webgpu/core/gpuLinePipelines.ts';
import { ParallelGpuPages } from '../../packages/m-charts/src/m-parallel-webgpu/core/gpuPages.ts';

/** Buffers of a graphics card that only exist here, and that refuse what a real one refuses. */

Object.assign(globalThis, {
  GPUBufferUsage: { COPY_DST: 8, COPY_SRC: 4, INDIRECT: 256, MAP_READ: 1, STORAGE: 128, UNIFORM: 64, VERTEX: 32 },
  GPUShaderStage: { COMPUTE: 4 }, GPUTextureUsage: { RENDER_ATTACHMENT: 16, TEXTURE_BINDING: 4 },
});

class FakeBuffer {
  readonly bytes: Uint8Array;
  isLive = true;
  constructor(readonly size: number, private readonly live: Set<FakeBuffer>) {
    this.bytes = new Uint8Array(size);
    live.add(this);
  }
  destroy() { this.isLive = false; this.live.delete(this); }
  getMappedRange() { return this.bytes.buffer; }
  unmap() {}
}

/** Passes, pipelines and everything else that has no part in these tests. */
const stub: unknown = new Proxy(() => stub, { get: (_target, key) => key === 'then' ? undefined : stub });

function createDevice(limit = 2 ** 27) {
  const live = new Set<FakeBuffer>();
  const device = {
    createBindGroup: () => stub, createBindGroupLayout: () => stub, createCommandEncoder: () => stub, createComputePipeline: () => stub, createComputePipelineAsync: async () => stub,
    createPipelineLayout: () => stub, createShaderModule: () => stub, createTexture: () => stub, features: new Set(),
    createBuffer({ size, usage }: GPUBufferDescriptor) {
      assert.ok(size <= device.limits.maxBufferSize, `a buffer of ${size} bytes`);
      assert.ok((usage & 128) === 0 || size <= device.limits.maxStorageBufferBindingSize, `a storage buffer of ${size} bytes`);
      return new FakeBuffer(size, live);
    },
    limits: { maxBufferSize: limit * 2, maxStorageBufferBindingSize: limit, maxTextureDimension2D: 8_192 },
    queue: {
      onSubmittedWorkDone: async () => {}, submit() {},
      writeBuffer(buffer: FakeBuffer, offset: number, data: ArrayBufferView | ArrayBuffer, from = 0, length?: number) {
        const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data, from, length);
        assert.ok(buffer.isLive, 'a buffer that exists');
        assert.ok(offset % 4 === 0 && bytes.length % 4 === 0 && offset + bytes.length <= buffer.size, `${bytes.length} bytes at ${offset} in a buffer of ${buffer.size}`);
        buffer.bytes.set(bytes, offset);
      },
    },
  };
  return { device: device as unknown as GPUDevice, live };
}

const count = 70_000;
const axes = {
  a: Float32Array.from({ length: count }, (_, row) => row * 7919 % 1_000),
  b: Float32Array.from({ length: count }, (_, row) => row * 104_729 % 997),
  large: Uint16Array.from({ length: count }, (_, row) => row * 31),
  small: Uint8Array.from({ length: count }, (_, row) => row * 7),
};
const createBuffers = (valuesByAxis: Record<string, Float32Array | Uint8Array | Uint16Array>, length = count, color?: Uint8Array) => createParallelWebgpuBuffers({
  axisOrder: Object.keys(valuesByAxis), ids: { length } as unknown as string[], valuesByAxis, ...(color && { color, colorFormat: 'rgba8' as const }),
});
const source = createBuffers(axes);
const colored = createBuffers(axes, count, new Uint8Array(count * 4).fill(200));
const fields = { more: { kind: 'numeric', values: axes.a.map((value) => 1_000 - value) } } as const;
const pause = () => new Promise<void>((resolve) => { setTimeout(resolve); });

const ramp = (field: string, max: number): ClientStyleRule => ({ channels: { color: { domain: [0, max], field, op: 'continuous', range: ['#102030', '#f0e0d0'] } }, id: 'color' });
const faded: ClientStyleRule = { channels: { opacity: { domain: [0, 1_000], field: 'b', op: 'continuous', range: [0.2, 1] } }, id: 'opacity' };
function paint(styles: readonly ClientStyleRule[], buffers = source): ParallelBuffers {
  const view = createParallelClientDataView({ buffers, fields });
  for (const style of styles) view.addStyle(style);
  return evaluateParallelClientView({ view }, buffers).buffers;
}
/** Needs a column that no axis has, the colors of the data, and rows that only the CPU finds. */
const formulas = paint([
  { ...ramp('more', 1_000), when: { field: 'a', max: 700, min: 100, op: 'between' } }, faded,
  { ...ramp('b', 900), id: 'some', when: { field: 'large', op: 'in', values: [31, 62] } },
], colored);

// Colors of a column with 65,536 values need a larger palette than those of one with 256.
{
  const { device, live } = createDevice();
  const pages = new ParallelGpuPages(device, source, pause);
  await pages.load();
  const palette = async (style: ClientStyleRule) => {
    pages.update(paint([style]));
    await pages.loading;
    return pages.colorResources(pages.pages[0]!)[1]!.buffer.size;
  };
  assert.equal(await palette(ramp('small', 255)), 1_024);
  assert.equal(await palette(ramp('large', 65_535)), 262_144);
  assert.equal(await palette(ramp('small', 200)), 262_144);
  pages.dispose();
  assert.equal(live.size, 0);
}

// Something newer can come at any step of a load. Only that one goes on, and nothing stays behind.
{
  const { now } = performance;
  let time = 0;
  // Each look at the clock is a pause later.
  performance.now = () => time += 10;
  const next = () => new Promise<void>((resolve) => { setImmediate(resolve); });
  const rowsOf = (pages: ParallelGpuPages) => pages.pages.map(({ count: rows, start }) => [start, rows]);
  const readAll = (pages: ParallelGpuPages) => pages.pages.map((page) => Buffer.from((page.values as unknown as FakeBuffer).bytes));
  const other = createBuffers({ ...axes, a: axes.b, b: axes.a });
  const views = { formulas, other, palette: paint([ramp('large', 65_535)]) };
  const fresh = new ParallelGpuPages(createDevice().device, other, next);
  await fresh.load();
  for (const step of [Promise.resolve.bind(Promise), next] as const) {
    for (let steps = 0; steps < 24; steps++) {
      const wait = async () => { for (let done = 0; done < steps; done++) await step(); };
      for (const [name, view] of Object.entries(views)) {
        const { device, live } = createDevice();
        const pages = new ParallelGpuPages(device, source, next);
        void pages.load();
        await wait();
        pages.update(view);
        await wait();
        pages.update(other);
        await pages.loading;
        assert.deepEqual(rowsOf(pages), [[0, count]], `${name}, step ${steps}`);
        assert.deepEqual(readAll(pages), readAll(fresh), `values of ${name}, step ${steps}`);
        pages.update(view);
        await wait();
        pages.dispose();
        for (let more = 0; more < 3; more++) await next();
        assert.equal(live.size, 0, `nothing is left of ${name} after step ${steps}`);
      }
    }
  }
  performance.now = now;
}

// An app can write other values into the arrays of its own buffers, and pass them as new ones.
{
  const pages = new ParallelGpuPages(createDevice().device, source, pause);
  await pages.load();
  const own = { ...axes, a: axes.a.slice(), large: axes.large.slice() };
  const bytes = () => Buffer.from((pages.pages[0]!.values as unknown as FakeBuffer).bytes);
  const show = async () => {
    pages.update(createBuffers(own));
    await pages.loading;
    return bytes();
  };
  const before = await show();
  own.a.reverse();
  own.large.reverse();
  assert.notDeepEqual(await show(), before);
  own.a.reverse();
  own.large.reverse();
  assert.deepEqual(await show(), before);
  pages.dispose();
}

// Large parts of a stream take several pages, packed ones too.
{
  const names = Array.from({ length: 80 }, (_, axis) => `axis ${axis}`);
  const columns = names.map((_, axis) => Float32Array.from({ length: 60_000 }, (_value, row) => (row * 7919 + axis * 31) % 1_000));
  const until = (length: number) => createBuffers(Object.fromEntries(names.map((name, axis) => [name, columns[axis]!.subarray(0, length)])), length);
  const [start, more] = [until(10_000), until(60_000)];
  for (const name of names) markAppended(more.rawValuesByAxis[name] as object, start.rawValuesByAxis[name] as object);
  const { device } = createDevice(2 ** 20);
  const pages = new ParallelGpuPages(device, start, pause);
  await pages.load();
  pages.extend(more, []);
  await pages.loading;
  assert.equal(pages.rowCount, 60_000);
  const words = pages.pages.flatMap(({ count: rows, values }) => [...new Uint16Array((values as unknown as FakeBuffer).bytes.buffer, 0, rows * 80)]);
  const packed = Uint16Array.from(words);
  const { device: other } = createDevice(2 ** 20);
  const streamed = new ParallelGpuPages(other, {
    ...more, webgpuPackedData: {
      async *createPages() { yield { count: 60_000, densityStyles: new Uint32Array(30_000), start: 0, values: new Uint32Array(packed.buffer) }; },
    },
  }, pause);
  await streamed.load();
  assert.equal(streamed.rowCount, 60_000);
  assert.deepEqual(streamed.pages.flatMap(({ count: rows, values }) => [...new Uint16Array((values as unknown as FakeBuffer).bytes.buffer, 0, rows * 80)]), words);
}

// The mask of a growing stream gets room for more rows, as far as the graphics card can read it. Longer ones are for the CPU.
{
  const { device, live } = createDevice(2 ** 20);
  const images = new GpuLineImages(device, 'rgba8unorm');
  images.pages = new ParallelGpuPages(device, source, pause);
  const sizes: number[] = [];
  let mask = new Uint32Array(0);
  for (const words of [30_000, 40_000, 70_000, 200_000, 262_140]) {
    const next = new Uint32Array(words).fill(5);
    if (mask.length > 0) markAppended(next, mask);
    mask = next;
    const own = { ...source, activeMask: mask, recordCount: words * 32 };
    boundParallelBuffers.add(own);
    assert.equal(images.fitsRows(own.recordCount), true);
    const buffer = images.rowMask({ buffers: own, count: 1, styled: false, version: 1 }) as unknown as FakeBuffer;
    assert.deepEqual(new Uint32Array(buffer.bytes.buffer, 0, words), mask);
    sizes.push(buffer.size);
  }
  assert.deepEqual(sizes, [120_000, 320_000, 320_000, 2 ** 20, 2 ** 20]);
  assert.equal(images.fitsRows(262_140 * 32 + 1), false);
  images.dispose();
  assert.equal(live.size, 0);
}

// Safari makes no pipeline if a constant is set that the entry point does not use, not even through another function.
{
  const functions = (code: string) => new Map([...code.matchAll(/^fn (\w+)[^]*?^\}/gm)].map(([text, name]) => [name!, text]));
  const reads = (code: Map<string, string>, name: string, constant: string, seen = new Set<string>()): boolean => {
    seen.add(name);
    const text = code.get(name)!;
    return new RegExp(`\\b${constant}\\b`).test(text)
      || [...text.matchAll(/(\w+)\(/g)].some(([, called]) => code.has(called!) && !seen.has(called!) && reads(code, called!, constant, seen));
  };
  let checked = 0;
  const check = async (descriptor: { compute?: GPUProgrammableStage; fragment?: GPUProgrammableStage; vertex?: GPUProgrammableStage }) => {
    for (const stage of [descriptor.compute, descriptor.fragment, descriptor.vertex]) {
      for (const constant of Object.keys(stage?.constants ?? {})) {
        const code = functions((stage!.module as unknown as GPUShaderModuleDescriptor).code);
        assert.ok(reads(code, stage!.entryPoint!, constant), `${stage!.entryPoint} does not use ${constant}`);
        checked++;
      }
    }
    return stub;
  };
  const failures: unknown[] = [];
  const create = (descriptor: GPUComputePipelineDescriptor | GPURenderPipelineDescriptor) => check(descriptor).catch((error: unknown) => { failures.push(error); });
  new GpuLinePipelines({
    createComputePipelineAsync: create, createRenderPipelineAsync: create, createShaderModule: (descriptor: unknown) => descriptor, features: new Set(['float32-blendable']),
  } as unknown as GPUDevice).prepare(true, true);
  await new Promise((resolve) => { setTimeout(resolve); });
  assert.deepEqual(failures.map(String), []);
  assert.ok(checked > 20, `${checked} constants`);
}
