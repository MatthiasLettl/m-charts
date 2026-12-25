import {
  normalizeParallelBrushIntervals,
  type ParallelActiveBrushInterval,
  type ParallelBrushIntervals,
  type ParallelBrushSelectionResult,
  type ParallelBuffers,
} from './buffers.js';
import { readLineValues } from './lineTables.js';

/** Rows checked at once, so that their marks stay in the fastest cache. */
const BLOCK = 16_384;

/** Finds the rows inside of all brushes, axis by axis, in slices that keep the page responsive. */
export class BrushSelection {
  private readonly activeBrushes: ParallelActiveBrushInterval[];
  private readonly axes: { brushes: ParallelActiveBrushInterval[]; name: string }[] = [];
  private count = 0;
  private found: Uint32Array;
  private readonly marks: Uint8Array;
  private readonly matches: Uint8Array;
  private nextRow = 0;
  private scratch: Float64Array | undefined;
  private spent = 0;

  constructor(private readonly buffers: ParallelBuffers, intervals: ParallelBrushIntervals) {
    this.activeBrushes = normalizeParallelBrushIntervals(intervals, buffers.axisOrder);
    for (const brush of this.activeBrushes) {
      const last = this.axes.at(-1);
      if (last?.name === brush.parameter) last.brushes.push(brush);
      else this.axes.push({ brushes: [brush], name: brush.parameter });
    }
    const block = Math.min(BLOCK, buffers.recordCount);
    this.marks = new Uint8Array(block);
    this.matches = new Uint8Array(block);
    this.found = new Uint32Array(block);
  }

  /** Works until `deadline`, at least one block. Returns whether all rows are checked. */
  run(deadline: number): boolean {
    const { buffers, marks } = this;
    const { activeMask, recordCount } = buffers;
    const started = performance.now();
    let now = started;
    while (this.nextRow < recordCount) {
      const from = this.nextRow;
      const count = Math.min(BLOCK, recordCount - from);
      marks.fill(1);
      for (const { brushes, name } of this.axes) {
        const { shift, values } = readLineValues(buffers.rawValuesByAxis[name], from, from + count, () => (this.scratch ??= new Float64Array(BLOCK)));
        this.matches.fill(0);
        for (const { max, min } of brushes) markInside(values, from - shift, count, min, max, this.matches);
        for (let row = 0; row < count; row++) marks[row]! &= this.matches[row]!;
      }
      if (activeMask !== undefined) keepActive(activeMask, from, count, marks);
      if (this.found.length < this.count + count) {
        const larger = new Uint32Array(Math.min(recordCount, Math.max(this.count + count, this.found.length * 2)));
        larger.set(this.found);
        this.found = larger;
      }
      this.count = listMarked(marks, from, count, this.found, this.count);
      this.nextRow += count;
      now = performance.now();
      if (now >= deadline) break;
    }
    this.spent += now - started;
    return this.nextRow >= recordCount;
  }

  get result(): ParallelBrushSelectionResult {
    return {
      activeBrushes: this.activeBrushes,
      selectedCount: this.count,
      sourceIndexCreationMs: this.spent,
      sourceIndices: this.found.slice(0, this.count),
    };
  }
}

export function selectParallelRecordIdsByBrushes(
  buffers: ParallelBuffers,
  brushIntervals: ParallelBrushIntervals,
): ParallelBrushSelectionResult {
  const selection = new BrushSelection(buffers, brushIntervals);
  selection.run(Infinity);
  return selection.result;
}

/** Missing and infinite values fail both comparisons, because brushes are finite. A processor would guess wrong for many branches. */
function markInside(values: ArrayLike<number>, from: number, count: number, min: number, max: number, matches: Uint8Array): void {
  for (let row = 0; row < count; row++) {
    const value = values[from + row]!;
    matches[row]! |= Number(value >= min) & Number(value <= max);
  }
}

function keepActive(mask: Uint32Array, from: number, count: number, marks: Uint8Array): void {
  for (let row = 0; row < count; row++) marks[row]! &= mask[(from + row) >>> 5]! >>> (from + row);
}

function listMarked(marks: Uint8Array, from: number, count: number, found: Uint32Array, at: number): number {
  for (let row = 0; row < count; row++) {
    // Every row is written, but only marked ones move on to the next place.
    found[at] = from + row;
    at += marks[row]!;
  }
  return at;
}
