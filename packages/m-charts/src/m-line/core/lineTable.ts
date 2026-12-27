import { isKnownFullRowMask, type RowMask } from '../../client-data-view/core/rowMask.js';
import { getRowMaskChange } from '../../client-data-view/core/rowMaskChange.js';
import { hasThreads } from '../../plot-engine/core/rowKernelThreads.js';
import type { RowWork } from '../../plot-engine/core/rowWork.js';
import { LineLevels, type ActiveChange, type ActiveReader } from './lineLevels.js';
import {
  appendLineRows, appendLineValues, createActiveBits, createLineValues, createStreamedRows, findLineRows, findLineValues,
  findRowPositions, moveLineValues, sampleLineRows, type LineRowChanges, type LineRows, type LineValues,
} from './lineRows.js';
import type { LineColumns } from './types.js';

/** With more changes, reading the bits of all rows is faster. */
const MAX_CHANGED_SHARE = 1 / 256;

/** The rows of all lines in the order that they are drawn in, with the columns that the lines show. */
export class LineTable {
  private readonly levels = new Map<string, LineLevels>();
  private readonly values = new Map<string, LineValues>();

  constructor(private columns: LineColumns, public rows: LineRows, /** Has only some of the rows. */ readonly isSample = false) {}

  static createSample(columns: LineColumns, seriesCount: number): LineTable {
    return new LineTable(columns, sampleLineRows(columns, seriesCount), true);
  }

  has(yKey: string): boolean {
    return this.levels.has(yKey);
  }

  getColumn(yKey: string): LineValues {
    let column = this.values.get(yKey);
    if (column === undefined) this.values.set(yKey, column = createLineValues(this.columns.y[yKey]!, this.rows));
    return column;
  }

  getLevels(yKey: string): LineLevels {
    let levels = this.levels.get(yKey);
    if (levels === undefined) this.levels.set(yKey, levels = this.createLevels(yKey, this.columns.activeMask));
    return levels;
  }

  /** For the rows of another mask. */
  createLevels(yKey: string, mask: RowMask | undefined): LineLevels {
    return new LineLevels(this.getColumn(yKey).values, this.rows.size, null, this.createReader(yKey, mask));
  }

  /** Reads some columns with pauses. */
  *read(yKeys: Iterable<string>): RowWork<LineTable> {
    for (const yKey of yKeys) {
      if (!this.values.has(yKey)) this.values.set(yKey, yield* findLineValues(this.columns.y[yKey]!, this.rows));
      const levels = this.getLevels(yKey);
      while (!levels.prepare(0, this.rows.size, 0)) yield;
    }
    return this;
  }

  /** Other values, or another filter. The rows are the same. */
  update(columns: LineColumns, changedKeys: Iterable<string>, isFiltered: boolean): void {
    const { activeMask } = this.columns;
    this.columns = columns;
    for (const yKey of changedKeys) {
      this.levels.delete(yKey);
      this.values.delete(yKey);
    }
    if (!isFiltered) return;
    const change = activeMask === columns.activeMask ? null : this.findChange(activeMask, columns.activeMask);
    for (const [yKey, levels] of this.levels) {
      const reader = this.createReader(yKey, columns.activeMask);
      if (change === null || reader === null) levels.replaceActive(reader);
      else levels.changeActive(change, reader);
    }
  }

  /** Null when reading the bits of all rows is as fast. */
  private findChange(before: RowMask | undefined, after: RowMask | undefined): ActiveChange | null {
    const change = before === undefined || after === undefined ? null : getRowMaskChange(before, after);
    if (change === null || change.count > this.rows.size * MAX_CHANGED_SHARE) return null;
    const added = findRowPositions(this.rows, this.columns, change.added);
    const removed = added && findRowPositions(this.rows, this.columns, change.removed);
    return removed && { added: added!, removed };
  }

  /** Rows were added at the end. Everything before stays as it was. */
  append(columns: LineColumns): LineRowChanges {
    const from = this.columns.x.length;
    this.columns = columns;
    let changes = appendLineRows(this.rows, columns, from);
    if (changes === null) {
      const rows = createStreamedRows(this.rows, columns.x.length);
      for (const [yKey, column] of this.values) this.values.set(yKey, moveLineValues(column, this.rows, rows));
      this.levels.clear();
      this.rows = rows;
      changes = appendLineRows(rows, columns, from)!;
    }
    const { ranges, rows } = changes;
    this.rows = rows;
    for (const [yKey, column] of this.values) {
      const values = appendLineValues(column, columns.y[yKey]!, changes);
      this.values.set(yKey, values);
      const levels = this.levels.get(yKey);
      if (levels === undefined) continue;
      const reader = this.createReader(yKey, columns.activeMask);
      for (let range = 0; range < ranges.length; range += 2) {
        const [start, end] = [ranges[range]!, ranges[range + 1]!];
        levels.update(values.values, rows.size, start, end, createActiveBits(values, rows.order, columns.activeMask, start, end), reader);
      }
    }
    return changes;
  }

  private createReader(yKey: string, mask: RowMask | undefined): ActiveReader | null {
    const { columns, rows: { order } } = this;
    const column = this.getColumn(yKey);
    const own = mask === undefined || isKnownFullRowMask(mask, columns.x.length) ? undefined : mask;
    if (own === undefined && column.isComplete) return null;
    return Object.assign((start: number, end: number) => createActiveBits(column, order, own, start, end), { isShared: order !== null && hasThreads([order]) });
  }
}

/** The whole table with some columns. A known one can lack some of them. */
export function* createLineTable(
  columns: LineColumns, seriesCount: number, yKeys: Iterable<string>, known: LineTable | null,
): RowWork<LineTable> {
  return yield* (known ?? new LineTable(columns, yield* findLineRows(columns, seriesCount))).read(yKeys);
}
