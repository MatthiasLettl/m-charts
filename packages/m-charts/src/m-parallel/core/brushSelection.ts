import { createAllTest, createAnyTest, createBlockReader, createRangeTest, createRowReader, runBlocks, type BlockTest } from '../../client-data-view/core/columnScan.js';
import { countRowMask, createRowMask, getRowMaskIndices, rowMaskLength, rowMaskToIndices, setRowMaskCount, type RowMask } from '../../client-data-view/core/rowMask.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import { extendColumn } from '../../plot-engine/core/growingColumn.js';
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
import { intersectRows, LISTED_ROWS, MarkedRows } from './markedRows.js';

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
  const mask = new Uint32Array(rowMaskLength(buffers.recordCount - first));
  runBlocks(createBrushTest(buffers, brushes), first, buffers.recordCount, mask, undefined, 0);
  return mask;
}

/** Finds the rows inside of the brushes on every brushed axis, in steps that keep the page responsive. */
export class BrushSelection {
  private readonly activeBrushes: ParallelActiveBrushInterval[];
  private readonly key: string;
  private readonly mask: RowMask;
  private nextRow = 0;
  private spent = 0;
  private readonly test: BlockTest | null;

  constructor(private readonly buffers: ParallelBuffers, intervals: ParallelBrushIntervals) {
    this.activeBrushes = normalizeParallelBrushIntervals(intervals, buffers.axisOrder);
    this.key = createKey(this.activeBrushes);
    const known = boundParallelBuffers.has(buffers) ? brushRows.get(buffers.rawValuesByAxis) : undefined;
    const isKnown = known?.key === this.key;
    this.mask = isKnown ? known.mask : new Uint32Array(rowMaskLength(buffers.recordCount));
    this.test = isKnown ? null : createBrushTest(buffers, this.activeBrushes);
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

  /** Rows inside of the brushes, also hidden ones. */
  get rows(): RowMask {
    const { buffers: { rawValuesByAxis }, buffers, key, mask } = this;
    if (boundParallelBuffers.has(buffers) && brushRows.get(rawValuesByAxis)?.mask !== mask) brushRows.set(rawValuesByAxis, { key, mask });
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
    const result = createResult(activeBrushes, marked, this.spent + performance.now() - started);
    if (boundParallelBuffers.has(buffers)) results.set(buffers, { key, result });
    return result;
  }
}

/** The order of the axes changes no rows. */
const createKey = (brushes: readonly ParallelActiveBrushInterval[]): string => brushes.map((brush) => JSON.stringify(brush)).sort().join();

function createResult(activeBrushes: ParallelActiveBrushInterval[], marked: MarkedRows, sourceIndexCreationMs: number): ParallelBrushSelectionResult {
  const result: ParallelBrushSelectionResult = {
    activeBrushes, selectedCount: marked.count, sourceIndexCreationMs,
    get sourceIndices() { return marked.rows; },
  };
  markedRows.set(result, marked);
  return result;
}

/**
 * The rows of the brushes, after a stream has added some to the `previous` buffers, where they were `rows`. If those did not
 * change, this only looks at the new ones. Null if the brushes still have the same rows.
 */
export function addBrushedRows(
  buffers: ParallelBuffers, intervals: ParallelBrushIntervals, previous: ParallelBuffers, rows: MarkedRows,
): ParallelBrushSelectionResult | null {
  const { activeMask, recordCount } = buffers;
  const { recordCount: rowCount } = previous;
  if (!continues(buffers, previous)) {
    // Another filter also hides earlier rows, and the difference to the next row is another one once there is a next row.
    const result = selectParallelRecordIdsByBrushes(buffers, intervals);
    const known = rows.mask ?? createRowMask(rows.rows, rowCount);
    return result.selectedCount === rows.count && getMarkedRows(result).mask!.every((word, index) => word === (known[index] ?? 0)) ? null : result;
  }
  const started = performance.now();
  const activeBrushes = normalizeParallelBrushIntervals(intervals, buffers.axisOrder);
  const first = rowCount >>> 5;
  const added = findNewBrushedRows(buffers, activeBrushes, first * 32);
  added[0]! &= -1 << (rowCount & 31);
  if (activeMask !== undefined) for (let word = 0; word < added.length; word++) added[word]! &= activeMask[first + word]!;
  const newRows = countRowMask(added);
  if (newRows === 0) return null;
  const count = rows.count + newRows;
  let list: Uint32Array | undefined;
  if (count <= LISTED_ROWS) {
    // Finding a few rows in the whole mask would take longer than adding them.
    list = new Uint32Array(count);
    list.set(rows.rows);
    list.set(rowMaskToIndices(added, first), rows.count);
  }
  const known = rows.mask ?? createRowMask(rows.rows, rowCount);
  added[0]! |= known[first] ?? 0;
  const mask = extendColumn(known, rowMaskLength(recordCount), Math.min(known.length, first)).fill(0, known.length, first);
  mask.set(added, first);
  setRowMaskCount(mask, count);
  // The next rows of the stream can share the last word.
  const result = createResult(activeBrushes, new MarkedRows(count, () => list ?? getRowMaskIndices(mask).subarray(0, count), mask, activeMask), performance.now() - started);
  if (boundParallelBuffers.has(buffers)) results.set(buffers, { key: createKey(activeBrushes), result });
  return result;
}

/** The result for rows that a graphics card has found. They are only looked for here once something reads them. */
export function createCountedResult(buffers: ParallelBuffers, intervals: ParallelBrushIntervals, selectedCount: number): ParallelBrushSelectionResult {
  const find = () => getMarkedRows(selectParallelRecordIdsByBrushes(buffers, intervals));
  return createResult(
    normalizeParallelBrushIntervals(intervals, buffers.axisOrder), new MarkedRows(selectedCount, () => find().rows, () => find().mask!, buffers.activeMask, intervals), 0);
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
