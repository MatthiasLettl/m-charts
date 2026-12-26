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
const MIN_TOLERANCE = 1 / 512;
/** Cells next to a side are edge cells, so this is safe with room to spare. */
const MAX_TOLERANCE = 1 / 2;
const PARAMS_BYTES = 48;
const PARAMS_STRIDE = 256;
/** Rows that go to the GPU at once, so that it can show frames in between. */
const PART_ROWS = 2 ** 24;
const MIN_LIST_ROWS = 2 ** 14;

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
  // The rows of this part start here.
  firstRow: u32,
};

struct RowList {
  count: atomic<u32>,
  rows: array<u32>,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> xValues: array<u32>;
@group(0) @binding(2) var<storage, read> yValues: array<u32>;
// Two bits per grid cell, then the outline in cell units.
@group(0) @binding(3) var<storage, read> outline: array<u32>;
// One bit per row inside the outline.
@group(0) @binding(4) var<storage, read_write> rows: array<u32>;
@group(0) @binding(5) var<storage, read_write> marks: array<atomic<u32>>;
// The rows of this part in cells with a side, and all that are too close to one. How many there are comes first.
@group(0) @binding(6) var<storage, read_write> edges: RowList;
@group(0) @binding(7) var<storage, read_write> uncertain: RowList;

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

struct Place {
  isFinite: bool,
  // In cells of the grid.
  point: vec2f,
};

fn getPlace(row: u32) -> Place {
  let xWord = xValues[wordIndex(row, params.xMode)];
  let yWord = yValues[wordIndex(row, params.yMode)];
  return Place(isFinite(xWord, params.xMode) && isFinite(yWord, params.yMode),
    (vec2f(decode(xWord, row, params.xMode), decode(yWord, row, params.yMode)) - params.origin) * params.inverseCell);
}

fn addUncertain(row: u32) {
  let index = atomicAdd(&uncertain.count, 1u);
  if (index < arrayLength(&uncertain.rows)) { uncertain.rows[index] = row; }
}

@compute @workgroup_size(${WORKGROUP_SIZE})
fn selectRows(@builtin(global_invocation_id) invocation: vec3u) {
  let start = params.firstRow + invocation.x * 32u;
  if (start >= params.rowCount) { return; }
  var inside = 0u;
  var open = 0u;
  let size = f32(params.gridSize);
  for (var bit = 0u; bit < min(32u, params.rowCount - start); bit += 1u) {
    let place = getPlace(start + bit);
    if (!place.isFinite || !(all(place.point >= vec2f(0.0)) && all(place.point < vec2f(size)))) { continue; }
    let cell = u32(place.point.y) * params.gridSize + u32(place.point.x);
    let state = (outline[cell >> 4u] >> ((cell & 15u) * 2u)) & 3u;
    inside |= select(0u, 1u, state == 1u) << bit;
    open |= select(0u, 1u, state == 2u) << bit;
  }
  rows[start >> 5u] = inside;
  if (open == 0u) { return; }
  // Rows next to each other would wait for each other's tests, so these come all together afterwards.
  var index = atomicAdd(&edges.count, countOneBits(open));
  for (; open != 0u; open &= open - 1u) {
    if (index < arrayLength(&edges.rows)) { edges.rows[index] = start + firstTrailingBit(open); }
    index += 1u;
  }
}

@compute @workgroup_size(256)
fn testRows(@builtin(global_invocation_id) invocation: vec3u) {
  if (invocation.x >= min(atomicLoad(&edges.count), arrayLength(&edges.rows))) { return; }
  let row = edges.rows[invocation.x];
  let state = testOutline(getPlace(row).point);
  if (state == 1u) { atomicOr(&marks[row >> 5u], 1u << (row & 31u)); }
  if (state == 2u) { addUncertain(row); }
}
`;

const pipelines = new WeakMap<GPUDevice, Promise<GPUComputePipeline[]>>();

function getPipelines(device: GPUDevice): Promise<GPUComputePipeline[]> {
  let known = pipelines.get(device);
  if (known === undefined) {
    const module = device.createShaderModule({ code: SHADER, label: 'm-scatter-webgpu/selection' });
    known = Promise.all(['selectRows', 'testRows'].map((entryPoint) =>
      device.createComputePipelineAsync({ compute: { entryPoint, module }, label: `m-scatter-webgpu/${entryPoint}`, layout: 'auto' })));
    pipelines.set(device, known);
  }
  return known;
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
  const maskBytes = Math.ceil(rowCount / 32) * 4;
  const partCount = Math.max(1, Math.ceil(rowCount / PART_ROWS));
  const edgeBytes = getListBytes(Math.min(rowCount, PART_ROWS) / 4);
  const uncertainBytes = getListBytes(rowCount / 256);
  if (maskBytes > device.limits.maxStorageBufferBindingSize) return null;
  const [selectRows, testRows] = await getPipelines(device);
  // While the pipelines compiled, the columns may have been replaced, or got another origin.
  if (!isCurrent()) return null;
  const outline = encodeScatterSelectionOutline(request, x.encoding, y.encoding);
  if (outline === null) return null;

  const params = new ArrayBuffer(partCount * PARAMS_STRIDE);
  for (let part = 0; part < partCount; part += 1) {
    const at = part * PARAMS_STRIDE;
    new Float32Array(params, at, 4).set([...outline.origin, ...outline.inverseCell]);
    new Uint32Array(params, at + 16, 6).set([
      rowCount, outline.size, outline.pointOffset, outline.pointCount, x.storageMode, y.storageMode,
    ]);
    new Float32Array(params, at + 40, 1)[0] = outline.tolerance;
    new Uint32Array(params, at + 44, 1)[0] = part * PART_ROWS;
  }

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
    const paramsBuffer = createBuffer('params', params.byteLength, UNIFORM | COPY_DST);
    const outlineBuffer = createBuffer('outline', outline.words.byteLength, STORAGE | COPY_DST);
    const rows = createBuffer('rows', maskBytes, STORAGE | COPY_SRC);
    const edges = createBuffer('edges', edgeBytes, STORAGE | COPY_DST | COPY_SRC);
    const uncertain = createBuffer('uncertain', uncertainBytes, STORAGE | COPY_SRC);
    readback = createBuffer('readback', maskBytes + uncertainBytes + partCount * 4, MAP_READ | COPY_DST);
    device.queue.writeBuffer(paramsBuffer, 0, params);
    device.queue.writeBuffer(outlineBuffer, 0, outline.words);
    const columns = [x.buffer, y.buffer, outlineBuffer];
    for (let part = 0; part < partCount; part += 1) {
      const encoder = device.createCommandEncoder({ label: 'm-scatter-webgpu/selection' });
      encoder.clearBuffer(edges, 0, 4);
      const pass = encoder.beginComputePass({ label: 'm-scatter-webgpu/selection' });
      const dispatch = (pipeline: GPUComputePipeline, buffers: Record<number, GPUBuffer>, count: number) => {
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, device.createBindGroup({
          entries: [
            { binding: 0, resource: { buffer: paramsBuffer, offset: part * PARAMS_STRIDE, size: PARAMS_BYTES } },
            ...columns.map((buffer, index) => ({ binding: index + 1, resource: { buffer } })),
            ...Object.entries(buffers).map(([binding, buffer]) => ({ binding: Number(binding), resource: { buffer } })),
          ],
          layout: pipeline.getBindGroupLayout(0),
        }));
        pass.dispatchWorkgroups(count);
      };
      dispatch(selectRows!, { 4: rows, 6: edges }, Math.ceil(Math.min(PART_ROWS, rowCount - part * PART_ROWS) / ROWS_PER_WORKGROUP));
      dispatch(testRows!, { 5: rows, 6: edges, 7: uncertain }, Math.ceil((edgeBytes / 4 - 1) / 256));
      pass.end();
      encoder.copyBufferToBuffer(edges, 0, readback, maskBytes + uncertainBytes + part * 4, 4);
      if (part === partCount - 1) {
        encoder.copyBufferToBuffer(rows, 0, readback, 0, maskBytes);
        encoder.copyBufferToBuffer(uncertain, 0, readback, maskBytes, uncertainBytes);
      }
      device.queue.submit([encoder.finish()]);
    }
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
    const words = new Uint32Array(readback.getMappedRange());
    const [first, uncertainCount] = [maskBytes / 4 + 1, words[maskBytes / 4]!];
    const edgeCounts = words.subarray((maskBytes + uncertainBytes) / 4);
    // Too many rows for the lists.
    if (edgeCounts.some((count) => count * 4 + 4 > edgeBytes) || uncertainCount * 4 + 4 > uncertainBytes) return null;
    return { inside: words.slice(0, first - 1), uncertain: words.slice(first, first + uncertainCount) };
  } finally {
    for (const buffer of buffers) buffer.destroy();
  }
}

/** Room for this many rows, after their number. */
const getListBytes = (rows: number): number => 4 + Math.max(MIN_LIST_ROWS, Math.ceil(rows / 256) * 256) * 4;
