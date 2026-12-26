import { extendColumn } from '../../plot-engine/core/growingColumn.js';
import { createArrayLike } from '../../plot-engine/core/rowKernelThreads.js';
import { writeRows, type NumberKernel, type RowKernel } from '../../plot-engine/core/rowKernels.js';
import { BLOCK_ROWS, isBlockEmpty, withNumber, type BlockReader } from './columnScan.js';
import { setFieldDecoding } from './fieldDecoding.js';
import { getRowMaskCount, type RowMask } from './rowMask.js';
import type { ClientDataField, ClientDataValue } from './types.js';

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

interface Formula {
  readonly activeMask: RowMask;
  readonly column: FormulaColumn;
  /** The values of the active rows, once something has read them. */
  readonly written: Float64Array | undefined;
}

const formulas = new WeakMap<ClientDataField, Formula>();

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
    decode: (value) => value, hasOwnTimes: false, length, numbers: { convert: Number, isFalling: false, read, result: read },
    // As in an array of numbers.
    readSource: (row) => readRow(row) ?? Number.NaN,
    // Stands for the values, which nothing should read just to compare them.
    source: { length }, sourceNumbers: undefined,
  });
  formulas.set(field, { activeMask, column, get written() { return written; } });
  return field;
}

/** The formula behind a field and the rows that it has values for. */
export function getFormula(field: ClientDataField): Formula | undefined {
  return formulas.get(field);
}

/** Stays the same as long as the values of a row do. */
export function getFieldIdentity(field: ClientDataField): object {
  return formulas.get(field)?.column ?? field;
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
