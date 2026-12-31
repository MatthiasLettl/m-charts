import { defineRows, getRows, getRowsCount, hasSameRows, RowList, type Rows } from '../../client-data-view/core/rowList.js';
import { rowMaskLength, uniteInto, type RowMask } from '../../client-data-view/core/rowMask.js';
import { createSourceSelection, type SourceSelection } from '../../client-data-view/core/sourceSelection.js';
import { ensureSortedUniqueSelectionSourceIndices, rowsToSourceIndices } from '../../xy-plot/core/selection.js';
import { BLOCK_ROWS } from '../core/levels.js';
import { hasRow, resizeRowMask, type TableRowOrder } from '../core/rows.js';
import type { TableCellRange } from '../core/types.js';
import { ROWS_PER_STEP, type RowWork } from '../core/work.js';
import type { TableCellRequest } from './tableCommands.js';

const SMALL_BLOCK = 8192;

/** A controlled table can get a copy of the active block back on every key press. */
export function sameCellRange(left?: TableCellRange, right?: TableCellRange): boolean {
  return left === right || (left !== undefined && right !== undefined && left.columnIds.length === right.columnIds.length
    && left.columnIds.every((id, index) => id === right.columnIds[index])
    && hasSameRows(getRows(left, 'sourceIndices'), getRows(right, 'sourceIndices')));
}

/** Resolve positions once, in the order the user sees. Store source rows so a sort cannot select different values. */
export function selectCellRange(
  request: TableCellRequest, order: TableRowOrder, rowCount: number, sourceIndex?: Uint32Array,
): TableCellRange | null {
  const columnIds = [...new Set(request.columnIds)];
  if (columnIds.length === 0) return null;
  const fromMask = (mask: RowMask) => sourceIndex === undefined ? new RowList(mask, rowCount) : rowsToSourceIndices(mask, { sourceIndex });
  let rows: Rows;
  if ('sourceIndices' in request) {
    const known = getRows(request, 'sourceIndices');
    rows = known instanceof RowList ? known : ensureSortedUniqueSelectionSourceIndices(request.sourceIndices);
  } else if ('rows' in request) {
    rows = fromMask(resizeRowMask(request.rows.mask, rowCount));
  } else {
    const from = Math.max(0, Math.floor(Math.min(request.from, request.to)));
    const to = Math.min(order.count, Math.floor(Math.max(request.from, request.to)) + 1);
    if (!(to > from)) return null;
    // A small drag in a very large table needs only its rows. The order reuses its read buffer.
    rows = to - from <= SMALL_BLOCK
      ? Uint32Array.from(order.read(from, to), (row) => sourceIndex?.[row] ?? row).sort()
      : fromMask(order.mark(from, to, rowCount));
  }
  return getRowsCount(rows) === 0 ? null : defineRows({ columnIds }, 'sourceIndices', rows);
}

/** A shorter data set without its own IDs cannot bring back rows that disappeared. */
export function clipCellRanges(ranges: readonly TableCellRange[], rowCount: number): TableCellRange[] {
  return ranges.flatMap((range) => {
    const rows = getRows(range, 'sourceIndices')!;
    const clipped = rows instanceof RowList ? new RowList(resizeRowMask(rows.mask, rowCount), rowCount) : rows.filter((row) => row < rowCount);
    return getRowsCount(clipped) ? [defineRows({ columnIds: range.columnIds }, 'sourceIndices', clipped)] : [];
  });
}

function addToColumns<T>(index: Map<string, T[]>, range: TableCellRange, value: T): void {
  for (const id of range.columnIds) {
    const list = index.get(id);
    if (list) list.push(value);
    else index.set(id, [value]);
  }
}

/** Look up only the cells being drawn. A large block keeps its mask, even when passed back in update. */
export function indexCells(ranges: readonly TableCellRange[], sourceOf: (row: number) => number) {
  const byColumn = new Map<string, SourceSelection[]>();
  const blocks = ranges.map((range) => {
    const rows = getRows(range, 'sourceIndices')!;
    const sources = rows instanceof RowList ? { has: (index: number) => hasRow(rows.mask, index) } : createSourceSelection(rows, 0);
    addToColumns(byColumn, range, sources);
    return { range, rows, sources };
  });
  return {
    ranges,
    has: (row: number, id: string) => byColumn.get(id)?.some((sources) => sources.has(sourceOf(row))) ?? false,
    hasColumn: (id: string) => byColumn.has(id),
    isSmall: blocks.every(({ rows }) => !(rows instanceof RowList) && rows.length <= SMALL_BLOCK),
    /** One bit per overview block, shared by every column in the range. */
    *overview(order: TableRowOrder, ownSource: boolean): RowWork<Map<string, RowMask[]>> {
      const groups = new Map<string, RowMask[]>();
      for (const { range, rows, sources } of blocks) {
        const mask = new Uint32Array(rowMaskLength(Math.ceil(order.count / BLOCK_ROWS)));
        const mark = (position: number) => {
          const block = Math.floor(position / BLOCK_ROWS);
          mask[block >>> 5]! |= 1 << (block & 31);
        };
        if (order.isPlain && ownSource) {
          if (rows instanceof RowList) {
            for (let word = 0; word < rows.mask.length; word += 1) {
              if (rows.mask[word]) mark(word * 32);
              if (word % ROWS_PER_STEP === 0) yield;
            }
          } else for (const row of rows) if (row < order.count) mark(row);
        } else {
          for (let start = 0; start < order.count; start += ROWS_PER_STEP) {
            const list = order.read(start, Math.min(start + ROWS_PER_STEP, order.count));
            for (let i = 0; i < list.length; i += 1) {
              if (!sources.has(sourceOf(list[i]!))) continue;
              mark(start + i);
              // One hit is enough for all positions in this block.
              i += BLOCK_ROWS - 1 - (start + i) % BLOCK_ROWS;
            }
            yield;
          }
        }
        addToColumns(groups, range, mask);
      }
      return groups;
    },
    /** The union of the rows with a copyable cell. Plain tables can copy a few values without scanning all the data. */
    rowsToCopy(columnIds: Set<string>, order: TableRowOrder, rowCount: number, ownSource: boolean, limit: number): RowMask | number[] {
      const visible = blocks.filter(({ range }) => range.columnIds.some((id) => columnIds.has(id)));
      if (visible.length === 0) return [];
      if (ownSource && order.isPlain && visible.reduce((n, { rows }) => n + getRowsCount(rows), 0) <= SMALL_BLOCK) {
        const found = new Set<number>();
        for (const { rows } of visible) {
          for (const row of rows instanceof RowList ? rows.read() : rows) if (row < order.count) found.add(row);
        }
        return [...found].sort((a, b) => a - b).slice(0, limit);
      }
      const mask = new Uint32Array(rowMaskLength(rowCount));
      if (ownSource) {
        for (const { rows } of visible) {
          if (rows instanceof RowList) uniteInto(mask, rows.mask);
          else for (const row of rows) if (row < rowCount) mask[row >>> 5]! |= 1 << (row & 31);
        }
      } else {
        for (let row = 0; row < rowCount; row += 1) {
          if (visible.some(({ sources }) => sources.has(sourceOf(row)))) mask[row >>> 5]! |= 1 << (row & 31);
        }
      }
      return order.isPlain ? Array.from(new RowList(resizeRowMask(mask, order.count), order.count).getFirstRows(limit)) : mask;
    },
  };
}
