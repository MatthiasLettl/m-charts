import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { KERNEL_ROWS } from '../../plot-engine/core/rowKernelProgram.js';
import { BLOCK_ROWS } from './buffers.js';
import { NO_WAY, SKIPPED, type HiddenStrokes } from './hiddenStrokes.js';
import { isPolar, WORLD_UNITS } from './mercator.js';
import { HAS_ROW, IS_DOT, IS_START, isSameSquare, STROKE_START, type PathBlock } from './pathBlock.js';
import type { PathTable } from './pathTable.js';
import { findBlocks, hasPosition, isInSample, pickInGroup, type Blocks } from './spatialOrder.js';
import { coversView, createCuller, isSameView, type PathView } from './strokeCulling.js';

export { STROKE_START };

/** Smaller tables need no levels in advance. */
export const MIN_PREPARED_ROWS = 100_000;
/** Work on more rows is never done within a frame. */
const DIRECT_ROWS = 2_000_000;
/** The same for the rows next to a view, which do not have to wait for other work. */
const WINDOW_ROWS = 4_000_000;
const MIN_WINDOW_ROWS = 200_000;
/** To start again takes as long as this many blocks. */
const WINDOW_GAP = 8;
/** Time for the strokes of a view before it shows others for now. */
const DIRECT_MS = 10;
/** The same when the view moves on before they are ready. */
const NEXT_MS = 4;
/** Time to read the rows next to a view, at rest, while it moves, and for a table that no frame shows yet. */
const WINDOW_MS = 10;
const PREVIEW_WINDOW_MS = 5;
const HIDDEN_WINDOW_MS = 2;
/** What a row takes there, as far as it is known. */
let windowRowMs = 1e-5;
/** The first scale of a view up to the horizon, which finer ones follow near the camera. */
const HORIZON_POINTS = 300_000;
/** Rows of one step to find hidden strokes. */
const CULL_ROWS = 2048;
/** The same for the coarsest level of a view up to the horizon, which finer ones follow. */
const HORIZON_ROWS = 1024;
/** The same to put the rows together that stay. */
const MERGED_ROWS = 8192;
const MAX_CULLED_ROWS = 12_000_000;
/** Rows of a part of a view that nobody keeps, a multiple of 32. */
const PART_ROWS = 16_384;
/** A level with more rows has a sample, since a frame has no time to look at all of them. */
const MIN_SAMPLED_ROWS = 300_000;
const SAMPLE_WAYS = 150_000;
/** Strokes for the last views. */
const MAX_CULLED_LEVELS = 3;
/** Rows that stand for a large table until it is ready. */
const DRAFT_ROWS = 300_000;
/** With fewer visible ones among the rows of a sample, others have to join them. */
const MIN_PICKED_SHARE = 1 / 8;
/** A level that leaves out fewer rows is not worth its memory. */
const MIN_REDUCTION = 1.5;
/** The coarsest squares, with a size of a quarter of the world. */
export const MAX_SHIFT = 30;

/** What is in front of the way that starts at a row, and behind it. */
export interface PathCover {
  /** Paths in the same pixel. */
  readonly counts: Uint8Array;
  /** How many of them are in front, or `NO_WAY`. */
  readonly ranks: Uint8Array;
  /** Some of the ways with nothing in front, evenly spread. Null for a small level. */
  readonly sample: PathLevel | null;
  /** How many ways have each rank. */
  readonly sizes: Uint32Array;
}

type ViewArea = Pick<PathView, 'area' | 'camera'>;

/** The rows that a path needs at one scale. */
export interface PathLevel {
  /** Bounds of every `BLOCK_ROWS` rows with the way to the next one. */
  readonly blocks: Blocks;
  readonly count: number;
  /** What is in front of the ways, when the hidden ones are missing. */
  readonly cover: PathCover | null;
  /** When the level is only a sample, since there is no room for all rows of its view: the ones around an area in parts, from the first path to the last one. */
  readonly readAll?: (view: ViewArea) => Iterable<PathLevel>;
  /** Rows, with `STROKE_START` where a stroke starts. */
  readonly rows: Uint32Array;
  readonly shift: number;
  readonly x: Uint32Array;
  readonly y: Uint32Array;
}

/** A list of rows that grows. */
class LevelRows {
  count = 0;
  private blocks: Uint32Array = new Uint32Array(0);
  /** Rows of the blocks with bounds. */
  private bounded = 0;
  private rows: Uint32Array;
  private x: Uint32Array;
  private y: Uint32Array;

  constructor(private readonly order: Uint32Array | null, room = 4096) {
    [this.rows, this.x, this.y] = [new Uint32Array(room), new Uint32Array(room), new Uint32Array(room)];
  }

  /** The rows that `trace` found. */
  addTraced({ outX, outY, rows }: PathBlock, count: number): void {
    const { count: at, order } = this;
    this.addAll({ rows: rows.subarray(0, count), x: outX.subarray(0, count), y: outY.subarray(0, count) });
    if (order === null) return;
    for (let index = 0; index < count; index += 1) {
      const place = rows[index]!;
      this.rows[at + index] = place < STROKE_START ? order[place]! : order[place - STROKE_START]! + STROKE_START;
    }
  }

  /** `isStart` when no way leads from the row before to the first of these ones. */
  addAll({ rows, x, y }: Rows, isStart = false): void {
    this.reserve(rows.length);
    this.rows.set(rows, this.count);
    if (isStart && rows.length > 0) this.rows[this.count]! |= STROKE_START;
    this.x.set(x, this.count);
    this.y.set(y, this.count);
    this.count += rows.length;
  }

  add(row: number, x: number, y: number): void {
    const { count } = this;
    if (count === this.rows.length) this.reserve(1);
    this.rows[count] = row;
    this.x[count] = x;
    this.y[count] = y;
    this.count += 1;
  }

  /** Leaves out the first row. */
  skip(): void {
    [this.rows, this.x, this.y] = [this.rows.subarray(1), this.x.subarray(1), this.y.subarray(1)];
    this.count -= 1;
  }

  read(): Rows {
    const { count } = this;
    return { rows: this.rows.subarray(0, count), x: this.x.subarray(0, count), y: this.y.subarray(0, count) };
  }

  /** Bounds of the blocks before the last row, which contain the way from each row to the next one. */
  bound(isComplete = false): void {
    const { count, rows, x, y } = this;
    const size = Math.ceil(count / BLOCK_ROWS) * 4;
    if (this.blocks.length < size) this.blocks = grow(this.blocks, Math.ceil(rows.length / BLOCK_ROWS) * 4, this.blocks.length);
    for (; this.bounded < count && (isComplete || this.bounded + BLOCK_ROWS < count); this.bounded += BLOCK_ROWS) {
      const start = this.bounded;
      const own = Math.min(count, start + BLOCK_ROWS);
      // A stroke that starts in the next block is not part of this one.
      const end = own < count && rows[own]! < STROKE_START ? own + 1 : own;
      let [minX, maxX, minY, maxY] = [0xffff_ffff, 0, 0xffff_ffff, 0];
      let isAround = false;
      let beforeX = 0;
      for (let index = start; index < end; index += 1) {
        const px = x[index]!;
        const py = y[index]!;
        if (index > start && rows[index]! < STROKE_START && Math.abs(beforeX - px) > 0x8000_0000) isAround = true;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
        beforeX = px;
      }
      this.blocks.set([isAround ? 0 : minX, isAround ? 0xffff_ffff : maxX, minY, maxY], start / BLOCK_ROWS * 4);
    }
  }

  finish(shift: number): PathLevel {
    this.bound(true);
    const { count } = this;
    return { blocks: this.blocks.subarray(0, Math.ceil(count / BLOCK_ROWS) * 4), count, cover: null, shift, ...this.read() };
  }

  private reserve(count: number): void {
    const size = this.count + count;
    if (size <= this.rows.length) return;
    const room = Math.max(size, this.rows.length * 2);
    [this.rows, this.x, this.y] = [grow(this.rows, room, this.count), grow(this.x, room, this.count), grow(this.y, room, this.count)];
  }
}

/** Takes some of the ways in front, each of them with its end. */
class SampleRows {
  private readonly counts: Uint8Array;
  private readonly groupSize: number;
  private isOpen = false;
  private place = 0;
  private readonly ranks: Uint8Array;
  private readonly rows: LevelRows;
  private readonly sizes = new Uint32Array(NO_WAY + 1);

  constructor(wayCount: number) {
    this.groupSize = Math.ceil(wayCount / SAMPLE_WAYS);
    const room = Math.min(wayCount, SAMPLE_WAYS) * 2;
    this.counts = new Uint8Array(room);
    this.ranks = new Uint8Array(room).fill(NO_WAY);
    this.rows = new LevelRows(null, room);
  }

  add(entry: number, x: number, y: number, isInFront: boolean, count: number): void {
    const { counts, ranks, rows } = this;
    if (this.isOpen && entry < STROKE_START) rows.add(entry, x, y);
    this.isOpen = isInFront && isInSample(this.place++, this.groupSize);
    if (!this.isOpen) return;
    [counts[rows.count], ranks[rows.count]] = [count, 0];
    this.sizes[0]! += 1;
    rows.add(entry | STROKE_START, x, y);
  }

  finish(shift: number): PathLevel {
    const { counts, ranks, rows, sizes } = this;
    sizes[NO_WAY] = rows.count - sizes[0]!;
    return { ...rows.finish(shift), cover: { counts, ranks, sample: null, sizes } };
  }
}

function grow(values: Uint32Array, size: number, count: number): Uint32Array {
  const grown = new Uint32Array(size);
  grown.set(values.subarray(0, count));
  return grown;
}

/** Rows in the order of the table. */
interface Rows {
  readonly rows: Uint32Array;
  readonly x: Uint32Array;
  readonly y: Uint32Array;
}

/** What to read the rows of a view from: one level, the levels for a view up to the horizon, or the table when there are none. */
type LevelSource = PathLevel | readonly PathLevel[] | null;

/** Work in small steps that ends with a level. */
export abstract class LevelJob {
  isStarted = false;
  level: PathLevel | null = null;
  /** How many rows it reads. */
  abstract readonly rowCount: number;

  /** Does a small part of the work. */
  abstract advance(): void;

  finish(): PathLevel {
    while (this.level === null) this.advance();
    return this.level;
  }

  /** True when it is done in time. */
  run(budgetMs: number): boolean {
    const endsAt = performance.now() + budgetMs;
    this.isStarted = true;
    while (this.level === null && performance.now() < endsAt) this.advance();
    return this.level !== null;
  }
}

/** Reads the whole table at one scale. */
class ScaleJob extends LevelJob {
  readonly rowCount: number;
  private readonly last = Uint32Array.of(0, 0, 0, IS_START);
  private place = 0;
  private readonly rows: LevelRows;

  constructor(private readonly path: PathLevels, private readonly shift: number, known: PathLevel | null = null) {
    super();
    this.level = known;
    this.rowCount = path.table.rowCount;
    this.rows = new LevelRows(path.table.order);
  }

  advance(): void {
    const { path, rowCount, rows, shift } = this;
    this.place = path.trace(rows, this.place, Math.min(rowCount, this.place + KERNEL_ROWS), shift, this.last);
    rows.bound();
    if (this.place === rowCount) this.level = rows.finish(shift);
  }
}

/** The same from a finer level, which has all rows of the coarser ones. */
class CoarseJob extends LevelJob {
  readonly rowCount: number;
  private flags = IS_START;
  /** Row, X, Y and height. */
  private last: readonly [number, number, number, number] = [0, 0, 0, 0];
  private place = 0;
  private readonly rows = new LevelRows(null);

  constructor(private readonly table: PathTable, private readonly source: PathLevel, private readonly shift: number) {
    super();
    this.rowCount = source.count;
  }

  advance(): void {
    const { rowCount, rows: out, shift, source: { rows, x, y }, table } = this;
    const { columns: { altitude, series } } = table;
    let { flags, last: [lastRow, lastX, lastY, lastZ] } = this;
    const end = Math.min(rowCount, this.place + KERNEL_ROWS);
    for (let index = this.place; index < end; index += 1) {
      const entry = rows[index]!;
      const isStart = entry >= STROKE_START;
      const row = isStart ? entry - STROKE_START : entry;
      const px = x[index]!;
      const py = y[index]!;
      const pz = altitude === undefined ? 0 : table.getHeight(row, py);
      const hasLast = (flags & HAS_ROW) !== 0 && (!isStart || series === undefined || series[row] === series[lastRow]);
      if (hasLast && (!isStart || (flags & IS_DOT) !== 0) && isSameSquare(px, py, pz, lastX, lastY, lastZ, shift)) continue;
      out.add(entry, px, py);
      [lastRow, lastX, lastY, lastZ, flags] = [row, px, py, pz, isStart ? HAS_ROW | IS_DOT : HAS_ROW];
    }
    [this.flags, this.last, this.place] = [flags, [lastRow, lastX, lastY, lastZ], end];
    out.bound();
    if (end === rowCount) this.level = out.finish(shift);
  }
}

/** Some rows of a view that a step reads. */
interface Part {
  readonly end: number;
  readonly from: number;
  /** Whether it goes on where the part before ended. */
  readonly isNext: boolean;
}

/** What stays of some rows. */
interface Kept extends Rows {
  readonly from: number;
  readonly pixels: Uint32Array;
  readonly ranks: Uint8Array;
}

/**
 * Leaves out the ways of a view that others in front of them hide. Later paths
 * are in front of the ones before, so it goes from the last path to the first
 * one. In a path the first way is in front. How much stays depends on the
 * pixels of the view instead of the number of rows. When strokes do not hide
 * each other, a view with too many of them only gets a sample, and the way to
 * read all of them.
 *
 * @internal
 */
export class CullJob extends LevelJob {
  readonly rowCount: number;
  private count = 0;
  /** Null at the end, since it has a lot of memory. */
  private culler: HiddenStrokes | null;
  /** What is left of a path that is too long for one step. */
  private rest: Part | null = null;
  private readonly kept: Kept[] = [];
  private readonly last = new Uint32Array(4);
  /** The rows that stay, when nothing more is to look at. */
  private merged: { readonly counts: Uint8Array; readonly ranks: Uint8Array; readonly rows: LevelRows; readonly sample: SampleRows | null } | null = null;
  /** The row before a part. */
  private previous: { readonly entry: number; readonly x: number; readonly y: number } | null = null;
  /** Rows with the first one of a run of blocks, and the place after them. */
  private readonly runs: number[];
  /** Takes the place of all other work when the rows have no room. */
  private sampling: Generator<undefined, void> | null = null;
  private readonly sizes = new Uint32Array(NO_WAY + 1);
  private readonly stepRows: number;

  constructor(private readonly path: PathLevels, readonly view: PathView, private readonly source: LevelSource, private readonly maxRows = MAX_CULLED_ROWS) {
    super();
    this.culler = createCuller(view, path.table.columns.altitude);
    this.stepRows = isHorizon(source) ? HORIZON_ROWS : CULL_ROWS;
    this.runs = this.getRuns(view);
    this.rowCount = this.runs.reduce((sum, place, index) => sum + (index % 2 === 0 ? -place : place), 0);
  }

  /** Whether the area of a row says little about the ones of its strokes. */
  private get needsAllRows(): boolean {
    return isHorizon(this.source) || (this.source === null && this.path.hasBridges);
  }

  private getRuns(view: ViewArea): number[] {
    const { path: { table }, source } = this;
    const count = source === null ? table.rowCount : isHorizon(source) ? source[0]!.count : source.count;
    if (this.needsAllRows) return [0, count];
    // With the row at the end of the last way.
    return findRuns((source as PathLevel | null)?.blocks ?? table.blocks, view).runs
      .map((block, index) => (index % 2 === 0 ? block * BLOCK_ROWS : Math.min(count, block * BLOCK_ROWS + 1)));
  }

  advance(): void {
    const { culler, sampling, source } = this;
    if (sampling !== null) {
      sampling.next();
      return;
    }
    if (this.merged !== null || culler!.isFull || (this.rest === null && this.runs.length === 0)) {
      this.finishLevel();
      return;
    }
    const part = this.getPart();
    if (!part.isNext) this.previous = null;
    if (isHorizon(source)) this.addHorizon(source, part);
    else if (source === null) this.addPlaces(part);
    else {
      const { end, from } = part;
      this.add({ rows: source.rows.subarray(from, end), x: source.x.subarray(from, end), y: source.y.subarray(from, end) }, part, null);
    }
  }

  /** Whole paths, or the next piece of a long one. */
  private getPart(): Part {
    const { rest, runs, stepRows } = this;
    if (rest !== null) {
      // A block of the table starts with a whole word of a mask.
      const end = Math.min(rest.end, Math.floor(rest.from / 32) * 32 + stepRows);
      this.rest = end < rest.end ? { end: rest.end, from: end, isNext: true } : null;
      return { ...rest, end };
    }
    const [first, end] = runs.slice(-2) as [number, number];
    let from = Math.max(first, this.findStart(this.getPath(end - 1)));
    if (end - from > stepRows) this.rest = { end, from, isNext: false };
    else if (first < end - stepRows) {
      const path = this.getPath(end - stepRows);
      from = Math.min(from, Math.max(first, this.findStart(path) < end - stepRows ? this.findStart(path + 1) : end - stepRows));
    } else from = first;
    if (from === first) runs.length -= 2;
    else runs[runs.length - 1] = from;
    return this.rest === null ? { end, from, isNext: false } : this.getPart();
  }

  private getPath(place: number): number {
    const { path: { table }, source } = this;
    if (source === null) return table.getPath(table.getRow(place));
    return table.getPath((isHorizon(source) ? source[0]! : source).rows[place]! & ~STROKE_START);
  }

  /** The first place of a path or of the ones after it. */
  private findStart(path: number): number {
    const { path: { table }, source } = this;
    if (source === null) return table.starts[Math.min(path, table.starts.length - 1)]!;
    const { count } = isHorizon(source) ? source[0]! : source;
    let [low, high] = [0, count];
    while (low < high) {
      const middle = low + ((high - low) >>> 1);
      if (this.getPath(middle) < path) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  private addPlaces(part: Part): void {
    const { end, from, isNext } = part;
    const { last, path: { connectsGaps, mask, table }, view: { shift } } = this;
    const block = table.openBlock();
    const start = Math.floor(from / 32) * 32;
    table.load(block, start, end - start, mask);
    block.active[0]! &= 0xffff_ffff << (from - start);
    // The first row of a piece belongs to a stroke that goes on.
    if (!isNext) last.set([0, 0, 0, table.findPrevious(from, mask, connectsGaps) < 0 ? IS_START : 0]);
    block.last.set(last);
    const count = block.trace(end - start, start, shift, connectsGaps);
    last.set(block.last);
    this.add({ rows: block.rows.subarray(0, count), x: block.outX.subarray(0, count), y: block.outY.subarray(0, count) }, part, table.order);
  }

  private addHorizon(levels: readonly PathLevel[], { end, from }: Part): void {
    const part = new LevelRows(null);
    let hasNext = false;
    this.view.detail!.visit(levels, from, end, (row, x, y, isWay) => {
      part.add(hasNext ? row : row + STROKE_START, x, y);
      hasNext = isWay;
    });
    this.previous = null;
    this.add(part.read(), { end, from, isNext: false }, null);
  }

  private add({ rows, x, y }: Rows, { from }: Part, order: Uint32Array | null): void {
    const { culler, path: { table }, previous, view: { forms, only } } = this;
    const { length } = rows;
    // The row before belongs to these ones when its way goes to the first of them.
    const start = previous === null ? 0 : 1;
    const count = start + length;
    const ways = culler!.open(count);
    if (previous !== null) [ways.rows[0], ways.x[0], ways.y[0]] = [previous.entry, previous.x, previous.y];
    ways.x.set(x, start);
    ways.y.set(y, start);
    if (order === null) ways.rows.set(rows, start);
    else for (let index = 0; index < length; index += 1) ways.rows[start + index] = order[rows[index]! & ~STROKE_START]! + (rows[index]! >= STROKE_START ? STROKE_START : 0);
    const places = new Uint32Array(forms === null ? 0 : count);
    for (let index = 0; index < count; index += 1) {
      const row = places[index] = ways.rows[index]! & ~STROKE_START;
      ways.paths[index] = table.getPath(row) + (only === undefined || hasPosition(only, row) ? 0 : SKIPPED);
    }
    forms?.read(places, ways.forms);
    if (count > 0) this.previous = { entry: ways.rows[count - 1]!, x: ways.x[count - 1]!, y: ways.y[count - 1]! };
    // The pieces before can have no rows at all, so that this one is the first of its path.
    const kept = culler!.cull(count, previous !== null, this.rest === null, this.keptLayers);
    if (kept === 0) return;
    const { pixels, ranks } = ways;
    this.kept.push({ from, pixels: pixels.slice(0, kept), ranks: ranks.slice(0, kept), rows: ways.rows.slice(0, kept), x: ways.x.slice(0, kept), y: ways.y.slice(0, kept) });
    this.count += kept;
    for (let index = 0; index < kept; index += 1) this.sizes[ranks[index]!]! += 1;
    if (this.count <= this.maxRows) return;
    // Rather fewer layers than no room for the last ones. That does not help when strokes do not hide each other.
    const isHiding = forms === null || (this.count <= this.maxRows * 2 && this.sizes[0]! + this.sizes[NO_WAY]! < this.count);
    if (isHiding || this.needsAllRows) this.keptLayers = 1;
    else {
      this.sampling = this.createSample();
      this.culler = null;
      this.kept.length = 0;
    }
  }

  private* createSample(): Generator<undefined, void> {
    const { view, view: { only, shift } } = this;
    const hasWay = ({ count, rows }: PathLevel, index: number) => (only === undefined || hasPosition(only, rows[index]! & ~STROKE_START)) &&
      (rows[index]! >= STROKE_START || (index + 1 < count && rows[index + 1]! < STROKE_START));
    let wayCount = 0;
    for (const part of this.readAll(view)) {
      for (let index = 0; index < part.count; index += 1) wayCount += Number(hasWay(part, index));
      yield;
    }
    const sample = new SampleRows(wayCount);
    for (const part of this.readAll(view)) {
      for (let index = 0; index < part.count; index += 1) sample.add(part.rows[index]!, part.x[index]!, part.y[index]!, hasWay(part, index), 1);
      yield;
    }
    this.level = { ...sample.finish(shift), readAll: (own) => this.readAll(own) };
  }

  private* readAll(view: ViewArea): Generator<PathLevel, void> {
    const { path, view: { shift } } = this;
    const source = this.source as PathLevel | null;
    const runs = this.getRuns(view);
    const create = () => new LevelRows(source === null ? path.table.order : null);
    let part = create();
    let places = 0;
    /** Whether the first row of the part is only there for the way to the next one, since the part before has the way to it. */
    let isLead = false;
    const finish = () => {
      const { rows } = part.read();
      if (isLead && rows.length > 0 && (rows.length === 1 || rows[1]! >= STROKE_START)) part.skip();
      return part.finish(shift);
    };
    for (let index = 0; index < runs.length; index += 2) {
      const end = runs[index + 1]!;
      const last = Uint32Array.of(0, 0, 0, IS_START);
      for (let from = runs[index]!; from < end; from += PART_ROWS) {
        const to = Math.min(end, from + PART_ROWS);
        if (source === null) path.trace(part, from, to, shift, last);
        else part.addAll({ rows: source.rows.subarray(from, to), x: source.x.subarray(from, to), y: source.y.subarray(from, to) }, from === runs[index]);
        places += to - from;
        if (places < PART_ROWS) continue;
        const { rows, x, y } = part.read();
        const count = to < end ? rows.length : 0;
        const entry = count > 0 ? rows[count - 1]! : 0;
        // The start of a stroke only belongs to the next part.
        if (entry >= STROKE_START) part.count -= 1;
        yield finish();
        isLead = count > 0 && (entry < STROKE_START || (isLead && count === 1));
        part = create();
        if (count > 0) part.add((entry | STROKE_START) >>> 0, x[count - 1]!, y[count - 1]!);
        places = 0;
      }
    }
    yield finish();
  }

  /** Puts the rows that stay together, from the first path to the last one. */
  private finishLevel(): void {
    const { count, culler, kept, sizes, view: { shift } } = this;
    if (this.merged === null) {
      kept.sort((left, right) => right.from - left.from);
      this.merged = {
        counts: new Uint8Array(count), ranks: new Uint8Array(count), rows: new LevelRows(null, count),
        sample: count > MIN_SAMPLED_ROWS ? new SampleRows(sizes[0]!) : null,
      };
    }
    const { counts, ranks, rows, sample } = this.merged;
    for (const end = rows.count + MERGED_ROWS; kept.length > 0 && rows.count < end;) {
      const part = kept.pop()!;
      ranks.set(part.ranks, rows.count);
      for (let index = 0; index < part.ranks.length; index += 1) {
        const rank = part.ranks[index]!;
        const pathCount = rank === NO_WAY ? 0 : culler!.getCount(part.pixels[index]!);
        counts[rows.count + index] = pathCount;
        sample?.add(part.rows[index]!, part.x[index]!, part.y[index]!, rank === 0, pathCount);
      }
      rows.addAll(part);
    }
    rows.bound();
    if (kept.length > 0) return;
    this.level = { ...rows.finish(shift), cover: { counts, ranks, sample: sample?.finish(shift) ?? null, sizes } };
    this.culler = null;
  }

  /** Paths of one pixel that stay, one behind the other. The last one stands for the rest. */
  private keptLayers = NO_WAY;
}

const isHorizon = (source: LevelSource): source is readonly PathLevel[] => Array.isArray(source);

interface Runs {
  readonly rowCount: number;
  readonly runs: readonly number[];
}

/** What `findRuns` found last. */
const runsByView = new WeakMap<ViewArea, { readonly blocks: Blocks; readonly found: Runs }>();

/** Runs of blocks in a view, and how many rows they have. */
function findRuns(blocks: Blocks, view: ViewArea): Runs {
  const known = runsByView.get(view);
  if (known?.blocks === blocks) return known.found;
  const { area, camera: { originX, originY } } = view;
  const visible = findBlocks(blocks, area, originX, originY);
  const runs: number[] = [];
  let rows = 0;
  for (let index = 0; index < visible.length; index += 2) {
    const [from, to] = [visible[index]!, visible[index + 1]!];
    const isNext = runs.length > 0 && from - runs.at(-1)! <= WINDOW_GAP;
    rows += (to - (isNext ? runs.at(-1)! : from)) * BLOCK_ROWS;
    if (isNext) runs[runs.length - 1] = to;
    else runs.push(from, to);
  }
  const found = { rowCount: rows, runs };
  runsByView.set(view, { blocks, found });
  return found;
}

/** The strokes to draw for a view. */
export interface ChosenLevel {
  /** False when others take their place in a moment. */
  readonly isReady: boolean;
  readonly level: PathLevel;
  /** What they were made for. */
  readonly view: PathView;
}

/**
 * The rows that a path needs at each scale. It leaves out rows that are in the
 * same square of 2^shift steps as the row of the path before them. The way
 * through a square smaller than a pixel is not visible. When a view still has
 * too many strokes, it leaves out the ones that others hide, see `CullJob`.
 *
 * A view of a small part reads only the rows there. For others one level per
 * scale has the rows of the whole table, unless these are too many. A sample
 * takes their place until they are ready.
 */
export class PathLevels {
  /** Until then all of its work happens between the frames. */
  isShown = true;
  private lastRows: Int32Array | null = null;
  /** What the last view waits for. */
  private needed: readonly LevelJob[] = [];
  private readonly culled: CullJob[] = [];
  private draft: PathLevel | null = null;
  private readonly scales = new Map<number, LevelJob>();
  private sizes: readonly number[] | null = null;
  private sizeSteps: ReturnType<typeof estimateSizes> | null = null;
  /** The last view at rest, for the one that a zoom needs next. */
  private lastView: PathView | null = null;

  constructor(readonly table: PathTable, readonly mask: RowMask | undefined, readonly connectsGaps: boolean) {}

  get isSettled(): boolean {
    return this.table.isReady && !this.isEstimating && this.needed.every(({ level }) => level !== null);
  }

  /** Whether the sizes of the levels are still to be found out before a frame needs them. */
  private get isEstimating(): boolean {
    return !this.isShown && this.sizes === null && this.table.rowCount >= MIN_PREPARED_ROWS;
  }

  /** Does a small part of the work that the last view waits for. True when nothing is left. */
  advance(): boolean {
    if (!this.table.advance()) return false;
    if (this.isEstimating) {
      this.estimate();
      return false;
    }
    this.needed.find(({ level }) => level === null)?.advance();
    return this.isSettled;
  }

  finish(): void {
    while (!this.advance());
  }

  /** The same for a view that a zoom may need next. */
  prepare(): boolean {
    const { lastView } = this;
    if (!this.isSettled || lastView === null || lastView.area === null || lastView.isOnScreen) return true;
    const { area: { maxX, maxY, minX, minY }, camera, shift } = lastView;
    const [roomX, roomY] = [maxX - minX, maxY - minY];
    // Four times as wide, with the same number of pixels.
    const view: PathView = {
      ...lastView, area: { maxX: maxX + roomX * 1.5, maxY: maxY + roomY * 1.5, minX: minX - roomX * 1.5, minY: minY - roomY * 1.5 }, camera,
      pixelRatio: lastView.pixelRatio / 4, shift: Math.min(MAX_SHIFT, shift + 4), visible: lastView.area,
    };
    if (roomX >= WORLD_UNITS || this.culled.some((job) => job.level !== null && job.view.only === undefined && coversView(job.view, { ...view, visible: view.area })) ||
        this.findWindow(view, 0) !== null) {
      this.lastView = null;
      return true;
    }
    const job = this.getSizes()[view.shift >>> 1]! <= WINDOW_ROWS ? this.getScale(view.shift) : this.getCulled(view, null);
    if (job.level === null) job.advance();
    if (job.level !== null) this.lastView = null;
    return job.level !== null;
  }

  /** Whether a stroke can go past rows that a filter hides. Then the area of its rows says little about it. */
  get hasBridges(): boolean {
    return this.connectsGaps && (this.mask !== undefined || this.table.places.valid !== null);
  }

  /** By path the row that the way to its next row will come from, or -1. */
  get leads(): Int32Array {
    if (this.lastRows !== null) return this.lastRows;
    const { connectsGaps, mask, table } = this;
    table.finish();
    const { columns: { seriesCount }, rows, starts } = table;
    const leads = new Int32Array(seriesCount).fill(-1);
    if (rows.leads !== null) leads.set(rows.leads);
    for (let path = 0; path < seriesCount; path += 1) {
      // Without gaps the last row counts even if nobody sees it, since it ends the stroke.
      for (let place = starts[path + 1]! - 1; place >= starts[path]!; place -= 1) {
        if (connectsGaps && !table.isActive(place, mask)) continue;
        leads[path] = table.getRow(place);
        break;
      }
    }
    return this.lastRows = leads;
  }

  /** Rows for a view, and whether they are the ones it needs. */
  choose(view: PathView): ChosenLevel {
    this.start();
    return this.find(view) ?? this.getOther(view);
  }

  /** Does the work on a small table at once. */
  start(): void {
    if (this.table.rowCount <= DIRECT_ROWS) this.table.finish();
  }

  /** The rows that a view needs. Null until they are ready. */
  find(view: PathView): ChosenLevel | null {
    const { table } = this;
    const { isPreview, maxPoints, only, shift } = view;
    // A selection waits for its own strokes after the ones of the view.
    this.needed = only === undefined ? [] : this.needed.filter((job) => !(job instanceof CullJob) || job.view.only === undefined);
    if (!table.isReady) return null;
    if (table.rowCount < MIN_PREPARED_ROWS) return { isReady: true, level: this.get(shift), view };
    if (!isPreview && only === undefined) this.lastView = view;
    const known = this.findCulled(view);
    // The edges of paths look a little different without the strokes behind others, so a view at rest has all of them where it can.
    if (known !== undefined && (isPreview || !known.view.isPreview)) return this.chooseCulled(view, known);
    const size = this.getSizes()[shift >>> 1]!;
    if (view.detail !== null && size > maxPoints) {
      const levels = this.getHorizon(view);
      return levels === null ? null : this.chooseCulled(view, this.getCulled(view, levels));
    }
    let level = this.findScale(shift) ?? this.getWindow(view, this.isShown ? isPreview ? PREVIEW_WINDOW_MS : WINDOW_MS : HIDDEN_WINDOW_MS);
    if (level === null && size <= WINDOW_ROWS) {
      if (!this.run(this.getScale(shift), view)) return null;
      level = this.findScale(shift);
    }
    if (level !== null && findRuns(level.blocks, view).rowCount <= maxPoints) return { isReady: true, level, view };
    return this.chooseCulled(view, this.getCulled(view, level));
  }

  private chooseCulled(view: PathView, job: CullJob): ChosenLevel | null {
    return this.run(job, view) ? { isReady: true, level: job.level!, view: job.view } : null;
  }

  /** Does some work at once. What is left follows in steps when the view is at rest, or in the next frames. */
  private run(job: LevelJob, { isPreview }: PathView): boolean {
    if (this.isShown && job.rowCount <= DIRECT_ROWS) job.run(isPreview || job.isStarted ? NEXT_MS : DIRECT_MS);
    if (job.level === null && !(isPreview && this.isShown)) this.needed = [...this.needed, job];
    return job.level !== null;
  }

  /** Rather strokes with corners of up to 2 pixels than a frame that waits. */
  private getOther(view: PathView): ChosenLevel {
    if (!this.table.isReady) return { isReady: false, level: this.getDraft(), view };
    const known = this.culled.filter((job) => job.level !== null && job.view.only === undefined && coversView(job.view, { ...view, forms: job.view.forms, isPreview: true }))
      .sort((left, right) => Math.abs(left.view.shift - view.shift) - Math.abs(right.view.shift - view.shift));
    if (known.length > 0) return { isReady: false, level: known[0]!.level!, view: known[0]!.view };
    const levels = [...this.scales.values()].flatMap(({ level }) =>
      (level !== null && level.shift <= view.shift + 2 && findRuns(level.blocks, view).rowCount <= DRAFT_ROWS * 2 ? level : []));
    const level = levels.length === 0 ? this.getDraft() : levels.reduce((left, right) => (left.shift > right.shift ? left : right));
    return { isReady: false, level, view };
  }

  /** The scales for a view up to the horizon, from coarse to fine. The coarsest one has `HORIZON_POINTS` rows or fewer, unless it is the only one. Null while there is more to do. */
  private getHorizon(view: PathView): readonly PathLevel[] | null {
    const sizes = this.getSizes();
    const shifts: number[] = [];
    for (let step = MAX_SHIFT; step >= view.shift; step -= 2) {
      const own = this.getOwnShift(step);
      if (shifts.length === 0 && step > view.shift && own !== 0 && sizes[(step >>> 1) - 1]! <= HORIZON_POINTS) continue;
      if (!shifts.includes(own)) shifts.push(own);
    }
    // The coarser ones come from the finest one.
    const isReady = [...shifts].reverse().every((shift) => this.run(this.getScale(shift), view));
    return isReady ? shifts.map((shift) => this.findScale(shift)!) : null;
  }

  /** The strokes of a view that others do not hide. */
  private getCulled(view: PathView, source: LevelSource): CullJob {
    const { culled } = this;
    const known = this.findCulled(view);
    if (known !== undefined) return known;
    const job = new CullJob(this, view, source);
    // Work for a view that is gone.
    const old = culled.findIndex(({ level, view: { only } }) => level === null && (only === undefined) === (view.only === undefined));
    if (old >= 0) culled.splice(old, 1);
    if (culled.length === MAX_CULLED_LEVELS) culled.pop();
    culled.unshift(job);
    return job;
  }

  /** The same when the work has started. */
  private findCulled(view: PathView): CullJob | undefined {
    const { culled } = this;
    const job = culled.find((known) => (view.only === undefined && known.view.only === undefined && !view.isOnScreen
      ? known.view.shift === view.shift && known.view.layers === view.layers && known.view.pixelRatio === view.pixelRatio && coversView(known.view, view)
      : isSameView(known.view, view)));
    if (job === undefined) return undefined;
    culled.splice(culled.indexOf(job), 1);
    culled.unshift(job);
    return job;
  }

  /** The whole table at one scale, however long it takes. */
  get(shift: number): PathLevel {
    this.table.finish();
    return this.getScale(shift).finish();
  }

  /** The whole table at one scale when it is ready. */
  findScale(shift: number): PathLevel | null {
    return this.scales.get(this.getOwnShift(shift))?.level ?? null;
  }

  /** The same as work in small steps. */
  getScale(shift: number): LevelJob {
    const own = this.getOwnShift(shift);
    let job = this.scales.get(own);
    if (job === undefined) this.scales.set(own, job = this.derive(own) ?? new ScaleJob(this, own));
    return job;
  }

  /** One level with all rows replaces the scales that leave out only a few of them. */
  private getOwnShift(shift: number): number {
    if (this.table.rowCount < MIN_PREPARED_ROWS) return shift;
    const sizes = this.getSizes();
    return sizes[shift >>> 1]! * MIN_REDUCTION >= sizes[0]! ? 0 : shift;
  }

  /** Rows of the levels with a shift of 0, 2, 4 and so on. */
  getSizes(): readonly number[] {
    while (this.sizes === null) this.estimate();
    return this.sizes;
  }

  private estimate(): void {
    const { done, value } = (this.sizeSteps ??= estimateSizes(this)).next();
    if (done === true) this.sizes = value;
  }

  private derive(shift: number): LevelJob | null {
    const finer = [...this.scales.values()].flatMap(({ level }) => (level !== null && level.shift < shift && level.count <= WINDOW_ROWS ? level : []));
    return finer.length === 0 ? null : new CoarseJob(this.table, finer.reduce((left, right) => (left.count < right.count ? left : right)), shift);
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

  /** The rows next to a view in runs. Null when there is no time to read all of them. */
  private findWindow(view: PathView, budgetMs: number): Runs | null {
    if (this.hasBridges) return null;
    const found = findRuns(this.table.blocks, view);
    return found.rowCount <= Math.min(WINDOW_ROWS, Math.max(MIN_WINDOW_ROWS, budgetMs / windowRowMs)) ? found : null;
  }

  private getWindow(view: PathView, budgetMs: number): PathLevel | null {
    const { table } = this;
    const found = this.findWindow(view, budgetMs);
    if (found === null) return null;
    const { rowCount, runs } = found;
    // The same rows as in the level of the whole table, if that can take the place of this one.
    const shift = this.getSizes()[view.shift >>> 1]! <= WINDOW_ROWS ? this.getOwnShift(view.shift) : view.shift;
    const startedAt = performance.now();
    const out = new LevelRows(table.order);
    const block = table.openBlock(rowCount);
    for (let index = 0; index < runs.length; index += 2) {
      // With the row at the end of the last way.
      const end = Math.min(table.rowCount, runs[index + 1]! * BLOCK_ROWS + 1);
      this.trace(out, runs[index]! * BLOCK_ROWS, end, shift, Uint32Array.of(0, 0, 0, IS_START), block);
    }
    const level = out.finish(shift);
    if (rowCount >= MIN_WINDOW_ROWS / 4) windowRowMs = (windowRowMs + (performance.now() - startedAt) / rowCount) / 2;
    if (runs.length === 2 && runs[0] === 0 && runs[1]! * BLOCK_ROWS >= table.rowCount) this.scales.set(shift, new ScaleJob(this, shift, level));
    return level;
  }

  /** An even sample of the rows of all paths. */
  getDraft(): PathLevel {
    return this.draft ??= (this.table.isReady ? this.pickPlaces() : null) ?? this.pickTableRows();
  }

  /** From the rows that are together already. Null when a filter leaves few of them. */
  private pickPlaces(): PathLevel | null {
    const { connectsGaps, mask, table } = this;
    const { order, places: { valid, x, y }, rowCount, starts } = table;
    const size = Math.max(1, Math.ceil(rowCount / DRAFT_ROWS));
    const groups = Math.ceil(rowCount / size);
    const out = new LevelRows(null, groups);
    let last = -1;
    let path = 0;
    for (let group = 0; group < groups; group += 1) {
      const place = Math.min(rowCount - 1, group * size + pickInGroup(group, size));
      for (; place >= starts[path + 1]!; path += 1) last = -1;
      const row = table.getRow(place);
      if (!hasPosition(valid, place) || (mask !== undefined && !hasPosition(mask, row))) {
        if (!connectsGaps) last = -1;
        continue;
      }
      const isNext = last >= 0 && (connectsGaps || order !== null || mask === undefined || isFull(mask, last, row));
      out.add(isNext ? row : row + STROKE_START, x[place]!, y[place]!);
      last = row;
    }
    return size > 1 && out.count < groups * MIN_PICKED_SHARE ? null : out.finish(MAX_SHIFT);
  }

  private pickTableRows(): PathLevel {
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
    return out.finish(MAX_SHIFT);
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
const STEP_CHUNKS = 64;
const CHUNK_ROWS = 200;
const SAMPLE_SHIFTS = 16;

/** Tells roughly how many rows the levels with a shift of 0, 2, 4 and so on have. It looks at short pieces of the paths, spread over all of them. */
function* estimateSizes({ connectsGaps, mask, table }: PathLevels): Generator<undefined, readonly number[]> {
  const { places: { x, y }, rowCount } = table;
  const chunks = Math.min(SAMPLE_CHUNKS, Math.ceil(rowCount / CHUNK_ROWS));
  const counts = new Array<number>(SAMPLE_SHIFTS).fill(0);
  let seen = 0;
  for (let chunk = 0; chunk < chunks; chunk += 1) {
    if (chunk % STEP_CHUNKS === STEP_CHUNKS - 1) yield;
    const start = Math.floor(chunk * rowCount / chunks);
    const end = Math.min(rowCount, start + CHUNK_ROWS);
    let hasLast = false;
    let [lastX, lastY, lastZ] = [0, 0, 0];
    // One bit for every shift, see `PathBlock`.
    let nextStarts = 0;
    let dots = 0;
    seen += end - start;
    for (let place = start; place < end; place += 1) {
      if (place > start && table.isStart(place)) {
        nextStarts = 0xffff;
        dots = 0;
      }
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
      // Whether the first row of a piece stays depends on the row before it.
      const stays = ~skipped & (hasLast ? 0xffff : nextStarts | 1);
      for (let index = 0; index < SAMPLE_SHIFTS; index += 1) counts[index]! += stays >>> index & 1;
      dots = dots & skipped | ~skipped & nextStarts;
      nextStarts = 0;
      [lastX, lastY, lastZ, hasLast] = [px, py, pz, true];
    }
  }
  return counts.map((count) => count * (seen === 0 ? 1 : rowCount / seen));
}
