import { isNumberArray } from '../../client-data-view/core/columnScan.js';
import { createSourceSelection } from '../../client-data-view/core/sourceSelection.js';
import { combineRowMasks, countMaskedRows, showsAllRows, type RowMask } from '../../client-data-view/core/rowMask.js';
import { continues, markAppended } from '../../plot-engine/core/appendedRows.js';
import { GrowingColumn } from '../../plot-engine/core/growingColumn.js';
import type { RowPainting } from '../../plot-engine/core/rowKernels.js';
import { mayHaveThreads } from '../../plot-engine/core/rowKernelThreads.js';
import { runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import { sortRows } from '../../plot-engine/core/sortRows.js';
import {
  countBinsLater, measureCounts, measureNumbers, measureNumbersLater, type BinCounts, type ColumnExtent, type NumberColumn,
} from './binCounts.js';
import { createNumberGrid } from './binGrid.js';
import { BinRows, createCategoryGrid, createNumberBins, WideBins, type CountMeans } from './binRows.js';
import { encodeColors, isMany, reuseClasses, type EncodedColors, type ManyColors, type RowColors } from './colorClasses.js';
import { SelectedRows } from './selectedRows.js';
import { getCollectedMask } from './sourceIndices.js';
import type { HistogramColumns, HistogramPlotSpec, HistogramRange, HistogramValueColumn } from './types.js';
import { ValueOrder } from './valueOrder.js';

// Only projections of an immutable client view can share a sorted index
// across column objects. A fresh raw object may wrap refilled buffers.
const projectionKeys = new WeakMap<HistogramColumns, HistogramColumns['valuesByParameter']>();

export function registerHistogramProjection(columns: HistogramColumns): void {
  projectionKeys.set(columns, columns.valuesByParameter);
}

export function histogramIndexKey(columns: HistogramColumns): object {
  return projectionKeys.get(columns) ?? columns;
}

const colorsByColumns = new WeakMap<HistogramColumns, ManyColors | RowColors>();

/** For columns whose array of colors is only written when something reads it. */
export function registerHistogramColors(columns: HistogramColumns, colors: ManyColors | RowColors): void {
  colorsByColumns.set(columns, colors);
}

/** The array of colors, or what replaces it. Changes with the colors. */
export function histogramColorKey(columns: HistogramColumns): object | undefined {
  return colorsByColumns.get(columns) ?? columns.color;
}

/** With so many rows, a look at all of them blocks the page for more than a frame. */
const MIN_ROWS_TO_LOOK = 1 << 25;

const firstLooks = new WeakMap<object, { readonly counted: BinCounts | null; readonly extent: KnownExtent | null }>();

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
  await Promise.allSettled(long.map(async ({ domain = { max: Number.MAX_VALUE, min: -Number.MAX_VALUE }, values }) => {
    const grid = createNumberGrid(values);
    const counted = grid && await countBinsLater(values, grid, { colors: null, marks: null, mask: null });
    const result = grid ? null : await measureNumbersLater(values, domain.min, domain.max);
    firstLooks.set(values, { counted, extent: result && { domain, result } });
  }));
  return () => { for (const { values } of long) firstLooks.delete(values); };
}

interface KnownExtent {
  readonly domain: HistogramRange;
  readonly result: ColumnExtent;
}

function isExtentOf(known: KnownExtent | null, { max, min }: HistogramRange): known is KnownExtent {
  return known !== null && (known.result.outsideCount === 0
    ? min <= known.result.min && max >= known.result.max
    : min === known.domain.min && max === known.domain.max);
}

/** A column of numbers. */
export class NumberRows {
  private extent: KnownExtent | null = null;
  /** The last extent of the first `rowCount` rows. */
  private earlier: (KnownExtent & { readonly rowCount: number }) | null = null;

  /** Every bin of a column of small numbers follows from these. */
  readonly byNumber: BinRows | null;
  readonly wide: WideBins;

  constructor(readonly values: NumberColumn, private readonly means: CountMeans, readonly order = new ValueOrder(values, means)) {
    this.byNumber = createNumberBins(values, means);
    this.wide = new WideBins(values, means);
    const { counted, extent } = firstLooks.get(values) ?? {};
    if (counted) this.byNumber?.setCounts(counted);
    if (extent) this.extent = extent;
  }

  /** The same column with new rows at its end. */
  extend(values: NumberColumn): NumberRows {
    const next = new NumberRows(values, this.means, values === this.values ? this.order : undefined);
    if (this.byNumber !== null) next.byNumber?.extend(this.byNumber);
    next.wide.extend(this.wide);
    next.earlier = this.extent ? { ...this.extent, rowCount: this.values.length } : this.earlier;
    if (values !== this.values) {
      markAppended(values, this.values);
      this.order.stop();
    }
    return next;
  }

  /** Covers the values from `min` to `max`. */
  measure(domain: HistogramRange): ColumnExtent {
    return runNow(this.measureInSteps(domain));
  }

  *measureInSteps(domain: HistogramRange): RowWork<ColumnExtent> {
    if (!isExtentOf(this.extent, domain)) this.extent = { domain, result: yield* this.findExtent(domain) };
    return this.extent.result;
  }

  /** Whether a look at a few rows is enough to know the extent. */
  isMeasured(domain: HistogramRange): boolean {
    return !!this.byNumber?.counts || isExtentOf(this.extent, domain) || isExtentOf(this.earlier, domain);
  }

  private *findExtent(domain: HistogramRange): RowWork<ColumnExtent> {
    const { byNumber, earlier, means: { usesKernels }, values } = this;
    if (byNumber?.counts) return measureCounts(byNumber.counts, byNumber.grid, domain.min, domain.max);
    if (!isExtentOf(earlier, domain)) return yield* measureNumbers(values, domain.min, domain.max, usesKernels);
    const { invalidCount, max, min, outsideCount } = earlier.result;
    const added = yield* measureNumbers(values.subarray(earlier.rowCount), domain.min, domain.max, usesKernels);
    return {
      invalidCount: invalidCount + added.invalidCount, max: Math.max(max, added.max), min: Math.min(min, added.min),
      outsideCount: outsideCount + added.outsideCount,
    };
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
  /** The numbers of a column with other values. */
  readonly converted?: GrowingColumn<Float64Array>;
  readonly missingCount: number;
  readonly rows: NumberRows;
}

interface CategoryColumnRows {
  readonly codes: GrowingColumn<Uint16Array | Uint32Array>;
  readonly findCategories: (from: number, column: HistogramValueColumn) => Uint16Array | Uint32Array;
  readonly key: string;
  readonly rows: BinRows;
}

export type SelectedIds = Uint32Array | ReadonlySet<number> | readonly number[];

interface KnownColors {
  readonly format: unknown;
  readonly result: EncodedColors | ManyColors;
  readonly source: object;
}

interface KnownHover {
  readonly id: number;
  readonly rows: readonly number[];
  readonly sourceIndex: unknown;
}

interface KnownSelection {
  readonly ids: unknown;
  readonly rows: RowMask | null;
  readonly sourceIndex: unknown;
}

interface VisibleSelection {
  readonly mask: RowMask;
  readonly rows: RowMask;
  readonly selected: RowMask;
}

const rowsByIndexKey = new WeakMap<object, HistogramRows>();

/** Everything about the rows of a dataset that stays the same for all views, masks and colors. */
export class HistogramRows {
  private activeMask: { readonly result: RowMask | null; readonly source: RowMask } | null = null;
  private readonly categories = new Map<string, CategoryColumnRows>();
  private classified: { readonly result: RowColors; readonly source: RowColors } | null = null;
  private colors: KnownColors | null = null;
  /** What was known about the first `rowCount` rows. */
  private earlier: {
    readonly classified: HistogramRows['classified']; readonly colors: KnownColors | null; readonly hovered: KnownHover | null; readonly plain: HistogramRows['plain'];
    readonly rowCount: number; readonly selection: KnownSelection | null; readonly visibleSelection: VisibleSelection | null;
  } | null = null;
  private hovered: KnownHover | null = null;
  private plain: { readonly result: boolean; readonly sourceIndex: Uint32Array } | null = null;
  private selection: KnownSelection | null = null;
  private visibleSelection: VisibleSelection | null = null;
  readonly rowCount: number;

  constructor(
    readonly valuesByParameter: HistogramColumns['valuesByParameter'], idCount: number,
    private readonly numbers = new Map<string, NumberColumnRows>(),
    readonly means: CountMeans = { usesKernels: true },
  ) {
    const lengths = [...Object.values(valuesByParameter), ...Array.from(numbers.values(), ({ rows }) => rows.values)];
    this.rowCount = lengths.reduce((count, { length }) => Math.max(count, length), idCount);
  }

  /** The same data with new rows at its end. Only costs what the new ones do. */
  extend(columns: HistogramColumns): HistogramRows {
    const next = new HistogramRows(columns.valuesByParameter, columns.ids.length, undefined, this.means);
    const { classified, colors, hovered, plain, rowCount, selection, visibleSelection } = this;
    next.earlier = { classified, colors, hovered, plain, rowCount, selection, visibleSelection };
    for (const [key, column] of Object.entries(columns.valuesByParameter)) markAppended(column!, this.valuesByParameter[key]!);
    for (const [key, { converted, missingCount, rows }] of this.numbers) {
      const column = columns.valuesByParameter[key]!;
      const added = converted && toNumbers(column, rowCount);
      if (added) converted.append(added.values as Float64Array);
      next.numbers.set(key, {
        converted, missingCount: missingCount + (added?.missingCount ?? 0), rows: rows.extend(converted?.view() ?? column as NumberColumn),
      });
    }
    for (const [key, { codes, findCategories, key: layoutKey, rows }] of this.categories) {
      codes.append(findCategories(rowCount, columns.valuesByParameter[key]!));
      const values = codes.view();
      markAppended(values, rows.values);
      next.categories.set(key, { codes, findCategories, key: layoutKey, rows: new BinRows(values, rows.grid, this.means) });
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
      const { missingCount, values } = toNumbers(column);
      const converted = values === column ? undefined : new GrowingColumn(values as Float64Array, values.length, { isExpected: true });
      converted?.append(values as Float64Array);
      numbers = { converted, missingCount, rows: new NumberRows(converted?.view() ?? values, this.means) };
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
    const findCategories: CategoryColumnRows['findCategories'] = (from, column) => {
      const values = new (count + 2 > 0xffff ? Uint32Array : Uint16Array)(column.length - from);
      for (let row = 0; row < values.length; row += 1) {
        const value = column[from + row];
        const category = findCategory(value);
        values[row] = category >= 0 ? category : value === null || value === undefined ? count + 1 : count;
      }
      return values;
    };
    const values = findCategories(0, this.valuesByParameter[key]!);
    const codes = new GrowingColumn(values, values.length, { isExpected: true });
    codes.append(values);
    const rows = new BinRows(codes.view(), createCategoryGrid(count), this.means);
    this.categories.set(key, { codes, findCategories, key: layoutKey, rows });
    return rows;
  }

  getColors(columns: HistogramColumns): ManyColors | RowColors | null {
    const classified = colorsByColumns.get(columns);
    if (classified !== undefined) {
      if (isMany(classified)) return classified;
      if (this.classified?.source !== classified) {
        const before = this.earlier?.classified;
        // The rows before are counted with classes that another palette has kept.
        if (before?.result.classes && classified.classes && continues(classified.classes, before.source.classes)) {
          markAppended(classified.classes, before.result.classes);
        }
        this.classified = { result: reuseClasses(this.classified?.result ?? null, classified), source: classified };
      }
      return this.classified.result;
    }
    const { color, colorFormat } = columns;
    if (color === undefined) return null;
    if (this.colors !== null && this.colors.source === color && this.colors.format === colorFormat) return this.colors.result;
    const earlier = this.earlier?.colors;
    const known = earlier && earlier.format === colorFormat && continues(color, earlier.source) ? earlier.result : undefined;
    // More rows never have fewer colors.
    const painting = paintPackedColors(color, colorFormat, this.rowCount);
    const encoded = known && isMany(known) ? null
      : encodeColors(this.rowCount, (start, target) => readPackedColors(color, colorFormat, start, target), known, painting);
    const result: EncodedColors | ManyColors = encoded ?? { painting, read: (row: number) => readPackedColorAtRow(color, colorFormat, row) };
    if (known && isMany(known)) markAppended(result, known);
    this.colors = { format: colorFormat, result, source: color };
    return result;
  }

  /** Null when all rows are visible. */
  getActiveMask(columns: HistogramColumns): RowMask | null {
    const { activeMask } = columns;
    if (activeMask === undefined) return null;
    // The masks of a view never change, and it has often counted their rows.
    if (projectionKeys.has(columns)) return showsAllRows(activeMask, this.rowCount) ? null : activeMask;
    if (this.activeMask?.source !== activeMask) {
      this.activeMask = { result: countMaskedRows(activeMask, this.rowCount) === this.rowCount ? null : activeMask, source: activeMask };
    }
    return this.activeMask.result;
  }

  /** Whether a source index only has the numbers of the rows, so that they are their own source as without one. */
  isPlain(sourceIndex: Uint32Array | undefined): boolean {
    if (sourceIndex === undefined) return true;
    if (this.plain?.sourceIndex === sourceIndex) return this.plain.result;
    const known = this.earlier?.plain;
    const count = Math.min(sourceIndex.length, this.rowCount);
    let result = known?.result ?? true;
    for (let row = known ? Math.min(known.sourceIndex.length, this.earlier!.rowCount) : 0; result && row < count; row += 1) result = sourceIndex[row] === row;
    this.plain = { result, sourceIndex };
    return result;
  }

  /** The visible rows of the selection, or null without a selection. */
  getSelectedRows(ids: SelectedIds | SelectedRows | undefined, { activeMask, sourceIndex }: HistogramColumns): RowMask | SelectedRows | null {
    if (ids instanceof SelectedRows) {
      // The rows themselves are only the source rows without another order.
      if (ids.count > 0 && ids.isMask && this.isPlain(sourceIndex)) return ids;
      ids = ids.getList();
    }
    const selected = this.findSelectedRows(ids, this.isPlain(sourceIndex) ? undefined : sourceIndex);
    if (selected === null || activeMask === undefined) return selected;
    const known = this.visibleSelection;
    if (known?.mask === activeMask && known.selected === selected) return known.rows;
    const rows = combineRowMasks(selected, activeMask, 'intersect');
    const before = this.earlier?.visibleSelection;
    if (before && continues(activeMask, before.mask) && continues(selected, before.selected)) markAppended(rows, before.rows);
    this.visibleSelection = { mask: activeMask, rows, selected };
    return rows;
  }

  getHoveredRows(id: number | null, sourceIndex: Uint32Array | undefined): readonly number[] {
    if (id === null) return [];
    if (sourceIndex === undefined || this.isPlain(sourceIndex)) return Number.isInteger(id) && id >= 0 && id < this.rowCount ? [id] : [];
    if (this.hovered?.id === id && this.hovered.sourceIndex === sourceIndex) return this.hovered.rows;
    const known = this.earlier?.hovered?.id === id ? this.earlier : null;
    const rows = [...known?.hovered?.rows ?? []];
    for (let row = sourceIndex.indexOf(id, known?.rowCount); row >= 0; row = sourceIndex.indexOf(id, row + 1)) rows.push(row);
    // Rows past a short column are their own source.
    if (id >= sourceIndex.length && id < this.rowCount) rows.push(id);
    this.hovered = { id, rows, sourceIndex };
    return rows;
  }

  private findSelectedRows(ids: SelectedIds | undefined, sourceIndex: Uint32Array | undefined): RowMask | null {
    const known = this.selection;
    // Sets and lists can change in place. The engine passes its own arrays.
    if (known !== null && ids instanceof Uint32Array && known.ids === ids && known.sourceIndex === sourceIndex) return known.rows;
    const { earlier } = this;
    const before = ids instanceof Uint32Array && earlier?.selection?.ids === ids ? earlier.selection.rows : null;
    let rows = ids === undefined ? null : markSelectedRows(ids, sourceIndex, this.rowCount, before === null ? 0 : earlier!.rowCount);
    if (before !== null) {
      for (let word = 0; word < before.length; word += 1) rows![word]! |= before[word]!;
      markAppended(rows!, before);
    }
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
  return { missingCount: 0, rows: new NumberRows(values, { usesKernels: true }) };
}

const isNumberColumn = (column: HistogramValueColumn | undefined): column is Extract<HistogramValueColumn, NumberColumn> => isNumberArray(column);

/** Values that are no numbers become NaN. With `from`, the result starts with that row. */
function toNumbers(column: HistogramValueColumn, from = 0): { missingCount: number; values: NumberColumn } {
  if (isNumberColumn(column)) return { missingCount: 0, values: column };
  const values = new Float64Array(column.length - from);
  let missingCount = 0;
  for (let row = 0; row < values.length; row += 1) {
    const value = column[from + row];
    values[row] = typeof value === 'number' ? value : typeof value === 'bigint' ? Number(value) : Number.NaN;
    if (value === null || value === undefined) missingCount += 1;
  }
  return { missingCount, values };
}

/** With `from`, rows before it can be missing. */
function markSelectedRows(ids: SelectedIds, sourceIndex: Uint32Array | undefined, rowCount: number, from = 0): RowMask | null {
  if (('size' in ids ? ids.size : ids.length) === 0) return null;
  const mask = new Uint32Array(Math.ceil(rowCount / 32));
  if (sourceIndex !== undefined) {
    const selection = 'size' in ids ? ids : createSourceSelection(ids, rowCount);
    for (let row = from; row < rowCount; row += 1) {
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

/** Null for arrays that a kernel cannot read. */
function paintPackedColors(
  color: NonNullable<HistogramColumns['color']>, format: HistogramColumns['colorFormat'], rowCount: number,
): RowPainting | null {
  const isPacked = color instanceof Uint32Array || format === 'rgba32';
  if (isPacked) return color instanceof Uint32Array && color.length >= rowCount ? { base: color, paints: [] } : null;
  if (color.byteOffset % 4 !== 0 || color.length < rowCount * 4) return null;
  return { base: new Uint32Array(color.buffer, color.byteOffset, rowCount), isBaseRedFirst: true, paints: [] };
}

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
