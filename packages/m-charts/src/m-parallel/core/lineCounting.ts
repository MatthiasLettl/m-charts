import type { ParallelBuffers } from './buffers.js';
import {
  countLines,
  createRowPlacer,
  heavyThreshold,
  lineColorShift,
  lineTableSize,
  readLineColors,
  readLineValues,
  sumLineTable,
  type AxisSteps,
  type HeavyCells,
  type LineRange,
  type RowGrid,
} from './lineTables.js';

/** Rows between two looks at the clock, about a fifth of a millisecond. */
const ROWS_PER_STEP = 65_536;
const CELLS_PER_STEP = 262_144;

/** Rows a layer draws: all active ones, or a list without duplicates. */
export interface LineRows {
  buffers: ParallelBuffers;
  count: number;
  /** Rows with a line from this axis to the next one, instead of `rows` and the mask of the buffers. */
  masks?: ReadonlyMap<string, Uint32Array>;
  rows?: Uint32Array;
  /** Uses the colors of the rows. */
  styled: boolean;
  /** Changes with the rows, their values or their colors. */
  version: number;
}

export interface LineCountRequest {
  a: AxisSteps;
  axisA: string;
  axisB: string;
  b: AxisSteps;
  layer: LineRows;
  /** For pictures while an axis moves, which need no exact steps. */
  motion: boolean;
}

function lineMask({ buffers, masks, rows }: LineRows, axis: string): Uint32Array | undefined {
  return masks?.get(axis) ?? (rows === undefined ? buffers.activeMask : undefined);
}

function listedRows({ masks, rows }: LineRows): Uint32Array | undefined {
  return masks === undefined ? rows : undefined;
}

/** Counts one table on the CPU, in slices that keep the page responsive. */
export class CpuLineCount {
  readonly channels: 1 | 4;
  readonly colorShift: number;
  readonly heavy: HeavyCells;
  readonly height: number;
  readonly table: Int32Array;
  readonly width: number;
  private nextRow = 0;
  private nextLine = 0;
  private valuesA: Float64Array | undefined;
  private valuesB: Float64Array | undefined;
  private colors: Uint32Array | undefined;

  constructor(private readonly request: LineCountRequest, reuse?: Int32Array) {
    this.channels = request.layer.styled ? 4 : 1;
    this.colorShift = this.channels === 4 ? lineColorShift(request.layer.buffers.recordCount) : 0;
    this.heavy = { cells: [], threshold: heavyThreshold(request.layer.count, request.motion, this.channels === 4 ? 255 / 2 ** this.colorShift : 1) };
    this.width = lineTableSize(request.a);
    this.height = lineTableSize(request.b);
    const length = this.width * this.height * this.channels;
    if (reuse !== undefined && reuse.length === length) this.table = reuse.fill(0);
    else this.table = new Int32Array(length);
  }

  get started(): boolean {
    return this.nextRow > 0;
  }

  /** Works until `deadline`, at least one step. Returns whether the table is complete. */
  run(deadline: number): boolean {
    const { a, axisA, axisB, b, layer } = this.request;
    const { buffers } = layer;
    const rows = listedRows(layer);
    const total = rows === undefined ? buffers.recordCount : rows.length;
    while (this.nextRow < total) {
      const from = this.nextRow;
      const to = Math.min(total, from + ROWS_PER_STEP);
      const first = rows === undefined ? from : rows[from]!;
      const last = rows === undefined ? to : rows[to - 1]! + 1;
      // A compact view of listed rows is read as a whole range, which may be longer than one step.
      const scratch = (current: Float64Array | undefined) =>
        current !== undefined && current.length >= last - first ? current : new Float64Array(Math.max(ROWS_PER_STEP, last - first));
      const valuesA = readLineValues(buffers.rawValuesByAxis[axisA], first, last, () => (this.valuesA = scratch(this.valuesA)));
      const valuesB = readLineValues(buffers.rawValuesByAxis[axisB], first, last, () => (this.valuesB = scratch(this.valuesB)));
      const style = this.channels === 4
        ? readLineColors(buffers, first, last, () => (this.colors ??= new Uint32Array(ROWS_PER_STEP))) : null;
      countLines({
        a, b, mask: lineMask(layer, axisA), table: this.table,
        shiftA: valuesA.shift, shiftB: valuesB.shift, valuesA: valuesA.values, valuesB: valuesB.values,
        ...(style === null ? {} : { colors: style.colors, colorShift: this.colorShift, shiftColors: style.shift }),
      }, from, to, rows);
      this.nextRow = to;
      if (performance.now() >= deadline) return false;
    }
    while (this.nextLine < this.height) {
      const to = Math.min(this.height, this.nextLine + Math.ceil(CELLS_PER_STEP / (this.width * this.channels)));
      sumLineTable(this.table, this.width, this.channels, this.nextLine, to, this.heavy);
      this.nextLine = to;
      if (to < this.height && performance.now() >= deadline) return false;
    }
    return true;
  }
}

/** Every line between two axes as heights of both ends, with one packed color per end. */
export function gatherLines(
  layer: LineRows, axisA: string, axisB: string, rangeA: LineRange, rangeB: LineRange, grid: RowGrid, from = 0, limit = Infinity,
): { colors: Uint32Array | null; count: number; next: number; positions: Float32Array } {
  const { buffers } = layer;
  const rows = listedRows(layer);
  const total = rows === undefined ? buffers.recordCount : rows.length;
  const capacity = Math.min(limit, layer.count, total - from);
  const positions = new Float32Array(capacity * 2);
  const colors = layer.styled ? new Uint32Array(capacity * 2) : null;
  const read = (axis: string) => {
    const values = buffers.rawValuesByAxis[axis] as { __parallelCompactGetValue?: (row: number) => number; readonly [row: number]: number } | undefined;
    return values?.__parallelCompactGetValue ?? ((row: number) => values?.[row] ?? Number.NaN);
  };
  const readA = read(axisA);
  const readB = read(axisB);
  const placeA = createRowPlacer(rangeA, grid);
  const placeB = createRowPlacer(rangeB, grid);
  const style = colors === null ? null : createColorReader(buffers);
  const mask = lineMask(layer, axisA);
  let count = 0;
  let index = from;
  for (; index < total && count < capacity; index++) {
    const row = rows === undefined ? index : rows[index]!;
    if (mask !== undefined && (mask[row >>> 5]! & (1 << (row & 31))) === 0) continue;
    if (style !== null) {
      const color = style(row);
      if (color >>> 24 === 0) continue;
      colors![count * 2] = colors![count * 2 + 1] = color;
    }
    positions[count * 2] = placeA(readA(row));
    positions[count * 2 + 1] = placeB(readB(row));
    count++;
  }
  return { colors, count, next: index, positions };
}

function createColorReader(buffers: ParallelBuffers): (row: number) => number {
  const scratch = new Uint32Array(1);
  const direct = readLineColors(buffers, 0, 0, () => scratch);
  if (direct !== null && direct.colors !== scratch) return (row) => direct.colors[row]!;
  return (row) => readLineColors(buffers, row, row + 1, () => scratch)!.colors[0]!;
}

/** `rows` without rows that are hidden, missing or listed twice, in ascending order. */
export function normalizeLineRows(buffers: ParallelBuffers, rows: Uint32Array): Uint32Array {
  const { activeMask: mask, recordCount } = buffers;
  let previous = -1;
  let clean = true;
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!;
    if (row <= previous || row >= recordCount || (mask !== undefined && (mask[row >>> 5]! & (1 << (row & 31))) === 0)) {
      clean = false;
      break;
    }
    previous = row;
  }
  if (clean) return rows;
  const bits = new Uint32Array(Math.ceil(recordCount / 32));
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!;
    if (row < recordCount) bits[row >>> 5]! |= 1 << (row & 31);
  }
  let count = 0;
  const result = new Uint32Array(Math.min(rows.length, recordCount));
  for (let word = 0; word < bits.length; word++) {
    let set = bits[word]! & (mask === undefined ? -1 : mask[word] ?? 0);
    for (; set !== 0; set &= set - 1) result[count++] = word * 32 + 31 - Math.clz32(set & -set);
  }
  return result.subarray(0, count);
}

/** Rows a mask of `recordCount` bits leaves visible. */
export function countActiveRows(mask: Uint32Array | undefined, recordCount: number): number {
  if (mask === undefined) return recordCount;
  let count = 0;
  const words = recordCount >>> 5;
  for (let word = 0; word < words; word++) count += countBits(mask[word]! | 0);
  const rest = recordCount & 31;
  return rest === 0 ? count : count + countBits(mask[words]! & ((1 << rest) - 1));
}

function countBits(word: number): number {
  word -= (word >>> 1) & 0x55555555;
  word = (word & 0x33333333) + ((word >>> 2) & 0x33333333);
  return Math.imul((word + (word >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}
