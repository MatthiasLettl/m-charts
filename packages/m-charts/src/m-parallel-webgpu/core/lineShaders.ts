import { PARALLEL_DENSITY_VALUE_STEPS } from '../../m-parallel/core/density.js';
import { LINE_BLOCK_1, LINE_BLOCK_2, LINE_COUNT_LIMIT, LINE_EDGE_LINES } from '../../m-parallel/core/lineDrawing.js';

// Each shader has a twin in GLSL in `webglLineImages.ts`, which explains the method.
const FULLSCREEN = /* wgsl */ `
@vertex
fn vertexMain(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
  return vec4<f32>(f32((index << 1u) & 2u) * 2.0 - 1.0, f32(index & 2u) * 2.0 - 1.0, 0.0, 1.0);
}
`;

/** Brushes that a shader can look at, before and after a change together. */
export const LINE_BRUSH_LIMIT = 32;

/** Apple's graphics cards count half as many rows again when their groups lie in two lines instead of one. */
export const LINE_COUNT_LINES = 2;

/** Counts the rows of one page. The entries of a table are explained in `lineTables.ts`. */
export const LINE_COUNT_SHADER = /* wgsl */ `
const LINE_BRUSH_LIMIT = ${LINE_BRUSH_LIMIT};
const COUNT_LINES = ${LINE_COUNT_LINES}u;
/** Where a page has the values of a column. */
struct Column {
  /** The bit where the first value starts, and the distance to the one of the next row. */
  start: u32,
  step: u32,
  /** The bits of a value, and the value that stands for none. */
  mask: u32,
  missing: u32,
}
struct Axis {
  /** Entry of a stored value: (value - base) * scale + offset. */
  scale: f32,
  offset: f32,
  low: f32,
  high: f32,
  column: Column,
}
struct Uniforms {
  a: Axis,
  b: Axis,
  /** The values that the palette has colors for. Without a step, each row has a color itself. */
  colors: Column,
  countA: u32,
  countB: u32,
  baseA: i32,
  baseB: i32,
  /** How many rows to go through, or words of 32 rows. */
  rows: u32,
  /** The first one within the page, or the first word of the masks. */
  start: u32,
  masked: u32,
  colorShift: u32,
  /** Number of the first row of the page. */
  firstRow: u32,
  /** All rows of the page that count. */
  pageRows: u32,
  /** Columns between the values of two rows, and rows between the ones of two columns. */
  rowStep: u32,
  columnStep: u32,
}
/** Brushes as ranges of stored values. The ones of an axis follow each other. */
struct Brushes {
  /** How many of them belong to the rows to count, and after them to the ones that the table has already. */
  nowCount: u32,
  beforeCount: u32,
  /** Whether the table has rows already, and whether it has only those of a mask. */
  hasBefore: u32,
  beforeMasked: u32,
  /** Bits of the columns before the axis and of its values, the first value with the last one above it, and whether another axis follows. */
  ranges: array<vec4<u32>, LINE_BRUSH_LIMIT>,
}
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read> values: array<u32>;
@group(0) @binding(2) var<storage, read> mask: array<u32>;
@group(0) @binding(3) var<storage, read_write> table: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read> colors: array<u32>;
@group(0) @binding(5) var<storage, read> palette: array<u32>;
/** The rows that the table has already. */
@group(0) @binding(6) var<storage, read> before: array<u32>;
@group(0) @binding(7) var<uniform> brushes: Brushes;
/** One count, four parts of a color, or five words with packed colors, see \`LINE_UNPACK_SHADER\`. */
override CHANNELS: u32 = 1u;
/** Whether to add up the rows of a cell before the table gets them. That pays off when neighbors have the same few cells, as threads wait for each other there. */
override CROWDED: bool = false;

fn colorOf(row: u32) -> u32 {
  if (uniforms.colors.step == 0u) { return colors[row]; }
  let bit = uniforms.colors.start + row * uniforms.colors.step;
  return palette[(colors[bit >> 5u] >> (bit & 31u)) & uniforms.colors.mask];
}

fn valueAt(row: u32, column: Column) -> u32 {
  let bit = column.start + row * column.step;
  return (values[bit >> 5u] >> (bit & 31u)) & column.mask;
}

fn entry(row: u32, axis: Axis, base: i32, count: u32) -> u32 {
  let value = valueAt(row, axis.column);
  if (value == axis.column.missing) { return 1u; }
  let position = f32(i32(value) - base) * axis.scale + axis.offset;
  if (position < axis.low) { return 2u; }
  if (position > axis.high) { return count + 3u; }
  return clamp(u32(max(position, 0.0)), 3u, count + 2u);
}

fn cellOf(row: u32) -> u32 {
  return entry(row, uniforms.b, uniforms.baseB, uniforms.countB) * (uniforms.countA + 4u) + entry(row, uniforms.a, uniforms.baseA, uniforms.countA);
}

/** What a row adds to its cell. */
fn partsOf(row: u32) -> vec4<u32> {
  let color = colorOf(row);
  let alpha = color >> 24u;
  if (alpha == 0u) { return vec4<u32>(0u); }
  let shift = 16u + uniforms.colorShift;
  // As in countColoredLines: every row rounds at another place.
  let weight = alpha * 257u + 1u;
  let place = (((uniforms.firstRow + row) * 0x9e3779b1u) >> (40u - shift)) << 8u;
  return (vec4<u32>(color & 255u, (color >> 8u) & 255u, (color >> 16u) & 255u, 255u) * weight + place) >> vec4<u32>(shift);
}

/** Adds a line with step 1, or takes it away with step -1. Counts wrap, so the sign does not matter. */
fn addLine(row: u32, step: u32) {
  let cell = cellOf(row);
  if (CHANNELS == 1u) {
    atomicAdd(&table[cell], step);
    return;
  }
  let parts = partsOf(row);
  if (parts.w == 0u) { return; }
  if (CHANNELS == 4u) {
    for (var channel = 0u; channel < 4u; channel++) { atomicAdd(&table[cell * 4u + channel], parts[channel] * step); }
    return;
  }
  let added = parts.x | (parts.y << 8u) | (parts.z << 16u) | (parts.w << 24u);
  let old = atomicAdd(&table[cell * 5u], added * step);
  let next = old + added * step;
  let isAdded = step == 1u;
  let low = select(next, old, isAdded);
  let high = select(old, next, isAdded);
  // The top bit of each byte tells whether adding these colors to the lower sum ran over.
  for (var carry = ((low & added) | ((low | added) & ~high)) & 0x80808080u; carry != 0u; carry &= carry - 1u) {
    atomicAdd(&table[cell * 5u + 1u + (firstTrailingBit(carry) >> 3u)], step);
  }
}

/** The same for all of 32 rows that have a bit. */
fn addLines(row: u32, bits: u32, step: u32) {
  if (!CROWDED) {
    for (var rest = bits; rest != 0u; rest &= rest - 1u) { addLine(row + firstTrailingBit(rest), step); }
    return;
  }
  var cells: array<u32, 32>;
  for (var rest = bits; rest != 0u; rest &= rest - 1u) {
    let bit = firstTrailingBit(rest);
    cells[bit] = cellOf(row + bit);
  }
  for (var left = bits; left != 0u;) {
    let cell = cells[firstTrailingBit(left)];
    var sum = vec4<u32>(0u);
    for (var rest = left; rest != 0u; rest &= rest - 1u) {
      let bit = firstTrailingBit(rest);
      if (cells[bit] != cell) { continue; }
      left ^= 1u << bit;
      if (CHANNELS == 1u) { sum.x++; } else { sum += partsOf(row + bit); }
    }
    for (var channel = 0u; channel < CHANNELS; channel++) {
      if (sum[channel] != 0u) { atomicAdd(&table[cell * CHANNELS + channel], sum[channel] * step); }
    }
  }
}

@compute @workgroup_size(256)
fn count(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) local: u32) {
  let index = (group.x * COUNT_LINES + group.y) * 256u + local;
  if (index >= uniforms.rows) { return; }
  let row = uniforms.start + index;
  let source = uniforms.firstRow + row;
  if (uniforms.masked != 0u && (mask[source >> 5u] & (1u << (source & 31u))) == 0u) { return; }
  addLine(row, 1u);
}

/** Those of 32 rows that are inside of one brush on every axis that has some. */
fn insideBits(rows: u32, row: u32, first: u32, count: u32) -> u32 {
  var inside = rows;
  var own = 0u;
  // The page may not have the others.
  let begin = firstTrailingBit(rows);
  let end = 32u - countLeadingZeros(rows);
  for (var at = first; at < first + count; at++) {
    let range = brushes.ranges[at];
    let bits = range.y & 255u;
    let column = Column(range.x * uniforms.columnStep, bits * uniforms.rowStep, (1u << bits) - 1u, 0u);
    let low = range.z & 65535u;
    let high = range.z >> 16u;
    for (var index = begin; index < end; index++) {
      let value = valueAt(row + index, column);
      own |= select(0u, 1u, value >= low && value <= high) << index;
    }
    if (range.w == 0u) { continue; }
    inside &= own;
    own = 0u;
    if (inside == 0u) { break; }
  }
  return inside;
}

/** A bit for each of 32 rows that the page has. It can start and end within a word of the masks. */
fn pageBits(row: u32) -> u32 {
  let first = max(0, -i32(row));
  return insertBits(0u, 0xffffffffu, u32(first), u32(min(32, i32(uniforms.pageRows) - i32(row)) - first));
}

/** Without a mask, its buffer is another one that can be shorter. */
fn visibleBits(word: u32, row: u32) -> u32 {
  if (uniforms.masked == 0u) { return pageBits(row); }
  return pageBits(row) & mask[word];
}

/** Adds the rows that the table does not have yet, and takes others away. */
@compute @workgroup_size(128)
fn change(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) local: u32) {
  let index = group.x * 128u + local;
  if (index >= uniforms.rows) { return; }
  let word = uniforms.start + index;
  let row = word * 32u - uniforms.firstRow;
  let now = insideBits(visibleBits(word, row), row, 0u, brushes.nowCount);
  var was = 0u;
  if (brushes.hasBefore != 0u) {
    was = pageBits(row);
    if (brushes.beforeMasked != 0u) { was &= before[word]; }
    was = insideBits(was, row, brushes.nowCount, brushes.beforeCount);
  }
  addLines(row, now & ~was, 1u);
  addLines(row, was & ~now, 0xffffffffu);
}

/** Only counts the rows, spread over some sums, so that not every thread waits for the same one. */
@compute @workgroup_size(128)
fn rowsInside(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) local: u32) {
  let index = group.x * 128u + local;
  if (index >= uniforms.rows) { return; }
  let word = uniforms.start + index;
  let row = word * 32u - uniforms.firstRow;
  let rows = insideBits(visibleBits(word, row), row, 0u, brushes.nowCount);
  atomicAdd(&table[index & 255u], countOneBits(rows));
}
`;

/**
 * Adding four numbers per row takes four times as long as one. With many rows, each part of a color only adds a few
 * bits, so all of them share a word, a byte each. Every byte that runs over adds one to its own word behind it, and
 * one to the next byte.
 */
export const LINE_UNPACK_SHADER = /* wgsl */ `
struct Uniforms { width: u32, height: u32 }
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read_write> table: array<vec4<u32>>;
@group(0) @binding(2) var<storage, read> colors: array<u32>;

@compute @workgroup_size(256)
fn unpack(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) local: u32) {
  let column = group.x * 256u + local;
  if (column >= uniforms.width) { return; }
  let cell = group.y * uniforms.width + column;
  let at = cell * 5u;
  let carries = vec4<u32>(colors[at + 1u], colors[at + 2u], colors[at + 3u], colors[at + 4u]);
  table[cell] += ((vec4<u32>(colors[at]) >> vec4<u32>(0u, 8u, 16u, 24u)) & vec4<u32>(255u)) + carries * 256u - vec4<u32>(0u, carries.xyz);
}
`;

/** Stores a picture that was added up with more bits. */
export const LINE_COPY_SHADER = /* wgsl */ `${FULLSCREEN}
@group(0) @binding(0) var source: texture_2d<f32>;
@fragment
fn fragmentMain(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  return textureLoad(source, vec2<i32>(position.xy), 0);
}
`;

/** Turns counts into sums over all entries to the lower left, first along rows, then along columns. */
export const LINE_SUM_SHADER = /* wgsl */ `
struct Uniforms { width: u32, height: u32 }
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read_write> table: array<u32>;
override CHANNELS: u32 = 1u;

fn add(start: u32, step: u32, count: u32) {
  var sum = vec4<u32>(0u);
  for (var i = 0u; i < count; i++) {
    let cell = (start + i * step) * CHANNELS;
    for (var channel = 0u; channel < CHANNELS; channel++) {
      sum[channel] += table[cell + channel];
      table[cell + channel] = sum[channel];
    }
  }
}
@compute @workgroup_size(64)
fn rows(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x < uniforms.height) { add(id.x * uniforms.width, 1u, uniforms.width); }
}
@compute @workgroup_size(64)
fn columns(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x < uniforms.width) { add(id.x, uniforms.width, uniforms.height); }
}
`;

/** Counts the cells that have lines, and the lines. */
export const LINE_FILLED_CELLS_SHADER = /* wgsl */ `
struct Uniforms { width: u32, height: u32 }
struct Filled { cells: atomic<u32>, lines: atomic<u32> }
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read> table: array<u32>;
@group(0) @binding(2) var<storage, read_write> filled: Filled;
override CHANNELS: u32 = 1u;

@compute @workgroup_size(64)
fn filledCells(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= uniforms.height) { return; }
  var count = 0u;
  var lines = 0u;
  for (var column = 0u; column < uniforms.width; column++) {
    let own = table[(id.x * uniforms.width + column) * CHANNELS + CHANNELS - 1u];
    count += select(0u, 1u, own != 0u);
    lines += own;
  }
  atomicAdd(&filled.cells, count);
  atomicAdd(&filled.lines, lines);
}
`;

/** Moves cells with a large share of the lines from the table to a list that is drawn as lines, or all cells if they fit. */
export const LINE_HEAVY_CELLS_SHADER = /* wgsl */ `
/** Without a threshold, it follows from the number of lines. */
struct Uniforms { width: u32, height: u32, threshold: u32, limit: u32 }
struct Filled { cells: u32, lines: u32 }
struct Heavy {
  vertexCount: u32,
  lines: atomic<u32>,
  firstVertex: u32,
  firstLine: u32,
  cells: array<u32>,
}
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read_write> table: array<u32>;
@group(0) @binding(2) var<storage, read_write> heavy: Heavy;
@group(0) @binding(3) var<storage, read> filled: Filled;
override CHANNELS: u32 = 1u;

@compute @workgroup_size(256)
fn heavyCells(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) local: u32) {
  let column = group.x * 256u + local;
  if (column >= uniforms.width) { return; }
  let cell = group.y * uniforms.width + column;
  let threshold = select(uniforms.threshold, filled.lines / uniforms.limit + 1u, uniforms.threshold == 0u);
  if (table[cell * CHANNELS + CHANNELS - 1u] < select(threshold, 1u, filled.cells <= uniforms.limit)) { return; }
  let line = atomicAdd(&heavy.lines, 1u);
  if (line >= uniforms.limit) {
    atomicSub(&heavy.lines, 1u);
    return;
  }
  let at = line * (CHANNELS + 1u);
  heavy.cells[at] = cell;
  for (var channel = 0u; channel < CHANNELS; channel++) {
    heavy.cells[at + 1u + channel] = table[cell * CHANNELS + channel];
    table[cell * CHANNELS + channel] = 0u;
  }
}
`;

export const LINE_CELLS_SHADER = /* wgsl */ `${FULLSCREEN}
struct Uniforms { width: u32, size: u32, slope: f32, scale: f32 }
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read> table: array<u32>;
@group(0) @binding(2) var<storage, read> edges: array<u32>;
override CHANNELS: u32 = 1u;

fn sums(x: u32, y: u32) -> vec4<u32> {
  let cell = (y * uniforms.width + x) * CHANNELS;
  if (CHANNELS == 1u) { return vec4<u32>(table[cell], 0u, 0u, 0u); }
  return vec4<u32>(table[cell], table[cell + 1u], table[cell + 2u], table[cell + 3u]);
}
@fragment
fn fragmentMain(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  let cell = vec2<u32>(position.xy);
  let left = edges[cell.x];
  let right = edges[cell.x + 1u];
  let bottom = edges[uniforms.size + 1u + cell.y];
  let top = edges[uniforms.size + 2u + cell.y];
  if (left == right || bottom == top) { return vec4<f32>(0.0); }
  let sum = sums(right, top) - sums(left, top) - sums(right, bottom) + sums(left, bottom);
  return vec4<f32>(sum) * uniforms.scale * max(1.0, abs(f32(cell.x) - f32(cell.y)) * uniforms.slope);
}
`;

const SUM_UNIFORMS = /* wgsl */ `
struct Uniforms { size: i32, fine: i32, swap: u32, samples: i32, width: f32, shares: u32, crowd: f32, lines: vec4<f32> }
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var source: texture_2d<f32>;
`;

export const LINE_FIRST_SUMS_SHADER = /* wgsl */ `${FULLSCREEN}${SUM_UNIFORMS}
const L = ${LINE_BLOCK_1};
@fragment
fn fragmentMain(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  let pixel = vec2<i32>(position.xy);
  let block = pixel.x / (L + 1);
  let slope = f32(pixel.x - block * (L + 1)) / f32(L);
  let unit = 1.0 / f32(uniforms.fine);
  let start = f32(pixel.y) * unit - f32(L / 2);
  var sum = vec4<f32>(0.0);
  for (var i = 0; i < L; i++) {
    let along = block * L + i;
    let low = start - slope * (f32(i) + 0.5 - f32(L / 2));
    let cross = i32(ceil(low - 0.5));
    if (along >= uniforms.size || cross < 0 || cross >= uniforms.size || f32(cross) + 0.5 >= low + unit) { continue; }
    sum += textureLoad(source, select(vec2<i32>(cross, along), vec2<i32>(along, cross), uniforms.swap != 0u), 0);
  }
  return sum;
}
`;

export const LINE_SECOND_SUMS_SHADER = /* wgsl */ `${FULLSCREEN}${SUM_UNIFORMS}
const K = ${LINE_BLOCK_1};
const L = ${LINE_BLOCK_2};
@fragment
fn fragmentMain(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  let pixel = vec2<i32>(position.xy);
  let block = pixel.x / (L + 1);
  let slope = f32(pixel.x - block * (L + 1)) / f32(L);
  let start = pixel.y - (L / 2) * uniforms.fine + (K / 2) * uniforms.fine;
  let column = i32(slope * f32(K) + 0.5);
  let blocks = (uniforms.size + K - 1) / K;
  let height = (uniforms.size + K) * uniforms.fine;
  var sum = vec4<f32>(0.0);
  for (var i = 0; i < L / K; i++) {
    let along = block * (L / K) + i;
    let cross = start + i32(floor(0.5 - slope * ((f32(i) + 0.5) * f32(K) - f32(L / 2)) * f32(uniforms.fine)));
    if (along >= blocks || cross < 0 || cross >= height) { continue; }
    sum += textureLoad(source, vec2<i32>(along * (K + 1) + column, cross), 0);
  }
  return sum;
}
`;

export const LINE_PICTURE_SHADER = /* wgsl */ `${FULLSCREEN}${SUM_UNIFORMS}
@group(0) @binding(2) var cells: texture_2d<f32>;
const L = ${LINE_BLOCK_2};
/** Place of a sample between the axes, from the one that the lines spread from. */
fn place(column: f32, i: i32) -> f32 {
  let t = min(1.0, (column + (f32(i) + 0.5) / f32(uniforms.samples)) / uniforms.width);
  return select(t, 1.0 - t, uniforms.swap != 0u);
}
/** Adds up cell by cell instead of block by block. */
fn exactSum(pixel: vec2<f32>) -> vec4<f32> {
  var sum = vec4<f32>(0.0);
  for (var i = 0; i < uniforms.samples; i++) {
    let t = place(pixel.x, i);
    let stretch = 1.0 / (1.0 - t);
    for (var along = 0; along < uniforms.size; along++) {
      let low = (pixel.y - t * (f32(along) + 0.5)) * stretch;
      let end = min(uniforms.size, i32(ceil(low + stretch - 0.5)));
      for (var cross = max(0, i32(ceil(low - 0.5))); cross < end; cross++) {
        sum += textureLoad(cells, select(vec2<i32>(cross, along), vec2<i32>(along, cross), uniforms.swap != 0u), 0);
      }
    }
  }
  return sum;
}
/** Adds up block by block, with the shares of blocks that reach into other rows if wanted. */
fn blockSum(pixel: vec2<f32>) -> vec4<f32> {
  let blocks = (uniforms.size + L - 1) / L;
  let height = (uniforms.size + L) * uniforms.fine;
  let fine = f32(uniforms.fine);
  let reach = select(0.0, fine * 0.5, uniforms.shares != 0u);
  var sum = vec4<f32>(0.0);
  for (var i = 0; i < uniforms.samples; i++) {
    let t = place(pixel.x, i);
    let stretch = 1.0 / (1.0 - t);
    let column = i32(min(1.0, t * stretch) * f32(L) + 0.5);
    for (var block = 0; block < blocks; block++) {
      let low = (pixel.y - t * f32(block * L + L / 2)) * stretch * fine;
      let high = low + stretch * fine;
      let first = max(0, i32(ceil(low - reach - 0.5)) + (L / 2) * uniforms.fine);
      let end = min(height, i32(ceil(high + reach - 0.5)) + (L / 2) * uniforms.fine);
      for (var cross = first; cross < end; cross++) {
        let middle = f32(cross - (L / 2) * uniforms.fine) + 0.5;
        let part = max(0.0, min(middle + reach, high) - max(middle - reach, low)) / fine;
        sum += textureLoad(source, vec2<i32>(block * (L + 1) + column, cross), 0) * select(1.0, part, uniforms.shares != 0u);
      }
    }
  }
  return sum;
}
@fragment
fn fragmentMain(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  let pixel = floor(position.xy);
  var sum = blockSum(pixel);
  let here = dot(sum, uniforms.lines);
  if (here < uniforms.crowd) {
    // Blocks can be a row of pixels off, which shows where some lines end next to none.
    let below = dot(blockSum(pixel - vec2<f32>(0.0, 1.0)), uniforms.lines);
    let above = dot(blockSum(pixel + vec2<f32>(0.0, 1.0)), uniforms.lines);
    if ((here == 0.0 && max(below, above) >= ${LINE_EDGE_LINES.toFixed(1)}) || (here >= ${LINE_EDGE_LINES.toFixed(1)} && min(below, above) == 0.0)) {
      sum = exactSum(pixel);
    }
  }
  return min(sum / f32(uniforms.samples), vec4<f32>(${LINE_COUNT_LIMIT.toFixed(1)}));
}
`;

/** Draws the lines of each cell in the list at once. */
export const LINE_HEAVY_LINES_SHADER = /* wgsl */ `
struct Uniforms { scale: f32, height: f32, width: u32 }
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read> heavy: array<u32>;
@group(0) @binding(2) var<storage, read> rows: array<u32>;
override CHANNELS: u32 = 1u;
struct Vertex {
  @builtin(position) position: vec4<f32>,
  @location(0) @interpolate(flat) sum: vec4<f32>,
}
@vertex
fn vertexMain(@builtin(vertex_index) index: u32, @builtin(instance_index) line: u32) -> Vertex {
  let at = 4u + line * (CHANNELS + 1u);
  let cell = heavy[at];
  let entry = select(uniforms.width + cell / uniforms.width, cell % uniforms.width, index == 0u);
  var sum = vec4<f32>(0.0);
  for (var channel = 0u; channel < CHANNELS; channel++) { sum[channel] = f32(heavy[at + 1u + channel]); }
  let y = (f32(rows[entry]) + 0.5) / uniforms.height;
  return Vertex(vec4<f32>(select(1.0, -1.0, index == 0u), 1.0 - 2.0 * y, 0.0, 1.0), sum * uniforms.scale);
}
@fragment
fn fragmentMain(input: Vertex) -> @location(0) vec4<f32> {
  return input.sum;
}
`;

const SHARES = /* wgsl */ `
struct Vertex {
  @builtin(position) position: vec4<f32>,
  @location(0) @interpolate(flat) ends: vec2<f32>,
  @location(1) @interpolate(flat) sum: vec4<f32>,
}
/** A strip that reaches over all pixels the line touches, for \`ends\` in rows from the top. */
fn strip(index: u32, ends: vec2<f32>, sum: vec4<f32>) -> Vertex {
  let right = (index & 1u) == 1u;
  let reach = 1.0 + abs(ends.y - ends.x) * 0.5 / uniforms.width;
  let y = select(ends.x, ends.y, right) + select(reach, -reach, index < 2u);
  return Vertex(vec4<f32>(select(-1.0, 1.0, right), 1.0 - 2.0 * y / uniforms.height, 0.0, 1.0), ends, sum * uniforms.scale);
}
@fragment
fn fragmentMain(input: Vertex) -> @location(0) vec4<f32> {
  let steep = max(1.0, abs(input.ends.y - input.ends.x) / uniforms.width);
  let steps = i32(ceil(steep));
  var share = 0.0;
  for (var i = 0; i < steps; i++) {
    let t = (input.position.x - 0.5 + (f32(i) + 0.5) / f32(steps)) / uniforms.width;
    let width = max(t, 1.0 - t);
    let start = mix(input.ends.x, input.ends.y, t) - input.position.y - width * 0.5;
    share += max(0.0, min(start + width, 0.5) - max(start, -0.5)) / width;
  }
  return input.sum * share * steep / f32(steps);
}
`;

/** Shares of the lines of each cell in the list. */
export const LINE_HEAVY_SHARES_SHADER = /* wgsl */ `
struct Uniforms { scale: f32, height: f32, entries: u32, width: f32 }
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read> heavy: array<u32>;
@group(0) @binding(2) var<storage, read> rows: array<u32>;
@vertex
fn vertexMain(@builtin(vertex_index) index: u32, @builtin(instance_index) line: u32) -> Vertex {
  let at = 4u + line * 5u;
  let cell = heavy[at];
  let ends = vec2<f32>(vec2<u32>(rows[cell % uniforms.entries], rows[uniforms.entries + cell / uniforms.entries])) + 0.5;
  return strip(index, ends, vec4<f32>(vec4<u32>(heavy[at + 1u], heavy[at + 2u], heavy[at + 3u], heavy[at + 4u])));
}
${SHARES}`;

/** Shares of lines that are drawn one by one. */
export const LINE_SHARES_SHADER = /* wgsl */ `
struct Uniforms { scale: f32, height: f32, entries: u32, width: f32 }
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@vertex
fn vertexMain(@builtin(vertex_index) index: u32, @location(0) ends: vec2<f32>, @location(1) color: vec4<f32>) -> Vertex {
  return strip(index, ends * uniforms.height, vec4<f32>(color.rgb * color.a, color.a));
}
${SHARES}`;

/** Takes the numbers of lines from one picture and their mean colors from the shares. */
export const LINE_MEANS_SHADER = /* wgsl */ `${FULLSCREEN}
@group(0) @binding(0) var lines: texture_2d<f32>;
@group(0) @binding(1) var shares: texture_2d<f32>;
@fragment
fn fragmentMain(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  let line = textureLoad(lines, vec2<i32>(position.xy), 0);
  let share = textureLoad(shares, vec2<i32>(position.xy), 0);
  return select(line, vec4<f32>(share.rgb * (line.a / share.a), line.a), share.a > 0.0);
}
`;

/** Pictures have their first row at the bottom, like in WebGL. */
export const LINE_DRAW_SHADER = /* wgsl */ `
struct Vertex {
  @builtin(position) position: vec4<f32>,
  @location(0) color: vec4<f32>,
}
@vertex
fn vertexMain(@builtin(vertex_index) index: u32, @location(0) y: f32, @location(1) color: vec4<f32>) -> Vertex {
  return Vertex(vec4<f32>(select(1.0, -1.0, (index & 1u) == 0u), 1.0 - 2.0 * y, 0.0, 1.0), color);
}
@fragment
fn fragmentMain(input: Vertex) -> @location(0) vec4<f32> {
  return vec4<f32>(input.color.rgb * input.color.a, input.color.a);
}
`;

export const LINE_COMPOSITE_SHADER = /* wgsl */ `${FULLSCREEN}
struct Uniforms {
  background: vec4<f32>,
  colors: array<vec4<f32>, 3>,
  first: vec4<f32>,
  strength: vec4<f32>,
  scale: vec4<f32>,
  coarse: vec4<i32>,
  left: i32,
  height: i32,
  styled: u32,
  gray: f32,
}
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var image0: texture_2d<f32>;
@group(0) @binding(2) var image1: texture_2d<f32>;
@group(0) @binding(3) var image2: texture_2d<f32>;

fn over(below: vec3<f32>, color: vec3<f32>, lines: f32, layer: i32) -> vec3<f32> {
  if (lines <= 0.0) { return below; }
  let clear = pow(1.0 - uniforms.first[layer], min(lines, 1.0)) * pow(1.0 - uniforms.colors[layer].a, max(lines - 1.0, 0.0));
  return mix(below, color, (1.0 - clear) * uniforms.strength[layer]);
}
@fragment
fn fragmentMain(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  let pixel = vec2<i32>(i32(position.x) - uniforms.left, uniforms.height - 1 - i32(position.y));
  var color = uniforms.background.rgb;
  if (uniforms.coarse.x > 0) {
    let sum = textureLoad(image0, pixel / uniforms.coarse.x, 0);
    var line = uniforms.colors[0].rgb;
    var lines = sum.r;
    if (uniforms.styled != 0u) {
      lines = sum.a;
      if (lines > 0.0) { line = sum.rgb / lines; }
    }
    line = mix(line, vec3<f32>(dot(line, vec3<f32>(0.2126, 0.7152, 0.0722))), uniforms.gray);
    color = over(color, line, lines * uniforms.scale.x, 0);
  }
  if (uniforms.coarse.y > 0) {
    color = over(color, uniforms.colors[1].rgb, textureLoad(image1, pixel / uniforms.coarse.y, 0).r * uniforms.scale.y, 1);
  }
  if (uniforms.coarse.z > 0) {
    color = over(color, uniforms.colors[2].rgb, textureLoad(image2, pixel / uniforms.coarse.z, 0).r * uniforms.scale.z, 2);
  }
  return vec4<f32>(color, uniforms.background.a);
}
`;

/** Entries of a stored 16-bit value per unit of the domain. */
export const LINE_VALUE_STEPS = PARALLEL_DENSITY_VALUE_STEPS;
