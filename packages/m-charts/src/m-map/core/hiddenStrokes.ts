import { createKernelMemory } from '../../plot-engine/core/rowKernels.js';
import { STROKE_START } from './pathBlock.js';

/** Takes the place of a rank where no visible way starts. */
export const NO_WAY = 255;
/** Marks rows in `paths` whose way does not count. */
export const SKIPPED = 0x8000_0000;
/** Rows of one call. A longer list needs memory without kernels. */
const MAX_ROWS = 16_384;
const BLOCK_SHIFT = 4;
const BLOCK_PIXELS = 2 ** BLOCK_SHIFT;
/** Pixels to skip in a block where nothing more is visible. */
const BLOCK_STEP = 8;

/** A flat view, and how to get from steps of the world to its pixels. */
export interface StrokeGrid {
  readonly centerX: number;
  readonly columns: number;
  readonly halfWidth: number;
  /** So many paths in front of another one hide it. */
  readonly layers: number;
  readonly lines: number;
  readonly minY: number;
  /** Pixels per step. */
  readonly scale: number;
}

/** Rows of paths that follow each other. */
interface Ways {
  /** Number of the path of each row, with `SKIPPED`. */
  readonly paths: Uint32Array;
  /** Of the way from each row to the next one: the pixel where the fewest paths are in front of it. */
  readonly pixels: Uint32Array;
  /** How many paths are in front of it there, or `NO_WAY`. */
  readonly ranks: Uint8Array;
  /** With `STROKE_START` where a stroke starts. */
  readonly rows: Uint32Array;
  readonly x: Uint32Array;
  readonly y: Uint32Array;
}

/**
 * Finds out which ways others hide. The last path of a call is in front, and
 * later calls are behind the ones before. In a path the first way is in front.
 */
export interface HiddenStrokes {
  /** Whether nothing more is visible. */
  readonly isFull: boolean;
  /**
   * Looks at the first `count` rows, and keeps the ones of the visible ways. Returns how many that are. `isNext` when
   * the first row goes on with the path of the last call, and `isComplete` when nothing follows the last row.
   */
  cull(count: number, isNext: boolean, isComplete: boolean, keptLayers: number): number;
  /** Paths in a pixel, up to the ones that hide everything else. */
  getCount(pixel: number): number;
  /** Memory for the rows of the next call. */
  open(count: number): Ways;
}

type StrokeKernel = (pixels: number, ways: number, count: number, isNext: number, isComplete: number, keptLayers: number) => number;

export function createHiddenStrokes(grid: StrokeGrid, hasKernels = true): HiddenStrokes {
  const { centerX, columns, halfWidth, layers, lines, minY, scale } = grid;
  const [blockColumns, blockLines] = [Math.ceil(columns / BLOCK_PIXELS), Math.ceil(lines / BLOCK_PIXELS)];
  const pixelCount = columns * lines;
  const sizes = {
    view: 80, list: 24, open: blockColumns * blockLines * 2, counts: pixelCount, owners: pixelCount * 2,
    rows: MAX_ROWS * 4, x: MAX_ROWS * 4, y: MAX_ROWS * 4, paths: MAX_ROWS * 4, pixels: MAX_ROWS * 4, ranks: MAX_ROWS,
  };
  const memory = hasKernels ? createKernelMemory(Object.values(sizes).reduce((sum, size) => sum + Math.ceil(size / 16) * 16, 0)) : null;
  if (memory === null) {
    const pixels = new PixelCounts(columns, lines, layers);
    return new PlainStrokes(pixels, (x, y, _row, nextX, nextY) => pixels.add(
      (((x - centerX) | 0) + halfWidth) * scale, (y - minY) * scale, ((nextX - x) | 0) * scale, (nextY - y) * scale,
    ));
  }
  const { base, buffer } = memory;
  let end = base;
  const at = Object.fromEntries(Object.entries(sizes).map(([name, size]) => {
    const start = end;
    end += Math.ceil(size / 16) * 16;
    return [name, start];
  })) as Record<keyof typeof sizes, number>;
  // See `Pixels` and `Ways` in `strokes.rs`.
  new Float64Array(buffer, at.view, 3).set([halfWidth, minY, scale]);
  const view = new Uint32Array(buffer, at.view, sizes.view / 4);
  view.set([centerX, columns, lines, blockColumns, layers, at.counts, at.owners, at.open, pixelCount, 0, 0xffff_ffff, 0], 6);
  new Uint32Array(buffer, at.list, 6).set([at.rows, at.x, at.y, at.paths, at.ranks, at.pixels]);
  fillOpenPixels(new Uint16Array(buffer, at.open, blockColumns * blockLines), columns, lines);
  const counts = new Uint8Array(buffer, at.counts, pixelCount);
  const words = (name: 'paths' | 'pixels' | 'rows' | 'x' | 'y') => new Uint32Array(buffer, at[name], MAX_ROWS);
  const ways: Ways = {
    paths: words('paths'), pixels: words('pixels'), ranks: new Uint8Array(buffer, at.ranks, MAX_ROWS), rows: words('rows'), x: words('x'), y: words('y'),
  };
  const kernel = memory.exports.cull as unknown as StrokeKernel;
  return {
    cull: (count, isNext, isComplete, keptLayers) => kernel(at.view, at.list, count, Number(isNext), Number(isComplete), keptLayers),
    getCount: (pixel) => counts[pixel]!,
    get isFull() { return view[14] === 0; },
    open: (count) => {
      if (count > MAX_ROWS) throw new RangeError(`${count} rows are too many for one call.`);
      return ways;
    },
  };
}

/** How many pixels each block has. */
function fillOpenPixels(open: Uint16Array, columns: number, lines: number): void {
  let block = 0;
  for (let line = 0; line < lines; line += BLOCK_PIXELS) {
    for (let column = 0; column < columns; column += BLOCK_PIXELS) {
      open[block++] = Math.min(BLOCK_PIXELS, lines - line) * Math.min(BLOCK_PIXELS, columns - column);
    }
  }
}

type AddWay = (x: number, y: number, row: number, nextX: number, nextY: number, nextRow: number) => number;

/** The same without WebAssembly. `add` tells how many paths are in front of a way. A point goes to itself. */
export class PlainStrokes implements HiddenStrokes {
  private ways: Ways | null = null;

  constructor(private readonly pixels: PixelCounts, private readonly add: AddWay) {}

  get isFull(): boolean {
    return this.pixels.isFull;
  }

  getCount(pixel: number): number {
    return this.pixels.getCount(pixel);
  }

  open(count: number): Ways {
    if (this.ways === null || this.ways.rows.length < count) {
      const create = () => new Uint32Array(Math.max(count, MAX_ROWS));
      this.ways = { paths: create(), pixels: create(), ranks: new Uint8Array(Math.max(count, MAX_ROWS)), rows: create(), x: create(), y: create() };
    }
    return this.ways;
  }

  cull(count: number, isNext: boolean, isComplete: boolean, keptLayers: number): number {
    const { paths, pixels, ranks, rows, x, y } = this.open(count);
    const isStart = (index: number) => rows[index]! >= STROKE_START;
    const getPath = (index: number) => paths[index]! & ~SKIPPED;
    ranks.fill(NO_WAY, 0, count);
    for (let end = count; end > 0;) {
      const path = getPath(end - 1);
      let first = end - 1;
      // A path can have several strokes.
      while (first > 0 && (!isStart(first) || getPath(first - 1) === path)) first -= 1;
      if (!isNext) this.pixels.enter(path);
      for (let index = first; index < end; index += 1) {
        // A stroke of one point is a dot. What starts at the last row belongs to the next one.
        const next = index + 1 < end && !isStart(index + 1) ? index + 1 : isStart(index) && (index + 1 < count || isComplete) ? index : -1;
        if (next < 0 || paths[index]! >= SKIPPED) continue;
        const rank = this.add(x[index]!, y[index]!, rows[index]! & ~STROKE_START, x[next]!, y[next]!, rows[next]! & ~STROKE_START);
        if (rank >= keptLayers) continue;
        ranks[index] = rank;
        pixels[index] = this.pixels.best;
      }
      end = first;
    }
    let kept = 0;
    let isOpen = false;
    for (let index = 0; index < count; index += 1) {
      const isWay = ranks[index] !== NO_WAY;
      const isEnd = isOpen && !isStart(index);
      isOpen = isWay;
      if (!isWay && !isEnd) continue;
      rows[kept] = isEnd ? rows[index]! : (rows[index]! | STROKE_START) >>> 0;
      for (const values of [x, y, ranks, pixels]) values[kept] = values[index]!;
      kept += 1;
    }
    return kept;
  }
}

/** Visits of one path to a pixel. More of them would be drawn on top of each other. */
const VISIT = 0x4000;
const MAX_VISITS = 2 * VISIT;
const PATH_BITS = VISIT - 1;

/**
 * Counts the paths in each pixel, from the ones in front to the ones behind
 * them. A path covers a pixel only once, with the first way that comes there.
 */
export class PixelCounts {
  /** Where the fewest paths are in front of the last way. */
  best = 0;
  private readonly blockColumns: number;
  private readonly counts: Uint8Array;
  /** Pixels of each block that have room for more paths. */
  private readonly open: Uint16Array;
  private openPixels: number;
  /** The last path in each pixel, and how often it was there. */
  private readonly owners: Uint16Array;
  private path = 0;
  /** The last pixel, and how many paths are in front of this one there. */
  private last = -1;
  private rank = 0;

  constructor(private readonly columns: number, private readonly lines: number, private readonly layers: number) {
    this.counts = new Uint8Array(columns * lines);
    this.owners = new Uint16Array(columns * lines);
    this.blockColumns = Math.ceil(columns / BLOCK_PIXELS);
    this.open = new Uint16Array(this.blockColumns * Math.ceil(lines / BLOCK_PIXELS));
    this.openPixels = columns * lines;
    fillOpenPixels(this.open, columns, lines);
  }

  get isFull(): boolean {
    return this.openPixels === 0;
  }

  /** The next ways belong to this path. */
  enter(path: number): void {
    this.path = path % PATH_BITS + 1;
    this.last = -1;
  }

  /** Paths in a pixel, up to the ones that hide everything else. */
  getCount(pixel: number): number {
    return this.counts[pixel]!;
  }

  /** How many paths are in front of a way, where the fewest of them are. `NO_WAY` when it is hidden everywhere. */
  add(fromX: number, fromY: number, wayX: number, wayY: number): number {
    const { columns, lines } = this;
    const steps = Math.ceil(Math.max(Math.abs(wayX), Math.abs(wayY)));
    let least = NO_WAY;
    if (steps <= BLOCK_PIXELS) {
      for (let step = 0; step <= steps; step += 1) {
        const share = steps === 0 ? 0 : step / steps;
        const column = Math.floor(fromX + wayX * share);
        const line = Math.floor(fromY + wayY * share);
        if (column < 0 || column >= columns || line < 0 || line >= lines) continue;
        const rank = this.visit(line * columns + column, column, line);
        if (rank >= least) continue;
        least = rank;
        this.best = line * columns + column;
      }
      return least;
    }
    // Only the part inside.
    let [first, end] = [0, 1];
    for (const [from, way, size] of [[fromX, wayX, columns], [fromY, wayY, lines]] as const) {
      if (way === 0) {
        if (from < 0 || from >= size) return NO_WAY;
        continue;
      }
      const [left, right] = [-from / way, (size - from) / way];
      first = Math.max(first, Math.min(left, right));
      end = Math.min(end, Math.max(left, right));
    }
    if (!(first <= end)) return NO_WAY;
    const { blockColumns, open } = this;
    const last = Math.floor(end * steps);
    for (let step = Math.ceil(first * steps); step <= last;) {
      const column = Math.min(columns - 1, Math.max(0, Math.floor(fromX + wayX * step / steps)));
      const line = Math.min(lines - 1, Math.max(0, Math.floor(fromY + wayY * step / steps)));
      if (open[(line >>> BLOCK_SHIFT) * blockColumns + (column >>> BLOCK_SHIFT)] === 0) {
        this.last = -1;
        step += BLOCK_STEP;
        continue;
      }
      const rank = this.visit(line * columns + column, column, line);
      if (rank < least) {
        least = rank;
        this.best = line * columns + column;
      }
      step += 1;
    }
    return least;
  }

  private visit(pixel: number, column: number, line: number): number {
    if (pixel === this.last) return this.rank;
    this.last = pixel;
    const { counts, layers, owners, path } = this;
    const count = counts[pixel]!;
    const owner = owners[pixel]!;
    if ((owner & PATH_BITS) === path) {
      if (owner >= MAX_VISITS) return this.rank = NO_WAY;
      owners[pixel] = owner + VISIT;
      return this.rank = count - 1;
    }
    if (count === layers) return this.rank = NO_WAY;
    owners[pixel] = path + VISIT;
    counts[pixel] = count + 1;
    if (count + 1 === layers) {
      this.open[(line >>> BLOCK_SHIFT) * this.blockColumns + (column >>> BLOCK_SHIFT)]! -= 1;
      this.openPixels -= 1;
    }
    return this.rank = count;
  }
}
