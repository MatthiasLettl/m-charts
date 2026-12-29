import { extendColumn, extendList } from '../../plot-engine/core/growingColumn.js';
import { createArrayLike } from '../../plot-engine/core/rowKernelThreads.js';
import { writeRows, type NumberKernel, type RowKernel } from '../../plot-engine/core/rowKernels.js';
import { BLOCK_ROWS, isBlockEmpty, withNumber, type BlockReader } from './columnScan.js';
import { setFieldDecoding } from './fieldDecoding.js';
import { getRowMaskCount, isRowMarked, type RowMask } from './rowMask.js';
import type { ColumnCodes } from './fieldAccess.js';
import type { ClientDataField, ClientDataFieldKind, ClientDataValue } from './types.js';

/**
 * Numbers that follow from other columns. They do not depend on the visible
 * rows, so a filter changes nothing about them, and kernels calculate them
 * where they need them.
 */
export interface FormulaColumn {
  readonly length: number;
  /** Has a kernel. */
  readonly read: BlockReader;
  /** What `getValues` wrote so far, also when only for the first rows. */
  readonly written: Float64Array | undefined;
  /** All rows, also hidden ones. They take eight bytes per row, from the first call on. */
  getValues(): Float64Array;
}

/** The same for texts, conditions and times, which are calculated for the rows that something reads. */
export interface ValueColumn {
  /** Has the values of all rows, when there are only a few different ones. */
  readonly codes: ColumnCodes | null;
  readonly kind: ClientDataFieldKind;
  readonly length: number;
  /** What `getValues` wrote so far, also when only for the first rows. */
  readonly written: readonly ClientDataValue[] | undefined;
  read(row: number): ClientDataValue;
  /** All rows, also hidden ones, from the first call on. */
  getValues(): readonly ClientDataValue[];
}

/** A formula and the rows that its field has values for. */
interface Formula<Column extends FormulaColumn | ValueColumn> {
  readonly activeMask: RowMask;
  readonly column: Column;
  /** The values of the active rows, once something has read them. */
  readonly written: Column['written'];
}

const formulas = new WeakMap<ClientDataField, Formula<FormulaColumn>>();
const valueFormulas = new WeakMap<ClientDataField, Formula<ValueColumn>>();

/** Larger formulas become a column, as each formula that uses them would calculate them again. */
const MAX_STEPS = 64;

/** `known` has the same formula for the first rows. */
export function createFormulaColumn(read: BlockReader, number: NumberKernel, length: number, known?: FormulaColumn): FormulaColumn {
  let written = known?.written;
  const getValues = () => written = writeNumbers(read, number, null, length, written);
  return {
    getValues, length, get written() { return written; },
    read: countSteps(number) <= MAX_STEPS ? read : withNumber((start, count, out) => {
      out.set(getValues().subarray(start, start + count));
    }, { op: 'column', values: getValues() }),
  };
}

/**
 * A field with the values of the active rows. All others have none, and nothing
 * is written before something reads them. `known` is the field of the first rows.
 */
export function createFormulaField(
  column: FormulaColumn, activeMask: RowMask, readRow: (row: number) => ClientDataValue, known?: ClientDataField,
): ClientDataField {
  const { length, read } = column;
  let written = known && formulas.get(known)?.written;
  const field: ClientDataField = {
    kind: 'numeric',
    get values() {
      return written = written?.length !== length && getRowMaskCount(activeMask) === length
        ? column.getValues() : writeNumbers(read, read.number, activeMask, length, written);
    },
  };
  setFieldDecoding(field, {
    decode: (value) => value, length, numbers: { convert: Number, isFalling: false, read, result: read },
    // As in an array of numbers.
    readSource: (row) => readRow(row) ?? Number.NaN,
    // Stands for the values, which nothing should read just to compare them.
    source: { length }, sourceNumbers: undefined,
  });
  formulas.set(field, { activeMask, column, get written() { return written; } });
  return field;
}

/** Calculates single rows with `calculate` where there are no codes. `known` has the same formula for the first rows. */
export function createValueColumn(
  kind: ClientDataFieldKind, length: number, codes: ColumnCodes | null, calculate: (row: number) => ClientDataValue, known?: ValueColumn,
): ValueColumn {
  const read = codes === null ? calculate : (row: number) => codes.values[codes.codes[row]!];
  let written = known?.written;
  return { codes, getValues: () => written = readRows(length, read, written), kind, length, read, get written() { return written; } };
}

/** The same for a column of other values. `known` is the field of the first rows. */
export function createValueField(column: ValueColumn, activeMask: RowMask, known?: ClientDataField): ClientDataField {
  const { kind, length, read } = column;
  let written = known && valueFormulas.get(known)?.written;
  const field: ClientDataField = {
    kind,
    get values() {
      return written = written?.length !== length && getRowMaskCount(activeMask) === length ? column.getValues()
        : readRows(length, (row) => (activeMask[row >>> 5]! >>> (row & 31) & 1) === 0 ? null : read(row), written);
    },
  };
  setFieldDecoding(field, {
    decode: (value) => value, length, numbers: null, readSource: read, source: { length }, sourceNumbers: undefined,
  });
  valueFormulas.set(field, { activeMask, column, get written() { return written; } });
  return field;
}

/** `known` has the values of the first rows. */
function readRows(length: number, read: (row: number) => ClientDataValue, known?: readonly ClientDataValue[]): readonly ClientDataValue[] {
  if (known?.length === length) return known;
  const from = known?.length ?? 0;
  const values = new Array<ClientDataValue>(length - from);
  for (let row = from; row < length; row += 1) values[row - from] = read(row);
  return known === undefined ? values : extendList(known, values);
}

/** The formula behind a field with numbers. */
export function getFormula(field: ClientDataField): Formula<FormulaColumn> | undefined {
  return formulas.get(field);
}

/** The formula behind a field with other values. */
export function getValueFormula(field: ClientDataField): Formula<ValueColumn> | undefined {
  return valueFormulas.get(field);
}

/** Whether nothing but a formula has the values of a field. */
export function isFormulaField(field: ClientDataField): boolean {
  return formulas.has(field) || valueFormulas.has(field);
}

/** Whether the field has the value that its formula calculates for a row. */
export function hasFormulaRow(field: ClientDataField, row: number): boolean {
  const formula = formulas.get(field) ?? valueFormulas.get(field);
  return formula === undefined || isRowMarked(formula.activeMask, row);
}

const valueRows = new WeakMap<object, ReadonlyMap<object, RowMask>>();

/** Remembers which rows the field behind each of the columns of a chart has a value for, as the columns of formulas have more. */
export function setValueRows(chart: object, columns: readonly (readonly [values: object, field: ClientDataField | undefined])[]): void {
  const masks = columns.flatMap(([values, field]) => {
    const { activeMask, column } = field && (formulas.get(field) ?? valueFormulas.get(field)) || {};
    return activeMask === undefined || getRowMaskCount(activeMask) === column!.length ? [] : [[values, activeMask] as const];
  });
  if (masks.length > 0) valueRows.set(chart, new Map(masks));
  else valueRows.delete(chart);
}

/** Remembers the same for the rows from `start` on, a multiple of 32. `columns` has every column with these rows of it. */
export function setValueRowsFrom(start: number, chart: object, part: object, columns: readonly (readonly [values: object, rest: object])[]): void {
  const masks = columns.flatMap(([values, rest]) => {
    const mask = getValueRows(chart, [values]);
    return mask === null ? [] : [[rest, mask.subarray(start >>> 5)] as const];
  });
  if (masks.length > 0) valueRows.set(part, new Map(masks));
}

/** The rows with a value in all of these columns of a chart. Null when no formula limits them. */
export function getValueRows(chart: object, columns: readonly (object | undefined)[]): RowMask | null {
  const masks = valueRows.get(chart);
  // All formulas of a view have values for the same rows.
  return columns.map((values) => values && masks?.get(values)).find((mask) => mask !== undefined) ?? null;
}

/** Stays the same as long as the values of a row do. */
export function getFieldIdentity(field: ClientDataField): object {
  return formulas.get(field)?.column ?? valueFormulas.get(field)?.column ?? field;
}

/** The rows of the mask, or all of them. The others get no value. `known` has the first ones, which only get others behind them. */
export function writeNumbers(
  read: BlockReader, number: NumberKernel | undefined, mask: RowMask | null, rowCount: number, known?: Float64Array,
): Float64Array {
  if (known?.length === rowCount) return known;
  const from = known === undefined ? 0 : known.length - known.length % BLOCK_ROWS;
  const values = known === undefined ? createArrayLike(Float64Array, rowCount, number && findColumn(number)) : extendColumn(known, rowCount, from);
  const rows: RowKernel = mask === null ? { op: 'all' } : { mask, op: 'mask' };
  if (number && writeRows({ number, rows }, rowCount, values, from)) return values;
  const block = new Float64Array(BLOCK_ROWS);
  for (let start = from; start < rowCount; start += BLOCK_ROWS) {
    const count = Math.min(BLOCK_ROWS, rowCount - start);
    if (mask !== null && isBlockEmpty(count, mask, start >>> 5)) {
      values.fill(NaN, start, start + count);
      continue;
    }
    read(start, count, block);
    for (let index = 0; index < count; index += 1) {
      const value = block[index]!;
      const isActive = mask === null || (mask[(start + index) >>> 5]! >>> (index & 31) & 1) !== 0;
      values[start + index] = isActive && value - value === 0 ? value : NaN;
    }
  }
  return values;
}

function getParts(number: NumberKernel): readonly NumberKernel[] {
  if (number.op === 'column' || number.op === 'number') return [];
  if (number.op === 'elapsed') {
    return number.times.map((time) => 'epochs' in time ? { op: 'column', values: time.epochs } : time.number);
  }
  return 'numbers' in number ? number.numbers : number.op === 'pick' ? [number.number, number.otherwise] : [number.number];
}

/** One of the columns that a calculation reads. */
function findColumn(number: NumberKernel): ArrayLike<unknown> | undefined {
  if (number.op === 'column') return number.values;
  return getParts(number).map(findColumn).find((column) => column !== undefined);
}

const countSteps = (number: NumberKernel): number => getParts(number).reduce((sum, part) => sum + countSteps(part), 1);
