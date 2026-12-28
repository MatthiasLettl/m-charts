import { findCellStarts, getPickDepth, MAX_PER_CELL, type Bounds, type BubbleQuery, type FoundBubbles } from '../../m-scatter/core/bubbles.js';
import { getNext, roundUpToFloat } from '../../plot-engine/core/numberSteps.js';
import { GpuCalculation } from '../../plot-engine-webgpu/core/gpuWork.js';
import type { ScatterGpuSelectionColumn } from './gpuSelection.js';

/** Rows of an invocation, and the slots, places or cells of one. */
const GROUP_ROWS = 32;
const GROUP_ITEMS = 16;
const WORKGROUP = 256;
/** Rows that go to the GPU at once, so that it can show frames in between. Those of a view come from the last to the first, and small steps soon have the last ones of each cell. */
const HASHED_ROWS = 2 ** 24;
const PICKED_ROWS = 2 ** 20;
const PARAMS_BYTES = 80;
const PARAMS_STRIDE = 256;
/** The words of a place, and of a slot of the table: the first row as its complement, and the number of rows. */
const PLACE_WORDS = 2;
/** With twice as many slots, the GPU takes longer for each row, as its caches are too small. 128 MB, which every device allows. */
const MAX_SLOTS = 2 ** 24;
/** A table that is fuller than this has long ways to the next free slot. */
const FILL = 0.6;
const MAX_PROBES = 512;
/** The words of a bubble: the first row as its complement, and the numbers of its rows and of the selected ones. */
const BUBBLE_WORDS = 3;
const PARTS = 2 ** 32;
/** The words of `stats`: places, whether some rows are out of view, how often the table was full, the length of a list, places with several rows, and the bubbles of each rank. */
const FIRST_RANK_WORD = 5;
const STATS_WORDS = FIRST_RANK_WORD + MAX_PER_CELL;

/**
 * Finds the places of the rows once, and then the bubbles of each view.
 *
 * A hash table counts the rows of each place. One for all rows would need more memory than there is, and the GPU is
 * faster with a small one. So each pass over the rows only takes the places whose hash is within one part of all
 * numbers. What stays is a bit for each row that is alone at its place, and a list of the other places.
 *
 * A view then goes through the bits and the list. Each cell keeps its best places, and of the lonely rows the last ones.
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
  // Slots of the table, or places of the list.
  slotCount: u32,
  hasSelection: u32,
  // Bubbles that a cell keeps.
  ranks: u32,
};
struct Stats {
  total: atomic<u32>,
  isCut: atomic<u32>,
  failed: atomic<u32>,
  listed: atomic<u32>,
  crowded: atomic<u32>,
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
// The same buffers after all rows are in them, or the list of the places with several rows.
@group(1) @binding(2) var<storage, read> places: array<u32>;
@group(1) @binding(3) var<storage, read> selectedPlaces: array<u32>;
// The rows that are alone at their place.
@group(1) @binding(4) var<storage, read_write> singles: array<atomic<u32>>;
@group(1) @binding(5) var<storage, read_write> list: array<u32>;
@group(1) @binding(6) var<storage, read_write> selectedList: array<u32>;
// By rank, the places of each cell from the list as their number plus one, and then the lonely rows as their number plus one.
@group(1) @binding(7) var<storage, read_write> best: array<atomic<u32>>;
// The rows that were alone with more rows around them.
@group(1) @binding(8) var<storage, read> alone: array<u32>;
@group(1) @binding(9) var<storage, read_write> rest: array<u32>;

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

struct Hits {
  inside: u32,
  outside: u32,
};

// The rows of a word that are in view, and those that are not.
fn findHits(start: u32, isHashed: bool) -> Hits {
  var hits = Hits(0u, 0u);
  if (start >= params.endRow) { return hits; }
  var shown = visible[start >> 5u];
  if (params.endRow - start < 32u) { shown &= (1u << (params.endRow - start)) - 1u; }
  if (shown == 0u) { return hits; }
  for (var at = 0u; at < 32u; at += 4u) {
    if (((shown >> at) & 15u) == 0u) { continue; }
    let x = getXs(start + at);
    let y = getYs(start + at);
    let isPlace = areFinite(x, xMode) & areFinite(y, yMode);
    let isInside = (x >= vec4u(params.xStart)) & (x < vec4u(params.xEnd)) & (y >= vec4u(params.yStart)) & (y < vec4u(params.yEnd));
    var isWanted = isPlace & isInside;
    if (isHashed) { isWanted &= mix(x, y) * 0x9e3779b1u - params.firstPart <= vec4u(params.partSpan); }
    hits.inside |= dot(select(vec4u(0u), vec4u(1u, 2u, 4u, 8u), isWanted), vec4u(1u)) << at;
    hits.outside |= dot(select(vec4u(0u), vec4u(1u, 2u, 4u, 8u), isPlace & !isInside), vec4u(1u)) << at;
  }
  hits.inside &= shown;
  hits.outside &= shown;
  return hits;
}

fn addStats(total: u32, isCut: bool) {
  if (total > 0u) { atomicAdd(&stats.total, total); }
  if (isCut && atomicLoad(&stats.isCut) == 0u) { atomicStore(&stats.isCut, 1u); }
}

fn isSelected(row: u32) -> bool {
  return params.hasSelection != 0u && ((selected[row >> 5u] >> (row & 31u)) & 1u) != 0u;
}

struct Added {
  places: u32,
  crowded: u32,
};

fn addRow(row: u32) -> Added {
  let x = getX(row);
  let y = getY(row);
  var slot = mix(vec4u(x), vec4u(y)).x & (params.slotCount - 1u);
  var isNew = false;
  for (var probe = 0u; probe < ${MAX_PROBES}u; ) {
    var owner = atomicLoad(&table[slot * ${PLACE_WORDS}u]);
    if (owner == 0u) {
      let claimed = atomicCompareExchangeWeak(&table[slot * ${PLACE_WORDS}u], 0u, ~row);
      // This can also fail without a reason.
      if (!claimed.exchanged && claimed.old_value == 0u) { continue; }
      isNew = claimed.exchanged;
      owner = select(claimed.old_value, ~row, isNew);
    }
    if (owner == ~row || (getX(~owner) == x && getY(~owner) == y)) {
      if (owner < ~row) { atomicMax(&table[slot * ${PLACE_WORDS}u], ~row); }
      let others = atomicAdd(&table[slot * ${PLACE_WORDS}u + 1u], 1u);
      if (isSelected(row)) { atomicAdd(&selectedCounts[slot], 1u); }
      return Added(u32(isNew), u32(others == 1u));
    }
    slot = (slot + 1u) & (params.slotCount - 1u);
    probe += 1u;
  }
  atomicAdd(&stats.failed, 1u);
  return Added(0u, 0u);
}

@compute @workgroup_size(${WORKGROUP})
fn countRows(@builtin(global_invocation_id) invocation: vec3u) {
  let start = params.firstRow + invocation.x * ${GROUP_ROWS}u;
  if (atomicLoad(&stats.failed) > 0u) { return; }
  let hits = findHits(start, true);
  var added = Added(0u, 0u);
  for (var bits = hits.inside; bits != 0u; bits &= bits - 1u) {
    let row = addRow(start + firstTrailingBit(bits));
    added.places += row.places;
    added.crowded += row.crowded;
  }
  if (added.crowded > 0u) { atomicAdd(&stats.crowded, added.crowded); }
  addStats(added.places, hits.outside != 0u);
}

// A row that is alone stays alone with fewer rows around it.
@compute @workgroup_size(${WORKGROUP})
fn splitRows(@builtin(global_invocation_id) invocation: vec3u) {
  let start = (params.firstRow >> 5u) + invocation.x * ${GROUP_ITEMS}u;
  var total = 0u;
  for (var word = start; word < min(start + ${GROUP_ITEMS}u, (params.endRow + 31u) >> 5u); word += 1u) {
    var shown = visible[word];
    if (params.endRow - word * 32u < 32u) { shown &= (1u << (params.endRow - word * 32u)) - 1u; }
    atomicStore(&singles[word], shown & alone[word]);
    rest[word] = shown & ~alone[word];
    total += countOneBits(shown & alone[word]);
  }
  addStats(total, false);
}

fn getSelected(place: u32) -> u32 {
  if (params.hasSelection == 0u) { return 0u; }
  return selectedPlaces[place];
}

// Marks the rows of the table that are alone, and lists the other places.
@compute @workgroup_size(${WORKGROUP})
fn splitPlaces(@builtin(global_invocation_id) invocation: vec3u) {
  let start = invocation.x * ${GROUP_ITEMS}u;
  let end = min(start + ${GROUP_ITEMS}u, params.slotCount);
  var count = 0u;
  for (var slot = start; slot < end; slot += 1u) { count += u32(places[slot * ${PLACE_WORDS}u + 1u] > 1u); }
  var at = 0u;
  if (count > 0u) { at = atomicAdd(&stats.listed, count); }
  for (var slot = start; slot < end; slot += 1u) {
    let owner = places[slot * ${PLACE_WORDS}u];
    let rows = places[slot * ${PLACE_WORDS}u + 1u];
    if (rows == 1u) { atomicOr(&singles[~owner >> 5u], 1u << (~owner & 31u)); }
    if (rows <= 1u) { continue; }
    list[at * ${PLACE_WORDS}u] = owner;
    list[at * ${PLACE_WORDS}u + 1u] = rows;
    if (params.hasSelection != 0u) { selectedList[at] = selectedPlaces[slot]; }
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

fn getPlaneCells() -> u32 {
  return params.columnCount * params.lineCount * (1u + params.hasSelection);
}

fn getCell(x: u32, y: u32, hasSelected: bool) -> u32 {
  let column = findStart(x, toValue(x, xMode), params.xDensity, params.xOrigin, 0u, params.columnCount);
  let line = findStart(y, toValue(y, yMode), params.yDensity, params.yOrigin, params.columnCount, params.lineCount);
  // Selected places have cells of their own.
  return column * params.lineCount + line + select(0u, params.columnCount * params.lineCount, hasSelected);
}

fn isInView(x: u32, y: u32) -> bool {
  return x >= params.xStart && x < params.xEnd && y >= params.yStart && y < params.yEnd;
}

// Counts the listed places in view, and finds the best ones of each cell.
@compute @workgroup_size(${WORKGROUP})
fn pickPlaces(@builtin(global_invocation_id) invocation: vec3u) {
  let start = invocation.x * ${GROUP_ITEMS}u;
  var total = 0u;
  var isCut = false;
  for (var place = start; place < min(start + ${GROUP_ITEMS}u, params.slotCount); place += 1u) {
    let owner = places[place * ${PLACE_WORDS}u];
    let count = places[place * ${PLACE_WORDS}u + 1u];
    let x = getX(~owner);
    let y = getY(~owner);
    if (!isInView(x, y)) {
      isCut = true;
      continue;
    }
    total += 1u;
    if (params.ranks == 0u) { continue; }
    let cell = getCell(x, y, getSelected(place) > 0u);
    // Each rank keeps the better place and hands the other one on to the next rank.
    var mine = place + 1u;
    for (var rank = 0u; rank < params.ranks && mine != 0u; rank += 1u) {
      let at = getPlaneCells() * rank + cell;
      loop {
        let other = atomicLoad(&best[at]);
        if (other != 0u && !isBefore(
          places[(mine - 1u) * ${PLACE_WORDS}u + 1u], places[(mine - 1u) * ${PLACE_WORDS}u],
          places[(other - 1u) * ${PLACE_WORDS}u + 1u], places[(other - 1u) * ${PLACE_WORDS}u],
        )) { break; }
        if (atomicCompareExchangeWeak(&best[at], other, mine).exchanged) {
          mine = other;
          break;
        }
      }
    }
  }
  addStats(total, isCut);
}

// The same for the lonely rows.
@compute @workgroup_size(${WORKGROUP})
fn pickRows(@builtin(global_invocation_id) invocation: vec3u) {
  let start = params.firstRow + invocation.x * ${GROUP_ROWS}u;
  let hits = findHits(start, false);
  addStats(countOneBits(hits.inside), hits.outside != 0u);
  if (params.ranks == 0u) { return; }
  let planeCells = getPlaneCells();
  for (var bits = hits.inside; bits != 0u; ) {
    let bit = firstLeadingBit(bits);
    bits ^= 1u << bit;
    let row = start + bit;
    let first = planeCells * ${MAX_PER_CELL}u + getCell(getX(row), getY(row), isSelected(row));
    var mine = row + 1u;
    if (atomicLoad(&best[first + planeCells * (params.ranks - 1u)]) >= mine) { continue; }
    for (var rank = 0u; rank < params.ranks && mine != 0u; rank += 1u) { mine = min(mine, atomicMax(&best[first + planeCells * rank], mine)); }
  }
}

fn addBubble(at: u32, owner: u32, count: u32, selectedCount: u32) {
  list[at * ${BUBBLE_WORDS}u] = owner;
  list[at * ${BUBBLE_WORDS}u + 1u] = count;
  list[at * ${BUBBLE_WORDS}u + 2u] = selectedCount;
}

@compute @workgroup_size(${WORKGROUP})
fn listPlaces(@builtin(global_invocation_id) invocation: vec3u) {
  for (var place = invocation.x * ${GROUP_ITEMS}u; place < min((invocation.x + 1u) * ${GROUP_ITEMS}u, params.slotCount); place += 1u) {
    let owner = places[place * ${PLACE_WORDS}u];
    if (isInView(getX(~owner), getY(~owner))) { addBubble(atomicAdd(&stats.listed, 1u), owner, places[place * ${PLACE_WORDS}u + 1u], getSelected(place)); }
  }
}

@compute @workgroup_size(${WORKGROUP})
fn listRows(@builtin(global_invocation_id) invocation: vec3u) {
  let start = params.firstRow + invocation.x * ${GROUP_ROWS}u;
  var bits = findHits(start, false).inside;
  if (bits == 0u) { return; }
  for (var at = atomicAdd(&stats.listed, countOneBits(bits)); bits != 0u; bits &= bits - 1u) {
    let row = start + firstTrailingBit(bits);
    addBubble(at, ~row, 1u, u32(isSelected(row)));
    at += 1u;
  }
}

// How many of the places and lonely rows of a cell it keeps.
fn countKept(cell: u32) -> vec2u {
  let planeCells = getPlaneCells();
  var kept = vec2u(0u);
  while (kept.x < params.ranks && atomicLoad(&best[planeCells * kept.x + cell]) != 0u) { kept.x += 1u; }
  while (kept.x + kept.y < params.ranks && atomicLoad(&best[planeCells * (${MAX_PER_CELL}u + kept.y) + cell]) != 0u) { kept.y += 1u; }
  return kept;
}

// Counts the bubbles of each rank.
@compute @workgroup_size(${WORKGROUP})
fn countCells(@builtin(global_invocation_id) invocation: vec3u) {
  var ranks = vec4u(0u);
  for (var cell = invocation.x * ${GROUP_ITEMS}u; cell < min((invocation.x + 1u) * ${GROUP_ITEMS}u, getPlaneCells()); cell += 1u) {
    let kept = countKept(cell);
    ranks += vec4u(vec4u(kept.x + kept.y) > vec4u(0u, 1u, 2u, 3u));
  }
  for (var rank = 0u; rank < 4u && ranks[rank] > 0u; rank += 1u) { atomicAdd(&stats.ranks[rank], ranks[rank]); }
}

@compute @workgroup_size(${WORKGROUP})
fn listCells(@builtin(global_invocation_id) invocation: vec3u) {
  let planeCells = getPlaneCells();
  for (var cell = invocation.x * ${GROUP_ITEMS}u; cell < min((invocation.x + 1u) * ${GROUP_ITEMS}u, planeCells); cell += 1u) {
    let kept = countKept(cell);
    if (kept.x + kept.y == 0u) { continue; }
    let at = atomicAdd(&stats.listed, kept.x + kept.y);
    for (var rank = 0u; rank < kept.x; rank += 1u) {
      let place = atomicLoad(&best[planeCells * rank + cell]) - 1u;
      addBubble(at + rank, places[place * ${PLACE_WORDS}u], places[place * ${PLACE_WORDS}u + 1u], getSelected(place));
    }
    for (var rank = 0u; rank < kept.y; rank += 1u) {
      let row = atomicLoad(&best[planeCells * (${MAX_PER_CELL}u + rank) + cell]) - 1u;
      addBubble(at + kept.x + rank, ~row, 1u, u32(cell >= params.columnCount * params.lineCount));
    }
  }
}
`;

const GROUPS = [
  ['params', 'x', 'y', 'visible', 'selected', 'stats', 'starts'],
  ['table', 'selectedCounts', 'places', 'selectedPlaces', 'singles', 'list', 'selectedList', 'best', 'alone', 'rest'],
] as const;
type Resource = (typeof GROUPS)[number][number];
type Resources = Partial<Record<Resource, GPUBuffer>>;
/** What each shader uses. */
const SHADERS = {
  countCells: ['params', 'stats', 'best'],
  countRows: ['params', 'x', 'y', 'visible', 'selected', 'stats', 'table', 'selectedCounts'],
  listCells: ['params', 'stats', 'places', 'selectedPlaces', 'list', 'best'],
  listPlaces: ['params', 'x', 'y', 'stats', 'places', 'selectedPlaces', 'list'],
  listRows: ['params', 'x', 'y', 'visible', 'selected', 'stats', 'list'],
  pickPlaces: ['params', 'x', 'y', 'stats', 'starts', 'places', 'selectedPlaces', 'best'],
  pickRows: ['params', 'x', 'y', 'visible', 'selected', 'stats', 'starts', 'best'],
  splitPlaces: ['params', 'stats', 'places', 'selectedPlaces', 'singles', 'list', 'selectedList'],
  splitRows: ['params', 'visible', 'stats', 'singles', 'alone', 'rest'],
} as const satisfies Record<string, readonly Resource[]>;
type EntryPoint = keyof typeof SHADERS;
type Pipelines = Record<EntryPoint, GPUComputePipeline>;

const pipelines = new WeakMap<GPUDevice, Map<string, Promise<Pipelines>>>();

function getPipelines(device: GPUDevice, xMode: number, yMode: number): Promise<Pipelines> {
  let all = pipelines.get(device);
  if (all === undefined) pipelines.set(device, all = new Map());
  const key = `${xMode} ${yMode}`;
  let known = all.get(key);
  if (known === undefined) {
    const module = device.createShaderModule({ code: SHADER, label: 'm-scatter-webgpu/bubbles' });
    known = Promise.all((Object.keys(SHADERS) as EntryPoint[]).map(async (entryPoint) => [entryPoint, await device.createComputePipelineAsync({
      compute: { constants: (SHADERS[entryPoint] as readonly Resource[]).includes('x') ? { xMode, yMode } : {}, entryPoint, module },
      label: `m-scatter-webgpu/bubbles-${entryPoint}`, layout: 'auto',
    })] as const)).then((entries) => Object.fromEntries(entries) as Pipelines);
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

const EVERYWHERE: Bounds = { xMax: Number.MAX_VALUE, xMin: -Number.MAX_VALUE, yMax: Number.MAX_VALUE, yMin: -Number.MAX_VALUE };

interface PlaceInfo {
  readonly crowdedCount: number;
  /** Whether no place is missing. */
  readonly isComplete: boolean;
  /** Whether some rows are not between the bounds. */
  readonly isCut: boolean;
  readonly selection: Uint32Array | undefined;
  /** All places. With bounds this can be more than there are. */
  readonly total: number;
}

/** Where the rows are. The buffers stay until nobody uses them. */
class FoundPlaces implements PlaceInfo {
  /** The places with several rows. */
  readonly crowded: GPUBuffer;
  readonly crowdedCount: number;
  readonly isComplete: boolean;
  readonly isCut: boolean;
  /** Selected rows of each place with several ones. */
  readonly selectedCounts: GPUBuffer;
  readonly selection: Uint32Array | undefined;
  /** A bit for each row that is alone at its place. */
  readonly singles: GPUBuffer;
  readonly total: number;
  private userCount = 1;

  constructor(buffers: Pick<FoundPlaces, 'crowded' | 'selectedCounts' | 'singles'>, info: PlaceInfo) {
    ({ crowded: this.crowded, selectedCounts: this.selectedCounts, singles: this.singles } = buffers);
    ({ crowdedCount: this.crowdedCount, isComplete: this.isComplete, isCut: this.isCut, selection: this.selection, total: this.total } = info);
  }

  get byteLength(): number {
    return this.crowded.size + this.selectedCounts.size + this.singles.size;
  }

  use(): this {
    this.userCount += 1;
    return this;
  }

  release(): void {
    this.userCount -= 1;
    if (this.userCount === 0) for (const buffer of [this.crowded, this.selectedCounts, this.singles]) buffer.destroy();
  }
}

interface KnownRows {
  /** Without a filter. */
  all: FoundPlaces | null;
  /** With the last filter, but maybe with another selection. */
  current: FoundPlaces | null;
  readonly device: GPUDevice;
  filter: object | undefined;
  selection: Uint32Array | undefined;
  /** Rows of all views since the filter or the selection changed. */
  shownRows: number;
  readonly x: ArrayLike<number>;
  readonly y: ArrayLike<number>;
}

/** Remembers where the rows are, so that only the first view has to find out. */
export class BubbleGpuMemory {
  private readonly rows = new Map<string, KnownRows>();

  get byteLength(): number {
    const places = new Set([...this.rows.values()].flatMap(({ all, current }) => [all, current]));
    return [...places].reduce((sum, own) => sum + (own?.byteLength ?? 0), 0);
  }

  /** @internal */
  find(device: GPUDevice, { filter, selection, x, yKey, yValues: y }: BubbleQuery): KnownRows {
    let known = this.rows.get(yKey);
    if (known === undefined || known.device !== device || known.x !== x || known.y !== y) {
      this.forget(yKey);
      this.rows.set(yKey, known = { all: null, current: null, device, filter, selection: undefined, shownRows: 0, x, y });
    }
    if (known.filter !== filter) {
      known.current?.release();
      known.current = null;
    }
    if (known.filter !== filter || known.selection !== selection?.bitset) known.shownRows = 0;
    known.filter = filter;
    known.selection = selection?.bitset;
    return known;
  }

  /** @internal Others may have come first, or other rows. */
  keep(known: KnownRows, places: FoundPlaces, { filter, isFiltered, selection, yKey }: BubbleQuery): void {
    if (this.rows.get(yKey) !== known || known.filter !== filter || known.selection !== selection?.bitset) return;
    known.current?.release();
    known.current = places.use();
    if (isFiltered || known.all !== null) return;
    known.all = places.use();
  }

  dispose(): void {
    for (const yKey of [...this.rows.keys()]) this.forget(yKey);
  }

  private forget(yKey: string): void {
    const known = this.rows.get(yKey);
    known?.all?.release();
    known?.current?.release();
    this.rows.delete(yKey);
  }
}

/** The numbers of one step for the shaders. */
interface Step {
  readonly bounds: Bounds;
  readonly end: number;
  readonly first?: number;
  readonly ranks?: number;
  readonly slotCount: number;
  readonly span?: number;
  readonly start: number;
}

/** One count, with its buffers. */
class BubbleWork {
  readonly stats: GPUBuffer;
  private readonly axes: readonly { readonly codes: Uint32Array; readonly density: number; readonly origin: number }[];
  private readonly buffers: GPUBuffer[] = [];
  private readonly calculation: GpuCalculation;
  private params: GPUBuffer | null = null;
  private readonly starts: GPUBuffer;

  constructor(
    readonly device: GPUDevice, private readonly pipelinesByName: Pipelines, private readonly rows: BubbleGpuRows, axes: BubbleWork['axes'],
  ) {
    const { COPY_DST, COPY_SRC, STORAGE } = GPUBufferUsage;
    this.axes = axes;
    this.calculation = new GpuCalculation(device);
    this.stats = this.create('stats', STATS_WORDS * 4, STORAGE | COPY_DST | COPY_SRC);
    this.starts = this.create('starts', axes.reduce((sum, { codes }) => sum + codes.byteLength, 0), STORAGE | COPY_DST);
    device.queue.writeBuffer(this.starts, 0, axes[0]!.codes as Uint32Array<ArrayBuffer>);
    device.queue.writeBuffer(this.starts, axes[0]!.codes.byteLength, axes[1]!.codes as Uint32Array<ArrayBuffer>);
  }

  /** A buffer until the end of this work, unless `keep` takes it. */
  create(label: string, size: number, usage: number): GPUBuffer {
    const buffer = this.device.createBuffer({ label: `m-scatter-webgpu/bubbles-${label}`, size: Math.max(4, size), usage });
    this.buffers.push(buffer);
    return buffer;
  }

  keep(...kept: readonly GPUBuffer[]): void {
    this.buffers.splice(0, this.buffers.length, ...this.buffers.filter((buffer) => !kept.includes(buffer)));
  }

  dispose(): void {
    for (const buffer of this.buffers) buffer.destroy();
  }

  createEncoder(): GPUCommandEncoder {
    return this.device.createCommandEncoder({ label: 'm-scatter-webgpu/bubbles' });
  }

  submit(encoder: GPUCommandEncoder): void {
    this.calculation.submit(encoder);
  }

  writeSteps(steps: readonly Step[]): void {
    const { axes, device, rows: { selected, x, y } } = this;
    const words = new Uint32Array(steps.length * PARAMS_STRIDE / 4);
    const floats = new Float32Array(words.buffer);
    steps.forEach(({ bounds, end, first = 0, ranks = 0, slotCount, span = PARTS, start }, step) => {
      const at = step * PARAMS_STRIDE / 4;
      const [column, line] = [axes[0]!, axes[1]!];
      words.set([
        toCode(bounds.xMin, x), toCode(getNext(bounds.xMax), x), column.codes.length, 0, 0, toCode(bounds.yMin, y), toCode(getNext(bounds.yMax), y), line.codes.length, 0, 0,
        start, end, first, span - 1, slotCount, Number(selected !== null), ranks,
      ], at);
      floats.set([column.density, column.origin], at + 3);
      floats.set([line.density, line.origin], at + 8);
    });
    if (this.params === null || this.params.size < words.byteLength) this.params = this.create('params', words.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    device.queue.writeBuffer(this.params, 0, words);
  }

  /** The words of `stats` from `first` on. */
  writeStats(first: number, ...words: readonly number[]): void {
    this.device.queue.writeBuffer(this.stats, first * 4, Uint32Array.from(words));
  }

  run(encoder: GPUCommandEncoder, entryPoint: EntryPoint, invocations: number, resources: Resources = {}, step = 0): void {
    if (invocations === 0) return;
    const { device, params, pipelinesByName: { [entryPoint]: pipeline }, rows, starts, stats } = this;
    // A selection of all rows does nothing without `hasSelection`.
    const all: Resources = {
      params: params!, selected: rows.selected ?? rows.visible, starts, stats, visible: rows.visible, x: rows.x.buffer, y: rows.y.buffer, ...resources,
    };
    const pass = encoder.beginComputePass({ label: `m-scatter-webgpu/bubbles-${entryPoint}` });
    pass.setPipeline(pipeline);
    GROUPS.forEach((names, group) => {
      const entries = names.flatMap((name, binding) => !(SHADERS[entryPoint] as readonly Resource[]).includes(name) ? []
        : [{ binding, resource: name === 'params' ? { buffer: all[name]!, offset: step * PARAMS_STRIDE, size: PARAMS_BYTES } : { buffer: all[name]! } }]);
      if (entries.length > 0) pass.setBindGroup(group, device.createBindGroup({ entries, layout: pipeline.getBindGroupLayout(group) }));
    });
    pass.dispatchWorkgroups(Math.ceil(invocations / WORKGROUP));
    pass.end();
  }

  /** Submits the commands and returns some words of a buffer after them. Rejects when some commands so far did nothing. */
  async read(encoder: GPUCommandEncoder, buffer: GPUBuffer, words: number): Promise<Uint32Array> {
    const target = this.create('readback', words * 4, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    encoder.copyBufferToBuffer(buffer, 0, target, 0, words * 4);
    this.submit(encoder);
    return new Uint32Array(await this.calculation.read(target));
  }
}

interface PlaceSearch {
  /** A part of the rows that are alone, whatever the filter is. */
  readonly alone: FoundPlaces | null;
  readonly bounds: Bounds;
  readonly end: number;
  readonly isCurrent: () => boolean;
  readonly maxSlots: number;
  /** About how many rows are between the bounds. */
  readonly rowEstimate: number;
  readonly selection: Uint32Array | undefined;
  readonly start: number;
  /** Nobody needs more places than this. */
  readonly stopAt: number;
  readonly visible: GPUBuffer;
}

/** Null when this device cannot tell. */
async function findPlaces(work: BubbleWork, search: PlaceSearch): Promise<FoundPlaces | null> {
  const { alone, bounds, end, isCurrent, maxSlots, rowEstimate, selection, start, stopAt } = search;
  const { device, stats } = work;
  const { COPY_DST, COPY_SRC, STORAGE } = GPUBufferUsage;
  const { maxStorageBufferBindingSize } = device.limits;
  const hasSelection = selection !== undefined;
  const slotCount = Math.min(
    maxSlots, 2 ** Math.floor(Math.log2(maxStorageBufferBindingSize / (PLACE_WORDS * 4))), 2 ** Math.max(12, Math.ceil(Math.log2(rowEstimate / FILL))),
  );
  const words = Math.ceil(end / 32);
  const singles = work.create('singles', words * 4, STORAGE);
  let { visible } = search;
  let total = 0;
  if (alone !== null) {
    const rest = work.create('rest', words * 4, STORAGE);
    work.writeSteps([{ bounds, end, slotCount, start }]);
    const encoder = work.createEncoder();
    work.run(encoder, 'splitRows', Math.ceil((end - start) / 32 / GROUP_ITEMS), { alone: alone.singles, rest, singles, visible });
    [total] = await work.read(encoder, stats, 1) as unknown as [number];
    if (!isCurrent()) return null;
    visible = rest;
  }
  const table = work.create('table', slotCount * PLACE_WORDS * 4, STORAGE | COPY_DST);
  const tableCounts = work.create('table-selection', hasSelection ? slotCount * 4 : 0, STORAGE | COPY_DST);
  const lists: { readonly count: number; readonly places: GPUBuffer; readonly selectedCounts: GPUBuffer }[] = [];
  const createList = (count: number) => ({
    count, places: work.create('places', count * PLACE_WORDS * 4, STORAGE | COPY_DST | COPY_SRC),
    selectedCounts: work.create('selected-counts', hasSelection ? count * 4 : 0, STORAGE | COPY_DST | COPY_SRC),
  });
  let isCut = false;
  let crowdedCount = 0;
  let span = Math.min(PARTS, Math.ceil(PARTS * FILL * slotCount / Math.max(1, rowEstimate)));
  for (let first = 0; first < PARTS;) {
    span = Math.min(span, PARTS - first);
    const steps: Step[] = [];
    for (let from = start; from < end || from === start; from += HASHED_ROWS) steps.push({ bounds, end: Math.min(end, from + HASHED_ROWS), first, slotCount, span, start: from });
    work.writeSteps(steps);
    let encoder = work.createEncoder();
    encoder.clearBuffer(table);
    encoder.clearBuffer(tableCounts);
    steps.forEach((step, index) => {
      if (index > 0) {
        work.submit(encoder);
        encoder = work.createEncoder();
      }
      work.run(encoder, 'countRows', Math.ceil((step.end - step.start) / GROUP_ROWS), { selectedCounts: tableCounts, table, visible }, index);
    });
    const [found, cut, failed, , crowded] = await work.read(encoder, stats, FIRST_RANK_WORD) as unknown as [number, number, number, number, number];
    if (!isCurrent()) return null;
    if (failed > 0) {
      if (span === 1) return null;
      work.writeStats(0, total);
      work.writeStats(2, 0, 0, 0);
      span = Math.ceil(span / 2);
      continue;
    }
    const density = (found - total) / span;
    total = found;
    isCut = cut > 0;
    if (total > stopAt) break;
    crowdedCount += crowded;
    if (crowdedCount * PLACE_WORDS * 4 > maxStorageBufferBindingSize) return null;
    const list = createList(crowded);
    lists.push(list);
    work.writeStats(3, 0, 0);
    encoder = work.createEncoder();
    work.run(encoder, 'splitPlaces', slotCount / GROUP_ITEMS, {
      list: list.places, places: table, selectedList: list.selectedCounts, selectedPlaces: tableCounts, singles,
    });
    work.submit(encoder);
    first += span;
    span = Math.max(1, Math.floor(FILL * slotCount / Math.max(density, 1 / PARTS)));
  }
  let [all] = lists;
  if (all === undefined || lists.length > 1) {
    all = createList(crowdedCount);
    const encoder = work.createEncoder();
    let at = 0;
    for (const { count, places, selectedCounts } of lists) {
      encoder.copyBufferToBuffer(places, 0, all.places, at * PLACE_WORDS * 4, count * PLACE_WORDS * 4);
      if (hasSelection) encoder.copyBufferToBuffer(selectedCounts, 0, all.selectedCounts, at * 4, count * 4);
      at += count;
    }
    work.submit(encoder);
  }
  const buffers = { crowded: all.places, selectedCounts: all.selectedCounts, singles };
  work.keep(...Object.values(buffers));
  return new FoundPlaces(buffers, { crowdedCount, isComplete: total <= stopAt, isCut, selection, total });
}

/**
 * Finds the bubbles of a view on the GPU. Null when this device or these columns cannot tell. `isCut` tells whether
 * rows are left out that are not in view.
 */
export async function countBubblesWithGpu(
  device: GPUDevice, query: BubbleQuery, rows: BubbleGpuRows, isCurrent: () => boolean,
  { maxSlots = MAX_SLOTS, memory }: { readonly maxSlots?: number; readonly memory?: BubbleGpuMemory } = {},
): Promise<(FoundBubbles & { readonly isCut: boolean }) | null> {
  const { bounds, grid, limit, rowEstimate, start = 0, visibleEstimate, x: { length: end } } = query;
  const { COPY_SRC, STORAGE } = GPUBufferUsage;
  const { selected, visible, x, y } = rows;
  if (!isExact(x) || !isExact(y)) return null;
  const cellStarts = grid && findCellStarts(grid, query.x, query.yValues);
  if (grid !== null && cellStarts === null) return null;
  const toAxis = (starts: Float64Array, column: GpuColumn) => ({
    codes: Uint32Array.from(starts, (value) => toCode(value, column)),
    density: starts.length < 2 ? 0 : (starts.length - 1) / (starts.at(-1)! - starts[0]!),
    origin: column.storageMode === 0 ? roundUpToFloat(starts[0]!) : starts[0]! - column.encoding.offset,
  });
  const axes = [toAxis(cellStarts?.x ?? new Float64Array(1), x), toAxis(cellStarts?.y ?? new Float64Array(1), y)];
  if (!axes.every(({ density, origin }) => density < Number.MAX_VALUE && Math.abs(origin) < Number.MAX_VALUE)) return null;
  const cellCount = grid === null ? 0 : grid.columnCount * grid.lineCount * (selected === null ? 1 : 2);
  const bestBytes = cellCount * 2 * MAX_PER_CELL * 4;
  if (Math.max(bestBytes, Math.min(limit, end - start) * BUBBLE_WORDS * 4) > device.limits.maxStorageBufferBindingSize) return null;
  const pipelinesByName = await getPipelines(device, x.storageMode, y.storageMode);
  if (!isCurrent()) return null;

  const work = new BubbleWork(device, pipelinesByName, rows, axes);
  const selection = query.selection?.bitset;
  let places: FoundPlaces | null = null;
  let keep: (() => void) | undefined;
  try {
    const known = start === 0 && memory !== undefined ? memory.find(device, query) : null;
    const alone = known && (known.current ?? known.all);
    if (known !== null && known.current?.selection === selection) places = known.current?.use() ?? null;
    if (places === null) {
      // Looking for all places takes longer the first time, and the next views are quick then.
      const restRows = Math.min(visibleEstimate, end - (alone === null ? 0 : alone.total - alone.crowdedCount));
      const isWhole = known !== null && grid !== null && (known.shownRows += rowEstimate) >= restRows / 2;
      alone?.use();
      places = await findPlaces(work, {
        alone, bounds: isWhole ? EVERYWHERE : bounds, end, isCurrent, maxSlots, rowEstimate: Math.min(restRows, isWhole ? visibleEstimate : rowEstimate), selection, start,
        stopAt: grid === null ? limit : Infinity, visible,
      }).finally(() => alone?.release());
      if (places === null || !isCurrent()) return null;
      if (isWhole) keep = () => { memory!.keep(known, places!, query); };
    }
    const { crowded, crowdedCount, selectedCounts, singles } = places;
    if (grid === null && places.total > limit) return { counts: new Uint32Array(0), firstRows: new Uint32Array(0), isCut: places.isCut, selectedCounts: null, total: places.total };

    // The last rows come first.
    const steps: Step[] = [];
    for (let from = start + Math.floor(Math.max(0, end - 1 - start) / PICKED_ROWS) * PICKED_ROWS; from >= start; from -= PICKED_ROWS) {
      steps.push({ bounds, end: Math.min(end, from + PICKED_ROWS), slotCount: crowdedCount, start: from });
    }
    const crowdedPlaces = { places: crowded, selectedPlaces: selectedCounts };
    const visitRows = (entryPoint: 'listRows' | 'pickRows', encoder: GPUCommandEncoder, resources: Resources) => {
      let last = encoder;
      steps.forEach((step, index) => {
        if (index > 0) {
          work.submit(last);
          last = work.createEncoder();
        }
        work.run(last, entryPoint, Math.ceil((step.end - step.start) / GROUP_ROWS), { ...resources, visible: singles }, index);
      });
      return last;
    };
    let best: GPUBuffer | null = null;
    const count = async (ranks: number): Promise<Uint32Array> => {
      best = work.create('best', ranks === 0 ? 0 : bestBytes, STORAGE);
      work.writeSteps(steps.map((step) => ({ ...step, ranks })));
      work.writeStats(0, ...new Array<number>(STATS_WORDS).fill(0));
      let encoder = work.createEncoder();
      work.run(encoder, 'pickPlaces', Math.ceil(crowdedCount / GROUP_ITEMS), { ...crowdedPlaces, best });
      encoder = visitRows('pickRows', encoder, { best });
      if (ranks > 0) work.run(encoder, 'countCells', Math.ceil(cellCount / GROUP_ITEMS), { best });
      return work.read(encoder, work.stats, STATS_WORDS);
    };
    const isLarge = grid !== null && Math.min(places.total, rowEstimate) > limit;
    let stats = await count(isLarge ? MAX_PER_CELL : 0);
    // Only now is it certain that the graphics card had room for the places.
    keep?.();
    if (!isCurrent()) return null;
    const total = stats[0]!;
    const isCut = places.isCut || stats[1]! > 0;
    if (total > limit && !isLarge) {
      if (grid === null) return { counts: new Uint32Array(0), firstRows: new Uint32Array(0), isCut, selectedCounts: null, total };
      stats = await count(MAX_PER_CELL);
      if (!isCurrent()) return null;
    }
    const itemsByRank = stats.slice(FIRST_RANK_WORD);
    const ranks = total > limit ? getPickDepth(itemsByRank, limit) : 0;
    const bubbleCount = total > limit ? itemsByRank.subarray(0, ranks).reduce((sum, items) => sum + items, 0) : total;
    const list = work.create('list', bubbleCount * BUBBLE_WORDS * 4, STORAGE | COPY_SRC);
    work.writeSteps(steps.map((step) => ({ ...step, ranks })));
    work.writeStats(3, 0);
    let encoder = work.createEncoder();
    if (total > limit) work.run(encoder, 'listCells', Math.ceil(cellCount / GROUP_ITEMS), { ...crowdedPlaces, best: best!, list });
    else {
      work.run(encoder, 'listPlaces', Math.ceil(crowdedCount / GROUP_ITEMS), { ...crowdedPlaces, list });
      encoder = visitRows('listRows', encoder, { list });
    }
    const words = await work.read(encoder, list, bubbleCount * BUBBLE_WORDS);
    if (!isCurrent()) return null;
    const [firstRows, counts, selectedRows] = [0, 1, 2].map(() => new Uint32Array(bubbleCount)) as [Uint32Array, Uint32Array, Uint32Array];
    for (let bubble = 0; bubble < bubbleCount; bubble += 1) {
      firstRows[bubble] = ~words[bubble * BUBBLE_WORDS]!;
      counts[bubble] = words[bubble * BUBBLE_WORDS + 1]!;
      selectedRows[bubble] = words[bubble * BUBBLE_WORDS + 2]!;
    }
    return { counts, firstRows, isCut, selectedCounts: selected && selectedRows, total };
  } finally {
    places?.release();
    work.dispose();
  }
}
