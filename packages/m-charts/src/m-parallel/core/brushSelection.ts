import { createAllTest, createAnyTest, createBlockReader, createRangeTest, createRowReader, runBlocks, type BlockTest } from '../../client-data-view/core/columnScan.js';
import { createRowMask, getRowMaskIndices, rowMaskLength, type RowMask } from '../../client-data-view/core/rowMask.js';
import {
  normalizeParallelBrushIntervals,
  type ParallelActiveBrushInterval,
  type ParallelBrushIntervals,
  type ParallelBrushSelectionResult,
  type ParallelBuffers,
  type ParallelCompactNumericView,
  type ParallelRawValuesByAxis,
} from './buffers.js';
import { boundParallelBuffers } from './keptLineCounts.js';
import { intersectRows, MarkedRows } from './markedRows.js';

/** Rows checked between two looks at the clock, about a millisecond for each brush. */
const STEP_ROWS = 2 ** 22;

interface BrushRows {
  key: string;
  mask: RowMask;
  /** The visible ones of them. */
  marked?: MarkedRows;
}

/** Rows inside the latest brushes, also hidden ones, as long as the values cannot change. Another filter then costs no pass over the columns. */
const brushRows = new WeakMap<ParallelRawValuesByAxis, BrushRows>();
const results = new WeakMap<ParallelBuffers, { key: string; result: ParallelBrushSelectionResult }>();
const markedRows = new WeakMap<ParallelBrushSelectionResult, MarkedRows>();

/** The rows of a selection, which other renderers than the built-in ones only list. */
export function getMarkedRows(result: ParallelBrushSelectionResult): MarkedRows {
  let marked = markedRows.get(result);
  if (marked === undefined) markedRows.set(result, marked = MarkedRows.list(result.sourceIndices));
  return marked;
}

function createBrushTest({ rawValuesByAxis }: ParallelBuffers, brushes: readonly ParallelActiveBrushInterval[]): BlockTest {
  return createAllTest([...new Set(brushes.map(({ parameter }) => parameter))].map((axis) => {
    const values = rawValuesByAxis[axis] ?? [];
    const readRow = (values as ParallelCompactNumericView).__parallelCompactGetValue;
    const read = readRow ? createRowReader(readRow) : createBlockReader(values);
    return createAnyTest(brushes.filter(({ parameter }) => parameter === axis).map(({ max, min }) => createRangeTest(read, min, max)));
  }));
}

/** The rows inside of the brushes from `first` on, a multiple of 32, also hidden ones. */
export function findNewBrushedRows(buffers: ParallelBuffers, brushes: readonly ParallelActiveBrushInterval[], first: number): RowMask {
  const { recordCount } = buffers;
  const mask = new Uint32Array(rowMaskLength(recordCount));
  runBlocks(createBrushTest(buffers, brushes), first, recordCount, mask);
  return mask.subarray(first / 32);
}

/** Finds the rows inside of the brushes on every brushed axis, in steps that keep the page responsive. */
export class BrushSelection {
  private readonly activeBrushes: ParallelActiveBrushInterval[];
  private readonly key: string;
  private readonly mask: RowMask;
  /** Whether the mask also has hidden rows. */
  private readonly hasHidden: boolean;
  private nextRow: number;
  private spent = 0;
  private readonly test: BlockTest | null;

  /** With `earlier` rows, a stream has only added rows since. */
  constructor(private readonly buffers: ParallelBuffers, intervals: ParallelBrushIntervals, earlier?: { rowCount: number; rows: MarkedRows }) {
    this.activeBrushes = normalizeParallelBrushIntervals(intervals, buffers.axisOrder);
    // The order of the axes changes no rows.
    this.key = this.activeBrushes.map((brush) => JSON.stringify(brush)).sort().join();
    const known = boundParallelBuffers.has(buffers) ? brushRows.get(buffers.rawValuesByAxis) : undefined;
    const isKnown = known?.key === this.key;
    this.mask = isKnown ? known.mask : new Uint32Array(rowMaskLength(buffers.recordCount));
    this.test = isKnown ? null : createBrushTest(buffers, this.activeBrushes);
    this.nextRow = earlier === undefined ? 0 : Math.floor(earlier.rowCount / 32) * 32;
    this.hasHidden = earlier === undefined || buffers.activeMask === undefined;
    if (earlier !== undefined && !isKnown) this.mask.set(earlier.rows.mask ?? createRowMask(earlier.rows.rows, buffers.recordCount));
  }

  /** Works until `deadline`, at least one step. Returns whether all rows are checked. */
  run(deadline: number): boolean {
    const { buffers: { recordCount }, test } = this;
    const started = performance.now();
    let now = started;
    while (test !== null && this.nextRow < recordCount) {
      const from = this.nextRow;
      this.nextRow = Math.min(recordCount, from + STEP_ROWS);
      runBlocks(test, from, this.nextRow, this.mask);
      now = performance.now();
      if (now >= deadline) break;
    }
    this.spent += now - started;
    return test === null || this.nextRow >= recordCount;
  }

  /** Rows inside of the brushes, also hidden ones unless there were earlier rows. */
  get rows(): RowMask {
    const { buffers: { rawValuesByAxis }, buffers, hasHidden, key, mask } = this;
    if (hasHidden && boundParallelBuffers.has(buffers) && brushRows.get(rawValuesByAxis)?.mask !== mask) brushRows.set(rawValuesByAxis, { key, mask });
    return mask;
  }

  get result(): ParallelBrushSelectionResult {
    const { activeBrushes, buffers, key } = this;
    const { activeMask, rawValuesByAxis, recordCount } = buffers;
    const known = results.get(buffers);
    if (known?.key === key) return known.result;
    const started = performance.now();
    const { rows } = this;
    const kept = brushRows.get(rawValuesByAxis);
    let marked = kept?.mask === rows && kept.marked?.activeMask === activeMask ? kept.marked : undefined;
    if (marked === undefined) {
      const { count, mask } = intersectRows(rows, activeMask, recordCount);
      marked = new MarkedRows(count, () => getRowMaskIndices(mask), mask, activeMask);
      if (kept?.mask === rows) kept.marked = marked;
    }
    const { count } = marked;
    const result: ParallelBrushSelectionResult = {
      activeBrushes,
      selectedCount: count,
      sourceIndexCreationMs: this.spent + performance.now() - started,
      get sourceIndices() { return marked.rows; },
    };
    markedRows.set(result, marked);
    if (boundParallelBuffers.has(buffers)) results.set(buffers, { key, result });
    return result;
  }
}

/** The result for rows that a graphics card has found. They are only looked for here once something reads them. */
export function createCountedResult(buffers: ParallelBuffers, intervals: ParallelBrushIntervals, selectedCount: number): ParallelBrushSelectionResult {
  const find = () => getMarkedRows(selectParallelRecordIdsByBrushes(buffers, intervals));
  const marked = new MarkedRows(selectedCount, () => find().rows, () => find().mask!, buffers.activeMask, intervals);
  const result: ParallelBrushSelectionResult = {
    activeBrushes: normalizeParallelBrushIntervals(intervals, buffers.axisOrder),
    selectedCount,
    sourceIndexCreationMs: 0,
    get sourceIndices() { return marked.rows; },
  };
  markedRows.set(result, marked);
  return result;
}

/** Lists the rows once something reads `sourceIndices`. */
export function selectParallelRecordIdsByBrushes(
  buffers: ParallelBuffers,
  brushIntervals: ParallelBrushIntervals,
): ParallelBrushSelectionResult {
  const selection = new BrushSelection(buffers, brushIntervals);
  selection.run(Infinity);
  return selection.result;
}
