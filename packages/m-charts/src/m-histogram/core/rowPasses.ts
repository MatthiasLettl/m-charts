import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { GrowingColumn } from '../../plot-engine/core/growingColumn.js';

export type NumberColumn =
  | Float32Array | Float64Array | Int8Array | Int16Array | Int32Array
  | Uint8Array | Uint8ClampedArray | Uint16Array | Uint32Array;

/** A multiple of 32, so that a block starts with a whole word of a mask. */
export const BLOCK_ROWS = 4096;
/** Colors are kept as one byte per row. The last code marks a hidden row. */
export const MAX_COLORS = 255;

/** Which values belong to which bin. Only values from `min` to `max` count. */
export interface BinGrid {
  readonly binCount: number;
  readonly firstBin: number;
  /** This value always belongs to the last bin. */
  readonly last: number;
  readonly max: number;
  readonly min: number;
  readonly origin: number;
  readonly size: number;
}

/** Rounding can leave a value next to the edge of the view without a bin. That is -1. */
export function findBin(grid: BinGrid, value: number): number {
  if (value === grid.last) return grid.binCount - 1;
  // Every backend counts from the origin of the domain. Counting from the first
  // visible bin can round a decimal value into the bin next to it.
  const bin = Math.floor((value - grid.origin) / grid.size) - grid.firstBin;
  return bin >= 0 && bin < grid.binCount ? bin : -1;
}

export interface ColumnExtent {
  /** Rows without a finite number. */
  readonly invalidCount: number;
  readonly isAscending: boolean;
  readonly max: number;
  readonly min: number;
  readonly outsideCount: number;
}

export interface BinCounts {
  /** One row of colors after the other, or one number per bin without colors. */
  readonly counts: Uint32Array;
  /** Visible rows without a bin. */
  readonly dropped: number;
  /** First row with the smallest value of each cell. Empty without colors. */
  readonly firstRows: Uint32Array;
  readonly firstValues: Float64Array;
}

/** The colors of a chart, and the place of each row's color among them. */
export interface RowColors {
  /** Null when all rows have the same color. */
  readonly codes: Uint8Array | null;
  readonly palette: Uint32Array;
}

export interface TileInput {
  readonly always: RowMask | null;
  readonly base: RowMask | null;
  readonly channelCount: number;
  readonly codes: Uint8Array | null;
  readonly grids: readonly { readonly grid: BinGrid; readonly offset: number; readonly values: NumberColumn }[];
  readonly selected: RowMask | null;
  readonly stepCount: number;
  readonly steps: Int16Array | Int32Array;
  readonly width: number;
}

/** What a kernel reads and writes. The arrays hold one block of rows. */
export interface RowBlock {
  readonly always: Uint32Array;
  readonly base: Uint32Array;
  readonly bins: Int32Array;
  readonly codes: Uint8Array;
  readonly colors: Uint32Array;
  readonly selected: Uint32Array;
  readonly steps: Int32Array;
  readonly values: Float64Array;
}

/** The inner loops, once in Rust and once in TypeScript. */
export interface RowKernel {
  assign(rows: number): void;
  beginColors(): void;
  beginCount(colorCount: number): void;
  beginMeasure(): void;
  beginTile(width: number, stepCount: number): void;
  count(rows: number, firstRow: number): void;
  /** Codes for the colors in the block, or false after more than `MAX_COLORS`. */
  encodeColors(rows: number): boolean;
  endColors(): Uint32Array;
  endCount(): BinCounts;
  endMeasure(): ColumnExtent;
  endTile(width: number): Uint32Array;
  /** Beginning a pass can move the block, so ask for it afterwards. */
  getBlock(): RowBlock;
  /** Takes the rows outside of the base mask out of a count. Returns the number of rows to look at. */
  hideRows(rows: number): number;
  measure(rows: number, min: number, max: number): void;
  setGrid(grid: BinGrid): void;
  tile(rows: number, width: number, offset: number, channelCount: number, hasCodes: boolean, hasSelection: boolean): void;
}

/** Passes over all rows. The columns are read block by block, never copied as a whole. */
export class RowPasses {
  constructor(private readonly kernel: RowKernel) {}

  measure(values: NumberColumn, min: number, max: number): ColumnExtent {
    this.kernel.beginMeasure();
    const block = this.kernel.getBlock();
    forEachBlock(values.length, (start, end) => {
      block.values.set(values.subarray(start, end));
      this.kernel.measure(end - start, min, max);
    });
    return this.kernel.endMeasure();
  }

  count(values: NumberColumn, grid: BinGrid, mask: RowMask | null, colors: RowColors | null, from = 0): BinCounts {
    const codes = colors?.codes ?? null;
    this.kernel.setGrid(grid);
    this.kernel.beginCount(codes === null ? 0 : colors!.palette.length);
    const block = this.kernel.getBlock();
    forEachBlock(values.length, (start, end) => {
      block.values.set(values.subarray(start, end));
      if (start < from) block.values.fill(Number.NaN, 0, from - start);
      if (codes !== null) block.codes.set(codes.subarray(start, end));
      if (mask !== null) readMask(mask, start, end, block.base);
      this.kernel.count(mask === null ? end - start : this.kernel.hideRows(end - start), start);
      // Masks have a word for 32 rows.
    }, from - from % 32);
    return this.kernel.endCount();
  }

  /** Reports the bins of one block after the other. The array is reused. */
  assign(values: NumberColumn, grid: BinGrid, onBins: (bins: Int32Array, firstRow: number) => void): void {
    this.kernel.setGrid(grid);
    const block = this.kernel.getBlock();
    forEachBlock(values.length, (start, end) => {
      block.values.set(values.subarray(start, end));
      this.kernel.assign(end - start);
      onBins(end - start === BLOCK_ROWS ? block.bins : block.bins.subarray(0, end - start), start);
    });
  }

  /** Adds the codes of all rows after the ones that `codes` has. Null with too many colors. */
  encodeColors(
    rowCount: number, readColors: (start: number, target: Uint32Array) => void,
    codes: GrowingColumn<Uint8Array> = new GrowingColumn(new Uint8Array(0), rowCount), known?: Uint32Array,
  ): RowColors | null {
    this.kernel.beginColors();
    const block = this.kernel.getBlock();
    if (known !== undefined) {
      // Known colors keep their codes.
      block.colors.set(known);
      this.kernel.encodeColors(known.length);
    }
    for (let start = codes.view().length; start < rowCount; start += BLOCK_ROWS) {
      const count = Math.min(BLOCK_ROWS, rowCount - start);
      readColors(start, block.colors.subarray(0, count));
      if (!this.kernel.encodeColors(count)) {
        this.kernel.endColors();
        return null;
      }
      codes.append(block.codes.subarray(0, count));
    }
    const palette = this.kernel.endColors();
    return { codes: palette.length > 1 ? codes.view() : null, palette };
  }

  /**
   * Counts by cell. The first `width` cells are for the rows that always count,
   * and those after them for the steps, each with the steps before it. The
   * counts of several parts of the rows add up. A part starts with a block.
   */
  countTile(input: TileInput, from = 0, to = Infinity): Uint32Array {
    const { always, base, codes, selected, steps } = input;
    this.kernel.beginTile(input.width, input.stepCount);
    for (const { grid, offset, values } of input.grids) {
      this.kernel.setGrid(grid);
      const block = this.kernel.getBlock();
      if (always === null) block.always.fill(0);
      if (base === null) block.base.fill(0xffff_ffff);
      forEachBlock(Math.min(to, values.length), (start, end) => {
        block.values.set(values.subarray(start, end));
        block.steps.set(steps.subarray(start, end));
        if (always !== null) readMask(always, start, end, block.always);
        if (base !== null) readMask(base, start, end, block.base);
        if (codes !== null) block.codes.set(codes.subarray(start, end));
        if (selected !== null) readMask(selected, start, end, block.selected);
        this.kernel.tile(end - start, input.width, offset, input.channelCount, codes !== null, selected !== null);
      }, from);
    }
    return this.kernel.endTile(input.width);
  }
}

function forEachBlock(rowCount: number, visit: (start: number, end: number) => void, from = 0): void {
  for (let start = from; start < rowCount; start += BLOCK_ROWS) visit(start, Math.min(rowCount, start + BLOCK_ROWS));
}

function readMask(mask: RowMask, start: number, end: number, target: Uint32Array): void {
  const words = mask.subarray(start >>> 5, (end + 31) >>> 5);
  target.set(words);
  // Rows past a short mask are hidden.
  if (words.length < target.length) target.fill(0, words.length);
}

export function createTypescriptKernel(): RowKernel {
  const block: RowBlock = {
    always: new Uint32Array(BLOCK_ROWS / 32),
    base: new Uint32Array(BLOCK_ROWS / 32),
    bins: new Int32Array(BLOCK_ROWS),
    codes: new Uint8Array(BLOCK_ROWS),
    colors: new Uint32Array(BLOCK_ROWS),
    selected: new Uint32Array(BLOCK_ROWS / 32),
    steps: new Int32Array(BLOCK_ROWS),
    values: new Float64Array(BLOCK_ROWS),
  };
  const { values } = block;
  let extent = { invalidCount: 0, isAscending: true, max: -Infinity, min: Infinity, outsideCount: 0 };
  let previous = -Infinity;
  let grid: BinGrid = { binCount: 1, firstBin: 0, last: 0, max: 0, min: 0, origin: 0, size: 1 };
  let colorCount = 0;
  let counts = new Uint32Array(0);
  let dropped = 0;
  let firstRows = new Uint32Array(0);
  let firstValues = new Float64Array(0);
  let codeByColor = new Map<number, number>();

  return {
    assign(rows) {
      const { max, min } = grid;
      for (let row = 0; row < rows; row += 1) {
        const value = values[row]!;
        block.bins[row] = value >= min && value <= max ? findBin(grid, value) : -1;
      }
    },
    beginColors() { codeByColor = new Map(); },
    beginCount(colors) {
      const cellCount = colors * grid.binCount;
      colorCount = colors;
      counts = new Uint32Array(cellCount || grid.binCount);
      dropped = 0;
      firstRows = new Uint32Array(cellCount);
      firstValues = new Float64Array(cellCount).fill(Infinity);
    },
    beginMeasure() {
      extent = { invalidCount: 0, isAscending: true, max: -Infinity, min: Infinity, outsideCount: 0 };
      previous = -Infinity;
    },
    beginTile(width, stepCount) { counts = new Uint32Array(width * (stepCount + 1)); },
    count(rows, firstRow) {
      const { max, min } = grid;
      for (let row = 0; row < rows; row += 1) {
        const value = values[row]!;
        if (!(value >= min && value <= max)) continue;
        const bin = findBin(grid, value);
        if (bin < 0) {
          dropped += 1;
          continue;
        }
        if (colorCount === 0) {
          counts[bin]! += 1;
          continue;
        }
        const cell = bin * colorCount + block.codes[row]!;
        counts[cell]! += 1;
        // Colors stack in the order of their first value.
        if (value < firstValues[cell]!) {
          firstValues[cell] = value;
          firstRows[cell] = firstRow + row;
        }
      }
    },
    encodeColors(rows) {
      let lastColor = -1;
      let lastCode = 0;
      for (let row = 0; row < rows; row += 1) {
        const color = block.colors[row]!;
        if (color !== lastColor) {
          const known = codeByColor.get(color);
          if (known === undefined) {
            if (codeByColor.size === MAX_COLORS) return false;
            codeByColor.set(color, codeByColor.size);
          }
          lastColor = color;
          lastCode = known ?? codeByColor.size - 1;
        }
        block.codes[row] = lastCode;
      }
      return true;
    },
    endColors: () => Uint32Array.from(codeByColor.keys()),
    endCount: () => ({ counts, dropped, firstRows, firstValues }),
    endMeasure: () => extent,
    endTile(width) {
      for (let cell = width * 2; cell < counts.length; cell += 1) counts[cell]! += counts[cell - width]!;
      return counts;
    },
    getBlock: () => block,
    hideRows(rows) {
      if (colorCount > 0) {
        for (let row = 0; row < rows; row += 1) {
          if ((block.base[row >>> 5]! & (1 << (row & 31))) === 0) values[row] = Number.NaN;
        }
        return rows;
      }
      // Moving the visible values together needs no branches, which would often be guessed wrong.
      let count = 0;
      for (let row = 0; row < rows; row += 1) {
        values[count] = values[row]!;
        count += (block.base[row >>> 5]! >>> (row & 31)) & 1;
      }
      return count;
    },
    measure(rows, domainMin, domainMax) {
      let { invalidCount, isAscending, max, min, outsideCount } = extent;
      let last = previous;
      for (let row = 0; row < rows; row += 1) {
        const value = values[row]!;
        if (value >= domainMin && value <= domainMax) {
          if (value < min) min = value;
          if (value > max) max = value;
          if (isAscending && value < last) isAscending = false;
          last = value;
        } else if (Number.isFinite(value)) outsideCount += 1;
        else invalidCount += 1;
      }
      extent = { invalidCount, isAscending, max, min, outsideCount };
      previous = last;
    },
    setGrid(next) { grid = next; },
    tile(rows, width, offset, channelCount, hasCodes, hasSelection) {
      const { max, min } = grid;
      for (let row = 0; row < rows; row += 1) {
        const word = row >>> 5;
        const bit = 1 << (row & 31);
        const step = (block.always[word]! & bit) !== 0 ? 0
          : (block.base[word]! & bit) !== 0 ? block.steps[row]! + 1 : -1;
        // Rows without a step only count when they always do.
        if (step < 0 || (step === 0 && (block.always[word]! & bit) === 0)) continue;
        const value = values[row]!;
        const bin = value >= min && value <= max ? findBin(grid, value) : -1;
        if (bin < 0) continue;
        const cell = step * width + offset + bin * channelCount;
        counts[cell + (hasCodes ? block.codes[row]! : 0)]! += 1;
        if (hasSelection && (block.selected[word]! & bit) !== 0) counts[cell + channelCount - 1]! += 1;
      }
    },
  };
}
