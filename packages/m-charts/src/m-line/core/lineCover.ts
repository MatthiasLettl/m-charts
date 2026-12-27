import { openOwnKernels, reserve, type Kernels } from '../../plot-engine/core/rowKernels.js';
import { PlainCover } from './plainCover.js';

/** Side of a cell must stay well below the width of a line, or no line would ever fill one. */
const CELLS_PER_WIDTH = 3;
const MIN_CELL_PX = 0.5;
const MAX_CELL_PX = 2;
/** Larger pictures get larger cells, so that they stay few. */
const MAX_CELLS = 1 << 24;
/** Cells that are tested together before single segments are. */
export const GROUP_COLUMNS = 8;
/** The GPU calculates with fewer digits, so borders of a line count as a little uncertain. */
export const TOLERANCE = 0.02;
/** A cell with this much weight is as good as opaque: what is behind changes no channel by a full step. */
export const FULL_WEIGHT = 255;
/** Kernels read this many cells at once. */
const LANES = 16;

/** Points that can wait for `coverPoints`. Many points of a wide line would take several milliseconds at once. */
export const MAX_STAGED = 512;
/** The code of a row without neighbors, in place of the one of a dash pattern. */
export const DOT_CODE = 4;

/** What `cover.rs` has in the same order, with the numbers first. */
export interface CoverJob {
  readonly numbers: Float64Array;
  readonly words: Uint32Array;
}
export const NUMBER = { cellPx: 0, reachPx: 1, endShare: 2, outX: 3, outY: 4 } as const;
export const WORD = { columns: 0, rows: 1, groupCount: 2, reach: 3, isDrawing: 4, color: 5, foundCount: 6, dotCount: 7 } as const;
const NUMBER_COUNT = 5;
const WORD_COUNT = 8;

/** Lists in the memory of a cover, in the order of `cover.rs`. */
export interface CoverLists {
  /** Weight of each cell, one column after the other. */
  readonly cells: Uint8Array;
  /** Full where all cells around a group are, one group after the other. */
  readonly groups: Uint8Array;
  /** The same for areas alone. */
  readonly areas: Uint8Array;
  /** First row and the one after the last in each column that have the weight of the line that is being added. */
  readonly own: Int32Array;
  /** The same for the rows of each group that have changed. */
  readonly dirtyStarts: Uint32Array;
  readonly dirtyEnds: Uint32Array;
  /** Highest and lowest pixel of a line in each group. */
  readonly tops: Float64Array;
  readonly bottoms: Float64Array;
  /** One for each group where the line may show. */
  readonly isVisible: Uint8Array;
  /** X, y, distance along the dash pattern and length of that for each staged point, and its color and style. */
  readonly places: Float64Array;
  readonly looks: Uint32Array;
  /** The points that show, with the words of `LinePoints`. */
  readonly found: Float32Array;
  /** X, y, color and style of the dots that show. */
  readonly dots: Float32Array;
  /** By the alpha of a color. */
  readonly weights: Uint8Array;
}

/** What the kernels do, and the same without WebAssembly. */
export interface CoverWork {
  coverAreas(baselinePx: number, weight: number, from: number, end: number): number;
  coverPoints(count: number): void;
  finishLine(): void;
  testGroups(): number;
}

/** Memory of covers that are done. Browsers have room for few of them at a time. */
const unused: Kernels[] = [];
const MAX_UNUSED = 4;

/**
 * The parts of a picture that are hidden behind lines in front of them, with the weight of all layers in small cells.
 * Lines come from front to back, the order of Greene, "Hierarchical Polygon Tiling with Coverage Masks", SIGGRAPH 1996,
 * https://doi.org/10.1145/237170.237207. A cell only counts as covered when a line fills all of it, and a segment only
 * as hidden when every cell that it touches is covered. The picture is therefore the same as with every segment,
 * wherever the pixels lie on it.
 */
export class LineCover {
  readonly groupCount: number;
  readonly groupPx: number;
  readonly lists: CoverLists;
  private engine: Kernels | null;
  private readonly words: Uint32Array;
  private readonly work: CoverWork;

  /** `endShare` is how far the ends of a line surely reach, as a share of its radius. */
  constructor(widthPx: number, heightPx: number, minLinePx: number, maxLinePx: number, endShare: number, hasKernels = true) {
    const cellPx = Math.max(
      Math.min(MAX_CELL_PX, Math.max(MIN_CELL_PX, minLinePx / CELLS_PER_WIDTH)), Math.sqrt(widthPx * heightPx / MAX_CELLS),
    );
    const columns = Math.ceil(widthPx / cellPx);
    const rows = Math.max(1, Math.ceil(heightPx / cellPx / LANES)) * LANES;
    const groupCount = Math.ceil(columns / GROUP_COLUMNS);
    this.groupCount = groupCount;
    this.groupPx = GROUP_COLUMNS * cellPx;
    const types = {
      cells: [Uint8Array, columns * rows], groups: [Uint8Array, groupCount * rows], areas: [Uint8Array, groupCount * rows],
      own: [Int32Array, columns * 2 + 2], dirtyStarts: [Uint32Array, groupCount], dirtyEnds: [Uint32Array, groupCount],
      tops: [Float64Array, groupCount], bottoms: [Float64Array, groupCount], isVisible: [Uint8Array, groupCount],
      // A segment has up to two points.
      places: [Float64Array, MAX_STAGED * 4], looks: [Uint32Array, MAX_STAGED * 2], found: [Float32Array, MAX_STAGED * 10], dots: [Float32Array, MAX_STAGED * 4],
      weights: [Uint8Array, 256],
    } as const;
    const names = Object.keys(types) as (keyof typeof types)[];
    let byteLength = NUMBER_COUNT * 8 + (WORD_COUNT + names.length) * 4;
    const offsets = names.map((name) => {
      const [Type, length] = types[name];
      const at = Math.ceil(byteLength / LANES) * LANES;
      byteLength = at + length * Type.BYTES_PER_ELEMENT;
      return at;
    });
    const engine = hasKernels ? unused.pop() ?? openOwnKernels() : null;
    this.engine = engine !== null && reserve(engine, engine.base + byteLength) ? engine : null;
    const base = this.engine?.base ?? 0;
    const buffer = this.engine?.memory.buffer ?? new ArrayBuffer(byteLength);
    // Another cover may have used it before.
    new Uint8Array(buffer, base, offsets[names.indexOf('tops')]).fill(0);
    const numbers = new Float64Array(buffer, base, NUMBER_COUNT);
    this.words = new Uint32Array(buffer, base + NUMBER_COUNT * 8, WORD_COUNT + names.length);
    this.lists = Object.fromEntries(names.map((name, index) => {
      const [Type, length] = types[name];
      return [name, new Type(buffer, base + offsets[index]!, length)];
    })) as unknown as CoverLists;
    numbers.set([cellPx, maxLinePx / 2 + TOLERANCE * cellPx, endShare]);
    this.words.set([columns, rows, groupCount, Math.ceil(maxLinePx / 2 / cellPx + TOLERANCE), 0, 0, 0, 0]);
    this.words.set(offsets.map((offset) => base + offset), WORD_COUNT);
    this.lists.weights.set(COVER_WEIGHTS);
    this.work = this.engine === null ? new PlainCover({ numbers, words: this.words }, this.lists) : bindKernels(this.engine, base);
    this.finishLine();
  }

  /** Points and dots of the last `coverPoints` that show. */
  get foundCount(): number {
    return this.words[WORD.foundCount]!;
  }

  get dotCount(): number {
    return this.words[WORD.dotCount]!;
  }

  /** Marks the groups where a line between `tops` and `bottoms` may show, and returns their number. */
  testGroups(): number {
    return this.work.testGroups();
  }

  /**
   * Finds what shows of the staged points of a line, and covers what is behind it. A point without a width ends the line.
   * The last point is only the end of the segment before.
   */
  coverPoints(count: number): void {
    this.work.coverPoints(count);
  }

  /** The next points belong to another line. A transparent line never covers itself twice. */
  finishLine(): void {
    this.work.finishLine();
  }

  /**
   * Marks the groups where the area between a line and the baseline may show behind all lines, and returns their number.
   * It fills the groups from `from` to `end` and covers other areas there.
   */
  coverAreas(baselinePx: number, weight: number, from: number, end: number): number {
    return this.work.coverAreas(baselinePx, weight, from, end);
  }

  /** From now on, lines only get tested. */
  stopHiding(): void {
    this.lists.weights.fill(0);
  }

  release(): void {
    if (this.engine !== null && unused.length < MAX_UNUSED) unused.push(this.engine);
    this.engine = null;
  }
}

function bindKernels({ exports }: Kernels, job: number): CoverWork {
  const { cover_areas: coverAreas, cover_points: coverPoints, finish_line: finishLine, test_groups: testGroups } = exports as Record<string, (...args: number[]) => number>;
  return {
    coverAreas: (baselinePx, weight, from, end) => coverAreas!(job, baselinePx, weight, from, end),
    coverPoints: (count) => { coverPoints!(job, count); },
    finishLine: () => { finishLine!(job); },
    testGroups: () => testGroups!(job),
  };
}

/** How much of what is behind a line of this opacity it hides. The sum of all layers counts, and `FULL_WEIGHT` is opaque. */
export function getCoverWeight(alpha: number): number {
  if (alpha >= 1) return FULL_WEIGHT;
  return alpha <= 0 ? 0 : Math.min(FULL_WEIGHT - 1, Math.floor(FULL_WEIGHT * Math.log(1 - alpha) / Math.log(1 / FULL_WEIGHT)));
}

/** By the alpha of a color from 0 to 255. */
const COVER_WEIGHTS = Uint8Array.from({ length: 256 }, (_, alpha) => getCoverWeight(alpha / 255));
