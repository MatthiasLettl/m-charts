import { getFilterWordCount } from '../../m-scatter/core/bubblePlaces.js';
import { promptGpuSignal } from '../../plot-engine-webgpu/core/gpuWork.js';
import type { ScatterGpuSelectionColumn } from './gpuSelection.js';

/** Rows of a workgroup, and of what goes to the GPU at once, so that it can show frames in between. */
const GROUP_ROWS = 8_192;
const STEP_ROWS = 2 ** 23;
const PARAMS_STRIDE = 256;

/**
 * The first pass of `findBubblePlaces` with the same filter. The page only looks at the rows
 * that the second pass marks. Columns with 32 bits can only make more rows equal, not less.
 */
const SHADER = /* wgsl */ `
struct Params {
  firstRow: u32,
  endRow: u32,
  filterMask: u32,
  xMode: u32,
  yMode: u32,
};
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> xValues: array<u32>;
@group(0) @binding(2) var<storage, read> yValues: array<u32>;
@group(0) @binding(3) var<storage, read_write> seen: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> repeated: array<atomic<u32>>;
@group(1) @binding(0) var<storage, read> repeats: array<u32>;
@group(1) @binding(1) var<storage, read_write> marks: array<u32>;

fn getBits(word: u32, row: u32, mode: u32) -> u32 {
  if (mode == 1u) { return (word >> ((row & 3u) * 8u)) & 0xffu; }
  if (mode == 2u) { return (word >> ((row & 1u) * 16u)) & 0xffffu; }
  // -0 is the same place as 0.
  return select(word, 0u, word == 0x80000000u);
}

struct Place {
  bits: u32,
  isFinite: bool,
  word: u32,
};

fn getX(row: u32) -> u32 {
  // The buffer is the one of Y then, which can have fewer words.
  if (params.xMode == 3u) { return row; }
  return getBits(xValues[row >> select(0u, 3u - params.xMode, params.xMode > 0u)], row, params.xMode);
}

fn getPlace(row: u32) -> Place {
  let x = getX(row);
  let y = getBits(yValues[row >> select(0u, 3u - params.yMode, params.yMode > 0u)], row, params.yMode);
  var hash = x * 0x85ebca6bu;
  hash = (hash ^ (hash >> 15u) ^ y) * 0xc2b2ae35u;
  hash = (hash ^ (hash >> 16u)) * 0x85ebca6bu;
  hash = hash ^ (hash >> 13u);
  let mixed = hash * 0x9e3779b1u;
  let isFinite = (params.xMode != 0u || (x & 0x7f800000u) != 0x7f800000u) && (params.yMode != 0u || (y & 0x7f800000u) != 0x7f800000u);
  return Place((1u << (mixed >> 27u)) | (1u << ((mixed >> 22u) & 31u)) | (1u << ((mixed >> 17u) & 31u)), isFinite, hash & params.filterMask);
}

@compute @workgroup_size(256)
fn fillFilter(@builtin(workgroup_id) block: vec3u, @builtin(local_invocation_index) local: u32) {
  let start = params.firstRow + block.x * ${GROUP_ROWS}u + local * ${GROUP_ROWS / 256}u;
  for (var row = start; row < min(start + ${GROUP_ROWS / 256}u, params.endRow); row += 1u) {
    let place = getPlace(row);
    if (!place.isFinite) { continue; }
    let known = atomicOr(&seen[place.word], place.bits);
    if ((known & place.bits) == place.bits) { atomicOr(&repeated[place.word], place.bits); }
  }
}

@compute @workgroup_size(256)
fn markRows(@builtin(workgroup_id) block: vec3u, @builtin(local_invocation_index) local: u32) {
  let start = params.firstRow + block.x * ${GROUP_ROWS}u + local * ${GROUP_ROWS / 256}u;
  if (start >= params.endRow) { return; }
  var word = 0u;
  for (var row = start; row < min(start + ${GROUP_ROWS / 256}u, params.endRow); row += 1u) {
    let place = getPlace(row);
    // A number that is too large for 32 bits can still be a place.
    if (!place.isFinite || (repeats[place.word] & place.bits) == place.bits) { word |= 1u << (row & 31u); }
  }
  marks[start >> 5u] = word;
}
`;

const pipelines = new WeakMap<GPUDevice, Promise<GPUComputePipeline[]>>();

function getPipelines(device: GPUDevice): Promise<GPUComputePipeline[]> {
  let known = pipelines.get(device);
  if (known === undefined) {
    const module = device.createShaderModule({ code: SHADER, label: 'm-scatter-webgpu/repeated-rows' });
    known = Promise.all(['fillFilter', 'markRows'].map((entryPoint) => device.createComputePipelineAsync({
      compute: { entryPoint, module }, label: `m-scatter-webgpu/${entryPoint}`, layout: 'auto',
    })));
    pipelines.set(device, known);
  }
  return known;
}

/**
 * Marks the rows that can share their X and Y with another one, and those that are not finite numbers.
 * The others are alone at their place for sure. Null when this device or these columns cannot tell.
 */
export async function findRepeatedRowsWithGpu(
  device: GPUDevice, { rowCount, x, y }: { rowCount: number; x: ScatterGpuSelectionColumn; y: ScatterGpuSelectionColumn },
  isCurrent: () => boolean,
): Promise<Uint32Array | null> {
  const filterWords = getFilterWordCount(rowCount);
  if (filterWords * 4 > device.limits.maxStorageBufferBindingSize || x.storageMode === 4 || y.storageMode === 4) return null;
  const [fillFilter, markRows] = await getPipelines(device);
  if (!isCurrent()) return null;
  const stepCount = Math.ceil(rowCount / STEP_ROWS);
  const params = new Uint32Array(stepCount * PARAMS_STRIDE / 4);
  for (let step = 0; step < stepCount; step += 1) {
    params.set(
      [step * STEP_ROWS, Math.min(rowCount, (step + 1) * STEP_ROWS), filterWords - 1, x.storageMode, y.storageMode], step * PARAMS_STRIDE / 4,
    );
  }
  const { COPY_DST, COPY_SRC, MAP_READ, STORAGE, UNIFORM } = GPUBufferUsage;
  const markBytes = Math.ceil(rowCount / 32) * 4;
  const buffers = ([
    [params.byteLength, UNIFORM | COPY_DST], [filterWords * 4, STORAGE], [filterWords * 4, STORAGE], [markBytes, STORAGE | COPY_SRC],
    [markBytes, MAP_READ | COPY_DST],
  ] as const).map(([size, usage]) => device.createBuffer({ label: 'm-scatter-webgpu/repeated-rows', size, usage }));
  const [paramsBuffer, seen, repeated, marks, readback] = buffers as [GPUBuffer, GPUBuffer, GPUBuffer, GPUBuffer, GPUBuffer];
  try {
    device.queue.writeBuffer(paramsBuffer, 0, params);
    const createGroup = (pipeline: GPUComputePipeline, index: number, resources: [binding: number, resource: GPUBindingResource][]) =>
      device.createBindGroup({ entries: resources.map(([binding, resource]) => ({ binding, resource })), layout: pipeline.getBindGroupLayout(index) });
    const markGroup = createGroup(markRows!, 1, [[0, { buffer: repeated }], [1, { buffer: marks }]]);
    for (const pipeline of [fillFilter!, markRows!]) {
      for (let step = 0; step < stepCount; step += 1) {
        const encoder = device.createCommandEncoder({ label: 'm-scatter-webgpu/repeated-rows' });
        const pass = encoder.beginComputePass({ label: 'm-scatter-webgpu/repeated-rows' });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, createGroup(pipeline, 0, [
          [0, { buffer: paramsBuffer, offset: step * PARAMS_STRIDE, size: PARAMS_STRIDE }], [1, { buffer: x.buffer }], [2, { buffer: y.buffer }],
          ...pipeline === fillFilter ? [[3, { buffer: seen }], [4, { buffer: repeated }]] as [number, GPUBindingResource][] : [],
        ]));
        if (pipeline === markRows) pass.setBindGroup(1, markGroup);
        pass.dispatchWorkgroups(Math.ceil((Math.min(rowCount, (step + 1) * STEP_ROWS) - step * STEP_ROWS) / GROUP_ROWS));
        pass.end();
        if (pipeline === markRows && step === stepCount - 1) encoder.copyBufferToBuffer(marks, 0, readback, 0, markBytes);
        device.queue.submit([encoder.finish()]);
      }
    }
    await promptGpuSignal(device.queue, readback.mapAsync(GPUMapMode.READ));
    return new Uint32Array(readback.getMappedRange()).slice();
  } finally {
    for (const buffer of buffers) buffer.destroy();
  }
}
