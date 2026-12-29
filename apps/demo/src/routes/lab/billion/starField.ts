import { createRandom } from '../../../data/lab/random.ts';
import {
  BOUNDS, CHUNK_STARS, createSumsShader, FIELD, FIELD_GROUPS, FIXED_ORIGIN, FIXED_PER_UNIT, LEVEL_OFFSETS, LEVELS, QUANTIZE, SUMS_LENGTH, WRITE,
} from './shaders.ts';

/** The chunks of one buffer, as a graphics card rarely gives gigabytes in one piece. */
export interface StarPart { readonly buffer: GPUBuffer; readonly chunkCount: number; readonly firstChunk: number }

export interface StarField {
  readonly bounds: GPUBuffer;
  /** The box of each chunk: left, bottom, right and top in units of the sky. */
  readonly boxes: Float64Array;
  /** Stars in 1024 by 1024 cells from -2 to 2, for places that no picture shows yet. */
  readonly coarse: GPUBuffer;
  readonly colors: GPUTexture;
  readonly parts: readonly StarPart[];
  readonly starCount: number;
}

const COARSE_LEVEL = 2;
/** A share of the stars lies all over the sky. */
const SKY_SHARE = 0.008;
/** Milliseconds of the graphics card per command, so that the browser gets a turn in between. */
const STEP_MS = 40;

export const compute = (device: GPUDevice, code: string) => device.createComputePipeline({
  compute: { entryPoint: 'main', module: device.createShaderModule({ code }) }, layout: 'auto',
});
export const bind = (device: GPUDevice, pipeline: GPUComputePipeline | GPURenderPipeline, resources: readonly (GPUBindingResource | GPUBuffer)[]) => device.createBindGroup({
  entries: resources.map((resource, binding) => ({ binding, resource: resource instanceof GPUBuffer ? { buffer: resource } : resource })),
  layout: pipeline.getBindGroupLayout(0),
});
export async function read(device: GPUDevice, source: GPUBuffer, offset: number, size: number): Promise<ArrayBuffer> {
  const target = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  try {
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(source, offset, target, 0, size);
    device.queue.submit([encoder.finish()]);
    await target.mapAsync(GPUMapMode.READ);
    return target.getMappedRange().slice(0);
  } finally {
    target.destroy();
  }
}

/** Young clusters lie on the arms, where new stars light up the gas, and old ones all around. */
function createClusters(): Float32Array<ArrayBuffer> {
  const random = createRandom(20_261_225);
  const starts = [0, Math.PI, Math.PI / 2 + 0.25, -Math.PI / 2 + 0.25];
  const clusters = Array.from({ length: 380 }, (_, index) => {
    if (index < 90) {
      const [radius, angle] = [0.25 + 1.1 * random(), random() * 2 * Math.PI];
      return [radius * Math.cos(angle), radius * Math.sin(angle) * 0.9, 0.0015 + 0.003 * random(), 0];
    }
    const radius = 0.16 + 0.8 * random() ** 1.2;
    const arm = random() < 0.74 ? Math.floor(random() * 2) : 2 + Math.floor(random() * 2);
    const angle = starts[arm]! + 2.55 * Math.log(radius / 0.09) - 0.06 + (random() + random() - 1) * 0.14;
    return [radius * Math.cos(angle), radius * Math.sin(angle), 0.002 + 0.007 * random() ** 2, random() < 0.6 ? 1 : 0];
  });
  return Float32Array.from(clusters.flat());
}

/**
 * Lets the graphics card place the stars. They never exist in the memory of the page.
 * Stars that are next to each other in the sky are next to each other in memory.
 */
export async function createStarField(device: GPUDevice, starCount: number, signal: AbortSignal, onProgress: (share: number) => void): Promise<StarField> {
  const { COPY_DST, COPY_SRC, STORAGE, UNIFORM } = GPUBufferUsage;
  const owned: GPUBuffer[] = [];
  const own = (size: number, usage: number) => {
    const buffer = device.createBuffer({ size, usage });
    owned.push(buffer);
    return buffer;
  };
  const uniform = (values: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>) => {
    const buffer = own(Math.max(32, values.byteLength), UNIFORM | COPY_DST);
    device.queue.writeBuffer(buffer, 0, values);
    return buffer;
  };
  /** Does a long job in parts that are as large as this graphics card can handle. */
  const runInSteps = async (total: number, first: number, step: (from: number, count: number) => Promise<void>) => {
    let size = first;
    for (let from = 0; from < total;) {
      const count = Math.min(size, total - from);
      const startedAt = performance.now();
      await step(from, count);
      from += count;
      const share = STEP_MS / Math.max(1, performance.now() - startedAt);
      size = Math.max(1, Math.min(32_768, Math.round(size * Math.max(0.5, Math.min(4, share)))));
    }
  };
  /** Waits for the graphics card, so that nothing piles up, and stops when nobody waits any more. */
  const run = async (pipeline: GPUComputePipeline, group: GPUBindGroup, x: number, y = 1) => {
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(x, y);
    pass.end();
    device.queue.submit([encoder.finish()]);
    await device.queue.onSubmittedWorkDone();
    signal.throwIfAborted();
  };

  const chunkCount = Math.ceil(starCount / CHUNK_STARS);
  const partChunks = Math.floor(Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize, 2 ** 30) / (CHUNK_STARS * 4));
  // All memory comes first. Without enough of it, nothing else is worth the time.
  device.pushErrorScope('out-of-memory');
  const parts: StarPart[] = [];
  for (let firstChunk = 0; firstChunk < chunkCount; firstChunk += partChunks) {
    const count = Math.min(partChunks, chunkCount - firstChunk);
    parts.push({ buffer: device.createBuffer({ size: count * CHUNK_STARS * 4, usage: STORAGE }), chunkCount: count, firstChunk });
  }
  const colors = device.createTexture({ format: 'rgba8unorm', size: [2 ** LEVELS / 2, 2 ** LEVELS / 2], usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
  const bounds = device.createBuffer({ mappedAtCreation: true, size: chunkCount * 16, usage: STORAGE | COPY_SRC });
  const empty = new Uint32Array(bounds.getMappedRange());
  for (let index = 0; index < empty.length; index += 4) empty.fill(0xffff_ffff, index, index + 2);
  bounds.unmap();
  const coarse = device.createBuffer({ size: 4 ** (LEVELS - COARSE_LEVEL) * 4, usage: STORAGE | COPY_DST });
  const release = () => { for (const buffer of [...parts.map((part) => part.buffer), bounds, coarse, colors]) buffer.destroy(); };
  try {
    const sums = own(SUMS_LENGTH * 4, STORAGE | COPY_SRC);
    if (await device.popErrorScope() !== null) throw new RangeError('Out of memory.');
    signal.throwIfAborted();

    const clusterValues = createClusters();
    const clusters = own(clusterValues.byteLength, STORAGE | COPY_DST);
    device.queue.writeBuffer(clusters, 0, clusterValues);
    const field = compute(device, FIELD);
    await runInSteps(FIELD_GROUPS, 2048, async (from, count) => {
      await run(field, bind(device, field, [sums, clusters, colors.createView(), uniform(new Uint32Array([from, 0, 0, 0]))]), count);
      onProgress(0.3 * (from + count) / FIELD_GROUPS);
    });
    const addUp = async (type: 'f32' | 'u32') => {
      const pipeline = compute(device, createSumsShader(type));
      for (let level = 1; level <= LEVELS; level += 1) {
        const nodes = 4 ** (LEVELS - level);
        const group = bind(device, pipeline, [sums, uniform(new Uint32Array([LEVEL_OFFSETS[level - 1]!, LEVEL_OFFSETS[level]!, nodes, 0]))]);
        await run(pipeline, group, Math.min(1024, Math.ceil(nodes / 64)), Math.ceil(nodes / 65_536));
      }
    };
    await addUp('f32');
    const [total] = new Float32Array(await read(device, sums, LEVEL_OFFSETS[LEVELS]! * 4, 4));
    const skyChunks = Math.max(1, Math.round(chunkCount * SKY_SHARE));
    const skyStart = (chunkCount - skyChunks) * CHUNK_STARS;
    const quantize = compute(device, QUANTIZE);
    await run(quantize, bind(device, quantize, [sums, uniform(new Float32Array([skyStart / total! * 1.0002, 0, 0, 0]))]), 256, 4 ** LEVELS / 65_536);
    await addUp('u32');
    onProgress(0.4);
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(sums, LEVEL_OFFSETS[COARSE_LEVEL]! * 4, coarse, 0, coarse.size);
    device.queue.submit([encoder.finish()]);

    const skyColumns = Math.ceil(Math.sqrt(2 * skyChunks));
    const skyRows = Math.ceil(skyChunks / skyColumns);
    const [measure, write] = [compute(device, BOUNDS), compute(device, WRITE)];
    let done = 0;
    for (const pipeline of [measure, write]) {
      for (const part of parts) {
        await runInSteps(part.chunkCount, 128, async (from, count) => {
          const plan = uniform(new Uint32Array([part.firstChunk + from, starCount, skyStart, skyColumns, skyRows, 0, 0, 0]));
          const stars = { buffer: part.buffer, offset: from * CHUNK_STARS * 4, size: count * CHUNK_STARS * 4 };
          await run(pipeline, bind(device, pipeline, [plan, sums, bounds, ...(pipeline === write ? [stars] : [])]), CHUNK_STARS / 256, count);
          done += count;
          onProgress(0.4 + 0.6 * done / chunkCount / 2);
        });
      }
    }
    const steps = new Uint32Array(await read(device, bounds, 0, bounds.size));
    signal.throwIfAborted();
    const boxes = Float64Array.from(steps, (step) => step / FIXED_PER_UNIT - FIXED_ORIGIN);
    return { bounds, boxes, coarse, colors, parts, starCount };
  } catch (error) {
    release();
    throw error;
  } finally {
    for (const buffer of owned) buffer.destroy();
  }
}
