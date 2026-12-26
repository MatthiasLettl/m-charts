import type { NumberColumn } from '../../m-histogram/core/binCounts.js';

/** How the graphics card reads a column. The bits are the same as in the array. */
export interface NumberFormat {
  readonly bits: 8 | 16 | 32 | 64;
  readonly kind: 'float' | 'signed' | 'unsigned';
}

export function getNumberFormat(values: NumberColumn): NumberFormat {
  return {
    bits: values.BYTES_PER_ELEMENT * 8 as NumberFormat['bits'],
    kind: values instanceof Float32Array || values instanceof Float64Array ? 'float'
      : values instanceof Int8Array || values instanceof Int16Array || values instanceof Int32Array ? 'signed' : 'unsigned',
  };
}

export interface CountVariant extends NumberFormat {
  /** Zero without classes. */
  readonly classBits: 0 | 8 | 16;
  readonly hasMarks: boolean;
  readonly hasMask: boolean;
  /** Places in the memory of a workgroup, or zero to count in the result at once. */
  readonly localSize: number;
  /** The first row with the smallest value of a class takes one step more, and two for numbers of 64 bits. */
  readonly step: 'count' | 'low' | 'row';
}

/** A workgroup counts so many rows. */
export const ROWS_PER_GROUP = 1 << 16;
export const PARAMS_BYTES = 32;

/** Where the result has its parts, in numbers from the start. */
export function planFound(cellCount: number, classCount: number): Record<'high' | 'low' | 'marked' | 'rows' | 'size', number> {
  const places = cellCount * classCount;
  const rows = places + cellCount;
  return { high: rows + places, low: rows + places * 2, marked: places, rows, size: rows + places * 3 };
}

/**
 * Counts values between ascending `starts`. It only compares integers: `Key` is
 * the value in an order of two integers, which keeps all bits of a float. The
 * position from a division says where to look first, whatever it is rounded to.
 */
export function createCountShader({ bits, classBits, hasMarks, hasMask, kind, localSize, step }: CountVariant): string {
  const isWide = bits === 64;
  const sign = kind === 'signed' ? 2 ** (bits - 1) : 0;
  const readBits = (name: string, width: number) => width === 32 ? `${name}[row]`
    : `(${name}[row / ${32 / width}u] >> (row % ${32 / width}u * ${width}u)) & ${2 ** width - 1}u`;
  const isLocal = localSize > 0 && step === 'count';
  const hasClasses = classBits > 0;
  return /* wgsl */ `
struct Params {
  rowCount: u32,
  firstRow: u32,
  cellCount: u32,
  classCount: u32,
  low: vec2f,
  scale: f32,
  shift: f32,
};
alias Key = vec2u;

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> values: array<${isWide ? 'vec2u' : 'u32'}>;
@group(0) @binding(2) var<storage, read> starts: array<Key>;
@group(0) @binding(3) var<storage, read_write> found: array<atomic<u32>>;
${hasMask ? '@group(0) @binding(4) var<storage, read> shown: array<u32>;' : ''}
${hasMarks ? '@group(0) @binding(5) var<storage, read> marks: array<u32>;' : ''}
${hasClasses ? '@group(0) @binding(6) var<storage, read> classes: array<u32>;' : ''}
${isLocal ? `var<workgroup> counts: array<atomic<u32>, ${localSize}>;` : ''}

// Zero has one key for both of its signs.
fn readKey(row: u32) -> Key {
${isWide ? `  let value = values[row];
  let isNegative = value.y > 0x80000000u || (value.y == 0x80000000u && value.x > 0u);
  return select(Key(value.y | 0x80000000u, value.x), ~value.yx, isNegative);`
    : kind === 'float' ? `  let value = values[row];
  return Key(select(value | 0x80000000u, ~value, value > 0x80000000u), 0u);`
      : `  return Key((${readBits('values', bits)}) ^ ${sign}u, 0u);`}
}

fn findPosition(row: u32, key: Key) -> f32 {
${isWide ? `  let value = values[row];
  let exponent = i32((value.y >> 20u) & 0x7ffu) - 1023;
  if (exponent < -126 || exponent > 127) { return 0.0; }
  let sign = value.y & 0x80000000u;
  let high = bitcast<f32>(sign | (u32(exponent + 127) << 23u) | ((value.y & 0xfffffu) << 3u) | (value.x >> 29u));
  let rest = ldexp(f32(value.x & 0x1fffffffu), max(exponent - 52, -126));
  return ((high - params.low.x) + (select(rest, -rest, sign != 0u) - params.low.y)) * params.scale;`
    : kind === 'float' ? '  return (bitcast<f32>(values[row]) - params.low.x) * params.scale;'
      : '  return f32(key.x - starts[0].x) * params.scale + params.shift;'}
}

fn isFrom(key: Key, start: Key) -> bool {
  return key.x > start.x || (key.x == start.x && key.y >= start.y);
}

// Zero for a value outside of all cells.
fn findCell(row: u32, key: Key) -> u32 {
  let last = params.cellCount - 1u;
  if (!isFrom(key, starts[0]) || isFrom(key, starts[last])) { return 0u; }
  var cell = min(u32(max(findPosition(row, key), 0.0)), last - 1u) + 1u;
  while (cell > 1u && !isFrom(key, starts[cell - 1u])) { cell--; }
  while (cell < last && isFrom(key, starts[cell])) { cell++; }
  return cell;
}

fn add(place: u32) {
  ${isLocal ? 'atomicAdd(&counts[place], 1u);' : 'atomicAdd(&found[place], 1u);'}
}

// Finds the smallest number, as the result starts with zeros.
fn keepSmallest(place: u32, value: u32) {
  if (atomicLoad(&found[place]) < ~value) { atomicMax(&found[place], ~value); }
}

fn count(row: u32${hasMarks ? ', isMarked: bool' : ''}) {
  let key = readKey(row);
  let cell = findCell(row, key);
  if (cell == 0u) { return; }
  let places = params.cellCount * params.classCount;
  let place = cell * params.classCount${hasClasses ? ` + (${readBits('classes', classBits)})` : ''};
  let rowAt = places + params.cellCount + place;
${step === 'count' ? `  add(place);
  ${hasMarks ? 'if (isMarked) { add(places + cell); }' : ''}
  ${hasClasses ? 'keepSmallest(rowAt + places, key.x);' : ''}` : `
  if (atomicLoad(&found[rowAt + places]) != ~key.x) { return; }
  ${step === 'low' ? 'keepSmallest(rowAt + places * 2u, key.y);' : `
  ${isWide ? 'if (atomicLoad(&found[rowAt + places * 2u]) != ~key.y) { return; }' : ''}
  keepSmallest(rowAt, params.firstRow + row);`}`}
}

@compute @workgroup_size(256) fn main(
  @builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) index: u32,
) {
  let firstWord = group.x * ${ROWS_PER_GROUP / 32}u + index * ${ROWS_PER_GROUP / 32 / 256}u;
  for (var word = firstWord; word < firstWord + ${ROWS_PER_GROUP / 32 / 256}u; word++) {
    if (word * 32u >= params.rowCount) { break; }
    ${hasMask ? `let bits = shown[word];
    if (bits == 0u) { continue; }` : ''}
    ${hasMarks ? 'let marked = marks[word];' : ''}
    for (var bit = 0u; bit < min(32u, params.rowCount - word * 32u); bit++) {
      ${hasMask ? 'if (((bits >> bit) & 1u) == 0u) { continue; }' : ''}
      count(word * 32u + bit${hasMarks ? ', ((marked >> bit) & 1u) == 1u' : ''});
    }
  }
${isLocal ? `  workgroupBarrier();
  let used = params.cellCount * params.classCount${hasMarks ? ' + params.cellCount' : ''};
  for (var place = index; place < used; place += 256u) {
    let sum = atomicLoad(&counts[place]);
    if (sum > 0u) { atomicAdd(&found[place], sum); }
  }` : ''}
}
`;
}
