import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { KERNEL_ROWS } from '../../plot-engine/core/rowKernelProgram.js';
import { BLOCK_ROWS } from './buffers.js';
import { isPolar } from './mercator.js';
import { HAS_ROW, IS_DOT, IS_START, isSameSquare, STROKE_START, type PathBlock } from './pathBlock.js';
import type { PathTable } from './pathTable.js';
import { createBlockTest, createWayTest, findBlocks, hasPosition, pickInGroup, type Area, type Blocks } from './spatialOrder.js';

export { STROKE_START };

/** Smaller tables need no levels in advance. */
export const MIN_PREPARED_ROWS = 100_000;
/** So many rows are done within a frame. */
const DIRECT_ROWS = 2_000_000;
/** The same for the rows next to a view, which do not have to wait for other work. */
const WINDOW_ROWS = 4_000_000;
const PREVIEW_WINDOW_ROWS = 1_000_000;
/** To start again takes as long as this many blocks. */
const WINDOW_GAP = 8;
/** Rows that stand for a large table until it is ready. */
const DRAFT_ROWS = 300_000;
/** Levels that a zoom may need next should not take up too much memory. */
const MAX_SPARE_ROWS = 8_000_000;
/** A level that leaves out fewer rows is not worth its memory. */
const MIN_REDUCTION = 1.5;
/** More points show when fewer of them would hide something. */
export const WAY_BUDGET = 4;
/** The coarsest squares, with a size of a quarter of the world. */
export const MAX_SHIFT = 30;

/** Whether a coarser level makes dots of many strokes. Then it hides short paths instead of corners. */
export const hidesPaths = (lines: number, coarserLines: number, rows: number): boolean => lines - coarserLines > rows / 20;

/** The rows that a path needs at one scale. */
export interface PathLevel {
  /** Bounds of every `BLOCK_ROWS` rows with the way to the next one. */
  readonly blocks: Blocks;
  readonly count: number;
  /** Strokes with more than one row. */
  readonly lines: number;
  /** Rows, with `STROKE_START` where a stroke starts. */
  readonly rows: Uint32Array;
  readonly shift: number;
  readonly x: Uint32Array;
  readonly y: Uint32Array;
}

/** A list of rows that grows. */
class LevelRows {
  count = 0;
  private rows = new Uint32Array(4096);
  private x = new Uint32Array(4096);
  private y = new Uint32Array(4096);

  constructor(private readonly order: Uint32Array | null) {}

  /** The rows that `trace` found. */
  addTraced({ outX, outY, rows }: PathBlock, count: number): void {
    this.reserve(count);
    const { count: at, order } = this;
    if (order === null) this.rows.set(rows.subarray(0, count), at);
    else {
      for (let index = 0; index < count; index += 1) {
        const place = rows[index]!;
        this.rows[at + index] = place < STROKE_START ? order[place]! : order[place - STROKE_START]! + STROKE_START;
      }
    }
    this.x.set(outX.subarray(0, count), at);
    this.y.set(outY.subarray(0, count), at);
    this.count += count;
  }

  add(row: number, x: number, y: number): void {
    this.reserve(1);
    this.rows[this.count] = row;
    this.x[this.count] = x;
    this.y[this.count] = y;
    this.count += 1;
  }

  /** With the bounds of the blocks, which contain the way from each row to the next one. */
  finish(shift: number): PathLevel {
    const { count, rows, x, y } = this;
    const blocks = new Uint32Array(Math.ceil(count / BLOCK_ROWS) * 4);
    let lines = 0;
    for (let start = 0; start < count; start += BLOCK_ROWS) {
      const own = Math.min(count, start + BLOCK_ROWS);
      // A stroke that starts in the next block is not part of this one.
      const end = own < count && rows[own]! < STROKE_START ? own + 1 : own;
      let [minX, maxX, minY, maxY] = [0xffff_ffff, 0, 0xffff_ffff, 0];
      let isAround = false;
      let beforeX = 0;
      let isBeforeStart = false;
      for (let index = start; index < end; index += 1) {
        const px = x[index]!;
        const py = y[index]!;
        const isStart = rows[index]! >= STROKE_START;
        if (index > start && !isStart) {
          if (isBeforeStart) lines += 1;
          if (Math.abs(beforeX - px) > 0x8000_0000) isAround = true;
        }
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
        beforeX = px;
        isBeforeStart = isStart;
      }
      blocks.set([isAround ? 0 : minX, isAround ? 0xffff_ffff : maxX, minY, maxY], start / BLOCK_ROWS * 4);
    }
    return { blocks, count, lines, rows: rows.subarray(0, count), shift, x: x.subarray(0, count), y: y.subarray(0, count) };
  }

  private reserve(count: number): void {
    const size = this.count + count;
    if (size <= this.rows.length) return;
    const grow = (values: Uint32Array) => {
      const grown = new Uint32Array(Math.max(size, values.length * 2));
      grown.set(values.subarray(0, this.count));
      return grown;
    };
    [this.rows, this.x, this.y] = [grow(this.rows), grow(this.x), grow(this.y)];
  }
}

/** Reads the rows of all paths once to find the ones that a scale needs. */
class LevelBuilder {
  private from = 0;
  private readonly last = Uint32Array.of(0, 0, 0, IS_START);
  private readonly rows: LevelRows;

  constructor(private readonly path: PathLevels, private readonly shift: number) {
    this.rows = new LevelRows(path.table.order);
  }

  /** Reads one more block. Null while there is more to do. */
  advance(): PathLevel | null {
    const { path, rows } = this;
    this.from = path.trace(rows, this.from, Math.min(path.table.rowCount, this.from + KERNEL_ROWS), this.shift, this.last);
    return this.from < path.table.rowCount ? null : rows.finish(this.shift);
  }
}

export interface PathView {
  readonly area: Area | null;
  /** A frame of a gesture that has less time. */
  readonly isPreview: boolean;
  readonly maxPoints: number;
  readonly originX: number;
  readonly originY: number;
  readonly shift: number;
}

/**
 * The rows that a path needs at each scale. It leaves out rows that are in the
 * same square of 2^shift steps as the row of the path before them. The way
 * through a square smaller than a pixel is not visible.
 *
 * A view of a small part reads only the rows there. For all others one level
 * per scale has the rows of the whole table, and a sample takes its place until
 * it is ready.
 */
export class PathLevels {
  /** Scales that the last view needs. */
  needed: readonly number[] = [];
  private readonly builders = new Map<number, LevelBuilder>();
  private draft: PathLevel | null = null;
  private readonly levels: PathLevel[] = [];
  private sample: PathSample | null = null;
  private sizes: readonly number[] | null = null;
  /** Scales that a zoom needs next. */
  private spare: readonly number[] = [];

  /** A growing table shows its rows at once, since a sample of them would flicker. */
  constructor(readonly table: PathTable, readonly mask: RowMask | undefined, readonly connectsGaps: boolean, private readonly isGrowing = false) {}

  get isSettled(): boolean {
    return this.table.isReady && this.needed.every((shift) => this.find(shift) !== undefined);
  }

  /** Does a small part of the work that the last view waits for. True when nothing is left. */
  advance(): boolean {
    if (!this.table.advance()) return false;
    const next = this.needed.find((shift) => this.find(shift) === undefined);
    if (next !== undefined) this.advanceTo(next);
    return this.isSettled;
  }

  finish(): void {
    while (!this.advance());
  }

  /** The same for scales that a zoom may need next. */
  prepare(): boolean {
    if (!this.isSettled) return true;
    const next = this.spare.find((shift) => shift >= 0 && shift <= MAX_SHIFT && this.find(shift) === undefined &&
      this.getSizes()[shift >>> 1]! <= MAX_SPARE_ROWS);
    if (next !== undefined) this.advanceTo(next);
    return next === undefined;
  }

  private get isDirect(): boolean {
    return this.isGrowing || this.table.rowCount <= DIRECT_ROWS;
  }

  /** Whether a stroke can go past rows that a filter hides. Then the area of its rows says little about it. */
  get hasBridges(): boolean {
    return this.connectsGaps && (this.mask !== undefined || this.table.places.valid !== null);
  }

  /** Rows for a view, and whether they are the ones it needs. */
  choose(view: PathView): { readonly isReady: boolean; readonly level: PathLevel } {
    const { table } = this;
    const { area, isPreview, maxPoints, originX, originY, shift } = view;
    this.needed = this.spare = [];
    if (this.isDirect) table.finish();
    if (!table.isReady) return { isReady: false, level: this.getDraft() };
    if (table.rowCount < MIN_PREPARED_ROWS) return { isReady: true, level: this.get(shift) };
    const known = this.levels.find((level) => level.shift === shift && level.count <= DIRECT_ROWS) ?? this.getWindow(view);
    if (known !== null) return { isReady: true, level: known };
    const wanted = this.getSample().findShift(area, originX, originY, shift, Math.min(MAX_SHIFT, shift + 8), maxPoints);
    const own = this.getOwnShift(wanted);
    if (own === 0 && !this.hasBridges) return { isReady: !isPreview, level: this.getWays(view) };
    this.spare = [wanted + 2, wanted - 2];
    const level = this.find(own) ?? this.derive(own);
    if (level !== undefined || this.isDirect) return { isReady: true, level: level ?? this.get(own) };
    if (!isPreview) this.needed = [own];
    // Rather a frame with corners of up to 2 pixels than one that waits.
    const others = [...this.levels].sort((left, right) => left.shift - right.shift);
    const other = others.find((entry) => entry.shift > own) ?? others.at(-1) ?? this.getDraft();
    return { isReady: false, level: other };
  }

  /** Whether one scale has more than `maxRows` rows of a large table. Only a table that is ready can tell. */
  isLarge(shift: number, maxRows: number): boolean {
    const { table } = this;
    if (table.rowCount < MIN_PREPARED_ROWS) return false;
    if (this.isDirect) table.finish();
    return table.isReady && this.getSizes()[shift >>> 1]! > maxRows;
  }

  /** Scales for a view up to the horizon, from coarse to fine. The coarsest one has `maxRows` rows or fewer, unless it is the only one. */
  chooseScales(shift: number, maxRows: number): { readonly isReady: boolean; readonly levels: readonly PathLevel[] } {
    const sizes = this.getSizes();
    const shifts: number[] = [];
    for (let step = MAX_SHIFT; step >= shift; step -= 2) {
      const own = this.getOwnShift(step);
      if (shifts.length === 0 && step > shift && own !== 0 && sizes[(step >>> 1) - 1]! <= maxRows) continue;
      if (!shifts.includes(own)) shifts.push(own);
    }
    // The coarser ones come from the finest one.
    this.needed = [...shifts].reverse();
    if (this.isDirect) for (const own of this.needed) this.get(own);
    const levels = shifts.flatMap((own) => this.find(own) ?? []);
    return { isReady: levels.length === shifts.length, levels: levels.length === 0 ? [this.getDraft()] : levels };
  }

  /** The whole table at one scale, however long it takes. */
  get(shift: number): PathLevel {
    this.table.finish();
    for (;;) {
      const level = this.advanceTo(shift);
      if (level !== null) return level;
    }
  }

  /** Does a small part of the work for one scale of a table that is ready. */
  advanceTo(shift: number): PathLevel | null {
    const own = this.getOwnShift(shift);
    const known = this.find(own) ?? this.derive(own);
    if (known !== undefined) return known;
    const builder = this.builders.get(own) ?? new LevelBuilder(this, own);
    this.builders.set(own, builder);
    const level = builder.advance();
    if (level === null) return null;
    this.builders.delete(own);
    this.levels.push(level);
    return level;
  }

  /** The whole table at one scale when it is ready. */
  find(shift: number): PathLevel | undefined {
    const own = this.getOwnShift(shift);
    return this.levels.find((level) => level.shift === own);
  }

  /** The next coarser scale of the same rows, when that is no work to speak of. */
  getCoarser(level: PathLevel): PathLevel | undefined {
    const shift = level.shift + 2;
    if (shift > MAX_SHIFT) return undefined;
    if (!this.levels.includes(level)) return this.coarsen(level, shift);
    return this.levels.find((other) => other.shift === shift) ?? this.derive(shift);
  }

  /** One level with all rows replaces the scales that leave out only a few of them. */
  private getOwnShift(shift: number): number {
    if (this.table.rowCount < MIN_PREPARED_ROWS) return shift;
    const sizes = this.getSizes();
    return sizes[shift >>> 1]! * MIN_REDUCTION >= sizes[0]! ? 0 : shift;
  }

  /** Rows of the levels with a shift of 0, 2, 4 and so on. */
  getSizes(): readonly number[] {
    return this.sizes ??= this.getSample().countRows(null, 0, 0);
  }

  getSample(): PathSample {
    return this.sample ??= new PathSample(this);
  }

  /** From a finer level, which has all rows of the coarser ones. */
  private derive(shift: number): PathLevel | undefined {
    const finer = this.levels.filter((level) => level.shift < shift && level.count <= WINDOW_ROWS);
    if (finer.length === 0) return undefined;
    const level = this.coarsen(finer.reduce((left, right) => (left.count < right.count ? left : right)), shift);
    this.levels.push(level);
    return level;
  }

  private coarsen({ count, rows, x, y }: PathLevel, shift: number): PathLevel {
    const { table } = this;
    const { columns: { altitude, series } } = table;
    const out = new LevelRows(null);
    let [lastX, lastY, lastZ, lastRow, flags] = [0, 0, 0, 0, IS_START];
    for (let index = 0; index < count; index += 1) {
      const entry = rows[index]!;
      const isStart = entry >= STROKE_START;
      const row = isStart ? entry - STROKE_START : entry;
      const px = x[index]!;
      const py = y[index]!;
      const pz = altitude === undefined ? 0 : table.getHeight(row, py);
      const hasLast = (flags & HAS_ROW) !== 0 && (!isStart || series === undefined || series[row] === series[lastRow]);
      if (hasLast && (!isStart || (flags & IS_DOT) !== 0) && isSameSquare(px, py, pz, lastX, lastY, lastZ, shift)) continue;
      out.add(entry, px, py);
      [lastX, lastY, lastZ, lastRow, flags] = [px, py, pz, row, isStart ? HAS_ROW | IS_DOT : HAS_ROW];
    }
    return out.finish(shift);
  }

  /** Adds the places from `from`, a multiple of 32, to `end`. Returns `end`. */
  trace(out: LevelRows, from: number, end: number, shift: number, last: Uint32Array, block = this.table.openBlock(end - from)): number {
    for (let start = from; start < end; start += KERNEL_ROWS) {
      const count = Math.min(KERNEL_ROWS, end - start);
      this.table.load(block, start, count, this.mask);
      block.last.set(last);
      out.addTraced(block, block.trace(count, start, shift, this.connectsGaps));
      last.set(block.last);
    }
    return end;
  }

  /** The rows next to a view. Null when they are too many to read them for one frame. */
  private getWindow({ area, isPreview, originX, originY, shift }: PathView): PathLevel | null {
    const { table } = this;
    if (this.hasBridges) return null;
    const maxRows = isPreview ? PREVIEW_WINDOW_ROWS : WINDOW_ROWS;
    const found = findBlocks(table.blocks, area, originX, originY);
    const runs: number[] = [];
    let rows = 0;
    for (let index = 0; index < found.length; index += 2) {
      const [from, to] = [found[index]!, found[index + 1]!];
      const isNext = runs.length > 0 && from - runs.at(-1)! <= WINDOW_GAP;
      rows += (to - (isNext ? runs.at(-1)! : from)) * BLOCK_ROWS;
      if (rows > maxRows) return null;
      if (isNext) runs[runs.length - 1] = to;
      else runs.push(from, to);
    }
    const out = new LevelRows(table.order);
    const block = table.openBlock(rows);
    for (let index = 0; index < runs.length; index += 2) {
      // With the row at the end of the last way.
      const end = Math.min(table.rowCount, runs[index + 1]! * BLOCK_ROWS + 1);
      this.trace(out, runs[index]! * BLOCK_ROWS, end, shift, Uint32Array.of(0, 0, 0, IS_START), block);
    }
    const level = out.finish(shift);
    if (runs.length === 2 && runs[0] === 0 && runs[1]! * BLOCK_ROWS >= table.rowCount) this.levels.push(level);
    return level;
  }

  /** A sample of the ways between two rows, for paths that jump so far that no scale leaves out many of them. */
  private getWays({ area, maxPoints, originX, originY }: PathView): PathLevel {
    const { mask, table } = this;
    const { places, rowCount } = table;
    const { x, y } = places;
    const runs = findBlocks(table.blocks, area, originX, originY);
    const isVisible = createWayTest(places, area, originX, originY);
    const hasWay = (place: number): boolean => place + 1 < rowCount && !table.isStart(place + 1) && table.isActive(place + 1, mask);
    const visit = (size: number, add: (place: number, isWay: boolean) => void) => {
      for (let index = 0; index < runs.length; index += 2) {
        const from = runs[index]! * BLOCK_ROWS;
        const end = Math.min(rowCount, runs[index + 1]! * BLOCK_ROWS);
        for (let group = Math.floor(from / size); group * size < end; group += 1) {
          const place = group * size + pickInGroup(group, size);
          if (place < from || place >= end || !table.isActive(place, mask)) continue;
          const isWay = hasWay(place);
          if (isVisible(place, isWay ? place + 1 : place)) add(place, isWay);
        }
      }
    };
    let total = 0;
    for (let index = 0; index < runs.length; index += 2) total += (runs[index + 1]! - runs[index]!) * BLOCK_ROWS;
    const step = Math.ceil(total / 2 ** 14);
    let seen = 0;
    visit(step, () => { seen += 1; });
    const size = Math.max(1, Math.ceil(seen * step * 2.2 / (maxPoints * WAY_BUDGET)));
    const out = new LevelRows(null);
    let last = -1;
    visit(size, (place, isWay) => {
      if (place !== last) {
        // The end of a way is not a path of one point.
        if (!isWay && place > 0 && table.isActive(place - 1, mask) && !table.isStart(place)) return;
        out.add(table.getRow(place) + STROKE_START, x[place]!, y[place]!);
      }
      if (!isWay) return;
      last = place + 1;
      out.add(table.getRow(last), x[last]!, y[last]!);
    });
    // There is no coarser one.
    return out.finish(MAX_SHIFT);
  }

  /** An even sample of the rows of all paths. */
  getDraft(): PathLevel {
    if (this.draft !== null) return this.draft;
    const { mask, table: { columns: { points, series, seriesCount }, rowCount } } = this;
    let rows = mask === undefined ? pickRows(rowCount, DRAFT_ROWS) : pickMaskRows(mask, rowCount, DRAFT_ROWS);
    let isGrouped = true;
    if (series !== undefined) {
      for (let index = 1; index < rows.length && isGrouped; index += 1) isGrouped = series[rows[index]!]! >= series[rows[index - 1]!]!;
      if (!isGrouped) rows = groupRows(rows, series, seriesCount);
    }
    const { valid, x, y } = points.readPositions(rows);
    const out = new LevelRows(null);
    let last = -1;
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index]!;
      if (!hasPosition(valid, index)) {
        if (!this.connectsGaps) last = -1;
        continue;
      }
      const isNext = last >= 0 && (series === undefined || series[row] === series[last]) &&
        (this.connectsGaps || !isGrouped || mask === undefined || isFull(mask, last, row));
      out.add(isNext ? row : row + STROKE_START, x[index]!, y[index]!);
      last = row;
    }
    return this.draft = out.finish(MAX_SHIFT);
  }
}

function pickRows(rowCount: number, maxRows: number): Uint32Array {
  const size = Math.max(1, Math.ceil(rowCount / maxRows));
  return Uint32Array.from({ length: Math.ceil(rowCount / size) }, (_, group) => Math.min(rowCount - 1, group * size + pickInGroup(group, size)));
}

const countBits = (word: number): number => {
  let bits = word - (word >>> 1 & 0x5555_5555);
  bits = (bits & 0x3333_3333) + (bits >>> 2 & 0x3333_3333);
  return Math.imul(bits + (bits >>> 4) & 0x0f0f_0f0f, 0x0101_0101) >>> 24;
};

/** The same for the rows of a mask. */
function pickMaskRows(mask: RowMask, rowCount: number, maxRows: number): Uint32Array {
  const words = Math.ceil(rowCount / 32);
  let total = 0;
  for (let word = 0; word < words; word += 1) total += countBits(mask[word]!);
  const places = pickRows(total, maxRows);
  const rows = new Uint32Array(places.length);
  let seen = 0;
  for (let word = 0, next = 0; word < words && next < places.length; word += 1) {
    const count = countBits(mask[word]!);
    let bits = mask[word]!;
    let skipped = seen;
    for (; next < places.length && places[next]! < seen + count; next += 1) {
      for (; skipped < places[next]!; skipped += 1) bits &= bits - 1;
      rows[next] = word * 32 + 31 - Math.clz32(bits & -bits);
    }
    seen += count;
  }
  return rows;
}

/** Whether a mask has all rows between two others. */
function isFull(mask: RowMask, from: number, to: number): boolean {
  const [first, last] = [from >>> 5, to >>> 5];
  const start = 0xffff_ffff << (from & 31);
  const end = 0xffff_ffff >>> 31 - (to & 31);
  if (first === last) return (~mask[first]! & start & end) === 0;
  if ((~mask[first]! & start) !== 0 || (~mask[last]! & end) !== 0) return false;
  for (let word = first + 1; word < last; word += 1) if (mask[word]! >>> 0 !== 0xffff_ffff) return false;
  return true;
}

function groupRows(rows: Uint32Array, series: ArrayLike<number>, seriesCount: number): Uint32Array {
  const next = new Uint32Array(seriesCount + 1);
  for (const row of rows) next[series[row]! + 1]! += 1;
  for (let path = 0; path < seriesCount; path += 1) next[path + 1]! += next[path]!;
  const grouped = new Uint32Array(rows.length);
  for (const row of rows) grouped[next[series[row]!]!++] = row;
  return grouped;
}

const SAMPLE_CHUNKS = 1024;
const CHUNK_ROWS = 200;
const SAMPLE_SHIFTS = 16;

/**
 * Tells roughly how many rows a level has in an area before it exists. It
 * looks at short pieces of the paths, spread over all of them.
 */
export class PathSample {
  /** Bounds of single rows. */
  private readonly places: Uint32Array;
  /** One bit for every second shift at which a row stays. */
  private readonly stays: Uint16Array;
  /** The same for first rows of strokes with more than one row. */
  private readonly lines: Uint16Array;
  private readonly count: number;
  private readonly weight: number;

  constructor({ connectsGaps, mask, table }: PathLevels) {
    const { places: { x, y }, rowCount } = table;
    const chunks = Math.min(SAMPLE_CHUNKS, Math.ceil(rowCount / CHUNK_ROWS));
    this.places = new Uint32Array(chunks * CHUNK_ROWS * 4);
    this.stays = new Uint16Array(chunks * CHUNK_ROWS);
    this.lines = new Uint16Array(chunks * CHUNK_ROWS);
    const firstRows = new Uint32Array(SAMPLE_SHIFTS);
    let count = 0;
    let seen = 0;
    for (let chunk = 0; chunk < chunks; chunk += 1) {
      const start = Math.floor(chunk * rowCount / chunks);
      const end = Math.min(rowCount, start + CHUNK_ROWS);
      let hasLast = false;
      let [lastX, lastY, lastZ] = [0, 0, 0];
      // One bit for every shift, see `PathBlock`.
      let nextStarts = 0;
      let dots = 0;
      for (let place = start; place < end; place += 1) {
        if (place > start && table.isStart(place)) {
          nextStarts = 0xffff;
          dots = 0;
        }
        seen += 1;
        if (!table.isActive(place, mask)) {
          if (!connectsGaps) nextStarts = 0xffff;
          continue;
        }
        const px = x[place]!;
        const py = y[place]!;
        const pz = table.getHeight(table.getRow(place), py);
        // A row that is left out is in the same square as the last one that stays, so the row before is as good as that one.
        let same = 0;
        if (hasLast && isPolar(py)) {
          for (let index = 1; index < SAMPLE_SHIFTS; index += 1) same |= Number(isSameSquare(px, py, pz, lastX, lastY, lastZ, index * 2)) << index;
        } else if (hasLast) same = 0xffff << (33 - Math.clz32((px ^ lastX) | (py ^ lastY) | (pz ^ lastZ)) >> 1) & 0xfffe;
        const skipped = same & (~nextStarts | dots);
        const stays = ~skipped & 0xffff;
        // Whether the first row of a piece stays depends on the row before it.
        this.stays[count] = hasLast ? stays : stays & (nextStarts | 1);
        for (let bits = stays & ~nextStarts & dots; bits !== 0; bits &= bits - 1) {
          const index = 31 - Math.clz32(bits & -bits);
          this.lines[firstRows[index]!]! |= 1 << index;
        }
        for (let bits = stays & nextStarts; bits !== 0; bits &= bits - 1) firstRows[31 - Math.clz32(bits & -bits)] = count;
        dots = dots & skipped | stays & nextStarts;
        nextStarts = 0;
        [lastX, lastY, lastZ, hasLast] = [px, py, pz, true];
        this.places[count * 4] = this.places[count * 4 + 1] = px;
        this.places[count * 4 + 2] = this.places[count * 4 + 3] = py;
        count += 1;
      }
    }
    this.count = count;
    this.weight = seen === 0 ? 1 : rowCount / seen;
  }

  /** The finest shift from `shift` to `maxShift` with up to `maxRows` rows in an area, but none that hides short paths. */
  findShift(area: Area | null, originX: number, originY: number, shift: number, maxShift: number, maxRows: number): number {
    const counts = this.countRows(area, originX, originY);
    const lines = this.countRows(area, originX, originY, this.lines);
    let found = shift;
    while (found < maxShift && counts[found >>> 1]! > maxRows &&
      !hidesPaths(lines[shift >>> 1]!, lines[(found >>> 1) + 1]!, counts[found >>> 1]!)) found += 2;
    return found;
  }

  /** Rows of the levels with a shift of 0, 2, 4 and so on. */
  countRows(area: Area | null, originX: number, originY: number, bits = this.stays): readonly number[] {
    const isVisible = createBlockTest(this.places, area, originX, originY);
    const counts = new Array<number>(SAMPLE_SHIFTS).fill(0);
    for (let row = 0; row < this.count; row += 1) {
      if (!isVisible(row)) continue;
      const stays = bits[row]!;
      for (let index = 0; index < SAMPLE_SHIFTS; index += 1) counts[index]! += stays >>> index & 1;
    }
    return counts.map((count) => count * this.weight);
  }
}
