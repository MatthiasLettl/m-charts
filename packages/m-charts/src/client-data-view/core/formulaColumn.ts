import { createArrayLike } from '../../plot-engine/core/rowKernelThreads.js';
import { writeRows, type NumberKernel, type RowKernel } from '../../plot-engine/core/rowKernels.js';
import { BLOCK_ROWS, isBlockEmpty, withNumber, type BlockReader } from './columnScan.js';
import { setFieldDecoding } from './fieldDecoding.js';
import { getRowMaskCount, type RowMask } from './rowMask.js';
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
  /** All rows, also hidden ones. They take eight bytes per row, from the first call on. */
  getValues(): Float64Array;
}

/** The same for texts, conditions and times, which are calculated for the rows that something reads. */
export interface ValueColumn {
  /** Has the values of all rows, when there are only a few different ones. */
  readonly codes: ColumnCodes | null;
  readonly kind: ClientDataFieldKind;
  readonly length: number;
  read(row: number): ClientDataValue;
  /** All rows, also hidden ones, from the first call on. */
  getValues(): readonly ClientDataValue[];
}

/** A formula and the rows that its field has values for. */
interface Formula<Column> {
  readonly activeMask: RowMask;
  readonly column: Column;
}

const formulas = new WeakMap<ClientDataField, Formula<FormulaColumn>>();
const valueFormulas = new WeakMap<ClientDataField, Formula<ValueColumn>>();

/** Larger formulas become a column, as each formula that uses them would calculate them again. */
const MAX_STEPS = 64;

export function createFormulaColumn(read: BlockReader, number: NumberKernel, length: number): FormulaColumn {
  let values: Float64Array | undefined;
  const getValues = () => values ??= writeNumbers(read, number, null, length);
  return { getValues, length, read: countSteps(number) <= MAX_STEPS ? read : withNumber((start, count, out) => {
    out.set(getValues().subarray(start, start + count));
  }, { op: 'column', values: getValues() }) };
}

/** A field with the values of the active rows. All others have none, and nothing is written before something reads them. */
export function createFormulaField(column: FormulaColumn, activeMask: RowMask, readRow: (row: number) => ClientDataValue): ClientDataField {
  const { length, read } = column;
  let values: Float64Array | undefined;
  const field: ClientDataField = {
    kind: 'numeric',
    get values() {
      return values ??= getRowMaskCount(activeMask) === length ? column.getValues() : writeNumbers(read, read.number!, activeMask, length);
    },
  };
  setFieldDecoding(field, {
    decode: (value) => value, hasOwnTimes: false, length, numbers: { convert: Number, isFalling: false, read, result: read },
    // As in an array of numbers.
    readSource: (row) => readRow(row) ?? Number.NaN,
    // Stands for the values, which nothing should read just to compare them.
    source: { length }, sourceNumbers: undefined,
  });
  formulas.set(field, { activeMask, column });
  return field;
}

/** Calculates single rows with `calculate` where there are no codes. */
export function createValueColumn(
  kind: ClientDataFieldKind, length: number, codes: ColumnCodes | null, calculate: (row: number) => ClientDataValue,
): ValueColumn {
  const read = codes === null ? calculate : (row: number) => codes.values[codes.codes[row]!];
  let values: readonly ClientDataValue[] | undefined;
  return { codes, getValues: () => values ??= readRows(length, read), kind, length, read };
}

/** The same for a column of other values. */
export function createValueField(column: ValueColumn, activeMask: RowMask): ClientDataField {
  const { kind, length, read } = column;
  let values: readonly ClientDataValue[] | undefined;
  const field: ClientDataField = {
    kind,
    get values() {
      return values ??= getRowMaskCount(activeMask) === length ? column.getValues()
        : readRows(length, (row) => (activeMask[row >>> 5]! >>> (row & 31) & 1) === 0 ? null : read(row));
    },
  };
  setFieldDecoding(field, {
    decode: (value) => value, hasOwnTimes: false, length, numbers: null, readSource: read, source: { length }, sourceNumbers: undefined,
  });
  valueFormulas.set(field, { activeMask, column });
  return field;
}

function readRows(length: number, read: (row: number) => ClientDataValue): readonly ClientDataValue[] {
  const values = new Array<ClientDataValue>(length);
  for (let row = 0; row < length; row += 1) values[row] = read(row);
  return values;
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

/** Stays the same as long as the values of a row do. */
export function getFieldIdentity(field: ClientDataField): object {
  return formulas.get(field)?.column ?? valueFormulas.get(field)?.column ?? field;
}

/** The rows of the mask, or all of them. The others get no value. */
export function writeNumbers(read: BlockReader, number: NumberKernel | undefined, mask: RowMask | null, rowCount: number): Float64Array {
  const values = createArrayLike(Float64Array, rowCount, number && findColumn(number));
  const rows: RowKernel = mask === null ? { op: 'all' } : { mask, op: 'mask' };
  if (number && writeRows({ number, rows }, rowCount, values)) return values;
  const block = new Float64Array(BLOCK_ROWS);
  for (let start = 0; start < rowCount; start += BLOCK_ROWS) {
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
