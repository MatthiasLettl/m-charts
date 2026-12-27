import type { FoundHeatmapRows } from '../../m-scatter/core/heatmap.js';
import { findBinStarts, FIRST_ROWS, type HeatmapGrid } from '../../m-scatter/core/heatmapCells.js';
import { roundUpToFloat } from '../../plot-engine/core/numberSteps.js';
import { createPlaceCounts } from '../../plot-engine/core/rowKernels.js';
import { promptGpuSignal } from '../../plot-engine-webgpu/core/gpuWork.js';
import type { CellRows } from '../../m-scatter/core/heatmap.js';
import type { ScatterGpuSelectionColumn } from './gpuSelection.js';

/** Rows of a workgroup, and of what goes to the GPU at once, so that it can show frames in between. */
const GROUP_ROWS = 2_048;
const STEP_ROWS = 2 ** 24;
const PARAMS_BYTES = 48;
const PARAMS_STRIDE = 256;
const MIN_NORMAL = 2 ** -126;
/** With more cells than this, reading them back takes longer than counting on the processor. */
const MAX_CELLS = 2 ** 18;
/** Rows that are too close to the edge of a cell for 32 bits. The page decides about them. */
const MAX_CLOSE_ROWS = 2 ** 18;
/** For each cell: all rows, the selected ones, the last one plus one, and the first ones as their complement. */
const CELL_WORDS = 3 + FIRST_ROWS;

const SHADER = /* wgsl */ `
struct Axis {
  count: u32,
  mode: u32,
  // Cells per unit, to guess where a value is.
  density: f32,
  // Values that are closer than this to an edge can be in the cell next to it. Negative when all are exact.
  margin: f32,
};
struct Params {
  x: Axis,
  y: Axis,
  firstRow: u32,
  endRow: u32,
  hasSelection: u32,
  // The place of the rows that are too close to an edge, after their number.
  closeStart: u32,
};
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> xValues: array<u32>;
@group(0) @binding(2) var<storage, read> yValues: array<u32>;
@group(0) @binding(3) var<storage, read> visible: array<u32>;
// One bit per row, or per cell for markRows.
@group(0) @binding(4) var<storage, read> selected: array<u32>;
// Where the columns start and the last one ends, then the same for the lines.
@group(0) @binding(5) var<storage, read> starts: array<f32>;
// The cells or one bit per row, then how many rows are too close to an edge, and these rows.
@group(0) @binding(6) var<storage, read_write> found: array<atomic<u32>>;

const NONE = 0xffffffffu;
const CLOSE = 0xfffffffeu;

fn isMarked(word: u32, row: u32) -> bool {
  return (word & (1u << (row & 31u))) != 0u;
}

fn findBin(value: f32, axis: Axis, first: u32) -> u32 {
  let last = first + axis.count;
  if (axis.margin >= 0.0) {
    if (value < starts[first] - axis.margin || value > starts[last] + axis.margin) { return NONE; }
  } else if (!(value >= starts[first] && value < starts[last])) { return NONE; }
  var bin = min(u32(max((value - starts[first]) * axis.density, 0.0)), axis.count - 1u);
  while (bin > 0u && value < starts[first + bin]) { bin -= 1u; }
  while (bin + 1u < axis.count && value >= starts[first + bin + 1u]) { bin += 1u; }
  if (min(abs(value - starts[first + bin]), abs(value - starts[first + bin + 1u])) <= axis.margin) { return CLOSE; }
  return bin;
}

fn readWord(word: u32, row: u32, mode: u32) -> f32 {
  if (mode == 3u) { return f32(row); }
  if (mode == 1u) { return f32((word >> ((row & 3u) * 8u)) & 0xffu); }
  if (mode == 2u) { return f32((word >> ((row & 1u) * 16u)) & 0xffffu); }
  return bitcast<f32>(word);
}

// Shaders may assume that values are finite.
fn isFinite(word: u32, mode: u32) -> bool {
  return mode != 0u || (word & 0x7f800000u) != 0x7f800000u;
}

// They may also take these values for zero.
fn isTiny(word: u32, mode: u32) -> bool {
  return mode == 0u && (word & 0x7f800000u) == 0u && (word & 0x7fffffu) != 0u;
}

// Row numbers need no word. Their buffer is the one of Y, which can have fewer words.
fn getXWord(row: u32) -> u32 {
  if (params.x.mode == 3u) { return 0u; }
  return xValues[row >> select(params.x.mode, 3u - params.x.mode, params.x.mode > 0u)];
}

// Rows that are too close to an edge go to the list.
fn findCell(row: u32) -> u32 {
  let xWord = getXWord(row);
  let yWord = yValues[row >> select(params.y.mode, 3u - params.y.mode, params.y.mode > 0u)];
  if (!isFinite(xWord, params.x.mode) || !isFinite(yWord, params.y.mode)) { return NONE; }
  let column = findBin(readWord(xWord, row, params.x.mode), params.x, 0u);
  if (column == NONE) { return NONE; }
  let line = findBin(readWord(yWord, row, params.y.mode), params.y, params.x.count + 1u);
  if (line == NONE) { return NONE; }
  if (column == CLOSE || line == CLOSE || isTiny(xWord, params.x.mode) || isTiny(yWord, params.y.mode)) {
    let index = atomicAdd(&found[params.closeStart - 1u], 1u);
    if (index < ${MAX_CLOSE_ROWS}u) { atomicStore(&found[params.closeStart + index], row); }
    return NONE;
  }
  return line * params.x.count + column;
}

@compute @workgroup_size(${GROUP_ROWS / 32})
fn markRows(@builtin(global_invocation_id) invocation: vec3u) {
  let start = params.firstRow + invocation.x * 32u;
  var bits = 0u;
  for (var row = start; row < min(start + 32u, params.endRow); row += 1u) {
    let cell = findCell(row);
    if (cell != NONE && isMarked(selected[cell >> 5u], cell)) { bits |= 1u << (row & 31u); }
  }
  if (bits != 0u) { atomicStore(&found[start >> 5u], bits); }
}

@compute @workgroup_size(256)
fn countRows(@builtin(workgroup_id) block: vec3u, @builtin(local_invocation_index) local: u32) {
  let start = params.firstRow + block.x * ${GROUP_ROWS}u + local * ${GROUP_ROWS / 256}u;
  let cellCount = params.x.count * params.y.count;
  for (var row = start; row < min(start + ${GROUP_ROWS / 256}u, params.endRow); row += 1u) {
    if (!isMarked(visible[row >> 5u], row)) { continue; }
    let cell = findCell(row);
    if (cell == NONE) { continue; }
    atomicAdd(&found[cell], 1u);
    if (params.hasSelection != 0u && isMarked(selected[row >> 5u], row)) { atomicAdd(&found[cellCount + cell], 1u); }
    if (atomicLoad(&found[cellCount * 2u + cell]) <= row) { atomicMax(&found[cellCount * 2u + cell], row + 1u); }
    // Each place keeps the lower row and hands the other one on to the next place.
    var rest = ~row;
    if (atomicLoad(&found[cellCount * ${CELL_WORDS - 1}u + cell]) >= rest) { continue; }
    for (var place = 3u; place < ${CELL_WORDS}u && rest != 0u; place += 1u) {
      rest = min(rest, atomicMax(&found[cellCount * place + cell], rest));
    }
  }
}
`;

type GpuColumn = ScatterGpuSelectionColumn & { readonly values?: ArrayLike<number> };

export interface HeatmapGpuRows {
  /** The rows that can be in view. */
  readonly end: number;
  /** Null without a selection. */
  readonly selected: GPUBuffer | null;
  readonly start: number;
  readonly visible: GPUBuffer;
  readonly x: GpuColumn;
  readonly y: GpuColumn;
}

type EntryPoint = 'countRows' | 'markRows';
const pipelines = new WeakMap<GPUDevice, Record<EntryPoint, Promise<GPUComputePipeline>>>();

function getPipeline(device: GPUDevice, entryPoint: EntryPoint): Promise<GPUComputePipeline> {
  let known = pipelines.get(device);
  if (known === undefined) {
    const module = device.createShaderModule({ code: SHADER, label: 'm-scatter-webgpu/heatmap' });
    const create = (name: EntryPoint) => device.createComputePipelineAsync({
      compute: { entryPoint: name, module }, label: `m-scatter-webgpu/heatmap-${name}`, layout: 'auto',
    });
    // Whoever counts cells may select some next.
    known = { countRows: create('countRows'), markRows: create('markRows') };
    known.markRows.catch(() => undefined);
    pipelines.set(device, known);
  }
  return known[entryPoint];
}

/** Where the bins of an axis start in the numbers that the GPU has. */
function encodeStarts(starts: Float64Array, { encoding: { offset, scale }, storageMode, values }: GpuColumn) {
  const isWhole = storageMode === 1 || storageMode === 2;
  const isExact = isWhole || (storageMode === 0 && values instanceof Float32Array && offset === 0 && scale === 1);
  const encoded = starts.map((start) => isWhole ? roundUpToFloat(Math.ceil(start) - offset) : isExact ? roundUpToFloat(start) : (start - offset) / scale);
  const [first, last] = [encoded[0]!, encoded.at(-1)!];
  // Shaders may take numbers below the smallest normal one for zero.
  const isNormal = encoded.every((start) => start === 0 || Math.abs(start) >= MIN_NORMAL);
  return {
    density: (starts.length - 1) / (last - first), encoded,
    // The stored values and these starts are rounded, by at most half a step each.
    margin: isExact && isNormal ? -1 : Math.max(Math.abs(first), Math.abs(last), 1e-30) * 2 ** -22,
    mode: storageMode,
  };
}

type CellWork = Omit<HeatmapGpuRows, 'visible' | 'selected'> & {
  readonly entryPoint: EntryPoint;
  readonly foundWords: number;
  /** A shader has only the buffers that it uses. */
  readonly selected: GPUBuffer | Uint32Array<ArrayBuffer>;
  readonly hasSelection?: boolean;
  readonly visible?: GPUBuffer;
};

/** Gives the words that a shader has found, without the number of close rows. Null when this device or these columns cannot tell. */
async function runOnCells(
  device: GPUDevice, grid: HeatmapGrid, { end, entryPoint, foundWords, hasSelection = false, selected, start, visible, x, y }: CellWork,
  isCurrent: () => boolean,
): Promise<{ closeRows: Uint32Array; words: Uint32Array } | null> {
  const [xStarts, yStarts] = [findBinStarts(grid.xRange, grid.xBinCount), findBinStarts(grid.yRange, grid.yBinCount)];
  const closeStart = foundWords + 1;
  if (
    grid.xBinCount * grid.yBinCount > MAX_CELLS || xStarts === null || yStarts === null || x.storageMode === 4 ||
    (closeStart + MAX_CLOSE_ROWS) * 4 > device.limits.maxStorageBufferBindingSize
  ) return null;
  const pipeline = await getPipeline(device, entryPoint);
  if (!isCurrent()) return null;

  const axes = [encodeStarts(xStarts, x), encodeStarts(yStarts, y)] as const;
  if (!axes.every(({ density }) => density > 0 && density < Number.MAX_VALUE)) return null;
  const stepCount = Math.max(1, Math.ceil((end - start) / STEP_ROWS));
  const params = new Uint32Array(stepCount * PARAMS_STRIDE / 4);
  const floats = new Float32Array(params.buffer);
  for (let step = 0; step < stepCount; step += 1) {
    const at = step * PARAMS_STRIDE / 4;
    axes.forEach(({ density, encoded, margin, mode }, axis) => {
      params.set([encoded.length - 1, mode], at + axis * 4);
      floats.set([density, margin], at + axis * 4 + 2);
    });
    const firstRow = start + step * STEP_ROWS;
    params.set([firstRow, Math.min(end, firstRow + STEP_ROWS), Number(hasSelection), closeStart], at + 8);
  }

  const buffers: GPUBuffer[] = [];
  const createBuffer = (label: string, size: number, usage: number, data?: ArrayBufferView<ArrayBuffer>) => {
    const buffer = device.createBuffer({ label: `m-scatter-webgpu/heatmap-${label}`, size, usage: usage | GPUBufferUsage.COPY_DST });
    if (data !== undefined) device.queue.writeBuffer(buffer, 0, data);
    buffers.push(buffer);
    return buffer;
  };
  const { COPY_SRC, MAP_READ, STORAGE, UNIFORM } = GPUBufferUsage;
  try {
    const starts = Float32Array.of(...axes[0].encoded, ...axes[1].encoded);
    const paramsBuffer = createBuffer('params', params.byteLength, UNIFORM, params);
    const startsBuffer = createBuffer('starts', starts.byteLength, STORAGE, starts);
    const selectedBuffer = selected instanceof Uint32Array ? createBuffer('marks', selected.byteLength, STORAGE, selected) : selected;
    const found = createBuffer('found', (closeStart + MAX_CLOSE_ROWS) * 4, STORAGE | COPY_SRC);
    for (let step = 0; step < stepCount; step += 1) {
      const encoder = device.createCommandEncoder({ label: 'm-scatter-webgpu/heatmap' });
      const pass = encoder.beginComputePass({ label: `m-scatter-webgpu/heatmap-${entryPoint}` });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, device.createBindGroup({
        entries: [
          { buffer: paramsBuffer, offset: step * PARAMS_STRIDE, size: PARAMS_BYTES }, { buffer: x.buffer }, { buffer: y.buffer },
          visible && { buffer: visible }, { buffer: selectedBuffer }, { buffer: startsBuffer }, { buffer: found },
        ].flatMap((resource, binding) => resource === undefined ? [] : [{ binding, resource }]),
        layout: pipeline.getBindGroupLayout(0),
      }));
      pass.dispatchWorkgroups(Math.ceil((Math.min(end, start + (step + 1) * STEP_ROWS) - start - step * STEP_ROWS) / GROUP_ROWS));
      pass.end();
      device.queue.submit([encoder.finish()]);
    }
    const readBack = async (from: number, words: number): Promise<Uint32Array> => {
      const target = createBuffer('readback', words * 4, MAP_READ);
      const encoder = device.createCommandEncoder({ label: 'm-scatter-webgpu/heatmap-readback' });
      encoder.copyBufferToBuffer(found, from * 4, target, 0, words * 4);
      device.queue.submit([encoder.finish()]);
      await promptGpuSignal(device.queue, target.mapAsync(GPUMapMode.READ));
      return new Uint32Array(target.getMappedRange()).slice();
    };
    const words = await readBack(0, closeStart);
    const closeCount = words[foundWords]!;
    if (closeCount > MAX_CLOSE_ROWS) return null;
    return { closeRows: closeCount === 0 ? new Uint32Array(0) : await readBack(closeStart, closeCount), words: words.subarray(0, foundWords) };
  } finally {
    for (const buffer of buffers) buffer.destroy();
  }
}

/** Counts the rows of each cell on the GPU. Null when this device or these columns cannot tell. */
export async function countHeatmapWithGpu(
  device: GPUDevice, grid: HeatmapGrid, { selected, visible, ...rows }: HeatmapGpuRows, isCurrent: () => boolean,
): Promise<FoundHeatmapRows | null> {
  const cellCount = grid.xBinCount * grid.yBinCount;
  const found = await runOnCells(device, grid, {
    ...rows, entryPoint: 'countRows', foundWords: cellCount * CELL_WORDS, hasSelection: selected !== null, selected: selected ?? visible, visible,
  }, isCurrent);
  if (found === null) return null;
  const { closeRows, words } = found;
  const { counts, firstRows, lastRows } = createPlaceCounts(cellCount);
  counts.set(words.subarray(0, cellCount));
  for (let cell = 0; cell < cellCount; cell += 1) {
    const count = Math.min(FIRST_ROWS, counts[cell]!);
    if (count > 0) lastRows[cell] = words[cellCount * 2 + cell]! - 1;
    for (let place = 0; place < count; place += 1) firstRows[cell * FIRST_ROWS + place] = ~words[cellCount * (3 + place) + cell]!;
  }
  return { closeRows, counts, firstRows, lastRows, selectedCounts: words.slice(cellCount, cellCount * 2) };
}

/** Finds all rows in the marked cells, whether a chart shows them or not. */
export async function findCellRowsWithGpu(
  device: GPUDevice, grid: HeatmapGrid, isMarked: Uint8Array,
  { end, rowCount, start, x, y }: Pick<HeatmapGpuRows, 'end' | 'start' | 'x' | 'y'> & { readonly rowCount: number }, isCurrent: () => boolean,
): Promise<CellRows | null> {
  const marks = new Uint32Array(Math.ceil(isMarked.length / 32));
  isMarked.forEach((marked, cell) => { marks[cell >>> 5]! |= marked << (cell & 31); });
  const found = await runOnCells(device, grid, {
    end, entryPoint: 'markRows', foundWords: Math.ceil(rowCount / 32), selected: marks, start: start - start % 32, x, y,
  }, isCurrent);
  return found && { closeRows: found.closeRows, rows: found.words };
}
