import { findCellStarts, getPickDepth, MAX_PER_CELL, type BubbleQuery, type FoundBubbles } from '../../m-scatter/core/bubbles.js';
import { getNext, roundUpToFloat } from '../../plot-engine/core/numberSteps.js';
import { promptGpuSignal } from '../../plot-engine-webgpu/core/gpuWork.js';
import type { ScatterGpuSelectionColumn } from './gpuSelection.js';

/** Rows and slots of a workgroup, and the rows that go to the GPU at once, so that it can show frames in between. */
const GROUP_ROWS = 8_192;
const GROUP_SLOTS = 4_096;
const STEP_ROWS = 2 ** 24;
const PARAMS_BYTES = 80;
const PARAMS_STRIDE = 256;
/** The place of `ranks` in the parameters. */
const RANKS_WORD = 17;
/** The words of a table slot: the first row as its complement, and the number of rows. */
const SLOT_WORDS = 2;
/** With twice as many slots, the GPU takes longer for each row, as its caches are too small. 128 MB, which every device allows. */
const MAX_SLOTS = 2 ** 24;
/** A table that is fuller than this has long ways to the next free slot. */
const FILL = 0.6;
const MAX_PROBES = 512;
/** The words of a bubble: the first row as its complement, and the numbers of its rows and of the selected ones. */
const BUBBLE_WORDS = 3;
const PARTS = 2 ** 32;
/** The words of `stats`: all places, whether some rows are out of view, how often the table was full, and the places of each rank. */
const STATS_WORDS = 3 + MAX_PER_CELL;

/**
 * Counts the rows of each place in a hash table. A table for all rows would need more memory than there is, and the
 * GPU is faster with a small one. So each pass over the rows only takes the places whose hash is within one part of all
 * numbers, and hands its best bubbles of each cell on to the next one.
 */
const SHADER = /* wgsl */ `
override xMode: u32;
override yMode: u32;

struct Params {
  xStart: u32,
  xEnd: u32,
  columnCount: u32,
  xDensity: f32,
  xOrigin: f32,
  yStart: u32,
  yEnd: u32,
  lineCount: u32,
  yDensity: f32,
  yOrigin: f32,
  firstRow: u32,
  endRow: u32,
  firstPart: u32,
  // The number of parts minus one.
  partSpan: u32,
  slotMask: u32,
  hasSelection: u32,
  limit: u32,
  ranks: u32,
};
struct Stats {
  total: atomic<u32>,
  isCut: atomic<u32>,
  failed: atomic<u32>,
  ranks: array<atomic<u32>, ${MAX_PER_CELL}>,
};
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> xValues: array<u32>;
@group(0) @binding(2) var<storage, read> yValues: array<u32>;
@group(0) @binding(3) var<storage, read> visible: array<u32>;
@group(0) @binding(4) var<storage, read> selected: array<u32>;
@group(0) @binding(5) var<storage, read_write> stats: Stats;
// Where the columns start, then where the lines start.
@group(0) @binding(6) var<storage, read> starts: array<u32>;

@group(1) @binding(0) var<storage, read_write> table: array<atomic<u32>>;
@group(1) @binding(1) var<storage, read_write> selectedCounts: array<atomic<u32>>;
// The same buffers after all rows are in them.
@group(1) @binding(2) var<storage, read> places: array<u32>;
@group(1) @binding(3) var<storage, read> selectedPlaces: array<u32>;
@group(1) @binding(4) var<storage, read_write> list: array<u32>;
// The slots of the best places of each cell plus one, by rank.
@group(1) @binding(5) var<storage, read_write> best: array<atomic<u32>>;
// The best bubbles of each cell from all passes until now, by rank.
@group(1) @binding(6) var<storage, read_write> picked: array<u32>;
@group(1) @binding(7) var<storage, read> known: array<u32>;

// Whole numbers in the order of the values, and equal only for equal ones. -0 is the same place as 0.
fn toCode(word: u32) -> u32 {
  let bits = select(word, 0u, word == 0x80000000u);
  return select(bits | 0x80000000u, ~bits, (bits >> 31u) == 1u);
}

fn toCodes(words: vec4u) -> vec4u {
  let bits = select(words, vec4u(0u), words == vec4u(0x80000000u));
  return select(bits | vec4u(0x80000000u), ~bits, (bits >> vec4u(31u)) == vec4u(1u));
}

fn toValue(code: u32, mode: u32) -> f32 {
  if (mode != 0u) { return f32(code); }
  return bitcast<f32>(select(~code, code & 0x7fffffffu, (code >> 31u) == 1u));
}

fn getX(row: u32) -> u32 {
  if (xMode == 3u) { return row; }
  if (xMode == 1u) { return (xValues[row >> 2u] >> ((row & 3u) * 8u)) & 0xffu; }
  if (xMode == 2u) { return (xValues[row >> 1u] >> ((row & 1u) * 16u)) & 0xffffu; }
  return toCode(xValues[row]);
}

fn getY(row: u32) -> u32 {
  if (yMode == 1u) { return (yValues[row >> 2u] >> ((row & 3u) * 8u)) & 0xffu; }
  if (yMode == 2u) { return (yValues[row >> 1u] >> ((row & 1u) * 16u)) & 0xffffu; }
  return toCode(yValues[row]);
}

fn unpackBytes(word: u32) -> vec4u {
  return (vec4u(word) >> vec4u(0u, 8u, 16u, 24u)) & vec4u(0xffu);
}

fn unpackShorts(left: u32, right: u32) -> vec4u {
  return vec4u(left & 0xffffu, left >> 16u, right & 0xffffu, right >> 16u);
}

// Four rows, of which the last one repeats where the buffer can end.
fn getNextRows(row: u32) -> vec4u {
  return min(row + vec4u(0u, 1u, 2u, 3u), vec4u(params.endRow - 1u));
}

// The codes of four rows.
fn getXs(row: u32) -> vec4u {
  let rows = getNextRows(row);
  if (xMode == 3u) { return row + vec4u(0u, 1u, 2u, 3u); }
  if (xMode == 1u) { return unpackBytes(xValues[row >> 2u]); }
  if (xMode == 2u) { return unpackShorts(xValues[row >> 1u], xValues[rows.z >> 1u]); }
  return toCodes(vec4u(xValues[row], xValues[rows.y], xValues[rows.z], xValues[rows.w]));
}

fn getYs(row: u32) -> vec4u {
  let rows = getNextRows(row);
  if (yMode == 1u) { return unpackBytes(yValues[row >> 2u]); }
  if (yMode == 2u) { return unpackShorts(yValues[row >> 1u], yValues[rows.z >> 1u]); }
  return toCodes(vec4u(yValues[row], yValues[rows.y], yValues[rows.z], yValues[rows.w]));
}

// Negative infinity, positive infinity, and what is not a number lie outside of these.
fn areFinite(codes: vec4u, mode: u32) -> vec4<bool> {
  return vec4<bool>(vec4u(mode)) | ((codes > vec4u(0x007fffffu)) & (codes < vec4u(0xff800000u)));
}

// The last steps of MurmurHash3, see bubblePlaces.ts.
fn mix(x: vec4u, y: vec4u) -> vec4u {
  var hash = x * 0x85ebca6bu;
  hash = (hash ^ (hash >> vec4u(15u)) ^ y) * 0xc2b2ae35u;
  hash = (hash ^ (hash >> vec4u(16u))) * 0x85ebca6bu;
  return hash ^ (hash >> vec4u(13u));
}

fn addRow(row: u32, isSelected: bool) {
  let x = getX(row);
  let y = getY(row);
  var slot = mix(vec4u(x), vec4u(y)).x & params.slotMask;
  for (var probe = 0u; probe < ${MAX_PROBES}u; ) {
    var owner = atomicLoad(&table[slot * ${SLOT_WORDS}u]);
    if (owner == 0u) {
      let claimed = atomicCompareExchangeWeak(&table[slot * ${SLOT_WORDS}u], 0u, ~row);
      // This can also fail without a reason.
      if (!claimed.exchanged && claimed.old_value == 0u) { continue; }
      owner = select(claimed.old_value, ~row, claimed.exchanged);
    }
    if (owner == ~row || (getX(~owner) == x && getY(~owner) == y)) {
      if (owner < ~row) { atomicMax(&table[slot * ${SLOT_WORDS}u], ~row); }
      atomicAdd(&table[slot * ${SLOT_WORDS}u + 1u], 1u);
      if (isSelected) { atomicAdd(&selectedCounts[slot], 1u); }
      return;
    }
    slot = (slot + 1u) & params.slotMask;
    probe += 1u;
  }
  atomicAdd(&stats.failed, 1u);
}

@compute @workgroup_size(${GROUP_ROWS / 32})
fn countRows(@builtin(global_invocation_id) invocation: vec3u) {
  let start = params.firstRow + invocation.x * 32u;
  if (start >= params.endRow || atomicLoad(&stats.failed) > 0u) { return; }
  var shown = visible[start >> 5u];
  if (params.endRow - start < 32u) { shown &= (1u << (params.endRow - start)) - 1u; }
  if (shown == 0u) { return; }
  var hits = 0u;
  var cut = 0u;
  for (var at = 0u; at < 32u; at += 4u) {
    if (((shown >> at) & 15u) == 0u) { continue; }
    let x = getXs(start + at);
    let y = getYs(start + at);
    let isPlace = areFinite(x, xMode) & areFinite(y, yMode);
    let isInside = (x >= vec4u(params.xStart)) & (x < vec4u(params.xEnd)) & (y >= vec4u(params.yStart)) & (y < vec4u(params.yEnd));
    let isWanted = mix(x, y) * 0x9e3779b1u - params.firstPart <= vec4u(params.partSpan);
    hits |= dot(select(vec4u(0u), vec4u(1u, 2u, 4u, 8u), isPlace & isInside & isWanted), vec4u(1u)) << at;
    cut |= dot(select(vec4u(0u), vec4u(1u, 2u, 4u, 8u), isPlace & !isInside), vec4u(1u)) << at;
  }
  if ((cut & shown) != 0u && atomicLoad(&stats.isCut) == 0u) { atomicStore(&stats.isCut, 1u); }
  var chosen = 0u;
  if (params.hasSelection != 0u) { chosen = selected[start >> 5u]; }
  for (hits &= shown; hits != 0u; hits &= hits - 1u) { addRow(start + firstTrailingBit(hits), (chosen & hits & (~hits + 1u)) != 0u); }
}

fn getSelected(slot: u32) -> u32 {
  if (params.hasSelection == 0u) { return 0u; }
  return selectedPlaces[slot];
}

// Counts the places of the table, and lists them as long as there are few.
@compute @workgroup_size(256)
fn listPlaces(@builtin(global_invocation_id) invocation: vec3u) {
  let start = invocation.x * ${GROUP_SLOTS / 256}u;
  let end = min(start + ${GROUP_SLOTS / 256}u, params.slotMask + 1u);
  var count = 0u;
  for (var slot = start; slot < end; slot += 1u) { count += u32(places[slot * ${SLOT_WORDS}u] != 0u); }
  if (count == 0u) { return; }
  var at = atomicAdd(&stats.total, count);
  for (var slot = start; slot < end && at < params.limit; slot += 1u) {
    if (places[slot * ${SLOT_WORDS}u] == 0u) { continue; }
    list[at * ${BUBBLE_WORDS}u] = places[slot * ${SLOT_WORDS}u];
    list[at * ${BUBBLE_WORDS}u + 1u] = places[slot * ${SLOT_WORDS}u + 1u];
    list[at * ${BUBBLE_WORDS}u + 2u] = getSelected(slot);
    at += 1u;
  }
}

// The one with more rows comes first, and then the one that starts later. Smaller complements belong to later rows.
fn isBefore(count: u32, owner: u32, otherCount: u32, otherOwner: u32) -> bool {
  return count > otherCount || (count == otherCount && owner < otherOwner);
}

fn findStart(code: u32, value: f32, density: f32, origin: f32, first: u32, count: u32) -> u32 {
  var bin = min(u32(max((value - origin) * density, 0.0)), count - 1u);
  while (bin > 0u && code < starts[first + bin]) { bin -= 1u; }
  while (bin + 1u < count && code >= starts[first + bin + 1u]) { bin += 1u; }
  return bin;
}

@compute @workgroup_size(256)
fn pickPlaces(@builtin(global_invocation_id) invocation: vec3u) {
  let start = invocation.x * ${GROUP_SLOTS / 256}u;
  let cellCount = params.columnCount * params.lineCount;
  let planeCells = cellCount * (1u + params.hasSelection);
  for (var slot = start; slot < min(start + ${GROUP_SLOTS / 256}u, params.slotMask + 1u); slot += 1u) {
    let owner = places[slot * ${SLOT_WORDS}u];
    if (owner == 0u) { continue; }
    let count = places[slot * ${SLOT_WORDS}u + 1u];
    let x = getX(~owner);
    let y = getY(~owner);
    let column = findStart(x, toValue(x, xMode), params.xDensity, params.xOrigin, 0u, params.columnCount);
    let line = findStart(y, toValue(y, yMode), params.yDensity, params.yOrigin, params.columnCount, params.lineCount);
    var cell = column * params.lineCount + line;
    // Selected places have cells of their own.
    if (getSelected(slot) > 0u) { cell += cellCount; }
    let last = (planeCells * (params.ranks - 1u) + cell) * ${BUBBLE_WORDS}u;
    if (known[last] != 0u && !isBefore(count, owner, known[last + 1u], known[last])) { continue; }
    // Each rank keeps the better place and hands the other one on to the next rank.
    var mine = slot + 1u;
    for (var rank = 0u; rank < params.ranks && mine != 0u; rank += 1u) {
      let at = planeCells * rank + cell;
      loop {
        let other = atomicLoad(&best[at]);
        if (other != 0u && !isBefore(
          places[(mine - 1u) * ${SLOT_WORDS}u + 1u], places[(mine - 1u) * ${SLOT_WORDS}u],
          places[(other - 1u) * ${SLOT_WORDS}u + 1u], places[(other - 1u) * ${SLOT_WORDS}u],
        )) { break; }
        if (atomicCompareExchangeWeak(&best[at], other, mine).exchanged) {
          mine = other;
          break;
        }
      }
    }
  }
}

@compute @workgroup_size(256)
fn mergePlaces(@builtin(global_invocation_id) invocation: vec3u) {
  let cell = invocation.x;
  let planeCells = params.columnCount * params.lineCount * (1u + params.hasSelection);
  if (cell >= planeCells) { return; }
  for (var place = 0u; place < params.ranks; place += 1u) {
    let slot = atomicLoad(&best[planeCells * place + cell]);
    if (slot == 0u) { return; }
    var mine = vec3u(places[(slot - 1u) * ${SLOT_WORDS}u], places[(slot - 1u) * ${SLOT_WORDS}u + 1u], getSelected(slot - 1u));
    for (var rank = place; rank < params.ranks; rank += 1u) {
      let at = (planeCells * rank + cell) * ${BUBBLE_WORDS}u;
      let other = vec3u(picked[at], picked[at + 1u], picked[at + 2u]);
      if (other.x != 0u && !isBefore(mine.y, mine.x, other.y, other.x)) { continue; }
      picked[at] = mine.x;
      picked[at + 1u] = mine.y;
      picked[at + 2u] = mine.z;
      mine = other;
      if (other.x == 0u) {
        atomicAdd(&stats.ranks[rank], 1u);
        break;
      }
    }
  }
}
`;

type EntryPoint = 'countRows' | 'listPlaces' | 'mergePlaces' | 'pickPlaces';
/** The bindings that each shader uses. */
const BINDINGS: Record<EntryPoint, readonly [readonly number[], readonly number[]]> = {
  countRows: [[0, 1, 2, 3, 4, 5], [0, 1]],
  listPlaces: [[0, 5], [2, 3, 4]],
  mergePlaces: [[0, 5], [2, 3, 5, 6]],
  pickPlaces: [[0, 1, 2, 6], [2, 3, 5, 7]],
};

const pipelines = new WeakMap<GPUDevice, Map<string, Promise<Record<EntryPoint, GPUComputePipeline>>>>();

function getPipelines(device: GPUDevice, xMode: number, yMode: number): Promise<Record<EntryPoint, GPUComputePipeline>> {
  let all = pipelines.get(device);
  if (all === undefined) pipelines.set(device, all = new Map());
  const key = `${xMode} ${yMode}`;
  let known = all.get(key);
  if (known === undefined) {
    const module = device.createShaderModule({ code: SHADER, label: 'm-scatter-webgpu/bubbles' });
    known = Promise.all((Object.keys(BINDINGS) as EntryPoint[]).map(async (entryPoint) => [entryPoint, await device.createComputePipelineAsync({
      compute: { constants: entryPoint === 'countRows' || entryPoint === 'pickPlaces' ? { xMode, yMode } : {}, entryPoint, module },
      label: `m-scatter-webgpu/bubbles-${entryPoint}`, layout: 'auto',
    })] as const)).then((entries) => Object.fromEntries(entries) as Record<EntryPoint, GPUComputePipeline>);
    all.set(key, known);
  }
  return known;
}

type GpuColumn = ScatterGpuSelectionColumn & { readonly values?: ArrayLike<number> };

export interface BubbleGpuRows {
  /** Null without a selection. */
  readonly selected: GPUBuffer | null;
  readonly visible: GPUBuffer;
  readonly x: GpuColumn;
  readonly y: GpuColumn;
}

/** Whether the GPU has the same numbers as the page. Without that, different places could look equal. */
const isExact = ({ encoding: { offset, scale }, storageMode, values }: GpuColumn): boolean =>
  storageMode === 1 || storageMode === 2 || storageMode === 3 ||
  (storageMode === 0 && values instanceof Float32Array && offset === 0 && scale === 1);

const word = new Uint32Array(1);
const float = new Float32Array(word.buffer);

/** The code of the first stored number from `value` on, like `toCode` in the shader. */
function toCode(value: number, { encoding: { offset }, storageMode }: GpuColumn): number {
  if (storageMode !== 0) return Math.min(0xffff_ffff, Math.max(0, Math.ceil(value) - offset));
  float[0] = roundUpToFloat(value) + 0;
  return (word[0]! >>> 31 === 1 ? ~word[0]! : word[0]! | 0x8000_0000) >>> 0;
}

/**
 * Finds the bubbles of a view on the GPU. Null when this device or these columns cannot tell. `isCut` tells whether
 * rows are left out that are not in view.
 */
export async function countBubblesWithGpu(
  device: GPUDevice, query: BubbleQuery, { selected, visible, x, y }: BubbleGpuRows, isCurrent: () => boolean, maxSlots = MAX_SLOTS,
): Promise<(FoundBubbles & { readonly isCut: boolean }) | null> {
  const { bounds, grid, limit, rowEstimate, start = 0, x: { length: end } } = query;
  const rowCount = end - start;
  if (!isExact(x) || !isExact(y)) return null;
  const cellStarts = grid && findCellStarts(grid, query.x, query.yValues);
  if (grid !== null && cellStarts === null) return null;
  const cellCount = grid === null ? 0 : grid.columnCount * grid.lineCount * (selected === null ? 1 : 2);
  const [columns, lines] = cellStarts === null ? [new Float64Array(1), new Float64Array(1)] : [cellStarts.x, cellStarts.y];
  const toAxis = (starts: Float64Array, column: GpuColumn) => ({
    codes: Uint32Array.from(starts, (start) => toCode(start, column)),
    density: starts.length < 2 ? 0 : (starts.length - 1) / (starts.at(-1)! - starts[0]!),
    origin: column.storageMode === 0 ? roundUpToFloat(starts[0]!) : starts[0]! - column.encoding.offset,
  });
  const [xAxis, yAxis] = [toAxis(columns, x), toAxis(lines, y)];
  if (![xAxis, yAxis].every(({ density, origin }) => density < Number.MAX_VALUE && Math.abs(origin) < Number.MAX_VALUE)) return null;

  const { COPY_DST, COPY_SRC, MAP_READ, STORAGE, UNIFORM } = GPUBufferUsage;
  const { maxStorageBufferBindingSize } = device.limits;
  const slotCount = Math.min(
    maxSlots, 2 ** Math.floor(Math.log2(maxStorageBufferBindingSize / (SLOT_WORDS * 4))), 2 ** Math.max(12, Math.ceil(Math.log2(rowEstimate / FILL))),
  );
  const pickedBytes = Math.max(1, cellCount * MAX_PER_CELL) * BUBBLE_WORDS * 4;
  const listBytes = Math.min(limit, rowCount) * BUBBLE_WORDS * 4;
  if (Math.max(pickedBytes, listBytes) > maxStorageBufferBindingSize) return null;
  const pipelinesByName = await getPipelines(device, x.storageMode, y.storageMode);
  if (!isCurrent()) return null;

  const buffers: GPUBuffer[] = [];
  const createBuffer = (label: string, size: number, usage: number) => {
    const buffer = device.createBuffer({ label: `m-scatter-webgpu/bubbles-${label}`, size: Math.max(4, size), usage });
    buffers.push(buffer);
    return buffer;
  };
  try {
    const stepCount = Math.max(1, Math.ceil(rowCount / STEP_ROWS));
    const params = new Uint32Array(stepCount * PARAMS_STRIDE / 4);
    const floats = new Float32Array(params.buffer);
    const [xStart, yStart] = [toCode(bounds.xMin, x), toCode(bounds.yMin, y)];
    const [xEnd, yEnd] = [toCode(getNext(bounds.xMax), x), toCode(getNext(bounds.yMax), y)];
    const paramsBuffer = createBuffer('params', params.byteLength, UNIFORM | COPY_DST);
    const startsBuffer = createBuffer('starts', (columns.length + lines.length) * 4, STORAGE | COPY_DST);
    device.queue.writeBuffer(startsBuffer, 0, xAxis.codes);
    device.queue.writeBuffer(startsBuffer, columns.length * 4, yAxis.codes);
    const table = createBuffer('table', slotCount * SLOT_WORDS * 4, STORAGE | COPY_DST);
    const selectedCounts = createBuffer('selected-counts', selected === null ? 0 : slotCount * 4, STORAGE | COPY_DST);
    const stats = createBuffer('stats', STATS_WORDS * 4, STORAGE | COPY_DST | COPY_SRC);
    const statsReadback = createBuffer('stats-readback', STATS_WORDS * 4, MAP_READ | COPY_DST);
    const list = createBuffer('list', listBytes, STORAGE | COPY_SRC);
    const best = createBuffer('best', cellCount * MAX_PER_CELL * 4, STORAGE | COPY_DST);
    const picked = createBuffer('picked', pickedBytes, STORAGE | COPY_SRC);
    const resources: readonly (readonly GPUBuffer[])[] = [
      [paramsBuffer, x.buffer, y.buffer, visible, selected ?? visible, stats, startsBuffer],
      [table, selectedCounts, table, selectedCounts, list, best, picked, picked],
    ];
    const run = (encoder: GPUCommandEncoder, entryPoint: EntryPoint, invocations: number, step = 0) => {
      const pipeline = pipelinesByName[entryPoint];
      const pass = encoder.beginComputePass({ label: `m-scatter-webgpu/bubbles-${entryPoint}` });
      pass.setPipeline(pipeline);
      BINDINGS[entryPoint].forEach((bindings, group) => pass.setBindGroup(group, device.createBindGroup({
        entries: bindings.map((binding) => {
          const buffer = resources[group]![binding]!;
          return { binding, resource: buffer === paramsBuffer ? { buffer, offset: step * PARAMS_STRIDE, size: PARAMS_BYTES } : { buffer } };
        }),
        layout: pipeline.getBindGroupLayout(group),
      })));
      pass.dispatchWorkgroups(Math.ceil(invocations / 256));
      pass.end();
    };
    const readBack = async (buffer: GPUBuffer, words: number): Promise<Uint32Array> => {
      const target = createBuffer('readback', words * 4, MAP_READ | COPY_DST);
      const encoder = device.createCommandEncoder({ label: 'm-scatter-webgpu/bubbles-readback' });
      encoder.copyBufferToBuffer(buffer, 0, target, 0, words * 4);
      device.queue.submit([encoder.finish()]);
      await promptGpuSignal(device.queue, target.mapAsync(GPUMapMode.READ));
      return new Uint32Array(target.getMappedRange());
    };

    let total = 0;
    let isCut = false;
    let ranks = MAX_PER_CELL;
    let span = Math.min(PARTS, Math.ceil(PARTS * FILL * slotCount / Math.max(1, rowEstimate)));
    for (let first = 0; first < PARTS;) {
      span = Math.min(span, PARTS - first);
      for (let step = 0; step < stepCount; step += 1) {
        const at = step * PARAMS_STRIDE / 4;
        params.set([
          xStart, xEnd, columns.length, 0, 0, yStart, yEnd, lines.length, 0, 0,
          start + step * STEP_ROWS, Math.min(end, start + (step + 1) * STEP_ROWS), first, span - 1, slotCount - 1, Number(selected !== null), limit, ranks,
        ], at);
        floats.set([xAxis.density, xAxis.origin], at + 3);
        floats.set([yAxis.density, yAxis.origin], at + 8);
      }
      device.queue.writeBuffer(paramsBuffer, 0, params);
      for (let step = 0; step < stepCount; step += 1) {
        const encoder = device.createCommandEncoder({ label: 'm-scatter-webgpu/bubbles' });
        if (step === 0) {
          encoder.clearBuffer(table);
          encoder.clearBuffer(selectedCounts);
        }
        run(encoder, 'countRows', (Math.min(rowCount, (step + 1) * STEP_ROWS) - step * STEP_ROWS) / 32, step);
        if (step === stepCount - 1) {
          run(encoder, 'listPlaces', slotCount * 256 / GROUP_SLOTS);
          encoder.copyBufferToBuffer(stats, 0, statsReadback, 0, STATS_WORDS * 4);
        }
        device.queue.submit([encoder.finish()]);
      }
      await promptGpuSignal(device.queue, statsReadback.mapAsync(GPUMapMode.READ));
      const [found, cut, failed, ...itemsByRank] = new Uint32Array(statsReadback.getMappedRange()).slice();
      statsReadback.unmap();
      if (!isCurrent()) return null;
      if (failed! > 0) {
        if (span === 1) return null;
        device.queue.writeBuffer(stats, 0, Uint32Array.of(total));
        device.queue.writeBuffer(stats, 8, Uint32Array.of(0));
        span = Math.ceil(span / 2);
        continue;
      }
      const density = (found! - total) / span;
      total = found!;
      isCut = cut! > 0;
      ranks = getPickDepth(itemsByRank, limit);
      first += span;
      if (grid === null && total > limit) break;
      if (grid !== null && (total > limit || first < PARTS)) {
        device.queue.writeBuffer(paramsBuffer, RANKS_WORD * 4, Uint32Array.of(ranks));
        const encoder = device.createCommandEncoder({ label: 'm-scatter-webgpu/bubbles' });
        encoder.clearBuffer(best);
        run(encoder, 'pickPlaces', slotCount * 256 / GROUP_SLOTS);
        run(encoder, 'mergePlaces', cellCount);
        device.queue.submit([encoder.finish()]);
      }
      span = Math.max(1, Math.floor(FILL * slotCount / Math.max(density, 1 / PARTS)));
    }

    if (total > limit && grid === null) return { counts: new Uint32Array(0), firstRows: new Uint32Array(0), isCut, selectedCounts: null, total };
    let words: Uint32Array;
    let items = total;
    if (total <= limit) words = await readBack(list, total * BUBBLE_WORDS);
    else {
      const depth = getPickDepth((await readBack(stats, STATS_WORDS)).subarray(3), limit);
      items = depth * cellCount;
      words = await readBack(picked, items * BUBBLE_WORDS);
    }
    if (!isCurrent()) return null;
    const columnsOfBubbles = Array.from({ length: BUBBLE_WORDS }, () => new Uint32Array(Math.min(limit, items))) as [Uint32Array, Uint32Array, Uint32Array];
    let count = 0;
    for (let item = 0; item < items && count < limit; item += 1) {
      const owner = words[item * BUBBLE_WORDS]!;
      if (owner === 0) continue;
      columnsOfBubbles[0][count] = ~owner;
      columnsOfBubbles[1][count] = words[item * BUBBLE_WORDS + 1]!;
      columnsOfBubbles[2][count] = words[item * BUBBLE_WORDS + 2]!;
      count += 1;
    }
    const [firstRows, counts, selectedRows] = columnsOfBubbles.map((column) => column.subarray(0, count)) as [Uint32Array, Uint32Array, Uint32Array];
    return { counts, firstRows, isCut, selectedCounts: selected && selectedRows, total };
  } finally {
    for (const buffer of buffers) buffer.destroy();
  }
}
