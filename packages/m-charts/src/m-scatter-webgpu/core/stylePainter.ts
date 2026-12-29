import {
  BYTES, canPaint, CODES, CONSTANT, createPaintJob, findPaintColumn, getValueBytes, JOINED, MARKED, MAX_PAINT_COLUMNS, MAX_PAINT_LAYERS,
  NUMBER_RAMP,
  type ColumnLayer, type PaintColumn,
} from '../../m-scatter/core/paintJob.js';
import { ROTATION_STEPS } from '../../m-scatter/core/pointStyles.js';
import { findPlannedRows, type StyleLayer, type StylePlan } from '../../m-scatter/core/stylePlan.js';
import { runInSlices } from '../../plot-engine/core/rowWork.js';
import { writeWords } from '../../plot-engine-webgpu/core/upload.js';

const WORKGROUP_ROWS = 256;
/** A part of any column starts at a multiple of 256 bytes, and needs no more than 32 MB of a binding. */
export const PART_ROWS = 2 ** 23;
const HEADER_WORDS = 8;
/** Does the same as `RowPainting`, `createColorPacker` and `createFormPacker` on the page. */
const PAINT_WGSL = /* wgsl */ `
// See PaintJob.
struct Layer {
  how: vec4u,
  what: vec4u,
  place: vec4f,
  ends: vec4u,
};

struct Job {
  firstRow: u32,
  rowCount: u32,
  layerCount: u32,
  isColor: u32,
  bases: vec4u,
  layers: array<Layer, ${MAX_PAINT_LAYERS}>,
};

@group(0) @binding(0) var<uniform> job: Job;
@group(0) @binding(1) var<storage, read_write> results: array<u32>;
@group(0) @binding(2) var<storage, read> palettes: array<u32>;
@group(0) @binding(3) var<storage, read> marks: array<u32>;
${Array.from({ length: MAX_PAINT_COLUMNS }, (_, index) => `@group(0) @binding(${4 + index}) var<storage, read> column${index}: array<u32>;`).join('\n')}

fn readColumn(column: u32, at: u32) -> u32 {
  switch (column) {
${Array.from({ length: MAX_PAINT_COLUMNS - 1 }, (_, index) => `    case ${index}u: { return column${index}[at]; }`).join('\n')}
    default: { return column${MAX_PAINT_COLUMNS - 1}[at]; }
  }
}

fn readValue(how: vec4u, row: u32) -> u32 {
  let width = 32u >> how.w;
  return (readColumn(how.z, row >> how.w) >> ((row & ((1u << how.w) - 1u)) * width)) & (0xffffffffu >> (32u - width));
}

fn isFinite(bits: u32) -> bool {
  return (bits & 0x7f800000u) != 0x7f800000u;
}

fn swapBytes(color: u32) -> u32 {
  return (color >> 24u) | ((color >> 8u) & 0xff00u) | ((color << 8u) & 0xff0000u) | (color << 24u);
}

/** Red comes first in the result. */
fn fade(rgba: u32, opacity: u32) -> u32 {
  let color = swapBytes(rgba);
  // The product of an 8-bit and a 24-bit number fits into 32 bits, so nothing is lost before it is rounded.
  let exponent = (opacity >> 23u) & 0xffu;
  var alpha = color >> 24u;
  if (opacity >= 0x80000000u || opacity > 0x7f800000u) { alpha = 0u; }
  else if (exponent < 127u) {
    let steps = 149u - exponent;
    alpha = select(0u, (((alpha * ((opacity & 0x7fffffu) | 0x800000u)) >> min(steps, 31u)) + 1u) >> 1u, steps < 32u);
  }
  return (color & 0xffffffu) | (alpha << 24u);
}

fn packForm(shape: u32, rotation: u32, size: u32) -> u32 {
  var half = ((min(size, 0x477fe000u) + 0x1000u) >> 13u) - 0x1c000u;
  if (size > 0x7f800000u) { half = 0u; }
  else if (size < 0x38800000u) { half = u32(floor(bitcast<f32>(size) * 16777216.0 + 0.5)); }
  let turn = select(0.0, floor(bitcast<f32>(rotation) * ${ROTATION_STEPS / (Math.PI * 2)} + 0.5), isFinite(rotation));
  return (half << 16u) | ((u32(i32(turn)) & ${ROTATION_STEPS - 1}u) << 3u) | (u32(bitcast<f32>(shape)) & 7u);
}

@compute @workgroup_size(${WORKGROUP_ROWS})
fn paintRows(@builtin(global_invocation_id) id: vec3u) {
  let row = id.x;
  if (row >= job.rowCount) { return; }
  var style = array<u32, 3>(job.bases.x, job.bases.y, job.bases.z);
  for (var index = 0u; index < job.layerCount; index += 1u) {
    let layer = job.layers[index];
    if (layer.what.x == ${MARKED}u) {
      let bit = job.firstRow + row;
      if (((marks[layer.what.y + (bit >> 5u)] >> (bit & 31u)) & 1u) == 0u) { continue; }
    }
    var value = layer.what.z;
    if (layer.how.x != ${CONSTANT}u) {
      value = readValue(layer.how, row);
      if (layer.how.x == ${CODES}u) { value = palettes[layer.what.z + value]; }
      else if (layer.how.x == ${BYTES}u) { value = swapBytes(value); }
      else if (layer.how.x >= ${NUMBER_RAMP}u) {
        if (layer.how.w == 0u && !isFinite(value)) { continue; }
        let number = select(bitcast<f32>(value), f32(value), layer.how.w != 0u);
        var position = (number - layer.place.x - layer.place.y) * layer.place.z;
        if (layer.what.x == ${JOINED}u && position <= 0.0) { continue; }
        if (layer.place.w != 0.0) { position = clamp(position, 0.0, 1.0); }
        if (layer.how.x == ${NUMBER_RAMP}u) {
          let ends = bitcast<vec4f>(layer.ends);
          let result = clamp(ends.x + (ends.y - ends.x) * position, ends.z, ends.w);
          value = bitcast<u32>(select(result, floor(result + 0.5), layer.what.w != 0u));
        } else {
          let first = vec4f((vec4u(layer.ends.x) >> vec4u(24u, 16u, 8u, 0u)) & vec4u(255u));
          let last = vec4f((vec4u(layer.ends.y) >> vec4u(24u, 16u, 8u, 0u)) & vec4u(255u));
          let color = vec4u(clamp(floor(first + (last - first) * position + 0.5), vec4f(0.0), vec4f(255.0)));
          value = (color.x << 24u) | (color.y << 16u) | (color.z << 8u) | color.w;
        }
      }
    }
    style[layer.how.y] = value;
  }
  if (job.isColor == 1u) { results[row] = fade(style[0], style[1]); }
  else { results[row] = packForm(style[0], style[1], style[2]); }
}
`;

const pipelines = new WeakMap<GPUDevice, Promise<GPUComputePipeline>>();

function getPipeline(device: GPUDevice): Promise<GPUComputePipeline> {
  let pipeline = pipelines.get(device);
  if (pipeline === undefined) {
    pipelines.set(device, pipeline = device.createComputePipelineAsync({
      compute: { entryPoint: 'paintRows', module: device.createShaderModule({ code: PAINT_WGSL, label: 'm-scatter-webgpu/style-painter' }) },
      label: 'm-scatter-webgpu/style-painter', layout: 'auto',
    }));
  }
  return pipeline;
}

/** A column whose buffer has room for one part of the rows. */
export interface PassingColumn extends PaintColumn<GPUBuffer> {
  /** Puts the values of these rows at the start of the buffer. */
  readonly write: (start: number, count: number) => Promise<void>;
}

const isPassing = (column: PaintColumn<GPUBuffer>): column is PassingColumn => 'write' in column;

/**
 * Writes the words of all rows on the GPU. `getColumn` uploads a column that is not there yet,
 * or gives one that passes by. Null when only the page can work them out.
 */
export async function paintStyles(
  device: GPUDevice, plan: StylePlan, rowCount: number, createTarget: () => Promise<GPUBuffer>,
  getColumn: (layer: ColumnLayer) => Promise<PaintColumn<GPUBuffer>>,
): Promise<{ readonly buffer: GPUBuffer; readonly uploadBytes: number } | null> {
  if (!canPaint(plan)) return null;
  const [marks, pipeline] = await Promise.all([runInSlices(findPlannedRows(plan, rowCount), () => true), getPipeline(device)]);
  if (marks === null || marks.byteLength > device.limits.maxStorageBufferBindingSize) return null;
  const temporary: GPUBuffer[] = [];
  let buffer: GPUBuffer | undefined;
  let isDone = false;
  try {
    const columnsByLayer = new Map<StyleLayer, PaintColumn<GPUBuffer>>();
    const passing: PassingColumn[] = [];
    for (const layer of plan.layers) {
      if (layer.op === 'constant') continue;
      const column = findPaintColumn(passing, layer) ?? await getColumn(layer);
      columnsByLayer.set(layer, column);
      if (!isPassing(column) || passing.includes(column)) continue;
      passing.push(column);
      temporary.push(column.buffer);
    }
    const job = createPaintJob(plan, columnsByLayer, Math.ceil(rowCount / 32));
    if (job === null) return null;
    const { columns, layers, palettes } = job;
    const uniforms = new Uint32Array(HEADER_WORDS + layers.length);
    uniforms.set([0, 0, plan.layers.length, Number(plan.isColor), ...plan.bases]);
    uniforms.set(layers, HEADER_WORDS);

    const { queue } = device;
    let uploadBytes = 0;
    const createBuffer = (words: Uint32Array, usage = GPUBufferUsage.STORAGE) => {
      const created = device.createBuffer({ label: 'm-scatter-webgpu/style-rules', size: Math.max(4, words.byteLength), usage: usage | GPUBufferUsage.COPY_DST });
      temporary.push(created);
      writeWords(queue, created, words);
      uploadBytes += created.size;
      return created;
    };
    const [paletteBuffer, markBuffer, empty] = [palettes, marks, new Uint32Array(1)].map((words) => createBuffer(words)) as [GPUBuffer, GPUBuffer, GPUBuffer];
    buffer = await createTarget();
    for (let start = 0; start < rowCount; start += PART_ROWS) {
      const rows = Math.min(PART_ROWS, rowCount - start);
      for (const column of passing) {
        await column.write(start, rows);
        uploadBytes += rows * getValueBytes(column);
      }
      uniforms.set([start, rows]);
      const part = (source: GPUBuffer, bytes: number, first = start) => ({ buffer: source, offset: first * bytes, size: Math.ceil(rows * bytes / 4) * 4 });
      const resources = [
        { buffer: createBuffer(uniforms, GPUBufferUsage.UNIFORM) }, part(buffer, 4), { buffer: paletteBuffer }, { buffer: markBuffer },
        ...Array.from({ length: MAX_PAINT_COLUMNS }, (_, index) => {
          const column = columns[index];
          return column === undefined ? { buffer: empty } : part(column.buffer, getValueBytes(column), isPassing(column) ? 0 : start);
        }),
      ];
      const encoder = device.createCommandEncoder({ label: 'm-scatter-webgpu/style-painter' });
      const pass = encoder.beginComputePass({ label: 'm-scatter-webgpu/style-painter' });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, device.createBindGroup({ entries: resources.map((resource, binding) => ({ binding, resource })), layout: pipeline.getBindGroupLayout(0) }));
      pass.dispatchWorkgroups(Math.ceil(rows / WORKGROUP_ROWS));
      pass.end();
      queue.submit([encoder.finish()]);
    }
    isDone = true;
    return { buffer, uploadBytes };
  } finally {
    for (const used of temporary) used.destroy();
    if (!isDone) buffer?.destroy();
  }
}
