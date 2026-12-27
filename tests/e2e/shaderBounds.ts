import type { Page } from '@playwright/test';
import { findUnusedConstants } from '../shaderConstants.js';

/**
 * Counts what compute shaders read or write beyond the end of a storage buffer. A browser may end a shader there,
 * but most of them only give another value. Call it before the page opens.
 */
export async function watchShaderBounds(page: Page) {
  await page.addInitScript(() => {
    const GROUP = 3;
    const [codes, layouts, groups] = [new WeakMap<object, string>(), new WeakMap<object, GPUBindGroupLayout[]>(), new WeakMap<object, GPUBindGroup>()];
    const watched: { buffer: GPUBuffer; device: GPUDevice; layout: GPUBindGroupLayout }[] = [];
    /** Where shaders use buffers. */
    const places: string[] = [];
    const stages: { code: string; constants: string[]; entryPoint: string }[] = [];

    /** Ends of brackets, braces and so on. */
    const findEnd = (code: string, start: number, [open, close]: string) => {
      let depth = 0;
      for (let at = start; at < code.length; at += 1) {
        if (code[at] === open) depth += 1;
        else if (code[at] === close && (depth -= 1) === 0) return at;
      }
      throw new Error('This shader has no end.');
    };
    const check = (source: string) => {
      let code = source.replace(/\/\/.*$/gmu, '');
      // Only compute shaders can count.
      for (let match; (match = /@(?:vertex|fragment)\b/u.exec(code)) !== null;) {
        code = code.slice(0, match.index) + code.slice(findEnd(code, code.indexOf('{', code.indexOf('fn ', match.index)), '{}') + 1);
      }
      const names = [...code.matchAll(/var<storage[^>]*>\s*(\w+)\s*:\s*array</gu)].map((match) => match[1]!);
      for (const name of names) {
        const pattern = new RegExp(`(?<![\\w.])${name}\\[`, 'gu');
        const starts = [...code.matchAll(pattern)].map(({ index }) => index + name.length).reverse();
        for (const start of starts) {
          const end = findEnd(code, start, '[]');
          const id = places.push(`${name}${code.slice(start, end + 1)}`) - 1;
          code = `${code.slice(0, start)}[checkIndex(u32(${code.slice(start + 1, end)}), arrayLength(&${name}), ${id}u)]${code.slice(end + 1)}`;
        }
      }
      code = code.replace(/(@compute[^{]*fn\s+\w+\s*\([^{]*\{)/gu, '$1 _ = atomicLoad(&outside[0]);');
      return `${code}
@group(${GROUP}) @binding(0) var<storage, read_write> outside: array<atomic<u32>>;
fn checkIndex(index: u32, length: u32, id: u32) -> u32 {
  if (index >= length) { atomicAdd(&outside[id], 1u); }
  return index;
}
`;
    };
    const wrap = (target: object | undefined, name: string, create: (original: (...values: never[]) => unknown) => (this: never, ...values: never[]) => unknown) => {
      if (target === undefined) return;
      const methods = target as Record<string, (...values: never[]) => unknown>;
      methods[name] = create(methods[name]!) as (...values: never[]) => unknown;
    };
    const device = globalThis.GPUDevice?.prototype;
    const getWatched = (owner: GPUDevice) => {
      let known = watched.find((item) => item.device === owner);
      if (known === undefined) {
        known = {
          buffer: owner.createBuffer({ size: 65_536, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC }), device: owner,
          layout: owner.createBindGroupLayout({ entries: [{ binding: 0, buffer: { type: 'storage' }, visibility: GPUShaderStage.COMPUTE }] }),
        };
        watched.push(known);
      }
      return known;
    };
    wrap(globalThis.GPUAdapter?.prototype, 'requestDevice', (original) => function (this: GPUAdapter, options: GPUDeviceDescriptor = {}) {
      const { maxStorageBuffersPerShaderStage } = this.limits;
      return original.call(this, { ...options, requiredLimits: { ...options.requiredLimits, maxStorageBuffersPerShaderStage } } as never);
    });
    wrap(device, 'createShaderModule', (original) => function (this: GPUDevice, options: GPUShaderModuleDescriptor) {
      const module = original.call(this, options as never) as object;
      codes.set(module, options.code);
      return module;
    });
    wrap(device, 'createPipelineLayout', (original) => function (this: GPUDevice, options: GPUPipelineLayoutDescriptor) {
      const layout = original.call(this, options as never) as object;
      layouts.set(layout, [...options.bindGroupLayouts] as GPUBindGroupLayout[]);
      return layout;
    });
    for (const name of ['createComputePipeline', 'createComputePipelineAsync']) {
      wrap(device, name, (original) => function (this: GPUDevice, options: GPUComputePipelineDescriptor) {
        const { buffer, layout } = getWatched(this);
        const code = codes.get(options.compute.module)!;
        const { constants, entryPoint } = options.compute;
        if (entryPoint !== undefined) stages.push({ code, constants: Object.keys(constants ?? {}), entryPoint });
        const module = this.createShaderModule({ code: check(code) });
        const own = options.layout === 'auto' ? null : layouts.get(options.layout)!;
        const empty = own && Array.from({ length: GROUP - own.length }, () => this.createBindGroupLayout({ entries: [] }));
        const pipeline = original.call(this, {
          ...options, compute: { ...options.compute, module },
          layout: own === null ? 'auto' : this.createPipelineLayout({ bindGroupLayouts: [...own, ...empty!, layout] }),
        } as never) as GPUComputePipeline | Promise<GPUComputePipeline>;
        const finish = (created: GPUComputePipeline) => {
          groups.set(created, this.createBindGroup({
            entries: [{ binding: 0, resource: { buffer } }], layout: own === null ? created.getBindGroupLayout(GROUP) : layout,
          }));
          return created;
        };
        return pipeline instanceof Promise ? pipeline.then(finish) : finish(pipeline);
      });
    }
    wrap(globalThis.GPUComputePassEncoder?.prototype, 'setPipeline', (original) => function (this: GPUComputePassEncoder, pipeline: GPUComputePipeline) {
      original.call(this, pipeline as never);
      this.setBindGroup(GROUP, groups.get(pipeline)!);
    });
    const counts: Record<string, number> = {};
    const read = async ({ buffer, device: owner }: typeof watched[number]) => {
      const target = owner.createBuffer({ size: buffer.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const encoder = owner.createCommandEncoder();
      encoder.copyBufferToBuffer(buffer, 0, target, 0, buffer.size);
      owner.queue.submit([encoder.finish()]);
      await target.mapAsync(GPUMapMode.READ);
      new Uint32Array(target.getMappedRange()).forEach((count, id) => { if (count > 0) counts[places[id]!] = (counts[places[id]!] ?? 0) + count; });
    };
    const closed: Promise<void>[] = [];
    wrap(device, 'destroy', (original) => function (this: GPUDevice) {
      const index = watched.findIndex((item) => item.device === this);
      if (index < 0) original.call(this);
      else closed.push(read(watched.splice(index, 1)[0]!).finally(() => { original.call(this); }));
    });
    (window as unknown as { __readShaderBounds(): Promise<object> }).__readShaderBounds = async () => {
      await Promise.all([...closed, ...watched.map(read)]);
      return { checked: places.length, outside: counts, stages };
    };
  });
}

/** How many places were checked, how often each of them was outside, and constants without a use. */
export async function readShaderBounds(page: Page) {
  const { stages, ...bounds } = await page.evaluate(() => (window as unknown as {
    __readShaderBounds(): Promise<{ checked: number; outside: Record<string, number>; stages: { code: string; constants: string[]; entryPoint: string }[] }>;
  }).__readShaderBounds());
  return { ...bounds, unused: [...new Set(stages.flatMap(findUnusedConstants))] };
}
