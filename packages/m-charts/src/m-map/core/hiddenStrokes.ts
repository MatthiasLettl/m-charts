import { createKernelMemory } from '../../plot-engine/core/rowKernels.js';
import { STROKE_START } from './pathBlock.js';

/** Takes the place of a rank where no visible way starts. */
export const NO_WAY = 255;
/** Marks rows in `paths` whose way does not count. */
export const SKIPPED = 0x8000_0000;
/** Marks ways in `forms` that do not hide the ones behind them. */
export const SEE_THROUGH = 128;
const NO_PIXEL = 0xffff_ffff;
/** Rows of one call. A longer list needs memory without kernels. */
const MAX_ROWS = 16_384;
/** Squares of 16 pixels, and of 128. */
const SMALL = 4;
const LARGE = 7;
/** A pixel has the last path in 14 bits, how often it was there in 2 bits, and above them the number of paths. */
const VISIT = 0x4000;
const MAX_VISITS = 2;
const PATH_BITS = VISIT - 1;
const COUNT_SHIFT = 16;
/** Words of a square: how many of its parts are open, the path that came last, and how many of the open ones have nothing more to show of it. */
const SQUARE_WORDS = 4;

/** A flat view, and how to get from steps of the world to its pixels. */
export interface StrokeGrid {
  readonly centerX: number;
  readonly columns: number;
  readonly halfWidth: number;
  /** Whether `forms` tells how wide and how opaque the ways are. By default all of them hide others and are as wide as each other. */
  readonly hasForms?: boolean;
  /** So many paths in front of another one hide it. */
  readonly layers: number;
  readonly lines: number;
  readonly minY: number;
  /** Pixels per step. */
  readonly scale: number;
}

/** Rows of paths that follow each other. */
interface Ways {
  /** Pixels that a way covers beside its middle to each side, up to 127, with `SEE_THROUGH`. */
  readonly forms: Uint8Array;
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
  const { centerX, columns, halfWidth, hasForms = false, layers, lines, minY, scale } = grid;
  const [smallColumns, smallLines] = [getSquares(columns, SMALL), getSquares(lines, SMALL)];
  const [largeColumns, largeLines] = [getSquares(columns, LARGE), getSquares(lines, LARGE)];
  const sizes = {
    view: 80, list: 28, large: largeColumns * largeLines * SQUARE_WORDS * 2, small: smallColumns * smallLines * SQUARE_WORDS * 2,
    counts: (smallColumns * smallLines) << (2 * SMALL + 2),
    rows: MAX_ROWS * 4, x: MAX_ROWS * 4, y: MAX_ROWS * 4, paths: MAX_ROWS * 4, pixels: MAX_ROWS * 4, ranks: MAX_ROWS, forms: MAX_ROWS,
  };
  const memory = hasKernels ? createKernelMemory(Object.values(sizes).reduce((sum, size) => sum + Math.ceil(size / 16) * 16, 0)) : null;
  if (memory === null) {
    const pixels = new PixelCounts(columns, lines, layers);
    return new PlainStrokes(pixels, (x, y, _row, nextX, nextY, _nextRow, form) => pixels.add(
      (((x - centerX) | 0) + halfWidth) * scale, (y - minY) * scale, ((nextX - x) | 0) * scale, (nextY - y) * scale, form,
    ), hasForms);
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
  view.set([centerX, columns, lines, layers, at.counts, at.small, smallColumns, at.large, largeColumns, columns * lines, 0, NO_PIXEL], 6);
  new Uint32Array(buffer, at.list, 7).set([at.rows, at.x, at.y, at.paths, at.ranks, at.pixels, hasForms ? at.forms : 0]);
  openSquares(new Uint16Array(buffer, at.small, sizes.small / 2), columns, lines, SMALL);
  openSquares(new Uint16Array(buffer, at.large, sizes.large / 2), smallColumns, smallLines, LARGE - SMALL);
  const counts = new Uint32Array(buffer, at.counts, sizes.counts / 4);
  const words = (name: 'paths' | 'pixels' | 'rows' | 'x' | 'y') => new Uint32Array(buffer, at[name], MAX_ROWS);
  const ways: Ways = {
    forms: new Uint8Array(buffer, at.forms, MAX_ROWS), paths: words('paths'), pixels: words('pixels'), ranks: new Uint8Array(buffer, at.ranks, MAX_ROWS),
    rows: words('rows'), x: words('x'), y: words('y'),
  };
  const kernel = memory.exports.cull as unknown as StrokeKernel;
  return {
    cull: (count, isNext, isComplete, keptLayers) => kernel(at.view, at.list, count, Number(isNext), Number(isComplete), keptLayers),
    getCount: (pixel) => counts[pixel]! >>> COUNT_SHIFT,
    get isFull() { return view[15] === 0; },
    open: (count) => {
      if (count > MAX_ROWS) throw new RangeError(`${count} rows are too many for one call.`);
      return ways;
    },
  };
}

const getSquares = (size: number, shift: number) => Math.ceil(size / 2 ** shift);

/** The number of a pixel, which has the ones of its small square next to it. */
export const getPixel = (columns: number, column: number, line: number): number =>
  (((line >>> SMALL) * getSquares(columns, SMALL) + (column >>> SMALL)) << (2 * SMALL)) + ((line & 15) << SMALL) + (column & 15);

/** All parts of the squares are open. */
function openSquares(squares: Uint16Array, columns: number, lines: number, shift: number): void {
  const size = 2 ** shift;
  let square = 0;
  for (let line = 0; line < lines; line += size) {
    for (let column = 0; column < columns; column += size, square += SQUARE_WORDS) squares[square] = Math.min(size, lines - line) * Math.min(size, columns - column);
  }
}

type AddWay = (x: number, y: number, row: number, nextX: number, nextY: number, nextRow: number, form: number) => number;

/** The same without WebAssembly. `add` tells how many paths are in front of a way. A point goes to itself. */
export class PlainStrokes implements HiddenStrokes {
  private ways: Ways | null = null;

  constructor(private readonly pixels: PixelCounts, private readonly add: AddWay, private readonly hasForms: boolean) {}

  get isFull(): boolean {
    return this.pixels.isFull;
  }

  getCount(pixel: number): number {
    return this.pixels.getCount(pixel);
  }

  open(count: number): Ways {
    if (this.ways === null || this.ways.rows.length < count) {
      const length = Math.max(count, MAX_ROWS);
      const create = () => new Uint32Array(length);
      this.ways = { forms: new Uint8Array(length), paths: create(), pixels: create(), ranks: new Uint8Array(length), rows: create(), x: create(), y: create() };
    }
    return this.ways;
  }

  cull(count: number, isNext: boolean, isComplete: boolean, keptLayers: number): number {
    const { forms, paths, pixels, ranks, rows, x, y } = this.open(count);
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
        const rank = this.add(
          x[index]!, y[index]!, rows[index]! & ~STROKE_START, x[next]!, y[next]!, rows[next]! & ~STROKE_START, this.hasForms ? forms[index]! : 0,
        );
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

/**
 * Counts the paths in each pixel, from the ones in front to the ones behind
 * them. A path covers a pixel only once, with the first way that comes there.
 */
export class PixelCounts {
  /** Where the fewest paths are in front of the last way. */
  best = 0;
  /** Pixels with room for more paths. */
  private open: number;
  private path = 0;
  private readonly pixels: Uint32Array;
  /** The last pixel, and how many paths are in front of this one there. */
  private last = NO_PIXEL;
  private rank = 0;
  private readonly large: Uint16Array;
  private readonly largeColumns: number;
  private readonly small: Uint16Array;

  constructor(private readonly columns: number, private readonly lines: number, private readonly layers: number) {
    const [smallColumns, smallLines] = [getSquares(columns, SMALL), getSquares(lines, SMALL)];
    this.open = columns * lines;
    this.pixels = new Uint32Array((smallColumns * smallLines) << (2 * SMALL));
    this.small = new Uint16Array(smallColumns * smallLines * SQUARE_WORDS);
    this.largeColumns = getSquares(columns, LARGE);
    this.large = new Uint16Array(this.largeColumns * getSquares(lines, LARGE) * SQUARE_WORDS);
    openSquares(this.small, columns, lines, SMALL);
    openSquares(this.large, smallColumns, smallLines, LARGE - SMALL);
  }

  get isFull(): boolean {
    return this.open === 0;
  }

  /** The next ways belong to this path. */
  enter(path: number): void {
    this.path = path % PATH_BITS + 1;
    this.last = NO_PIXEL;
  }

  /** Paths in a pixel, up to the ones that hide everything else. */
  getCount(pixel: number): number {
    return this.pixels[pixel]! >>> COUNT_SHIFT;
  }

  /** How many paths are in front of a way with a form, where the fewest of them are. `NO_WAY` when it is hidden everywhere. */
  add(fromX: number, fromY: number, wayX: number, wayY: number, form = 0): number {
    let rank = form < SEE_THROUGH ? this.follow(fromX, fromY, wayX, wayY, true) : NO_WAY;
    if (rank !== NO_WAY || form === 0) return rank;
    // Its sides only matter when others hide its middle.
    const side = form & ~SEE_THROUGH;
    const length = Math.sqrt(wayX * wayX + wayY * wayY);
    const [x, y] = length > 0 ? [wayX / length, wayY / length] : [1, 0];
    for (let offset = -side; offset <= side && rank === NO_WAY; offset += 1) {
      this.last = NO_PIXEL;
      rank = this.follow(fromX - x * side - y * offset, fromY - y * side + x * offset, wayX + 2 * x * side, wayY + 2 * y * side, false);
    }
    this.last = NO_PIXEL;
    return rank;
  }

  /** Goes along the middle of a way. Without `hides` it changes nothing. */
  private follow(fromX: number, fromY: number, wayX: number, wayY: number, hides: boolean): number {
    const { columns, lines } = this;
    const steps = Math.ceil(Math.max(Math.abs(wayX), Math.abs(wayY)));
    const [stepX, stepY] = [wayX / Math.max(1, steps), wayY / Math.max(1, steps)];
    let least = NO_WAY;
    if (steps <= 2 ** SMALL) {
      for (let step = 0; step <= steps; step += 1) {
        const column = Math.floor(fromX + stepX * step);
        const line = Math.floor(fromY + stepY * step);
        if (column < 0 || column >= columns || line < 0 || line >= lines) continue;
        const rank = this.visit(getPixel(columns, column, line), column, line, hides);
        if (rank >= least) continue;
        least = rank;
        this.best = this.last;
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
    const last = Math.floor(end * steps);
    let square = -1;
    for (let step = Math.ceil(first * steps); step <= last;) {
      const column = Math.min(columns - 1, Math.max(0, Math.floor(fromX + stepX * step)));
      const line = Math.min(lines - 1, Math.max(0, Math.floor(fromY + stepY * step)));
      const pixel = getPixel(columns, column, line);
      if (pixel >>> (2 * SMALL) !== square && pixel !== this.last) {
        square = pixel >>> (2 * SMALL);
        const size = this.isClosed(this.large, this.getLarge(column, line)) ? LARGE : this.isClosed(this.small, square * SQUARE_WORDS) ? SMALL : 0;
        if (size > 0) {
          // Nothing more of this path is visible in the square.
          const next = Math.min(getExit(column, size, fromX, wayX, steps), getExit(line, size, fromY, wayY, steps));
          step = Math.max(step + 1, Math.ceil(next));
          this.last = NO_PIXEL;
          square = -1;
          continue;
        }
      }
      const rank = this.visit(pixel, column, line, hides);
      if (rank < least) {
        least = rank;
        this.best = pixel;
      }
      step += 1;
    }
    return least;
  }

  private getLarge(column: number, line: number): number {
    return ((line >>> LARGE) * this.largeColumns + (column >>> LARGE)) * SQUARE_WORDS;
  }

  private isClosed(squares: Uint16Array, at: number): boolean {
    return squares[at]! === (squares[at + 1]! === this.path ? squares[at + 2]! : 0);
  }

  private closeOne(squares: Uint16Array, at: number): void {
    if (squares[at + 1]! !== this.path) [squares[at + 1], squares[at + 2]] = [this.path, 0];
    squares[at + 2]! += 1;
  }

  private visit(at: number, column: number, line: number, hides: boolean): number {
    if (at === this.last) return this.rank;
    this.last = at;
    const { large, layers, path, pixels, small } = this;
    const pixel = pixels[at]!;
    const count = pixel >>> COUNT_SHIFT;
    const isOwn = (pixel & PATH_BITS) === path;
    // More visits of one path would be drawn on top of each other.
    if (count === layers || (isOwn && (pixel & 0xffff) >= MAX_VISITS * VISIT)) return this.rank = NO_WAY;
    this.rank = count - Number(isOwn);
    if (!hides) return this.rank;
    const square = (at >>> (2 * SMALL)) * SQUARE_WORDS;
    if (isOwn) {
      pixels[at] = pixel + VISIT;
      this.closeOne(small, square);
    } else {
      pixels[at] = ((count + 1) << COUNT_SHIFT) + VISIT + path;
      if (count + 1 < layers) return count;
      small[square]! -= 1;
      this.open -= 1;
    }
    if (this.isClosed(small, square)) {
      if (small[square] === 0) large[this.getLarge(column, line)]! -= 1;
      else this.closeOne(large, this.getLarge(column, line));
    }
    return this.rank;
  }
}

/** The step of a way that leaves a square. */
function getExit(place: number, size: number, from: number, way: number, steps: number): number {
  const edge = ((place >>> size) + (way >= 0 ? 1 : 0)) * 2 ** size;
  return (edge - from) * (steps / way);
}
