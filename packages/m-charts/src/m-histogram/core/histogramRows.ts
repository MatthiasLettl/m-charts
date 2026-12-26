import { createSourceSelection } from '../../client-data-view/core/sourceSelection.js';
import { combineRowMasks, type RowMask } from '../../client-data-view/core/rowMask.js';
import type { RowWork } from '../../plot-engine/core/rowWork.js';
import type { AggregationBackend } from '../../plot-engine/core/aggregationWasm.js';
import { CategoryBinRows, NumberRows, type ReadColor } from './binRows.js';
import {
  createTypescriptKernel, RowPasses, type NumberColumn, type RowColors,
} from './rowPasses.js';
import { getCollectedMask } from './sourceIndices.js';
import type { HistogramColumns, HistogramValueColumn } from './types.js';
import { createWasmKernel } from './wasmRowKernel.js';

type RowBackend = Exclude<AggregationBackend, 'auto'>;

// Only projections of an immutable client view can share a sorted index
// across column objects. A fresh raw object may wrap refilled buffers.
const projectionKeys = new WeakMap<HistogramColumns, HistogramColumns['valuesByParameter']>();

export function registerHistogramProjection(columns: HistogramColumns): void {
  projectionKeys.set(columns, columns.valuesByParameter);
}

export function histogramIndexKey(columns: HistogramColumns): object {
  return projectionKeys.get(columns) ?? columns;
}

const passesByBackend = new Map<RowBackend, RowPasses>();

/** Passes keep nothing between two calls, so all charts share them. Throws without WebAssembly. */
function getRowPasses(backend: RowBackend): RowPasses {
  let passes = passesByBackend.get(backend);
  if (passes === undefined) {
    passes = new RowPasses(backend === 'rust-wasm' ? createWasmKernel() : createTypescriptKernel());
    passesByBackend.set(backend, passes);
  }
  return passes;
}

export interface NumberColumnRows {
  readonly missingCount: number;
  readonly rows: NumberRows;
}

export type SelectedIds = Uint32Array | ReadonlySet<number> | readonly number[];

const rowsByIndexKey = new WeakMap<object, HistogramRows>();

/** Everything about the rows of a dataset that stays the same for all views, masks and colors. */
export class HistogramRows {
  private readonly categories = new Map<string, { readonly key: string; readonly rows: CategoryBinRows }>();
  private colors: { readonly format: unknown; readonly result: ReadColor | RowColors | null; readonly source: unknown } | null = null;
  private hovered: { readonly id: number; readonly rows: readonly number[]; readonly sourceIndex: unknown } | null = null;
  private passes = getRowPasses('typescript');
  private selection: { readonly ids: unknown; readonly rows: RowMask | null; readonly sourceIndex: unknown } | null = null;
  private visibleSelection: { readonly mask: unknown; readonly rows: RowMask; readonly selected: unknown } | null = null;
  readonly rowCount: number;

  constructor(
    readonly valuesByParameter: HistogramColumns['valuesByParameter'], idCount: number,
    private readonly numbers = new Map<string, NumberColumnRows>(),
  ) {
    const lengths = [...Object.values(valuesByParameter), ...Array.from(numbers.values(), ({ rows }) => rows.values)];
    this.rowCount = lengths.reduce((count, { length }) => Math.max(count, length), idCount);
  }

  readonly getPasses = (): RowPasses => this.passes;

  setBackend(backend: RowBackend): void {
    this.passes = getRowPasses(backend);
  }

  /** Whether later views can be counted without a pass over all rows. */
  isInOrder(): boolean {
    return [...this.numbers.values()].every(({ rows }) => rows.isInOrder());
  }

  /** The same, or whether the rest has to wait until the visible rows stay as they are. */
  isDone(): boolean {
    return [...this.numbers.values()].every(({ rows }) => rows.isDone());
  }

  /** Puts the rows of the columns that were needed so far in order. */
  *work(): RowWork<void> {
    while (!this.isDone()) {
      for (const { rows } of this.numbers.values()) yield* rows.prepare();
      [...this.numbers.values()].find(({ rows }) => !rows.isDone())?.rows.sortSome();
      yield;
    }
  }

  countOrderedRows(): number {
    return [...this.numbers.values()].reduce((count, { rows }) => count + rows.countOrderedRows(), 0);
  }

  getNumbers(key: string): NumberColumnRows | null {
    const column = this.valuesByParameter[key];
    if (column === undefined) return null;
    let numbers = this.numbers.get(key);
    if (numbers === undefined) {
      const { missingCount, values } = toNumbers(column);
      numbers = { missingCount, rows: new NumberRows(values, this.getPasses) };
      this.numbers.set(key, numbers);
    }
    return numbers;
  }

  /** Rows by category. Two more numbers stand for rows with another value and without one. */
  getCategories(
    key: string, layoutKey: string, findCategory: (value: HistogramValueColumn[number]) => number, count: number,
  ): CategoryBinRows {
    const known = this.categories.get(key);
    if (known?.key === layoutKey) return known.rows;
    const column = this.valuesByParameter[key]!;
    const values = new (count + 2 > 0xffff ? Uint32Array : Uint16Array)(column.length);
    for (let row = 0; row < values.length; row += 1) {
      const value = column[row];
      const category = findCategory(value);
      values[row] = category >= 0 ? category : value === null || value === undefined ? count + 1 : count;
    }
    const rows = new CategoryBinRows(values, count, this.getPasses);
    this.categories.set(key, { key: layoutKey, rows });
    return rows;
  }

  getColors({ color, colorFormat }: HistogramColumns): ReadColor | RowColors | null {
    if (this.colors !== null && this.colors.source === color && this.colors.format === colorFormat) return this.colors.result;
    const result = color === undefined ? null
      : this.passes.encodeColors(this.rowCount, (start, target) => readPackedColors(color, colorFormat, start, target)) ??
        ((row: number) => readPackedColorAtRow(color, colorFormat, row));
    this.colors = { format: colorFormat, result, source: color };
    return result;
  }

  /** The visible rows of the selection, or null without a selection. */
  getSelectedRows(ids: SelectedIds | undefined, { activeMask, sourceIndex }: HistogramColumns): RowMask | null {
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
  return { missingCount: 0, rows: new NumberRows(values, () => getRowPasses('typescript')) };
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
