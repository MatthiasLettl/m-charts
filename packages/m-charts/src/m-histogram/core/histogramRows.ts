import { createSourceSelection } from '../../client-data-view/core/sourceSelection.js';
import { combineRowMasks, type RowMask } from '../../client-data-view/core/rowMask.js';
import { markAppended } from '../../plot-engine/core/appendedRows.js';
import { appendValues, type GrownValues } from '../../plot-engine/core/growingColumn.js';
import { mayHaveThreads } from '../../plot-engine/core/rowKernelThreads.js';
import { runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import { sortRows } from '../../plot-engine/core/sortRows.js';
import {
  countBinsLater, measureCounts, measureNumbers, measureNumbersLater, type BinCounts, type ColumnExtent, type NumberColumn,
} from './binCounts.js';
import { createNumberGrid } from './binGrid.js';
import { BinRows, createCategoryGrid, createNumberBins, type CountMeans, type ReadColor } from './binRows.js';
import { createColorEncoder, reuseClasses, type ColorEncoder, type RowColors } from './colorClasses.js';
import { SelectedRows } from './selectedRows.js';
import { getCollectedMask } from './sourceIndices.js';
import type { HistogramColumns, HistogramPlotSpec, HistogramRange, HistogramValueColumn } from './types.js';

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

/** With so many rows, a look at all of them blocks the page for more than a frame. */
const MIN_ROWS_TO_LOOK = 1 << 25;

const firstLooks = new WeakMap<object, { readonly counted: BinCounts | null; readonly extent: ColumnExtent | null }>();

/**
 * Other threads look through the long columns of a chart before it starts, so
 * that its first picture does not wait for them. An application can write to
 * its columns later, so what they found has to be forgotten after the start.
 */
export async function lookThroughColumns(
  { valuesByParameter }: Pick<HistogramColumns, 'valuesByParameter'>, { parameters, subplots }: Pick<HistogramPlotSpec, 'parameters' | 'subplots'>,
): Promise<() => void> {
  const shown = parameters.filter(({ key }) => subplots.some(({ parameterKey }) => parameterKey === key));
  const long = shown.flatMap(({ domain, key }) => {
    const values = valuesByParameter[key];
    return isNumberColumn(values) && values.length >= MIN_ROWS_TO_LOOK && mayHaveThreads(values) ? [{ domain, values }] : [];
  });
  // Without a result, the chart looks for itself.
  await Promise.allSettled(long.map(async ({ domain, values }) => {
    const grid = createNumberGrid(values);
    const counted = grid && await countBinsLater(values, grid, { colors: null, marks: null, mask: null });
    firstLooks.set(values, { counted, extent: grid || domain ? null : await measureNumbersLater(values) });
  }));
  return () => { for (const { values } of long) firstLooks.delete(values); };
}

/** A column of numbers. */
export class NumberRows {
  private extent: { readonly domain: HistogramRange; readonly result: ColumnExtent; readonly rowCount: number } | null;

  /** Every bin of a column of small numbers follows from these. */
  readonly byNumber: BinRows | null;

  /** The rows can start with those of `earlier`. */
  constructor(readonly values: NumberColumn, private readonly means: CountMeans, earlier?: NumberRows) {
    this.byNumber = createNumberBins(values, means);
    if (earlier?.byNumber) this.byNumber?.extend(earlier.byNumber);
    const { counted, extent } = firstLooks.get(values) ?? {};
    if (counted) this.byNumber?.setCounts(counted);
    this.extent = extent ? { domain: { max: Infinity, min: -Infinity }, result: extent, rowCount: values.length } : earlier?.extent ?? null;
  }

  /** Covers the values from `min` to `max`. */
  measure(domain: HistogramRange): ColumnExtent {
    return runNow(this.measureInSteps(domain));
  }

  *measureInSteps(domain: HistogramRange): RowWork<ColumnExtent> {
    const { byNumber } = this;
    if (byNumber?.counts) return measureCounts(byNumber.counts, byNumber.grid, domain.min, domain.max);
    const last = this.covers(domain) ? this.extent : null;
    if (last?.rowCount === this.values.length) return last.result;
    const added = yield* measureNumbers(this.values.subarray(last?.rowCount ?? 0), domain.min, domain.max, this.means.usesKernels);
    const result = last === null ? added : {
      invalidCount: last.result.invalidCount + added.invalidCount,
      max: Math.max(last.result.max, added.max),
      min: Math.min(last.result.min, added.min),
      outsideCount: last.result.outsideCount + added.outsideCount,
    };
    this.extent = { domain, result, rowCount: this.values.length };
    return result;
  }

  /** Whether the last extent is that of this domain, too. */
  isMeasured(domain: HistogramRange): boolean {
    return !!this.byNumber?.counts || (this.covers(domain) && this.extent!.rowCount === this.values.length);
  }

  private covers(domain: HistogramRange): boolean {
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
  /** The numbers of another kind of column. */
  readonly converted?: GrownValues<Float64Array>;
  readonly missingCount: number;
  readonly rows: NumberRows;
}

export type SelectedIds = Uint32Array | ReadonlySet<number> | readonly number[];

const rowsByIndexKey = new WeakMap<object, HistogramRows>();

/** Everything about the rows of a dataset that stays the same for all views, masks and colors. */
export class HistogramRows {
  private categories = new Map<string, { readonly codes: GrownValues<Uint16Array | Uint32Array>; readonly key: string; readonly rows: BinRows }>();
  private classified: { readonly result: RowColors; readonly source: RowColors } | null = null;
  private colors: {
    readonly encode: ColorEncoder; readonly format: unknown; readonly result: ReadColor | RowColors | null; readonly rowCount: number; readonly source: unknown;
  } | null = null;
  private hovered: { readonly id: number; readonly rows: readonly number[]; readonly sourceIndex: unknown } | null = null;
  private selection: { readonly ids: unknown; readonly rowCount: number; readonly rows: RowMask | null; readonly sourceIndex: unknown } | null = null;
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

  /** The rows of longer columns that start with those of `previous`. What is known about them stays. */
  extend(columns: HistogramColumns, previous: HistogramColumns): HistogramRows {
    const next = new HistogramRows(columns.valuesByParameter, columns.ids.length, undefined, this.means);
    markAppended(next, this);
    for (const [key, numbers] of this.numbers) {
      const column = columns.valuesByParameter[key];
      if (column !== undefined) next.numbers.set(key, this.readNumbers(column, numbers));
    }
    next.categories = new Map(this.categories);
    if (this.colors?.source === previous.color && this.colors?.format === columns.colorFormat) next.colors = this.colors;
    if (this.selection?.sourceIndex === previous.sourceIndex) next.selection = this.selection;
    const { hovered } = this;
    if (hovered !== null && hovered.sourceIndex === previous.sourceIndex && previous.sourceIndex?.length === this.rowCount) {
      const rows = [...hovered.rows, ...findSourceRows(columns.sourceIndex!, hovered.id, this.rowCount)];
      next.hovered = { id: hovered.id, rows, sourceIndex: columns.sourceIndex };
    }
    return next;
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
      numbers = this.readNumbers(column);
      this.numbers.set(key, numbers);
    }
    return numbers;
  }

  private readNumbers(column: HistogramValueColumn, earlier?: NumberColumnRows): NumberColumnRows {
    const { converted, missingCount, values } = toNumbers(column, earlier);
    return { converted, missingCount, rows: new NumberRows(values, this.means, earlier?.rows) };
  }

  /** Rows by category. Two more numbers stand for rows with another value and without one. */
  getCategories(
    key: string, layoutKey: string, findCategory: (value: HistogramValueColumn[number]) => number, count: number,
  ): BinRows {
    const last = this.categories.get(key);
    const known = last?.key === layoutKey ? last : undefined;
    const column = this.valuesByParameter[key]!;
    const firstRow = known?.codes.values.length ?? 0;
    if (known !== undefined && firstRow === column.length) return known.rows;
    const added = new (count + 2 > 0xffff ? Uint32Array : Uint16Array)(column.length - firstRow);
    for (let index = 0; index < added.length; index += 1) {
      const value = column[firstRow + index];
      const category = findCategory(value);
      added[index] = category >= 0 ? category : value === null || value === undefined ? count + 1 : count;
    }
    const codes = known === undefined ? { values: added } : appendValues(known.codes, added);
    const rows = new BinRows(codes.values, createCategoryGrid(count), this.means);
    if (known !== undefined) rows.extend(known.rows);
    this.categories.set(key, { codes, key: layoutKey, rows });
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
    const { colors: known, rowCount } = this;
    if (known !== null && known.source === color && known.format === colorFormat && known.rowCount === rowCount) return known.result;
    if (color === undefined) return null;
    const readColor = (row: number) => readPackedColorAtRow(color, colorFormat, row);
    // Only colors of earlier rows are shorter. With too many of them, more rows cannot help.
    const isLonger = known !== null && known.rowCount < rowCount;
    const encode = isLonger ? known.encode : createColorEncoder();
    const result = isLonger && typeof known.result === 'function' ? readColor
      : encode(rowCount, (start, target) => readPackedColors(color, colorFormat, start, target)) ?? readColor;
    this.colors = { encode, format: colorFormat, result, rowCount, source: color };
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
    const rows = findSourceRows(sourceIndex, id);
    // Rows past a short column are their own source.
    if (id >= sourceIndex.length && id < this.rowCount) rows.push(id);
    this.hovered = { id, rows, sourceIndex };
    return rows;
  }

  private findSelectedRows(ids: SelectedIds | undefined, sourceIndex: Uint32Array | undefined): RowMask | null {
    const known = this.selection;
    // Sets and lists can change in place. The engine passes its own arrays.
    const isKnown = known !== null && ids instanceof Uint32Array && known.ids === ids;
    if (isKnown && known.sourceIndex === sourceIndex && known.rowCount === this.rowCount) return known.rows;
    // Only a selection of earlier rows is shorter.
    const isLonger = known !== null && known.rowCount < this.rowCount;
    let rows = ids === undefined ? null : markSelectedRows(ids, sourceIndex, this.rowCount, isKnown && isLonger ? known : undefined);
    if (known !== null && rows !== null && known.rows !== null && startsWith(rows, known.rows, known.rowCount)) {
      if (isLonger) markAppended(rows, known.rows);
      else rows = known.rows;
    }
    this.selection = { ids, rowCount: this.rowCount, rows, sourceIndex };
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
  return { missingCount: 0, rows: new NumberRows(values, { usesKernels: true }) };
}

const isNumberColumn = (column: HistogramValueColumn | undefined): column is Extract<HistogramValueColumn, NumberColumn> =>
  ArrayBuffer.isView(column) && typeof column[0] !== 'bigint';

/** Values that are no numbers become NaN. The rows can start with those of `earlier`. */
function toNumbers(column: HistogramValueColumn, earlier?: NumberColumnRows): Omit<NumberColumnRows, 'rows'> & { readonly values: NumberColumn } {
  if (isNumberColumn(column)) return { missingCount: 0, values: column };
  const firstRow = earlier?.converted?.values.length ?? 0;
  const added = new Float64Array(column.length - firstRow);
  let missingCount = firstRow === 0 ? 0 : earlier!.missingCount;
  for (let index = 0; index < added.length; index += 1) {
    const value = column[firstRow + index];
    added[index] = typeof value === 'number' ? value : typeof value === 'bigint' ? Number(value) : Number.NaN;
    if (value === null || value === undefined) missingCount += 1;
  }
  const converted = firstRow === 0 ? { values: added } : appendValues(earlier!.converted!, added);
  return { converted, missingCount, values: converted.values };
}

/** The first rows can be `known` already. */
function markSelectedRows(
  ids: SelectedIds, sourceIndex: Uint32Array | undefined, rowCount: number, known?: { readonly rowCount: number; readonly rows: RowMask | null },
): RowMask | null {
  if (('size' in ids ? ids.size : ids.length) === 0) return null;
  const mask = new Uint32Array(Math.ceil(rowCount / 32));
  if (sourceIndex !== undefined) {
    const selection = 'size' in ids ? ids : createSourceSelection(ids, rowCount);
    if (known?.rows) mask.set(known.rows);
    for (let row = known?.rowCount ?? 0; row < rowCount; row += 1) {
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

/** Whether both masks have the same first rows. The second one ends with them. */
function startsWith(mask: RowMask, first: RowMask, rowCount: number): boolean {
  if (first.length > mask.length) return false;
  const words = rowCount >>> 5;
  for (let index = 0; index < words; index += 1) if (mask[index] !== first[index]) return false;
  const rest = rowCount % 32;
  return rest === 0 || ((mask[words]! ^ first[words]!) & (0xffff_ffff >>> (32 - rest))) === 0;
}

function findSourceRows(sourceIndex: Uint32Array, id: number, firstRow = 0): number[] {
  const rows: number[] = [];
  for (let row = sourceIndex.indexOf(id, firstRow); row >= 0; row = sourceIndex.indexOf(id, row + 1)) rows.push(row);
  return rows;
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
