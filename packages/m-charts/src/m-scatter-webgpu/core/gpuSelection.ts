import type {
  ScatterGpuSelectionRequest, ScatterGpuSelectionResult,
} from '../../m-scatter/core/asyncSelection.js';
import { promptGpuSignal } from '../../plot-engine-webgpu/core/gpuWork.js';

/** A point column as the renderer stores it: `(value - offset) / scale`, or a compact integer. */
export interface ScatterGpuSelectionColumn {
  readonly buffer: GPUBuffer;
  readonly encoding: { readonly offset: number; readonly scale: number };
  /**
   * 0 = f32, 1 = u8, 2 = u16. The renderer stores no values for 3 = the row
   * number and 4 = the row number with the repeats of a generated index, so
   * the buffer does not matter.
   */
  readonly storageMode: 0 | 1 | 2 | 3 | 4;
}

const WORKGROUP_SIZE = 64;
const ROWS_PER_WORKGROUP = WORKGROUP_SIZE * 32;
/** Rounding of the test itself stays far below this distance from a side, in cells. */
const MIN_TOLERANCE = 1 / 64;
/** Cells next to a side are edge cells, so this is safe with room to spare. */
const MAX_TOLERANCE = 1 / 2;
const PARAMS_BYTES = 48;

const SHADER = /* wgsl */ `
struct Params {
  origin: vec2f,
  inverseCell: vec2f,
  rowCount: u32,
  gridSize: u32,
  pointOffset: u32,
  pointCount: u32,
  xMode: u32,
  yMode: u32,
  tolerance: f32,
  padding: u32,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> xValues: array<u32>;
@group(0) @binding(2) var<storage, read> yValues: array<u32>;
// Two bits per grid cell, then the outline in cell units.
@group(0) @binding(3) var<storage, read> outline: array<u32>;
// One bit per row inside the outline, then one bit per row that is too close to a side.
@group(0) @binding(4) var<storage, read_write> rows: array<u32>;

fn wordIndex(row: u32, mode: u32) -> u32 {
  if (mode > 2u) { return 0u; }
  return select(select(row, row >> 2u, mode == 1u), row >> 1u, mode == 2u);
}

fn decode(word: u32, row: u32, mode: u32) -> f32 {
  if (mode == 3u) { return f32(row); }
  if (mode == 4u) {
    let offset = row % 24u;
    if (offset >= 2u && offset < 5u) { return f32(row - offset + 2u); }
    if (offset >= 14u && offset < 16u) { return f32(row - offset + 14u); }
    return f32(row);
  }
  if (mode == 1u) { return f32((word >> ((row & 3u) * 8u)) & 0xffu); }
  if (mode == 2u) { return f32((word >> ((row & 1u) * 16u)) & 0xffffu); }
  return bitcast<f32>(word);
}

// Compares bits, because shaders may assume that values are finite.
fn isFinite(word: u32, mode: u32) -> bool {
  return mode != 0u || (word & 0x7f800000u) != 0x7f800000u;
}

fn outlinePoint(index: u32) -> vec2f {
  let offset = params.pointOffset + index * 2u;
  return vec2f(bitcast<f32>(outline[offset]), bitcast<f32>(outline[offset + 1u]));
}

// 0 = outside, 1 = inside, 2 = too close to a side.
fn testOutline(point: vec2f) -> u32 {
  var inside = false;
  var previous = outlinePoint(params.pointCount - 1u);
  for (var index = 0u; index < params.pointCount; index += 1u) {
    let current = outlinePoint(index);
    let side = previous - current;
    let offset = point - current;
    let along = clamp(dot(offset, side) / max(dot(side, side), 1e-20), 0.0, 1.0);
    let distance = offset - side * along;
    if (dot(distance, distance) <= params.tolerance * params.tolerance) { return 2u; }
    if ((current.y > point.y) != (previous.y > point.y)) {
      let cross = offset.x * side.y - side.x * offset.y;
      if ((cross < 0.0) == (side.y > 0.0)) { inside = !inside; }
    }
    previous = current;
  }
  return select(0u, 1u, inside);
}

@compute @workgroup_size(${WORKGROUP_SIZE})
fn selectRows(@builtin(global_invocation_id) invocation: vec3u) {
  let maskWords = (params.rowCount + 31u) / 32u;
  if (invocation.x >= maskWords) { return; }
  var inside = 0u;
  var uncertain = 0u;
  let start = invocation.x * 32u;
  for (var bit = 0u; bit < min(32u, params.rowCount - start); bit += 1u) {
    let row = start + bit;
    let xWord = xValues[wordIndex(row, params.xMode)];
    let yWord = yValues[wordIndex(row, params.yMode)];
    if (!isFinite(xWord, params.xMode) || !isFinite(yWord, params.yMode)) { continue; }
    let point = (vec2f(decode(xWord, row, params.xMode), decode(yWord, row, params.yMode)) -
      params.origin) * params.inverseCell;
    let size = f32(params.gridSize);
    if (!(point.x >= 0.0 && point.y >= 0.0 && point.x < size && point.y < size)) { continue; }
    let cell = u32(point.y) * params.gridSize + u32(point.x);
    var state = (outline[cell >> 4u] >> ((cell & 15u) * 2u)) & 3u;
    if (state == 2u) { state = testOutline(point); }
    inside |= select(0u, 1u, state == 1u) << bit;
    uncertain |= select(0u, 1u, state == 2u) << bit;
  }
  rows[invocation.x] = inside;
  rows[maskWords + invocation.x] = uncertain;
}
`;

const pipelines = new WeakMap<GPUDevice, Promise<GPUComputePipeline>>();

function getPipeline(device: GPUDevice): Promise<GPUComputePipeline> {
  let pipeline = pipelines.get(device);
  if (pipeline === undefined) {
    pipeline = device.createComputePipelineAsync({
      compute: {
        entryPoint: 'selectRows',
        module: device.createShaderModule({ code: SHADER, label: 'm-scatter-webgpu/selection' }),
      },
      label: 'm-scatter-webgpu/selection',
      layout: 'auto',
    });
    pipelines.set(device, pipeline);
  }
  return pipeline;
}

/** The outline in the units of the stored columns, or null when 32-bit floats are too coarse for it. */
export function encodeScatterSelectionOutline(
  { grid, outlineTolerance, points }: Pick<ScatterGpuSelectionRequest, 'grid' | 'outlineTolerance' | 'points'>,
  x: ScatterGpuSelectionColumn['encoding'],
  y: ScatterGpuSelectionColumn['encoding'],
) {
  const { cellHeight, cellWidth, cells, minX, minY, size } = grid;
  const origin = [(minX - x.offset) / x.scale, (minY - y.offset) / y.scale] as const;
  const inverseCell = [x.scale / cellWidth, y.scale / cellHeight] as const;
  let tolerance = Math.max(MIN_TOLERANCE, outlineTolerance);
  for (const axis of [0, 1] as const) {
    const largest = Math.max(Math.abs(origin[axis]), Math.abs(origin[axis] + size / inverseCell[axis]));
    // Beyond these the values or their products leave the range of f32.
    if (!(largest < 1e30 && inverseCell[axis] < 1e30 && inverseCell[axis] > 1e-30)) return null;
    // Rounding of the stored value and of the origin, with a factor of four for safety.
    tolerance = Math.max(tolerance, largest * inverseCell[axis] * 2 ** -20);
  }
  if (tolerance > MAX_TOLERANCE) return null;

  const pointOffset = Math.ceil(cells.length / 16);
  const words = new Uint32Array(pointOffset + points.length * 2);
  for (let cell = 0; cell < cells.length; cell += 1) {
    words[cell >>> 4]! |= cells[cell]! << ((cell & 15) * 2);
  }
  const coordinates = new Float32Array(words.buffer, pointOffset * 4);
  points.forEach((point, index) => {
    coordinates[index * 2] = (point.x - minX) / cellWidth;
    coordinates[index * 2 + 1] = (point.y - minY) / cellHeight;
  });
  return { inverseCell, origin, pointCount: points.length, pointOffset, size, tolerance, words };
}

/** Returns null when this device or these columns cannot answer the request. */
export async function selectScatterRowsWithGpu(
  device: GPUDevice,
  request: ScatterGpuSelectionRequest,
  x: ScatterGpuSelectionColumn,
  y: ScatterGpuSelectionColumn,
  isCurrent: () => boolean,
): Promise<ScatterGpuSelectionResult | null> {
  const rowCount = request.x.length;
  const maskWords = Math.ceil(rowCount / 32);
  const resultBytes = maskWords * 8;
  const workgroups = Math.ceil(rowCount / ROWS_PER_WORKGROUP);
  if (
    workgroups > device.limits.maxComputeWorkgroupsPerDimension ||
    resultBytes > device.limits.maxStorageBufferBindingSize
  ) return null;
  const pipeline = await getPipeline(device);
  // While the pipeline compiled, the columns may have been replaced, or got another origin.
  if (!isCurrent()) return null;
  const outline = encodeScatterSelectionOutline(request, x.encoding, y.encoding);
  if (outline === null) return null;

  const params = new ArrayBuffer(PARAMS_BYTES);
  new Float32Array(params, 0, 4).set([...outline.origin, ...outline.inverseCell]);
  new Uint32Array(params, 16, 6).set([
    rowCount, outline.size, outline.pointOffset, outline.pointCount, x.storageMode, y.storageMode,
  ]);
  new Float32Array(params, 40, 1)[0] = outline.tolerance;

  const buffers: GPUBuffer[] = [];
  const createBuffer = (label: string, size: number, usage: number) => {
    const buffer = device.createBuffer({ label: `m-scatter-webgpu/selection-${label}`, size, usage });
    buffers.push(buffer);
    return buffer;
  };
  device.pushErrorScope('validation');
  device.pushErrorScope('out-of-memory');
  let errors: Promise<unknown[]>;
  let readback: GPUBuffer;
  try {
    const { COPY_DST, COPY_SRC, MAP_READ, STORAGE, UNIFORM } = GPUBufferUsage;
    const paramsBuffer = createBuffer('params', PARAMS_BYTES, UNIFORM | COPY_DST);
    const outlineBuffer = createBuffer('outline', outline.words.byteLength, STORAGE | COPY_DST);
    const resultBuffer = createBuffer('rows', resultBytes, STORAGE | COPY_SRC);
    readback = createBuffer('readback', resultBytes, MAP_READ | COPY_DST);
    device.queue.writeBuffer(paramsBuffer, 0, params);
    device.queue.writeBuffer(outlineBuffer, 0, outline.words);
    const encoder = device.createCommandEncoder({ label: 'm-scatter-webgpu/selection' });
    const pass = encoder.beginComputePass({ label: 'm-scatter-webgpu/selection' });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({
      entries: [paramsBuffer, x.buffer, y.buffer, outlineBuffer, resultBuffer]
        .map((buffer, binding) => ({ binding, resource: { buffer } })),
      layout: pipeline.getBindGroupLayout(0),
    }));
    pass.dispatchWorkgroups(workgroups);
    pass.end();
    encoder.copyBufferToBuffer(resultBuffer, 0, readback, 0, resultBytes);
    device.queue.submit([encoder.finish()]);
  } finally {
    errors = Promise.all([device.popErrorScope(), device.popErrorScope()]);
    // Losing the device also rejects the readback, which reports it.
    errors.catch(() => undefined);
  }
  try {
    const [failures] = await Promise.all([
      errors, promptGpuSignal(device.queue, readback.mapAsync(GPUMapMode.READ)),
    ]);
    if (failures.some((failure) => failure !== null)) return null;
    const mapped = new Uint32Array(readback.getMappedRange());
    return { inside: mapped.slice(0, maskWords), uncertain: mapped.slice(maskWords) };
  } finally {
    for (const buffer of buffers) buffer.destroy();
  }
}
