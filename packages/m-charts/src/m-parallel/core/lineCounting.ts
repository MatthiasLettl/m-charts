import { continues, markAppended } from '../../plot-engine/core/appendedRows.js';
import { mixBits } from '../../plot-engine/core/mixBits.js';
import { countLinesAside, countsLinesOnThreads, createRowRunner, MIN_KERNEL_ROWS, type LineCounter, type LineCounting } from '../../plot-engine/core/rowKernels.js';
import { hasThreads, type TableCount } from '../../plot-engine/core/rowKernelThreads.js';
import type { ParallelBrushIntervals, ParallelBuffers } from './buffers.js';
import { isNumericColumn } from './columnRange.js';
import { createRowMask, getRowMaskCount, getRowMaskIndices, rowMaskLength, type RowMask } from '../../client-data-view/core/rowMask.js';
import { boundParallelBuffers, sameSteps, type KeptLineCounts } from './keptLineCounts.js';
import {
  countLines,
  createLookup,
  createRowPlacer,
  hasFewCells,
  heavyCellLimit,
  heavyThreshold,
  lineColorShift,
  lineTableSize,
  readLineColors,
  readLineValues,
  sumLineTable,
  type AxisSteps,
  type LineRange,
  type RowGrid,
} from './lineTables.js';
import { intersectRows, LISTED_ROWS, type MarkedRows } from './markedRows.js';
import { getPaintedRows, getStoredColors, openColorStore, paintListedRows, type ColorStore } from './paintedStyles.js';

/** Rows between two looks at the clock, about a fifth of a millisecond. */
const ROWS_PER_STEP = 65_536;
/** The same for kernels, whose steps get twice as large or half as large until they take this long. All cores together can take the largest ones. */
const MIN_KERNEL_STEP = 2 ** 18;
const MIN_THREAD_STEP = 2 ** 20;
const MAX_KERNEL_STEP = 2 ** 23;
const QUICK_STEP_MS = 2;
const SLOW_STEP_MS = 5;
const CELLS_PER_STEP = 262_144;

/** Kernels count about this many rows, for estimates, and colored ones take longer. */
const CPU_ROWS_PER_MS = 600_000;
const COLORED_ROWS_PER_MS = 200_000;
/** A sample has runs of this many rows. Single rows from all over the columns would take much longer to read. */
const SAMPLE_RUN = 4096;

/** About how long the page takes to count all lines of a layer between two axes. */
export function cpuCountMs({ buffers: { recordCount }, styled }: LineRows): number {
  return recordCount / (styled ? COLORED_ROWS_PER_MS : CPU_ROWS_PER_MS);
}

/** Whether all cores count the lines of all rows. */
export function countsOnThreads(request: LineCountRequest): boolean {
  const lines = createKernelLines(request, undefined, 0);
  return lines !== null && countsLinesOnThreads(lines, request.layer.buffers.recordCount);
}

/** Rows a layer draws: all active ones, or a list without duplicates. */
export interface LineRows {
  /** Only rows inside of these as well, which a graphics card can decide by itself. `count` is a guess then. */
  brushes?: ParallelBrushIntervals;
  buffers: ParallelBuffers;
  count: number;
  /** A stream adds rows at the end, so that counts go on from the ones before. */
  grows?: boolean;
  /** Place among the layers of the plot. */
  layer?: number;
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
  /** About this share of the rows stands for all of them, for a first picture. */
  share?: number;
}

function lineMask({ buffers, masks, rows }: LineRows, axis: string): Uint32Array | undefined {
  return masks?.get(axis) ?? (rows === undefined ? buffers.activeMask : undefined);
}

function listedRows({ masks, rows }: LineRows): Uint32Array | undefined {
  return masks === undefined ? rows : undefined;
}

/** Rows to go through: a range, or a list. Listed rows are taken away again with sign -1. */
interface RowPass {
  from?: number;
  mask?: Uint32Array;
  rows?: Uint32Array;
  sign?: 1 | -1;
  table: Int32Array;
  total: number;
}

/** Counts one table on the CPU, in slices that keep the page responsive. */
export class CpuLineCount {
  readonly channels: 1 | 4;
  readonly colorShift: number;
  /** The cells as in `HeavyCells`, once the table is complete. */
  readonly heavy: { cells: Uint32Array; threshold: number };
  readonly height: number;
  readonly table: Int32Array;
  /** What an opaque line adds to its cell, less for a line that stands for others too. */
  readonly unit: number;
  readonly width: number;
  /** What the loop finds, see `sumLineTable`. */
  private readonly heavyCells: number[] = [];
  /** Counts of an earlier brush that this one goes on from. */
  private counts: Int32Array | undefined;
  private nextLine = 0;
  private nextPass = 0;
  private nextRow = 0;
  private passes: RowPass[] | undefined;
  private valuesA: Float64Array | undefined;
  private valuesB: Float64Array | undefined;
  private colors: Uint32Array | undefined;
  /** Counts rows with a kernel, or null for the loops. */
  private countRows: ((from: number, to: number) => void) | null = null;
  private minStep = ROWS_PER_STEP;
  private step = ROWS_PER_STEP;
  private places: Uint32Array | undefined;
  /** Gets the colors of all rows before the first count. */
  private readonly store: ColorStore | undefined;
  private readonly sample: { from: number; total: number }[] | undefined;

  /** A `counter` has the memory for one table at a time. Without `aside`, no other thread has counted the rows already. */
  constructor(
    private readonly request: LineCountRequest, private readonly counter?: LineCounter | null, private readonly kept?: KeptLineCounts<Int32Array>, aside?: Int32Array,
  ) {
    this.channels = request.layer.styled ? 4 : 1;
    this.colorShift = this.channels === 4 ? lineColorShift(request.layer.buffers.recordCount) : 0;
    const total = lineRowTotal(request.layer);
    this.sample = request.share === undefined ? undefined : sampleRuns(total, request.share);
    const share = this.sample === undefined ? 1 : this.sample.length * SAMPLE_RUN / total;
    const unit = this.channels === 4 ? 255 / 2 ** this.colorShift : 1;
    this.unit = unit * share;
    this.heavy = { cells: new Uint32Array(0), threshold: heavyThreshold(request.layer.count * share, request.motion, unit) };
    this.width = lineTableSize(request.a);
    this.height = lineTableSize(request.b);
    const cellCount = this.width * this.height;
    this.table = counter?.clear(cellCount, this.channels) ?? new Int32Array(cellCount * this.channels);
    if (aside === undefined) {
      if (counter && this.sample === undefined && !kept?.has(request, Infinity)) this.store = openLayerColors(request.layer);
      return;
    }
    this.counts = aside;
    this.passes = [];
  }

  get started(): boolean {
    return this.passes !== undefined || this.store !== undefined;
  }

  /** Works until `deadline`, at least one step. Returns whether the table is complete. */
  run(deadline: number): boolean {
    if (this.store !== undefined && !this.store.run(deadline)) return false;
    this.passes ??= this.plan();
    for (; this.nextPass < this.passes.length; this.nextPass++, this.nextRow = 0) {
      const pass = this.passes[this.nextPass]!;
      this.nextRow = Math.max(this.nextRow, pass.from ?? 0);
      while (this.nextRow < pass.total) {
        this.count(pass);
        if (performance.now() >= deadline) return false;
      }
    }
    if (this.nextLine === 0) {
      if (this.countRows !== null) this.counter!.finish();
      if (this.counts !== undefined) this.table.set(this.counts);
      if (this.kept?.follows(this.request)) this.kept.keep(this.request, this.counts ??= this.table.slice(), this.table.byteLength);
    }
    const limit = heavyCellLimit(this.request.motion);
    if (this.nextLine === 0 && (this.counter?.hasFewCells(limit) ?? hasFewCells(this.table, this.channels, limit))) this.heavy.threshold = 1;
    while (this.nextLine < this.height) {
      const to = Math.min(this.height, this.nextLine + Math.ceil(CELLS_PER_STEP / (this.width * this.channels)));
      if (this.counter) this.counter.sum(this.width, this.nextLine, to, this.heavy.threshold);
      else sumLineTable(this.table, this.width, this.channels, this.nextLine, to, { cells: this.heavyCells, threshold: this.heavy.threshold });
      this.nextLine = to;
      if (to < this.height && performance.now() >= deadline) return false;
    }
    this.heavy.cells = this.counter?.takeHeavyCells() ?? Uint32Array.from(this.heavyCells);
    return true;
  }

  private plan(): RowPass[] {
    const { request, table } = this;
    const { layer } = request;
    const mask = lineMask(layer, request.axisA);
    const earlier = this.kept?.take(request) ?? null;
    if (earlier !== null) {
      const { counts } = earlier;
      this.counts = counts;
      if ('from' in earlier) return [{ from: earlier.from, ...(mask ? { mask } : {}), table: counts, total: layer.buffers.recordCount }];
      // Only a graphics card counts rows without knowing which ones change.
      const { added, removed } = earlier.change!;
      return [
        { rows: removed, sign: -1, table: counts, total: removed.length },
        { rows: added, table: counts, total: added.length },
      ];
    }
    const rows = listedRows(layer);
    const lines = rows === undefined && this.counter ? createKernelLines(request, mask, this.colorShift) : null;
    this.countRows = lines && this.counter!.prepare(lines);
    if (this.countRows !== null) {
      const { rawValuesByAxis } = layer.buffers;
      this.step = this.minStep = hasThreads([rawValuesByAxis[request.axisA], rawValuesByAxis[request.axisB]]) ? MIN_THREAD_STEP : MIN_KERNEL_STEP;
    }
    return (this.sample ?? [{ total: lineRowTotal(layer) }]).map((run) => ({ ...run, ...(mask ? { mask } : {}), ...(rows ? { rows } : {}), table }));
  }

  private count({ mask, rows, sign = 1, table, total }: RowPass): void {
    const { a, axisA, axisB, b, layer: { buffers } } = this.request;
    const from = this.nextRow;
    const to = this.nextRow = Math.min(total, from + this.step);
    if (this.countRows !== null) {
      const started = performance.now();
      this.countRows(from, to);
      const durationMs = performance.now() - started;
      if (durationMs < QUICK_STEP_MS) this.step = Math.min(MAX_KERNEL_STEP, this.step * 2);
      else if (durationMs > SLOW_STEP_MS) this.step = Math.max(this.minStep, this.step / 2);
      return;
    }
    const columnA = buffers.rawValuesByAxis[axisA];
    const columnB = buffers.rawValuesByAxis[axisB];
    if (rows !== undefined && !(ArrayBuffer.isView(columnA) && ArrayBuffer.isView(columnB) && (this.channels === 1 || getPackedColors(buffers)))) {
      this.countGathered(rows.subarray(from, to), table, sign);
      return;
    }
    const valuesA = readLineValues(columnA, from, to, () => (this.valuesA ??= new Float64Array(ROWS_PER_STEP)));
    const valuesB = readLineValues(columnB, from, to, () => (this.valuesB ??= new Float64Array(ROWS_PER_STEP)));
    const style = this.channels === 1 ? null : readLineColors(buffers, from, to, () => (this.colors ??= new Uint32Array(ROWS_PER_STEP + 32)));
    countLines({
      a, b, mask, sign, table,
      shiftA: valuesA.shift, shiftB: valuesB.shift, valuesA: valuesA.values, valuesB: valuesB.values,
      ...(style === null ? {} : { colors: style.colors, colorShift: this.colorShift, shiftColors: style.shift }),
    }, from, to, rows);
  }

  /** Listed rows of a compact view are read one by one, as they can lie far apart. */
  private countGathered(rowNumbers: Uint32Array, table: Int32Array, sign: 1 | -1): void {
    const { a, axisA, axisB, b, layer: { buffers } } = this.request;
    const count = rowNumbers.length;
    const readA = createValueReader(buffers, axisA);
    const readB = createValueReader(buffers, axisB);
    const valuesA = this.valuesA ??= new Float64Array(ROWS_PER_STEP);
    const valuesB = this.valuesB ??= new Float64Array(ROWS_PER_STEP);
    const places = this.places ??= Uint32Array.from({ length: ROWS_PER_STEP }, (_, index) => index);
    for (let index = 0; index < count; index++) valuesA[index] = readA(rowNumbers[index]!);
    for (let index = 0; index < count; index++) valuesB[index] = readB(rowNumbers[index]!);
    const colors = this.channels === 4 ? readListedColors(buffers, rowNumbers) : undefined;
    countLines({
      a, b, colorShift: this.colorShift, rowNumbers, shiftA: 0, shiftB: 0, sign, table, valuesA, valuesB, ...(colors ? { colors } : {}),
    }, 0, count, places);
  }
}

export interface AsideCounts {
  /** Settles as soon as one more request is ready. */
  readonly news: Promise<void> | null;
  /** The requests that are open, and those that are ready. */
  readonly known: readonly LineCountRequest[];
  readonly open: ReadonlySet<LineCountRequest>;
  readonly ready: LineCountRequest | null;
}

/** Tables that other threads count while the page goes on, all pairs of axes side by side. */
export class AsideLineCounts {
  private running: { readonly count: TableCount; readonly request: LineCountRequest; readonly store: ColorStore | undefined }[] = [];

  /** Goes on with these requests only, and starts the ones that are new. The page has to count those that are neither open nor ready. */
  update(requests: readonly LineCountRequest[]): AsideCounts {
    const find = (request: LineCountRequest) => this.running.find((entry) => isSameRequest(entry.request, request));
    const wanted = new Set(requests.map(find));
    for (const entry of this.running) if (!wanted.has(entry)) entry.count.cancel();
    this.running = this.running.filter((entry) => wanted.has(entry));
    const { layer: shared } = requests[0] ?? {};
    const store = shared && openLayerColors(shared);
    const painting = shared && !store?.isComplete && hasSharedColors(shared) ? getPaintedRows(shared.buffers.styleBuffers)?.painting : undefined;
    const added = requests.slice(0, MAX_ASIDE).filter((request) => find(request) === undefined).flatMap((request) => {
      const { a, axisA, b, layer } = request;
      const { recordCount } = layer.buffers;
      if (listedRows(layer) !== undefined || layer.grows === true || recordCount !== shared!.buffers.recordCount) return [];
      const lines = createKernelLines(request, lineMask(layer, axisA), layer.styled ? lineColorShift(recordCount) : 0);
      return lines === null ? [] : [{ length: lineTableSize(a) * lineTableSize(b) * (layer.styled ? 4 : 1), lines, request }];
    });
    if (added.length > 0) {
      const usesColors = added.some(({ lines }) => painting !== undefined && lines.colors?.values === painting);
      const mask = shared?.buffers.activeMask;
      const paint = usesColors
        ? { painting: painting!, ...(store ? { out: store.colors } : mask && { rows: { mask, op: 'mask' as const } }) } : undefined;
      const counts = countLinesAside(added, shared!.buffers.recordCount, paint) ?? [];
      // All colors are there before the first of these counts, but not before counts without colors.
      counts.forEach((count, index) => { this.running.push({ count, request: added[index]!.request, store: usesColors ? store : undefined }); });
    }
    const open = new Set(requests.filter((request) => find(request)?.count.state === 'running'));
    return {
      known: this.running.filter(({ count }) => count.state !== 'failed').map(({ request }) => request),
      news: open.size === 0 ? null : Promise.race(this.running.filter(({ count }) => count.state === 'running').map(({ count }) => count.settled)),
      open, ready: requests.find((request) => find(request)?.count.state === 'done') ?? null,
    };
  }

  /** The counts of a request that is ready. */
  take(request: LineCountRequest): Int32Array | undefined {
    const at = this.running.findIndex((entry) => entry.count.state === 'done' && isSameRequest(entry.request, request));
    if (at < 0) return undefined;
    const [{ count, store }] = this.running.splice(at, 1) as [(typeof this.running)[number]];
    store?.complete();
    return count.table;
  }
}

/** More tables at a time would only take memory. */
const MAX_ASIDE = 12;

function isSameRequest(left: LineCountRequest, right: LineCountRequest): boolean {
  return left.layer === right.layer && left.axisA === right.axisA && left.axisB === right.axisB && left.share === right.share &&
    sameSteps(left.a, right.a) && sameSteps(left.b, right.b);
}

/** Rows that lie evenly all over the data, but not at the same place of each stretch, as rows can repeat after a few. */
export function sampleRuns(total: number, share: number): { from: number; total: number }[] {
  const count = Math.max(1, Math.floor(total * Math.min(1, share) / SAMPLE_RUN));
  const stretch = total / count;
  return Array.from({ length: count }, (_, index) => {
    const from = Math.floor((index * stretch + mixBits(index) / 2 ** 32 * (stretch - SAMPLE_RUN)) / 32) * 32;
    return { from, total: from + SAMPLE_RUN };
  });
}

/** Whether several pairs of axes show the same rows, so that each of them should only be painted once. */
function hasSharedColors({ buffers, masks, rows, styled }: LineRows): boolean {
  return styled && rows === undefined && masks === undefined && buffers.axisCount > 2;
}

/** Colors for all rows, if most of them are visible. */
function openLayerColors(layer: LineRows): ColorStore | undefined {
  const { buffers: { recordCount, styleBuffers }, count } = layer;
  return hasSharedColors(layer) && count * 2 > recordCount ? openColorStore(styleBuffers, recordCount) : undefined;
}

function createKernelLines({ a, axisA, axisB, b, layer }: LineCountRequest, mask: Uint32Array | undefined, shift: number): LineCounting | null {
  const { buffers, styled } = layer;
  const [valuesA, valuesB] = [buffers.rawValuesByAxis[axisA], buffers.rawValuesByAxis[axisB]];
  const colors = styled ? getPackedColors(buffers) ?? getPaintedRows(buffers.styleBuffers)?.painting ?? null : undefined;
  if (!isNumericColumn(valuesA) || !isNumericColumn(valuesB) || colors === null) return null;
  return {
    a: { ...createLookup(a), values: valuesA }, b: { ...createLookup(b), values: valuesB },
    ...(colors ? { colors: { shift, values: colors } } : {}), rows: mask ? { mask, op: 'mask' } : { op: 'all' }, width: lineTableSize(a),
  };
}

/** Number of rows that `gatherLines` looks through. */
export function lineRowTotal(layer: LineRows): number {
  return listedRows(layer)?.length ?? layer.buffers.recordCount;
}

/** Every line between two axes as heights of both ends, with one packed color per end. */
export function gatherLines(
  layer: LineRows, axisA: string, axisB: string, rangeA: LineRange, rangeB: LineRange, grid: RowGrid, from = 0, limit = Infinity,
): { colors: Uint32Array | null; count: number; next: number; positions: Float32Array } {
  const { buffers } = layer;
  const rows = listedRows(layer);
  const total = lineRowTotal(layer);
  const capacity = Math.min(limit, layer.count, total - from);
  const positions = new Float32Array(capacity * 2);
  const colors = layer.styled ? new Uint32Array(capacity * 2) : null;
  const readA = createValueReader(buffers, axisA);
  const readB = createValueReader(buffers, axisB);
  const placeA = createRowPlacer(rangeA, grid);
  const placeB = createRowPlacer(rangeB, grid);
  const mask = lineMask(layer, axisA);
  const found = new Uint32Array(Math.min(ROWS_PER_STEP, capacity));
  let count = 0;
  let index = from;
  while (index < total && count < capacity) {
    const room = Math.min(found.length, capacity - count);
    let foundCount = 0;
    for (; index < total && foundCount < room; index++) {
      const row = rows === undefined ? index : rows[index]!;
      if (mask === undefined || (mask[row >>> 5]! & (1 << (row & 31))) !== 0) found[foundCount++] = row;
      // A brush can leave long runs of rows without lines.
      else if (rows === undefined && mask[row >>> 5] === 0) index = Math.min(total - 1, row | 31);
    }
    const listed = found.subarray(0, foundCount);
    const style = colors === null ? null : readListedColors(buffers, listed);
    for (let at = 0; at < foundCount; at++) {
      if (style !== null) {
        if (style[at]! >>> 24 === 0) continue;
        colors![count * 2] = colors![count * 2 + 1] = style[at]!;
      }
      positions[count * 2] = placeA(readA(listed[at]!));
      positions[count * 2 + 1] = placeB(readB(listed[at]!));
      count++;
    }
  }
  return { colors, count, next: index, positions };
}

function createValueReader(buffers: ParallelBuffers, axis: string): (row: number) => number {
  const values = buffers.rawValuesByAxis[axis] as { __parallelCompactGetValue?: (row: number) => number; readonly [row: number]: number } | undefined;
  return values?.__parallelCompactGetValue ?? ((row) => values?.[row] ?? Number.NaN);
}

/** The colors of rows from all over the data. */
function readListedColors(buffers: ParallelBuffers, rows: Uint32Array): Uint32Array {
  const painted = getStoredColors(buffers.styleBuffers) === undefined ? getPaintedRows(buffers.styleBuffers) : undefined;
  if (painted !== undefined) return paintListedRows(painted.painting, rows);
  const packed = getPackedColors(buffers);
  if (packed !== null) return rows.map((row) => packed[row]!);
  const scratch = new Uint32Array(1);
  return rows.map((row) => readLineColors(buffers, row, row + 1, () => scratch)!.colors[0]!);
}

/** All colors as they are in memory, or null if they have to be put together. */
function getPackedColors(buffers: ParallelBuffers): Uint32Array | null {
  const stored = getStoredColors(buffers.styleBuffers);
  if (stored !== undefined) return stored;
  if (getPaintedRows(buffers.styleBuffers) !== undefined) return null;
  const scratch = new Uint32Array(0);
  const colors = readLineColors(buffers, 0, 0, () => scratch)?.colors;
  return colors === undefined || colors === scratch ? null : colors;
}

/** A layer with those of the marked rows that are visible, or null without any. */
export function createMarkedLayer(buffers: ParallelBuffers, marked: MarkedRows): Omit<LineRows, 'version'> | null {
  const { activeMask, recordCount } = buffers;
  let { count, mask } = marked;
  let rows: Uint32Array | undefined;
  if (mask === undefined) {
    rows = normalizeLineRows(buffers, marked.rows);
    count = rows.length;
    if (count > LISTED_ROWS) mask = createRowMask(rows, recordCount);
  } else if (count <= LISTED_ROWS && marked.activeMask === activeMask) rows = marked.rows;
  else {
    if (mask.length < rowMaskLength(recordCount)) {
      // A stream has brought more rows.
      const longer = new Uint32Array(rowMaskLength(recordCount));
      longer.set(mask);
      mask = longer;
    }
    if (marked.activeMask !== activeMask) ({ count, mask } = intersectRows(mask, activeMask, recordCount));
  }
  if (count === 0) return null;
  // Apps can change their own lists and the ones of events.
  if (count <= LISTED_ROWS) return { buffers, count, rows: rows === undefined ? getRowMaskIndices(mask!) : rows === marked.rows ? rows.slice() : rows, styled: false };
  const own = { ...buffers, activeMask: mask };
  // Nobody else has this mask, so that it stays as it is.
  if (boundParallelBuffers.has(buffers)) boundParallelBuffers.add(own);
  return { buffers: own, count, styled: false };
}

/** Whether two layers of marked rows with the same data have the same rows. */
export function hasSameMarks(left: Omit<LineRows, 'version'> | null, right: Omit<LineRows, 'version'> | null): boolean {
  if (left === null || right === null) return left === right;
  if (left.count !== right.count || left.brushes !== undefined || right.brushes !== undefined || (left.rows === undefined) !== (right.rows === undefined)) return false;
  const [rows, others] = [left, right].map((layer) => layer.rows ?? layer.buffers.activeMask!) as [Uint32Array, Uint32Array];
  for (let index = 0; index < rows.length; index++) if (rows[index] !== others[index]) return false;
  return true;
}

/** Says that a layer of marked rows only has more of them than an earlier one, if both filters show the same first rows. */
export function markLongerLayer(next: Omit<LineRows, 'version'> | null, previous: LineRows | null, filter: RowMask | undefined, earlierFilter: RowMask | undefined): void {
  if (next === null || previous === null || next.rows !== undefined || previous.rows !== undefined) return;
  const [mask, earlier] = [next.buffers.activeMask, previous.buffers.activeMask];
  if (mask && earlier && continues(filter ?? null, earlierFilter ?? null)) markAppended(mask, earlier);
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

/** At most `limit` visible rows of a layer, one from each of as many stretches of equal length. */
export function sampleLineRows(layer: LineRows, limit: number): LineRows {
  const { activeMask, recordCount } = layer.buffers;
  const total = layer.rows?.length ?? countActiveRows(activeMask, recordCount);
  const rows = new Uint32Array(Math.min(limit, total));
  let position = -1;
  let word = -1;
  let bits = 0;
  let before = 0;
  let after = 0;
  for (let index = 0; index < rows.length; index++) {
    // At another place in every stretch, as the rows of a few devices can follow each other in turn.
    position = Math.max(position + 1, Math.floor((index + mixBits(index) / 2 ** 32) / rows.length * total));
    if (layer.rows !== undefined || activeMask === undefined) {
      rows[index] = layer.rows?.[position] ?? position;
      continue;
    }
    while (after <= position) {
      before = after;
      bits = activeMask[++word]! | 0;
      after += countBits(bits);
    }
    let rest = bits;
    for (let skip = position - before; skip > 0; skip--) rest &= rest - 1;
    rows[index] = word * 32 + 31 - Math.clz32(rest & -rest);
  }
  return { ...layer, count: rows.length, rows, ...(layer.masks ? { masks: keepMarkedLines(layer.masks, rows) } : {}) };
}

/** Lines of the listed rows only, per axis where they start. */
export function keepMarkedLines(masks: ReadonlyMap<string, Uint32Array>, rows: Uint32Array): Map<string, Uint32Array> {
  return new Map(Array.from(masks, ([axis, mask]) => {
    const marked = new Uint32Array(mask.length);
    for (const row of rows) marked[row >>> 5]! |= mask[row >>> 5]! & (1 << (row & 31));
    return [axis, marked];
  }));
}

/** The number of visible rows. The masks of client views know it already. */
export function countVisibleRows(buffers: ParallelBuffers): number {
  const { activeMask, recordCount } = buffers;
  return activeMask !== undefined && boundParallelBuffers.has(buffers) ? getRowMaskCount(activeMask) : countActiveRows(activeMask, recordCount);
}

/** Whether every line is the same. Its axes can have another order, so the counts between two of them stay right. An app can write other numbers into its own arrays. */
export function hasSameLines(left: ParallelBuffers, right: ParallelBuffers): boolean {
  return boundParallelBuffers.has(right) && left.rawValuesByAxis === right.rawValuesByAxis && left.styleBuffers === right.styleBuffers &&
    left.activeMask === right.activeMask && left.recordCount === right.recordCount;
}

/** Rows a mask of `recordCount` bits leaves visible. */
export function countActiveRows(mask: Uint32Array | undefined, recordCount: number): number {
  if (mask === undefined) return recordCount;
  const runner = recordCount >= MIN_KERNEL_ROWS && mask.length * 32 >= recordCount ? createRowRunner({ mask, op: 'mask' }) : null;
  if (runner !== null) return runner.run(0, recordCount).markedCount;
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
