import {
  PARALLEL_ABOVE_VIEWPORT_DISPLAY_VALUE,
  PARALLEL_AXIS_MAX_DISPLAY_VALUE,
  PARALLEL_AXIS_MIN_DISPLAY_VALUE,
  PARALLEL_BELOW_VIEWPORT_DISPLAY_VALUE,
  PARALLEL_MISSING_AXIS_DISPLAY_VALUE,
  type ParallelAxisViewports,
  type ParallelBuffers,
  type ParallelCompactNumericView,
} from './buffers.js';
import { getPaintedRows, getStoredColors } from './paintedStyles.js';

/**
 * Counts of the lines between two neighboring axes, like the pairwise 2D
 * histograms in Stumpfegger et al., "GPU Accelerated Scalable Parallel
 * Coordinates Plots" (2022, https://doi.org/10.1016/j.cag.2022.10.008), who
 * build on the binned plots of Novotny and Hauser (2006).
 *
 * A table has one cell per pair of value steps. It is stored as a summed-area
 * table (Crow, "Summed-Area Tables for Texture Mapping", SIGGRAPH 1984,
 * https://doi.org/10.1145/800031.808600), so the lines between any two ranges of
 * values take four lookups and a zoom only looks up other ranges instead of
 * visiting the rows again.
 */

/** Raw values at the bottom and at the top of an axis. */
export interface LineRange {
  min: number;
  max: number;
}

/** Value steps along one axis. Step `i` starts at `origin + (i - offset) / scale`. */
export interface AxisSteps {
  count: number;
  /** Values outside `low` to `high` only count as below or above. */
  high: number;
  low: number;
  offset: number;
  origin: number;
  scale: number;
}

/** Rows of a picture from the lower edge of the canvas. `size` is the height of one row in display units. */
export interface RowGrid {
  /** Thicker value bins along an axis, whose lines are drawn at their centers. */
  bins?: number;
  count: number;
  size: number;
}

/** Entries along a table: an empty one, missing, below, the steps, above. */
export const LINE_TABLE_EXTRA = 4;
const MISSING = 1;
const BELOW = 2;
const FIRST_STEP = 3;
/** Moves values off the edges between two pixel rows, where rounding would decide. */
const ROW_BIAS = 1 / 32;
/** The same for bins, as a share of the axis: about one step of a value in 16 bits. */
const BIN_BIAS = 2 ** -16;
const AXIS_SPAN = PARALLEL_AXIS_MAX_DISPLAY_VALUE - PARALLEL_AXIS_MIN_DISPLAY_VALUE;

export function lineTableSize(steps: AxisSteps): number {
  return steps.count + LINE_TABLE_EXTRA;
}

/** One row per `coarse` device pixels. */
export function createRowGrid(height: number, coarse = 1, bins?: number): RowGrid {
  const grid = { count: Math.ceil(height / coarse), size: coarse / height };
  return bins !== undefined && bins < AXIS_SPAN / grid.size ? { ...grid, bins } : grid;
}

function axisRows({ size }: RowGrid) {
  const bottom = PARALLEL_AXIS_MIN_DISPLAY_VALUE / size + ROW_BIAS;
  const rows = AXIS_SPAN / size * (1 - 1e-9);
  const first = Math.floor(bottom + 1e-9);
  return { bottom, first, last: Math.floor(bottom + rows), rows };
}

/** Steps along the visible part of an axis that a picture can tell apart. */
export function rowSteps(grid: RowGrid): number {
  return grid.bins ?? axisRows(grid).rows;
}

/** Steps that match the rows of pixels, for a picture that is exact to the pixel. */
export function createRowSteps(range: LineRange, grid: RowGrid): AxisSteps {
  const { bottom, first, last } = axisRows(grid);
  const { bins } = grid;
  return {
    // The largest value starts one more bin, which is drawn with the last one.
    count: bins === undefined ? last - first + 1 : bins + 1, high: range.max, low: range.min,
    offset: bins === undefined ? Math.max(0, bottom - first) : bins * BIN_BIAS,
    origin: range.min, scale: rowSteps(grid) * (1 - 1e-9) / (range.max - range.min),
  };
}

/** Finer steps over a larger range, for the pictures while an axis moves. */
export function createMotionSteps(range: LineRange, domain: LineRange, grid: RowGrid, limit: number, reach = 0.5): AxisSteps {
  const span = range.max - range.min;
  const low = Math.max(domain.min, range.min - span * reach);
  const high = Math.min(domain.max, range.max + span * reach);
  const wanted = 3 * axisRows(grid).rows * (high - low) / span;
  const count = Math.max(64, Math.min(limit, Math.ceil(wanted)));
  return { count, high, low, offset: 0, origin: low, scale: count * (1 - 1e-9) / (high - low) };
}

/** Whether `steps` hold every value of `range` and `margin` around it. */
export function stepsCover(steps: AxisSteps, range: LineRange, domain: LineRange, margin = 0): boolean {
  const reach = (range.max - range.min) * margin;
  return steps.low <= Math.max(domain.min, range.min - reach) && steps.high >= Math.min(domain.max, range.max + reach);
}

/** Whether `steps` are exactly the rows of pixels of `range`. */
export function stepsMatch(steps: AxisSteps, range: LineRange, grid: RowGrid): boolean {
  const rows = rowSteps(grid);
  return steps.low === range.min && steps.high === range.max && steps.origin === range.min &&
    Math.abs(steps.scale * (range.max - range.min) - rows) < 1e-6 * rows;
}

/** For each row edge of the picture, the table entries that lie below it. */
export function writeRowEdges(steps: AxisSteps, range: LineRange, grid: RowGrid, edges: Uint32Array, at = 0): void {
  const { bottom, first, last, rows } = axisRows(grid);
  const { bins, count, size } = grid;
  const row = (display: number) => Math.floor(display / size);
  const missing = row(PARALLEL_MISSING_AXIS_DISPLAY_VALUE);
  const below = Math.max(missing, row(PARALLEL_BELOW_VIEWPORT_DISPLAY_VALUE));
  const above = Math.min(count - 1, row(PARALLEL_ABOVE_VIEWPORT_DISPLAY_VALUE));
  const entry = (distance: number) => FIRST_STEP - 1 +
    Math.max(0, Math.min(steps.count, Math.round(distance * steps.scale + steps.offset)));
  const start = range.min - steps.origin;
  const span = range.max - range.min;
  const bottomEntry = steps.low === range.min ? FIRST_STEP - 1 : entry(start);
  const topEntry = steps.high === range.max ? FIRST_STEP - 1 + steps.count : entry(start + span);
  const inner = (edge: number) => {
    let part = (edge - bottom) / rows;
    // A whole bin lies in the row of its center.
    if (bins !== undefined) part = Math.max(0, Math.ceil(part * bins - 0.5) / bins);
    if (part >= 1) return topEntry;
    return Math.max(bottomEntry, Math.min(topEntry, entry(start + part * span)));
  };
  for (let edge = 0; edge <= count; edge++) {
    edges[at + edge] = edge <= missing ? 0
      : edge <= below ? MISSING
      : edge <= first ? bottomEntry
      : edge <= last ? inner(edge)
      : edge <= above ? topEntry
      : steps.count + LINE_TABLE_EXTRA - 1;
  }
}

/** The row of pixels of each table entry, from the edges that `writeRowEdges` has written. */
export function writeEntryRows(edges: Uint32Array, count: number, rows: Uint32Array, at = 0): void {
  for (let row = 0; row < count; row++) rows.fill(row, at + edges[row]! + 1, at + edges[row + 1]! + 1);
}

/** Places values like a table does: in the middle of a row of pixels, as a share of the height. */
export function createRowPlacer(range: LineRange, grid: RowGrid): (value: number) => number {
  const steps = createRowSteps(range, grid);
  const edges = new Uint32Array(grid.count + 1);
  const rows = new Uint32Array(lineTableSize(steps));
  writeRowEdges(steps, range, grid, edges);
  writeEntryRows(edges, grid.count, rows);
  const { above, high, low, offset, origin, scale } = createLookup(steps);
  return (value) => {
    const position = (value - origin) * scale + offset;
    return (rows[position >= low && position <= high ? position | 0 : outside(position, low, above)]! + 0.5) / grid.count;
  };
}

/** Whether all axes cover the same values. */
export function hasSameDomains(left: ParallelBuffers, right: ParallelBuffers): boolean {
  return left.domainsByAxis === right.domainsByAxis || right.axisOrder.every((axis) => {
    const [domain, other] = [left.domainsByAxis[axis], right.domainsByAxis[axis]];
    return domain?.min === other?.min && domain?.max === other?.max;
  });
}

/** Visible raw values of an axis. An axis with one value has it in the middle. */
export function resolveLineRange(
  buffers: Pick<ParallelBuffers, 'axisOrder' | 'domainsByAxis'>, axis: string, viewports: ParallelAxisViewports,
): { domain: LineRange; range: LineRange } {
  const source = buffers.domainsByAxis[axis];
  // The domain of an axis without any value can be infinite.
  const finite = [source?.min, source?.max].filter((end) => Number.isFinite(end)) as number[];
  let min = finite[0] ?? 0;
  let max = finite.at(-1) ?? 0;
  if (!(max > min)) {
    const half = Math.max(0.5, Math.abs(min) * 1e-6);
    max = min + half;
    min -= half;
  }
  const domain = { max, min };
  const viewport = viewports[axis];
  const span = viewport ? viewport.max - viewport.min : 0;
  return { domain, range: span > 0 && span < Infinity ? { max: viewport!.max, min: viewport!.min } : domain };
}

/** Raw values of one axis in display units, from 0 at the lower edge of the canvas to 1. */
export function lineDisplayValue(value: number, range: LineRange): number {
  if (value >= range.min && value <= range.max) {
    return PARALLEL_AXIS_MIN_DISPLAY_VALUE + (value - range.min) / (range.max - range.min) * AXIS_SPAN;
  }
  if (value < range.min && value !== -Infinity) return PARALLEL_BELOW_VIEWPORT_DISPLAY_VALUE;
  if (value > range.max && value !== Infinity) return PARALLEL_ABOVE_VIEWPORT_DISPLAY_VALUE;
  return PARALLEL_MISSING_AXIS_DISPLAY_VALUE;
}

type Values = Float32Array | Float64Array | Uint8Array | Uint16Array | Uint32Array;
type RawValues = ParallelBuffers['rawValuesByAxis'][string];

/** Rows `from` to `to` of a column; compact views are copied to `scratch`. Row `r` is at index `r - shift`. */
export function readLineValues(
  values: RawValues | undefined, from: number, to: number, scratch: () => Float64Array,
): { shift: number; values: Values } {
  if (ArrayBuffer.isView(values)) return { shift: 0, values: values as Values };
  const read = (values as ParallelCompactNumericView | undefined)?.__parallelCompactGetValue;
  const result = scratch();
  for (let row = from; row < to; row++) result[row - from] = (read ? read(row) : values?.[row]) ?? Number.NaN;
  return { shift: from, values: result };
}

/** Packed colors, lowest byte red. Row `r` is at index `r - shift`. `scratch` needs room for 32 rows more. */
export function readLineColors(
  buffers: ParallelBuffers, from: number, to: number, scratch: () => Uint32Array,
): { colors: Uint32Array; shift: number } | null {
  const { styleBuffers } = buffers;
  if (styleBuffers === undefined) return null;
  const stored = getStoredColors(styleBuffers);
  if (stored !== undefined) return { colors: stored, shift: 0 };
  const painted = getPaintedRows(styleBuffers);
  if (painted !== undefined) {
    const [colors, shift] = [scratch(), from & ~31];
    painted.painter.paint(shift, to, colors, 0);
    return { colors, shift };
  }
  const { color } = styleBuffers;
  if (ArrayBuffer.isView(color) && LITTLE_ENDIAN && color.byteOffset % 4 === 0) {
    return { colors: new Uint32Array(color.buffer, color.byteOffset, Math.min(buffers.recordCount, color.byteLength >>> 2)), shift: 0 };
  }
  const read = (color as { __parallelCompactGetPackedRgba?: (row: number) => number }).__parallelCompactGetPackedRgba;
  const result = scratch();
  for (let row = from; row < to; row++) {
    result[row - from] = read ? read(row) : (color[row * 4] ?? 0) | (color[row * 4 + 1] ?? 0) << 8 |
      (color[row * 4 + 2] ?? 0) << 16 | (color[row * 4 + 3] ?? 0) << 24;
  }
  return { colors: result, shift: from };
}

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** Color sums stay below 2^32 for this many rows. More rows drop the lowest bits of each color. */
export function lineColorShift(rowCount: number): number {
  return Math.max(0, Math.ceil(Math.log2(Math.max(1, rowCount) / 2 ** 24)));
}

/**
 * Sums only hold whole numbers, and a transparent row adds fractions of them. Always rounding
 * them the same way would make many faint rows darker than their color. So every row rounds at another
 * place between two numbers. Multiples of the golden ratio spread these places evenly, also for some rows of many:
 * https://en.wikipedia.org/wiki/Low-discrepancy_sequence#Additive_recurrence
 */
const GOLDEN_RATIO = 0x9e37_79b1;

export interface LineCountInput {
  a: AxisSteps;
  b: AxisSteps;
  /** Four sums per cell, red, green, blue and alpha, instead of one count. */
  colors?: Uint32Array;
  colorShift?: number;
  /** Bit per row; only rows with a set bit count. */
  mask?: Uint32Array;
  shiftA: number;
  shiftB: number;
  shiftColors?: number;
  /** Numbers of the listed rows, if `rows` are only their places in gathered values. */
  rowNumbers?: Uint32Array;
  /** -1 takes the listed rows away again. */
  sign?: 1 | -1;
  /** Counts may wrap at 2^32, so the sign does not matter. */
  table: Int32Array;
  valuesA: Values;
  valuesB: Values;
}

/** Adds the lines of rows `from` to `to`, or of `rows[from]` to `rows[to]`, to their cells. */
export function countLines(input: LineCountInput, from: number, to: number, rows?: Uint32Array): void {
  if (rows !== undefined && input.colors !== undefined) countListedColoredLines(input, rows, from, to);
  else if (rows !== undefined) countListedLines(input, rows, from, to);
  else if (input.colors !== undefined) countColoredLines(input, from, to);
  else if (input.mask !== undefined) countMaskedLines(input, from, to);
  else countAllLines(input, from, to);
}

/** How a value becomes the entry of a table: `(value - origin) * scale + offset`, if that is between `low` and `high`. */
export function createLookup({ count, high, low, offset: start, origin, scale }: AxisSteps) {
  // Values have to lose their origin first: a time in microseconds has no digits left for the pixels.
  const offset = start + FIRST_STEP;
  return {
    above: count + FIRST_STEP, high: (high - origin) * scale + offset, low: (low - origin) * scale + offset, offset, origin, scale,
  };
}

/** Entry of a value that is not between `low` and `high`: below, above or missing. */
function outside(position: number, low: number, above: number): number {
  if (position < low) return position === -Infinity ? MISSING : BELOW;
  return position < Infinity ? above : MISSING;
}

// The loops repeat the lookup on purpose: one shared body with checks takes two to three times as long.
// Call them for some ten thousand rows at a time. Engines optimize a returning function better than one long loop.
function countAllLines({ a, b, shiftA, shiftB, table, valuesA, valuesB }: LineCountInput, from: number, to: number): void {
  const { above: aboveA, high: highA, low: lowA, offset: offsetA, origin: originA, scale: scaleA } = createLookup(a);
  const { above: aboveB, high: highB, low: lowB, offset: offsetB, origin: originB, scale: scaleB } = createLookup(b);
  const width = lineTableSize(a);
  for (let row = from; row < to; row++) {
    const x = (valuesA[(row - shiftA) | 0]! - originA) * scaleA + offsetA;
    const y = (valuesB[(row - shiftB) | 0]! - originB) * scaleB + offsetB;
    const column = x >= lowA && x <= highA ? x | 0 : outside(x, lowA, aboveA);
    const line = y >= lowB && y <= highB ? y | 0 : outside(y, lowB, aboveB);
    const cell = (Math.imul(line, width) + column) | 0;
    table[cell] = (table[cell]! + 1) | 0;
  }
}

function countMaskedLines(input: LineCountInput, from: number, to: number): void {
  const mask = input.mask!;
  const rows = new Uint32Array(32);
  let start = from;
  // Runs of whole words take the plain loop. Other words list their rows.
  while (start < to) {
    const word = start >>> 5;
    if ((start & 31) === 0 && start + 32 <= to && (mask[word]! | 0) === -1) {
      let end = start + 32;
      while (end + 32 <= to && (mask[end >>> 5]! | 0) === -1) end += 32;
      countAllLines(input, start, end);
      start = end;
      continue;
    }
    const end = Math.min(to, (word + 1) * 32);
    let bits = mask[word]! & (-1 << (start & 31));
    if (end & 31) bits &= (1 << (end & 31)) - 1;
    let count = 0;
    for (; bits !== 0; bits &= bits - 1) rows[count++] = word * 32 + 31 - Math.clz32(bits & -bits);
    if (count > 0) countListedLines(input, rows, 0, count);
    start = end;
  }
}

const LISTED_ROWS = 1024;
const listedA = new Float64Array(LISTED_ROWS);
const listedB = new Float64Array(LISTED_ROWS);

function countListedLines(
  { a, b, shiftA, shiftB, sign = 1, table, valuesA, valuesB }: LineCountInput, rows: Uint32Array, from: number, to: number,
): void {
  const { above: aboveA, high: highA, low: lowA, offset: offsetA, origin: originA, scale: scaleA } = createLookup(a);
  const { above: aboveB, high: highB, low: lowB, offset: offsetB, origin: originB, scale: scaleB } = createLookup(b);
  const width = lineTableSize(a);
  // First all reads from all over the columns, so that they overlap.
  for (let start = from; start < to; start += LISTED_ROWS) {
    const count = Math.min(LISTED_ROWS, to - start);
    for (let index = 0; index < count; index++) {
      const row = rows[start + index]!;
      listedA[index] = valuesA[row - shiftA]!;
      listedB[index] = valuesB[row - shiftB]!;
    }
    for (let index = 0; index < count; index++) {
      const x = (listedA[index]! - originA) * scaleA + offsetA;
      const y = (listedB[index]! - originB) * scaleB + offsetB;
      const column = x >= lowA && x <= highA ? x | 0 : outside(x, lowA, aboveA);
      const line = y >= lowB && y <= highB ? y | 0 : outside(y, lowB, aboveB);
      const cell = (Math.imul(line, width) + column) | 0;
      table[cell] = (table[cell]! + sign) | 0;
    }
  }
}

function countColoredLines(input: LineCountInput, from: number, to: number): void {
  const { a, b, mask, shiftA, shiftB, table, valuesA, valuesB } = input;
  const colors = input.colors!;
  const shiftColors = input.shiftColors ?? 0;
  const shift = 16 + (input.colorShift ?? 0);
  const placeShift = 40 - shift;
  const { above: aboveA, high: highA, low: lowA, offset: offsetA, origin: originA, scale: scaleA } = createLookup(a);
  const { above: aboveB, high: highB, low: lowB, offset: offsetB, origin: originB, scale: scaleB } = createLookup(b);
  const width = lineTableSize(a);
  for (let row = from; row < to; row++) {
    if (mask !== undefined && (mask[row >>> 5]! & (1 << (row & 31))) === 0) continue;
    const color = colors[(row - shiftColors) | 0]! | 0;
    const alpha = color >>> 24;
    // Fully transparent rows draw nothing, so they must not weigh in either.
    if (alpha === 0) continue;
    const x = (valuesA[(row - shiftA) | 0]! - originA) * scaleA + offsetA;
    const y = (valuesB[(row - shiftB) | 0]! - originB) * scaleB + offsetB;
    const column = x >= lowA && x <= highA ? x | 0 : outside(x, lowA, aboveA);
    const line = y >= lowB && y <= highB ? y | 0 : outside(y, lowB, aboveB);
    const cell = (Math.imul(line, width) + column) << 2;
    // alpha / 255 as a multiple of 2^-16. Alpha counts as 255 * weight, so a color never gets more than its alpha, and opaque ones are exact.
    const weight = alpha * 257 + 1;
    const place = (Math.imul(row, GOLDEN_RATIO) >>> placeShift) << 8;
    table[cell] = (table[cell]! + ((Math.imul(color & 255, weight) + place) >> shift)) | 0;
    table[cell + 1] = (table[cell + 1]! + ((Math.imul((color >>> 8) & 255, weight) + place) >> shift)) | 0;
    table[cell + 2] = (table[cell + 2]! + ((Math.imul((color >>> 16) & 255, weight) + place) >> shift)) | 0;
    table[cell + 3] = (table[cell + 3]! + ((Math.imul(255, weight) + place) >> shift)) | 0;
  }
}

function countListedColoredLines(input: LineCountInput, rows: Uint32Array, from: number, to: number): void {
  const { a, b, rowNumbers = rows, shiftA, shiftB, sign = 1, table, valuesA, valuesB } = input;
  const colors = input.colors!;
  const shiftColors = input.shiftColors ?? 0;
  const shift = 16 + (input.colorShift ?? 0);
  const placeShift = 40 - shift;
  const { above: aboveA, high: highA, low: lowA, offset: offsetA, origin: originA, scale: scaleA } = createLookup(a);
  const { above: aboveB, high: highB, low: lowB, offset: offsetB, origin: originB, scale: scaleB } = createLookup(b);
  const width = lineTableSize(a);
  for (let index = from; index < to; index++) {
    const row = rows[index]!;
    const color = colors[row - shiftColors]! | 0;
    const alpha = color >>> 24;
    if (alpha === 0) continue;
    const x = (valuesA[row - shiftA]! - originA) * scaleA + offsetA;
    const y = (valuesB[row - shiftB]! - originB) * scaleB + offsetB;
    const column = x >= lowA && x <= highA ? x | 0 : outside(x, lowA, aboveA);
    const line = y >= lowB && y <= highB ? y | 0 : outside(y, lowB, aboveB);
    const cell = (Math.imul(line, width) + column) << 2;
    const weight = alpha * 257 + 1;
    const place = (Math.imul(rowNumbers[index]!, GOLDEN_RATIO) >>> placeShift) << 8;
    table[cell] = (table[cell]! + sign * ((Math.imul(color & 255, weight) + place) >> shift)) | 0;
    table[cell + 1] = (table[cell + 1]! + sign * ((Math.imul((color >>> 8) & 255, weight) + place) >> shift)) | 0;
    table[cell + 2] = (table[cell + 2]! + sign * ((Math.imul((color >>> 16) & 255, weight) + place) >> shift)) | 0;
    table[cell + 3] = (table[cell + 3]! + sign * ((Math.imul(255, weight) + place) >> shift)) | 0;
  }
}

/** At most this many cells are heavy, for exact pictures and for pictures in motion. */
const LINE_HEAVY_CELLS = 2 ** 16;
const LINE_HEAVY_CELLS_IN_MOTION = 2 ** 12;

export function heavyCellLimit(motion: boolean): number {
  return motion ? LINE_HEAVY_CELLS_IN_MOTION : LINE_HEAVY_CELLS;
}

/**
 * Cells with a large share of the lines stay out of the sums and are drawn as
 * real lines. They cover the background, so that a pixel in the wrong row
 * would show. Only as many cells as the limit can hold that share of all rows.
 * If there are no more cells than that, all of them are drawn as lines.
 */
export interface HeavyCells {
  /** The number of each cell, followed by its counts. */
  cells: number[];
  /** Lines of a heavy cell, or opaque rows in units of the alpha sums. */
  threshold: number;
}

export function heavyThreshold(count: number, motion: boolean, unit = 1): number {
  const lines = Math.ceil(count / heavyCellLimit(motion));
  return lines > 1 ? lines * unit : 1;
}

/** Whether at most `limit` cells of a table have lines. */
export function hasFewCells(table: Int32Array, channels: 1 | 4, limit: number): boolean {
  let count = 0;
  for (let index = channels - 1; index < table.length; index += channels) {
    if (table[index] !== 0 && ++count > limit) return false;
  }
  return true;
}

/** Turns counts into sums over all entries to the lower left, for table rows `from` to `to`, and moves heavy cells to their list. */
export function sumLineTable(
  table: Int32Array, width: number, channels: 1 | 4, from: number, to: number, { cells, threshold }: HeavyCells,
): void {
  const stride = width * channels;
  if (channels === 1) {
    for (let y = Math.max(1, from); y < to; y++) {
      let run = 0;
      for (let cell = y * stride, end = cell + stride; cell < end; cell++) {
        const count = table[cell]!;
        if (count >= threshold) cells.push(cell, count);
        else run = (run + count) | 0;
        table[cell] = (run + table[cell - stride]!) | 0;
      }
    }
    return;
  }
  for (let y = Math.max(1, from); y < to; y++) {
    let red = 0;
    let green = 0;
    let blue = 0;
    let alpha = 0;
    for (let cell = y * stride, end = cell + stride; cell < end; cell += 4) {
      if (table[cell + 3]! >>> 0 >= threshold) {
        cells.push(cell >>> 2, table[cell]! >>> 0, table[cell + 1]! >>> 0, table[cell + 2]! >>> 0, table[cell + 3]! >>> 0);
      } else {
        red = (red + table[cell]!) | 0;
        green = (green + table[cell + 1]!) | 0;
        blue = (blue + table[cell + 2]!) | 0;
        alpha = (alpha + table[cell + 3]!) | 0;
      }
      table[cell] = (red + table[cell - stride]!) | 0;
      table[cell + 1] = (green + table[cell - stride + 1]!) | 0;
      table[cell + 2] = (blue + table[cell - stride + 2]!) | 0;
      table[cell + 3] = (alpha + table[cell - stride + 3]!) | 0;
    }
  }
}
