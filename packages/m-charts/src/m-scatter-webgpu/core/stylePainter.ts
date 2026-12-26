import { ROTATION_STEPS } from '../../m-scatter/core/pointStyles.js';
import { RampValues } from '../../m-scatter/core/rampValues.js';
import { findPlannedRows, type StyleLayer, type StylePlan } from '../../m-scatter/core/stylePlan.js';
import type { KernelNumbers, KernelRamp, NumberKernel } from '../../plot-engine/core/rowKernels.js';
import { runInSlices } from '../../plot-engine/core/rowWork.js';
import { writeWords } from '../../plot-engine-webgpu/core/upload.js';

/** The other bindings are the results, the palettes and the rows of rules. Every device has eight. */
const MAX_COLUMNS = 5;
const MAX_LAYERS = 24;
const WORKGROUP_ROWS = 256;
/** A part of any column starts at a multiple of 256 bytes, and needs no more than 32 MB of a binding. */
const PART_ROWS = 2 ** 23;
const HEADER_WORDS = 8;
const LAYER_WORDS = 16;

const CONSTANT = 0;
const BITS = 1;
const BYTES = 2;
const CODES = 3;
const NUMBER_RAMP = 4;
const COLOR_RAMP = 5;

/** Does the same as `RowPainting`, `createColorPacker` and `createFormPacker` on the page. */
const PAINT_WGSL = /* wgsl */ `
struct Layer {
  // What to do, the channel, the column, and how often its values fit into 32 bits, as a shift.
  how: vec4u,
  // Whether a rule has marked the rows and where its bits start, a value or the start of a palette, and whether numbers are whole.
  what: vec4u,
  // Where a ramp starts in two parts, a factor, and whether positions end at 0 and 1.
  place: vec4f,
  // The first and the last color, or the first, last, smallest and largest number.
  ends: vec4u,
};

struct Job {
  firstRow: u32,
  rowCount: u32,
  layerCount: u32,
  isColor: u32,
  bases: vec4u,
  layers: array<Layer, ${MAX_LAYERS}>,
};

@group(0) @binding(0) var<uniform> job: Job;
@group(0) @binding(1) var<storage, read_write> results: array<u32>;
@group(0) @binding(2) var<storage, read> palettes: array<u32>;
@group(0) @binding(3) var<storage, read> marks: array<u32>;
${Array.from({ length: MAX_COLUMNS }, (_, index) => `@group(0) @binding(${4 + index}) var<storage, read> column${index}: array<u32>;`).join('\n')}

fn readColumn(column: u32, at: u32) -> u32 {
  switch (column) {
${Array.from({ length: MAX_COLUMNS - 1 }, (_, index) => `    case ${index}u: { return column${index}[at]; }`).join('\n')}
    default: { return column${MAX_COLUMNS - 1}[at]; }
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
  let half = select(0u, ((min(size, 0x477fe000u) + 0x1000u) >> 13u) - 0x1c000u, size >= 0x38800000u && size <= 0x7f800000u);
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
    if (layer.what.x != 0u) {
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

/** A column on the GPU, as it is or as floats for its ramps. */
export interface PaintColumn {
  readonly buffer: GPUBuffer;
  readonly numbers?: RampValues;
  readonly values: KernelNumbers | NumberKernel;
}

export type ColumnLayer = Exclude<StyleLayer, { op: 'constant' }>;

/** Whether a shader reads the values as they are. Ramps read 8 and 16 bits as numbers. */
export const isRawColumn = ({ op, values }: ColumnLayer): boolean =>
  values instanceof Float32Array || values instanceof Uint8Array || values instanceof Uint16Array || (op === 'bits' && values instanceof Uint32Array);

const getValueBytes = ({ numbers, values }: PaintColumn): number => numbers || 'op' in values ? 4 : values.BYTES_PER_ELEMENT;

const isInFloat = (value: number): boolean => value !== 0 && Number.isFinite(Math.fround(value));

/** Whether 32-bit floats can tell where a ramp ends. */
const isPlainRamp = ({ span }: KernelRamp): boolean => !Number.isFinite(span) || isInFloat(1 / span);

/**
 * Writes the words of all rows on the GPU. `getColumn` uploads a column that is not there yet.
 * Null when only the page can work them out.
 */
export async function paintStyles(
  device: GPUDevice, plan: StylePlan, rowCount: number, createTarget: () => GPUBuffer,
  getColumn: (layer: ColumnLayer) => Promise<PaintColumn>,
): Promise<{ readonly buffer: GPUBuffer; readonly uploadBytes: number } | null> {
  const { layers } = plan;
  if (layers.length > MAX_LAYERS || new Set(layers.map((layer) => layer.op === 'constant' ? undefined : layer.values)).size > MAX_COLUMNS ||
    layers.some((layer) => layer.op === 'ramp' && !isPlainRamp(layer.ramp))) return null;
  const [marks, pipeline] = await Promise.all([runInSlices(findPlannedRows(plan, rowCount), () => true), getPipeline(device)]);
  if (marks === null) return null;
  const columns: PaintColumn[] = [];
  const places: number[] = [];
  for (const layer of layers) {
    if (layer.op === 'constant') {
      places.push(0);
      continue;
    }
    const column = await getColumn(layer);
    if (!columns.includes(column)) columns.push(column);
    places.push(columns.indexOf(column));
  }
  if (columns.length > MAX_COLUMNS) return null;

  const job = new Uint32Array(HEADER_WORDS + MAX_LAYERS * LAYER_WORDS);
  const floats = new Float32Array(job.buffer);
  job.set([0, 0, layers.length, Number(plan.isColor), ...plan.bases]);
  const palettes: number[] = [];
  let markedLayers = 0;
  for (const [index, layer] of layers.entries()) {
    const at = HEADER_WORDS + index * LAYER_WORDS;
    const width = layer.op === 'constant' ? 4 : getValueBytes(columns[places[index]!]!);
    const op = layer.op === 'constant' ? CONSTANT : layer.op === 'codes' ? CODES : layer.op === 'bits' ? layer.isRedFirst ? BYTES : BITS
      : 'colors' in layer.ramp.to ? COLOR_RAMP : NUMBER_RAMP;
    job.set([op, layer.channel, places[index]!, width === 1 ? 2 : width === 2 ? 1 : 0], at);
    if (layer.rows !== undefined) job.set([1, markedLayers++ * Math.ceil(rowCount / 32)], at + 4);
    if (layer.op === 'constant') job[at + 6] = layer.value;
    else if (layer.op === 'codes') {
      job[at + 6] = palettes.length;
      for (const value of layer.palette) palettes.push(value);
    } else if (layer.op === 'ramp') {
      const { ramp, ramp: { to } } = layer;
      floats.set((columns[places[index]!]!.numbers ?? new RampValues(layer.values, ramp)).getPlace(ramp), at + 8);
      if ('colors' in to) job.set(to.colors, at + 12);
      else {
        floats.set([...to.numbers, Math.max(to.min, -3e38), Math.min(to.max, 3e38)], at + 12);
        job[at + 7] = Number(to.isWhole ?? false);
      }
    }
  }

  const { queue } = device;
  const temporary: GPUBuffer[] = [];
  const createBuffer = (words: Uint32Array, usage = GPUBufferUsage.STORAGE) => {
    const buffer = device.createBuffer({ label: 'm-scatter-webgpu/style-rules', size: Math.max(4, words.byteLength), usage: usage | GPUBufferUsage.COPY_DST });
    temporary.push(buffer);
    writeWords(queue, buffer, words);
    return buffer;
  };
  const [paletteBuffer, markBuffer, empty] = [Uint32Array.from(palettes), marks, new Uint32Array(1)].map((words) => createBuffer(words)) as [GPUBuffer, GPUBuffer, GPUBuffer];
  const buffer = createTarget();
  const encoder = device.createCommandEncoder({ label: 'm-scatter-webgpu/style-painter' });
  const pass = encoder.beginComputePass({ label: 'm-scatter-webgpu/style-painter' });
  pass.setPipeline(pipeline);
  for (let start = 0; start < rowCount; start += PART_ROWS) {
    const rows = Math.min(PART_ROWS, rowCount - start);
    job.set([start, rows]);
    const part = (source: GPUBuffer, bytes: number) => ({ buffer: source, offset: start * bytes, size: Math.ceil(rows * bytes / 4) * 4 });
    const resources = [
      { buffer: createBuffer(job, GPUBufferUsage.UNIFORM) }, part(buffer, 4), { buffer: paletteBuffer }, { buffer: markBuffer },
      ...Array.from({ length: MAX_COLUMNS }, (_, index) => {
        const column = columns[index];
        return column === undefined ? { buffer: empty } : part(column.buffer, getValueBytes(column));
      }),
    ];
    pass.setBindGroup(0, device.createBindGroup({ entries: resources.map((resource, binding) => ({ binding, resource })), layout: pipeline.getBindGroupLayout(0) }));
    pass.dispatchWorkgroups(Math.ceil(rows / WORKGROUP_ROWS));
  }
  pass.end();
  queue.submit([encoder.finish()]);
  const uploadBytes = temporary.reduce((bytes, { size }) => bytes + size, 0);
  for (const used of temporary) used.destroy();
  return { buffer, uploadBytes };
}
