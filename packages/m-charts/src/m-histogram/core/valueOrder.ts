import { runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import type { ColumnExtent, NumberColumn } from './rowPasses.js';

const STEP_ROWS = 8192;
const CELL_COUNT = 1 << 16;
const BUCKET_ROWS = 2048;
/** More buckets than this slow down the pass that fills them. */
const MAX_BUCKETS = 8192;
/** A larger bucket is split again instead of being sorted at once. */
const MAX_SORT_ROWS = 1 << 16;
/** Values that still share a cell after this many splits are compared one by one. */
const MAX_DEPTH = 8;
const DIGIT_BITS = 11;
const DIGIT_COUNT = 1 << DIGIT_BITS;
const MAX_MOVES_PER_ROW = 8;

/**
 * Rows from `starts[bucket]` to `starts[bucket + 1]` have smaller values than the
 * rows of the next bucket. A bucket is done when its rows are in order.
 */
interface Split {
  readonly bucketByCell: Uint16Array;
  readonly children: Map<number, Split>;
  readonly depth: number;
  readonly done: Uint8Array;
  readonly max: number;
  readonly min: number;
  /** Cells per unit. 0 for cells that get wider with the distance from the smallest value. */
  readonly scale: number;
  readonly starts: Uint32Array;
}

const exponent = new Float64Array(1);
const exponentWords = new Uint32Array(exponent.buffer);
const stepValues = new Float64Array(STEP_ROWS);
const stepCells = new Int32Array(STEP_ROWS);

/**
 * The rows of a column by value, and equal values by row. Two passes put the
 * rows into thousands of small buckets, which already gives the position of
 * each value to within a bucket. A bucket is sorted when an edge falls into it.
 */
export class ValueOrder {
  /** Rows with a finite number. */
  readonly length: number;
  readonly rowCount: number;
  /** Null for a column that ascends from row to row. */
  private rows: Uint32Array | null = null;
  private root: Split | null = null;
  private readonly partitionWork: RowWork<void>;
  private readonly sortWork: RowWork<void>;
  isSorted: boolean;
  private readonly listeners = new Set<(start: number, end: number) => void>();

  /** The extent covers all finite numbers. */
  constructor(private readonly values: NumberColumn, private readonly extent: ColumnExtent) {
    this.length = values.length - extent.invalidCount;
    this.rowCount = values.length;
    this.partitionWork = this.createPartition();
    this.sortWork = this.createSort();
    this.isSorted = this.isAscending;
  }

  get isAscending(): boolean {
    return this.extent.isAscending && this.extent.invalidCount === 0;
  }

  /** Whether positions can be looked up without a pass over all rows. */
  get isReady(): boolean {
    return this.isAscending || this.root !== null;
  }

  finish(): void {
    runNow(this.partitionWork);
  }

  /** Makes lookups fast. They would otherwise do this themselves. */
  *partition(): RowWork<void> {
    while (!this.partitionWork.next().done) yield;
  }

  /** Sorts some of the buckets that no lookup has needed yet. */
  sortSome(): void {
    this.isSorted = this.sortWork.next().done === true;
  }

  /** Reports positions whose rows have changed places. */
  onSort(listener: (start: number, end: number) => void): void {
    this.listeners.add(listener);
  }

  offSort(listener: (start: number, end: number) => void): void {
    this.listeners.delete(listener);
  }

  /** Rows by position. Null when each row is at its own position. */
  getRows(): Uint32Array | null {
    return this.rows;
  }

  /** Number of rows with a smaller value, or with the same one as well. */
  find(value: number, includesEqual = false): number {
    this.finish();
    let start = 0;
    let end = this.length;
    for (let split = this.root; split !== null;) {
      if (value < split.min) return split.starts[0]!;
      if (value > split.max) return split.starts[split.starts.length - 1]!;
      const bucket = split.bucketByCell[getCell(split, value)]!;
      if (split.done[bucket] === 0 && !split.children.has(bucket)) runNow(this.open(split, bucket));
      start = split.starts[bucket]!;
      end = split.starts[bucket + 1]!;
      split = split.children.get(bucket) ?? null;
    }
    const { rows, values } = this;
    while (start < end) {
      const middle = (start + end) >>> 1;
      const other = values[rows === null ? middle : rows[middle]!]!;
      if (other < value || (includesEqual && other === value)) start = middle + 1;
      else end = middle;
    }
    return start;
  }

  /** Puts the rows between two positions in order. Returns whether rows have changed places. */
  sort(start: number, end: number): boolean {
    this.finish();
    let hasChanged = false;
    for (let position = start; position < end && !this.isAscending;) {
      const { bucket, split } = this.findBucket(position);
      if (split.done[bucket] === 1) {
        position = split.starts[bucket + 1]!;
        continue;
      }
      runNow(this.open(split, bucket));
      hasChanged = true;
    }
    return hasChanged;
  }

  private findBucket(position: number): { readonly bucket: number; readonly split: Split } {
    for (let split = this.root!;;) {
      let low = 0;
      let high = split.starts.length - 1;
      while (high - low > 1) {
        const middle = (low + high) >>> 1;
        if (split.starts[middle]! <= position) low = middle;
        else high = middle;
      }
      const child = split.children.get(low);
      if (child === undefined) return { bucket: low, split };
      split = child;
    }
  }

  private *createSort(): RowWork<void> {
    yield* this.partition();
    for (let position = 0; position < this.length && !this.isAscending;) {
      const { bucket, split } = this.findBucket(position);
      if (split.done[bucket] === 1) position = split.starts[bucket + 1]!;
      else yield* this.open(split, bucket);
      yield;
    }
  }

  private *createPartition(): RowWork<void> {
    if (this.isAscending) return;
    const rows = new Uint32Array(this.length);
    const { max, min } = this.extent;
    const root = yield* this.split(null, rows, 0, min, max, 0);
    this.rows = rows;
    this.root = root;
  }

  /** Sorts a bucket, or splits it when it is too large for that. */
  private *open(split: Split, bucket: number): RowWork<void> {
    const start = split.starts[bucket]!;
    const end = split.starts[bucket + 1]!;
    const rows = this.rows!;
    if (end - start <= MAX_SORT_ROWS || split.depth === MAX_DEPTH) {
      if (sortRows(this.values, rows, start, end)) this.notify(start, end);
      split.done[bucket] = 1;
      return;
    }
    let min = Infinity;
    let max = -Infinity;
    for (let step = start; step < end; step += STEP_ROWS) {
      const stepEnd = Math.min(end, step + STEP_ROWS);
      for (let position = step; position < stepEnd; position += 1) {
        const value = this.values[rows[position]!]!;
        if (value < min) min = value;
        if (value > max) max = value;
      }
      yield;
    }
    if (min < max) {
      const sorted = new Uint32Array(end - start);
      const child = yield* this.split(rows.subarray(start, end), sorted, start, min, max, split.depth + 1);
      // A lookup may have done the same in the meantime.
      if (split.done[bucket] === 1) return;
      if (!split.children.has(bucket)) {
        rows.set(sorted, start);
        split.children.set(bucket, child);
        this.notify(start, end);
      }
      return;
    }
    split.done[bucket] = 1;
  }

  /** Writes the rows to `target` by bucket. Without a source, these are all rows with a number. */
  private *split(
    source: Uint32Array | null, target: Uint32Array, offset: number, min: number, max: number, depth: number,
  ): RowWork<Split> {
    const rowCount = source?.length ?? this.values.length;
    // Every other split has cells by exponent, for values that crowd at one end.
    const cells = { min, scale: depth % 2 === 0 ? (CELL_COUNT - 1) / (max - min) : 0 };
    const counts = new Uint32Array(CELL_COUNT);
    for (let step = 0; step < rowCount; step += STEP_ROWS) {
      countCells(this.readCells(source, step, Math.min(rowCount, step + STEP_ROWS), cells), counts);
      yield;
    }

    const bucketRows = Math.max(BUCKET_ROWS, Math.ceil(target.length / MAX_BUCKETS));
    const bucketByCell = new Uint16Array(CELL_COUNT);
    const starts = [0];
    let filled = 0;
    let bucketStart = 0;
    for (let cell = 0; cell < CELL_COUNT; cell += 1) {
      const count = counts[cell]!;
      if (filled > bucketStart && filled - bucketStart + count > bucketRows) {
        starts.push(filled);
        bucketStart = filled;
      }
      bucketByCell[cell] = starts.length - 1;
      filled += count;
    }
    const next = Uint32Array.from(starts);
    for (let step = 0; step < rowCount; step += STEP_ROWS) {
      moveRows(this.readCells(source, step, Math.min(rowCount, step + STEP_ROWS), cells), step, source, target, bucketByCell, next);
      yield;
    }
    starts.push(filled);
    return {
      ...cells, bucketByCell, children: new Map(), depth, done: new Uint8Array(starts.length - 1), max,
      starts: Uint32Array.from(starts, (start) => start + offset),
    };
  }

  private readCells(source: Uint32Array | null, start: number, end: number, cells: Pick<Split, 'min' | 'scale'>): number {
    const count = end - start;
    if (source === null) stepValues.set(this.values.subarray(start, end));
    else for (let index = 0; index < count; index += 1) stepValues[index] = this.values[source[start + index]!]!;
    const { min, scale } = cells;
    if (scale === 0) {
      for (let index = 0; index < count; index += 1) {
        const value = stepValues[index]!;
        stepCells[index] = value - value === 0 ? getCell(cells, value) : -1;
      }
    } else {
      for (let index = 0; index < count; index += 1) {
        const value = stepValues[index]!;
        stepCells[index] = value - value === 0 ? (value - min) * scale : -1;
      }
    }
    return count;
  }

  private notify(start: number, end: number): void {
    for (const listener of this.listeners) listener(start, end);
  }
}

function countCells(count: number, counts: Uint32Array): void {
  for (let index = 0; index < count; index += 1) {
    const cell = stepCells[index]!;
    if (cell >= 0) counts[cell]! += 1;
  }
}

function moveRows(
  count: number, firstRow: number, source: Uint32Array | null, target: Uint32Array, bucketByCell: Uint16Array, next: Uint32Array,
): void {
  for (let index = 0; index < count; index += 1) {
    const cell = stepCells[index]!;
    if (cell < 0) continue;
    const bucket = bucketByCell[cell]!;
    const position = next[bucket]!;
    target[position] = source === null ? firstRow + index : source[firstRow + index]!;
    next[bucket] = position + 1;
  }
}

/** Never falls with a rising value. */
function getCell({ min, scale }: Pick<Split, 'min' | 'scale'>, value: number): number {
  if (scale > 0) return ((value - min) * scale) | 0;
  // The sign, the exponent and four bits of the fraction: 16 cells per power of two.
  // Adding 0 takes the sign from -0.
  exponent[0] = value - min + 0;
  return exponentWords[1]! >>> 16;
}

let bucketRows = new Uint32Array(0);
let bucketValues = new Float64Array(0);
let bucketKeys = new Uint32Array(0);
let bucketOrder = new Uint32Array(0);
let sortedRows = new Uint32Array(0);
let sortedValues = new Float64Array(0);
const lowStarts = new Uint32Array(DIGIT_COUNT);
const highStarts = new Uint32Array(DIGIT_COUNT);

/**
 * Two passes of a stable radix sort over 22 bits of the scaled values, then
 * single moves for values that are closer than that. Returns false for rows that
 * already are in order.
 */
function sortRows(values: NumberColumn, rows: Uint32Array, start: number, end: number): boolean {
  const count = end - start;
  if (bucketRows.length < count) {
    bucketRows = new Uint32Array(count);
    bucketValues = new Float64Array(count);
    bucketKeys = new Uint32Array(count);
    bucketOrder = new Uint32Array(count);
    sortedRows = new Uint32Array(count);
    sortedValues = new Float64Array(count);
  }
  let min = Infinity;
  let max = -Infinity;
  let previous = -Infinity;
  let isAscending = true;
  for (let index = 0; index < count; index += 1) {
    const row = rows[start + index]!;
    const value = values[row]!;
    bucketRows[index] = row;
    bucketValues[index] = value;
    if (value < min) min = value;
    if (value > max) max = value;
    if (isAscending && value < previous) isAscending = false;
    previous = value;
  }
  if (isAscending) return false;

  const scale = (DIGIT_COUNT * DIGIT_COUNT - 1) / (max - min);
  lowStarts.fill(0);
  highStarts.fill(0);
  for (let index = 0; index < count; index += 1) {
    const key = ((bucketValues[index]! - min) * scale) | 0;
    bucketKeys[index] = key;
    lowStarts[key & (DIGIT_COUNT - 1)]! += 1;
    highStarts[key >>> DIGIT_BITS]! += 1;
  }
  toStarts(lowStarts);
  toStarts(highStarts);
  for (let index = 0; index < count; index += 1) {
    const digit = bucketKeys[index]! & (DIGIT_COUNT - 1);
    bucketOrder[lowStarts[digit]!++] = index;
  }
  for (let position = 0; position < count; position += 1) {
    const index = bucketOrder[position]!;
    const target = highStarts[bucketKeys[index]! >>> DIGIT_BITS]!++;
    sortedRows[target] = bucketRows[index]!;
    sortedValues[target] = bucketValues[index]!;
  }

  let moves = count * MAX_MOVES_PER_ROW;
  for (let position = 1; position < count && moves > 0; position += 1) {
    const value = sortedValues[position]!;
    if (sortedValues[position - 1]! <= value) continue;
    const row = sortedRows[position]!;
    let target = position;
    for (; target > 0 && sortedValues[target - 1]! > value; target -= 1) {
      sortedRows[target] = sortedRows[target - 1]!;
      sortedValues[target] = sortedValues[target - 1]!;
      moves -= 1;
    }
    sortedRows[target] = row;
    sortedValues[target] = value;
  }
  if (moves <= 0) sortedRows.subarray(0, count).sort((left, right) => values[left]! - values[right]! || left - right);
  rows.set(sortedRows.subarray(0, count), start);
  return true;
}

function toStarts(counts: Uint32Array): void {
  let start = 0;
  for (let index = 0; index < counts.length; index += 1) {
    const count = counts[index]!;
    counts[index] = start;
    start += count;
  }
}
