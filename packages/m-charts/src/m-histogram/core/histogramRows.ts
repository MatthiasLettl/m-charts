import { createSourceSelection } from '../../client-data-view/core/sourceSelection.js';
import { combineRowMasks, type RowMask } from '../../client-data-view/core/rowMask.js';
import { runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import { sortRows } from '../../plot-engine/core/sortRows.js';
import { measureNumbers, type ColumnExtent, type NumberColumn } from './binCounts.js';
import { BinRows, createCategoryGrid, type CountMeans, type ReadColor } from './binRows.js';
import { encodeColors, reuseClasses, type RowColors } from './colorClasses.js';
import { SelectedRows } from './selectedRows.js';
import { getCollectedMask } from './sourceIndices.js';
import type { HistogramColumns, HistogramRange, HistogramValueColumn } from './types.js';

// Only projections of an immutable client view can share a sorted index
// across column objects. A fresh raw object may wrap refilled buffers.
const projectionKeys = new WeakMap<HistogramColumns, HistogramColumns['valuesByParameter']>();

export function registerHistogramProjection(columns: HistogramColumns): void {
  projectionKeys.set(columns, columns.valuesByParameter);
}

export function histogramIndexKey(columns: HistogramColumns): object {
  return projectionKeys.get(columns) ?? columns;
}

const colorsByColumns = new WeakMap<HistogramColumns, RowColors>();

/** For columns whose array of colors is only written when something reads it. */
export function registerHistogramColors(columns: HistogramColumns, colors: RowColors): void {
  colorsByColumns.set(columns, colors);
}

/** The array of colors, or what replaces it. Changes with the colors. */
export function histogramColorKey(columns: HistogramColumns): object | undefined {
  return colorsByColumns.get(columns) ?? columns.color;
}

/** A column of numbers. */
export class NumberRows {
  private extent: { readonly domain: HistogramRange; readonly result: ColumnExtent } | null = null;

  constructor(readonly values: NumberColumn, private readonly usesKernels: boolean) {}

  /** Covers the values from `min` to `max`. */
  measure(domain: HistogramRange): ColumnExtent {
    return runNow(this.measureInSteps(domain));
  }

  *measureInSteps(domain: HistogramRange): RowWork<ColumnExtent> {
    const last = this.extent;
    if (last !== null && this.isMeasured(domain)) return last.result;
    const result = yield* measureNumbers(this.values, domain.min, domain.max, this.usesKernels);
    this.extent = { domain, result };
    return result;
  }

  /** Whether the last extent is that of this domain, too. */
  isMeasured(domain: HistogramRange): boolean {
    const last = this.extent;
    return last !== null && (last.result.outsideCount === 0
      ? domain.min <= last.result.min && domain.max >= last.result.max
      : domain.min === last.domain.min && domain.max === last.domain.max);
  }

  /** All rows with a value in the range, by value. */
  readInOrder({ max, min }: HistogramRange): Uint32Array {
    const { values } = this;
    const rows = new Uint32Array(values.length);
    let count = 0;
    for (let row = 0; row < values.length; row += 1) if (values[row]! >= min && values[row]! <= max) rows[count++] = row;
    return sortRows(rows.slice(0, count), values);
  }
}

export interface NumberColumnRows {
  readonly missingCount: number;
  readonly rows: NumberRows;
}

export type SelectedIds = Uint32Array | ReadonlySet<number> | readonly number[];

const rowsByIndexKey = new WeakMap<object, HistogramRows>();

/** Everything about the rows of a dataset that stays the same for all views, masks and colors. */
export class HistogramRows {
  private readonly categories = new Map<string, { readonly key: string; readonly rows: BinRows }>();
  private classified: { readonly result: RowColors; readonly source: RowColors } | null = null;
  private colors: { readonly format: unknown; readonly result: ReadColor | RowColors | null; readonly source: unknown } | null = null;
  private hovered: { readonly id: number; readonly rows: readonly number[]; readonly sourceIndex: unknown } | null = null;
  private selection: { readonly ids: unknown; readonly rows: RowMask | null; readonly sourceIndex: unknown } | null = null;
  private visibleSelection: { readonly mask: unknown; readonly rows: RowMask; readonly selected: unknown } | null = null;
  readonly rowCount: number;

  constructor(
    readonly valuesByParameter: HistogramColumns['valuesByParameter'], idCount: number,
    private readonly numbers = new Map<string, NumberColumnRows>(),
    readonly means: CountMeans = { usesKernels: true },
  ) {
    const lengths = [...Object.values(valuesByParameter), ...Array.from(numbers.values(), ({ rows }) => rows.values)];
    this.rowCount = lengths.reduce((count, { length }) => Math.max(count, length), idCount);
  }

  /** Rows of the columns of numbers that were needed so far. */
  countPreparedRows(): number {
    return [...this.numbers.values()].reduce((count, { rows }) => count + rows.values.length, 0);
  }

  getNumbers(key: string): NumberColumnRows | null {
    const column = this.valuesByParameter[key];
    if (column === undefined) return null;
    let numbers = this.numbers.get(key);
    if (numbers === undefined) {
      const { missingCount, values } = toNumbers(column);
      numbers = { missingCount, rows: new NumberRows(values, this.means.usesKernels) };
      this.numbers.set(key, numbers);
    }
    return numbers;
  }

  /** Rows by category. Two more numbers stand for rows with another value and without one. */
  getCategories(
    key: string, layoutKey: string, findCategory: (value: HistogramValueColumn[number]) => number, count: number,
  ): BinRows {
    const known = this.categories.get(key);
    if (known?.key === layoutKey) return known.rows;
    const column = this.valuesByParameter[key]!;
    const values = new (count + 2 > 0xffff ? Uint32Array : Uint16Array)(column.length);
    for (let row = 0; row < values.length; row += 1) {
      const value = column[row];
      const category = findCategory(value);
      values[row] = category >= 0 ? category : value === null || value === undefined ? count + 1 : count;
    }
    const rows = new BinRows(values, createCategoryGrid(count), this.means);
    this.categories.set(key, { key: layoutKey, rows });
    return rows;
  }

  getColors(columns: HistogramColumns): ReadColor | RowColors | null {
    const classified = colorsByColumns.get(columns);
    if (classified !== undefined) {
      if (this.classified?.source !== classified) {
        this.classified = { result: reuseClasses(this.classified?.result ?? null, classified), source: classified };
      }
      return this.classified.result;
    }
    const { color, colorFormat } = columns;
    if (this.colors !== null && this.colors.source === color && this.colors.format === colorFormat) return this.colors.result;
    const result = color === undefined ? null
      : encodeColors(this.rowCount, (start, target) => readPackedColors(color, colorFormat, start, target)) ??
        ((row: number) => readPackedColorAtRow(color, colorFormat, row));
    this.colors = { format: colorFormat, result, source: color };
    return result;
  }

  /** The visible rows of the selection, or null without a selection. */
  getSelectedRows(ids: SelectedIds | SelectedRows | undefined, { activeMask, sourceIndex }: HistogramColumns): RowMask | SelectedRows | null {
    if (ids instanceof SelectedRows) {
      // The rows themselves are only the source rows without another order.
      if (ids.count > 0 && ids.isMask && sourceIndex === undefined) return ids;
      ids = ids.getList();
    }
    const selected = this.findSelectedRows(ids, sourceIndex);
    if (selected === null || activeMask === undefined) return selected;
    const known = this.visibleSelection;
    if (known?.mask === activeMask && known.selected === selected) return known.rows;
    const rows = combineRowMasks(selected, activeMask, 'intersect');
    this.visibleSelection = { mask: activeMask, rows, selected };
    return rows;
  }

  getHoveredRows(id: number | null, sourceIndex: Uint32Array | undefined): readonly number[] {
    if (id === null) return [];
    if (sourceIndex === undefined) return Number.isInteger(id) && id >= 0 && id < this.rowCount ? [id] : [];
    if (this.hovered?.id === id && this.hovered.sourceIndex === sourceIndex) return this.hovered.rows;
    const rows: number[] = [];
    for (let row = sourceIndex.indexOf(id); row >= 0; row = sourceIndex.indexOf(id, row + 1)) rows.push(row);
    // Rows past a short column are their own source.
    if (id >= sourceIndex.length && id < this.rowCount) rows.push(id);
    this.hovered = { id, rows, sourceIndex };
    return rows;
  }

  private findSelectedRows(ids: SelectedIds | undefined, sourceIndex: Uint32Array | undefined): RowMask | null {
    const known = this.selection;
    // Sets and lists can change in place. The engine passes its own arrays.
    if (known !== null && ids instanceof Uint32Array && known.ids === ids && known.sourceIndex === sourceIndex) return known.rows;
    let rows = ids === undefined ? null : markSelectedRows(ids, sourceIndex, this.rowCount);
    if (known !== null && rows !== null && known.rows !== null && equalMasks(known.rows, rows)) rows = known.rows;
    this.selection = { ids, rows, sourceIndex };
    return rows;
  }
}

/** Shares the rows of a chart with its links. */
export function registerHistogramRows(columns: HistogramColumns, rows: HistogramRows): void {
  rowsByIndexKey.set(histogramIndexKey(columns), rows);
}

export function getHistogramRows(columns: HistogramColumns): HistogramRows {
  return rowsByIndexKey.get(histogramIndexKey(columns)) ?? new HistogramRows(columns.valuesByParameter, columns.ids.length);
}

/** The column of values that are known in order. Rows without one become NaN. */
export function createPreparedNumbers(rowIndices: Uint32Array, sortedValues: Float64Array): NumberColumnRows {
  const values = new Float64Array(rowIndices.reduce((count, row) => Math.max(count, row + 1), 0)).fill(Number.NaN);
  for (let index = 0; index < rowIndices.length; index += 1) values[rowIndices[index]!] = sortedValues[index]!;
  return { missingCount: 0, rows: new NumberRows(values, true) };
}

/** Values that are no numbers become NaN. */
function toNumbers(column: HistogramValueColumn): { missingCount: number; values: NumberColumn } {
  if (ArrayBuffer.isView(column) && typeof column[0] !== 'bigint') return { missingCount: 0, values: column as NumberColumn };
  const values = new Float64Array(column.length);
  let missingCount = 0;
  for (let row = 0; row < values.length; row += 1) {
    const value = column[row];
    values[row] = typeof value === 'number' ? value : typeof value === 'bigint' ? Number(value) : Number.NaN;
    if (value === null || value === undefined) missingCount += 1;
  }
  return { missingCount, values };
}

function markSelectedRows(ids: SelectedIds, sourceIndex: Uint32Array | undefined, rowCount: number): RowMask | null {
  if (('size' in ids ? ids.size : ids.length) === 0) return null;
  const mask = new Uint32Array(Math.ceil(rowCount / 32));
  if (sourceIndex !== undefined) {
    const selection = 'size' in ids ? ids : createSourceSelection(ids, rowCount);
    for (let row = 0; row < rowCount; row += 1) {
      if (selection.has(sourceIndex[row] ?? row)) mask[row >>> 5]! |= 1 << (row & 31);
    }
  } else if (ids instanceof Uint32Array) {
    const known = getCollectedMask(ids);
    if (known !== undefined && known.length <= mask.length) {
      mask.set(known);
      if (rowCount % 32 !== 0) mask[mask.length - 1]! &= 0xffff_ffff >>> (32 - rowCount % 32);
      return mask;
    }
    // Rows usually ascend, so the bits of a word come together.
    let word = 0;
    let bits = 0;
    for (let index = 0; index < ids.length; index += 1) {
      const row = ids[index]!;
      if (row >= rowCount) continue;
      if (row >>> 5 !== word) {
        mask[word]! |= bits;
        word = row >>> 5;
        bits = 0;
      }
      bits |= 1 << (row & 31);
    }
    if (mask.length > 0) mask[word]! |= bits;
  } else {
    for (const row of ids) if (Number.isInteger(row) && row >= 0 && row < rowCount) mask[row >>> 5]! |= 1 << (row & 31);
  }
  return mask;
}

function equalMasks(left: RowMask, right: RowMask): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false;
  return true;
}

const DEFAULT_PACKED_COLOR = 0xffff_ffff;

function readPackedColors(
  color: NonNullable<HistogramColumns['color']>, format: HistogramColumns['colorFormat'], start: number, target: Uint32Array,
): void {
  if (color instanceof Uint32Array && start + target.length <= color.length) {
    target.set(color.subarray(start, start + target.length));
    return;
  }
  for (let index = 0; index < target.length; index += 1) target[index] = readPackedColorAtRow(color, format, start + index);
}

export function readPackedColorAtRow(
  color: HistogramColumns['color'], colorFormat: HistogramColumns['colorFormat'], rowIndex: number,
): number {
  if (color === undefined) return DEFAULT_PACKED_COLOR;
  if (color instanceof Uint32Array || colorFormat === 'rgba32') return color[rowIndex] ?? DEFAULT_PACKED_COLOR;
  const offset = rowIndex * 4;
  if (offset + 3 >= color.length) return DEFAULT_PACKED_COLOR;
  return ((color[offset]! << 24) | (color[offset + 1]! << 16) | (color[offset + 2]! << 8) | color[offset + 3]!) >>> 0;
}
