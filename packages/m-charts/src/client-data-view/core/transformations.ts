import { KERNEL_ROWS } from '../../plot-engine/core/rowKernels.js';
import { sortRows } from '../../plot-engine/core/sortRows.js';
import { BLOCK_ROWS, createRowReader, isNumberArray, withNumber, type BlockReader } from './columnScan.js';
import { calculateCodes, type CodeContext } from './codeFormula.js';
import { compileDataExpression, datetimeBigInt, finiteNumeric } from './expressions.js';
import { createNumberReader, getColumnCodes, getTimeNumbers, type ColumnCache } from './fieldAccess.js';
import { createFieldReader, isFieldDecoded } from './fieldDecoding.js';
import {
  createFormulaColumn, createFormulaField, createValueColumn, createValueField, getFieldIdentity, getFormula, writeNumbers, type FormulaColumn, type ValueColumn,
} from './formulaColumn.js';
import { compileNumberBlocks } from './numberBlocks.js';
import { compareValues, compileBlockTest, requireField, type RowPredicateCompiler } from './predicates.js';
import { getRowMaskIndices, type RowMask } from './rowMask.js';
import type { ClientDataField, ClientDataTransformation, ClientDataValue } from './types.js';

type Fields = Readonly<Record<string, ClientDataField>>;
type Difference = Extract<ClientDataTransformation, { readonly op: 'difference' }>;

interface TransformationContext {
  readonly activeMask: RowMask;
  readonly cache: ColumnCache;
  readonly fields: Fields;
  /** Formulas of the last evaluation, and the ones of this one. */
  readonly formulas?: { readonly known: KnownFormulas; readonly used: KnownFormulas };
  readonly rowCount: number;
  readonly compileNested: RowPredicateCompiler;
}

/** By their definition, with the fields they read. */
export type KnownFormulas = Map<string, { readonly column: FormulaColumn | ValueColumn; readonly inputs: readonly object[] }>;

/** Calculates the active rows. All others have no value. */
export function evaluateTransformation(transformation: ClientDataTransformation, context: TransformationContext): ClientDataField {
  const { activeMask, cache, compileNested, fields, formulas, rowCount } = context;
  /** A filter does not change the column of a formula. */
  const reuse = <Column extends FormulaColumn | ValueColumn>(create: () => Column): Column => {
    const key = JSON.stringify(transformation);
    const inputs = findFields(transformation).map((name) => getFieldIdentity(requireField(fields, name)));
    const known = formulas?.known.get(key);
    const column = known?.inputs.length === inputs.length && known.inputs.every((input, index) => input === inputs[index])
      ? known.column as Column : create();
    formulas?.used.set(key, { column, inputs });
    return column;
  };
  /** `readRow` gives the value of a single row. */
  const calculate = (read: BlockReader, readRow: (row: number) => ClientDataValue): ClientDataField => {
    const { number } = read;
    return number === undefined || rowCount < KERNEL_ROWS ? { kind: 'numeric', values: writeNumbers(read, number, activeMask, rowCount) }
      : createFormulaField(reuse(() => createFormulaColumn(read, number, rowCount)), activeMask, readRow);
  };
  if (transformation.op === 'calculate') {
    const { expression } = transformation;
    const blocks: CodeContext = {
      cache, compileBlocks: (predicate) => compileBlockTest(predicate, fields, compileNested, cache), compileRows: compileNested, fields, rowCount,
    };
    const readNumbers = compileNumberBlocks(expression, blocks);
    const { kind, read } = compileDataExpression(expression, fields, compileNested);
    if (readNumbers !== null) return calculate(readNumbers, read);
    if (rowCount >= KERNEL_ROWS) {
      const column = reuse(() => createValueColumn(kind, rowCount, kind === 'datetime-ns' ? null : calculateCodes(expression, blocks), read));
      return createValueField(column, activeMask);
    }
    const values = new Array<ClientDataValue>(rowCount).fill(null);
    for (const row of getRowMaskIndices(activeMask)) values[row] = read(row);
    return { kind, values };
  }
  const input = requireField(fields, transformation.input);
  if (input.kind !== 'numeric' && input.kind !== 'datetime-ns') {
    throw new TypeError(
      `Client transformation "${transformation.id}" requires a numeric or datetime input.`,
    );
  }
  if (transformation.op === 'difference') return calculateDifferences(transformation, input, context);
  const { factor, offset } = transformation;
  const read = input.kind === 'numeric' ? createNumberReader(input) : createEpochReader(input);
  const readInput = createFieldReader(input);
  return calculate(withNumber((start, count, out) => {
    read(start, count, out);
    for (let index = 0; index < count; index += 1) out[index] = out[index]! * factor + offset;
  }, read.number && {
    numbers: [{ numbers: [read.number, { op: 'number', value: factor }], op: 'multiply' }, { op: 'number', value: offset }], op: 'add',
  }), (row) => {
    const value = input.kind === 'numeric' ? finiteNumeric(readInput(row)) : datetimeBigInt(readInput(row));
    return value === null ? null : finiteNumeric(Number(value) * factor + offset);
  });
}

/** All fields that a definition names. */
export function findFields(definition: unknown): string[] {
  if (Array.isArray(definition)) return definition.flatMap(findFields);
  if (definition === null || typeof definition !== 'object') return [];
  return Object.entries(definition).flatMap(([key, value]: [string, unknown]) =>
    typeof value !== 'string' ? findFields(value) : FIELD_KEYS.has(key) ? [value] : []);
}

const FIELD_KEYS: ReadonlySet<string> = new Set(['field', 'input', 'xField', 'yField']);

const HIGH = 2 ** 32;

/** Nanoseconds since 1970, rounded once to the closest number as a conversion of the exact time is. */
function createEpochReader(field: ClientDataField): BlockReader {
  if (isFieldDecoded(field) || field.values instanceof BigInt64Array) return createNumberReader(field);
  const readRow = createFieldReader(field);
  return getTimeNumbers(field)?.read ?? createRowReader((row) => datetimeBigInt(readRow(row)));
}

/** The lower and the upper half of every time in a column of 64 bit integers. */
function getEpochHalves(field: ClientDataField): Int32Array | null {
  if (isFieldDecoded(field) || !(field.values instanceof BigInt64Array)) return null;
  const { buffer, byteOffset, length } = field.values;
  return new Int32Array(buffer, byteOffset, length * 2);
}

function calculateDifferences(
  { direction, missingValue, orderBy, partitionBy = [] }: Difference, input: ClientDataField, context: TransformationContext,
): ClientDataField {
  const { activeMask, fields, rowCount } = context;
  const partitions = partitionBy.map((key) => requireField(fields, key));
  const order = orderBy === undefined ? null : requireField(fields, orderBy);
  const { isSamePartition, rows } = orderRows(partitions, order, context);
  const subtract = createSubtraction(input, rowCount);
  const missing = missingValue === 'zero' ? 0 : NaN;
  const values = new Float64Array(rowCount).fill(NaN);
  let previous = -1;
  const visit = (row: number) => {
    const isPair = previous >= 0 && isSamePartition(previous, row);
    const difference = isPair ? subtract(row, previous) : NaN;
    const result = difference - difference === 0 ? difference : missing;
    if (direction === 'backward') values[row] = result;
    else {
      values[row] = missing;
      if (previous >= 0) values[previous] = result;
    }
    previous = row;
  };
  if (rows !== null) for (let index = 0; index < rows.length; index += 1) visit(rows[index]!);
  else {
    for (let word = 0; word < activeMask.length; word += 1) {
      for (let bits = activeMask[word]!; bits !== 0; bits &= bits - 1) visit(word * 32 + 31 - Math.clz32(bits & -bits));
    }
  }
  return { kind: 'numeric', values };
}

/** The value of one row less the value of another, or NaN when one of them has none. */
function createSubtraction(input: ClientDataField, rowCount: number): (row: number, other: number) => number {
  if (input.kind === 'numeric') {
    const numbers = getNumbers(input, createNumberReader(input), rowCount);
    return (row, other) => numbers[row]! - numbers[other]!;
  }
  const times = getTimeNumbers(input);
  if (times !== null) {
    const numbers = getNumbers(input, times.read, rowCount);
    return (row, other) => numbers[row]! - numbers[other]!;
  }
  const halves = getEpochHalves(input);
  if (halves !== null) {
    return (row, other) => (halves[row * 2 + 1]! - halves[other * 2 + 1]!) * HIGH + ((halves[row * 2]! >>> 0) - (halves[other * 2]! >>> 0));
  }
  const read = createFieldReader(input);
  return (row, other) => {
    const time = datetimeBigInt(read(row));
    const otherTime = datetimeBigInt(read(other));
    return time === null || otherTime === null ? NaN : Number(time - otherTime);
  };
}

/** The whole column as numbers. Copies only what is no such column yet. */
function getNumbers(field: ClientDataField, read: BlockReader, rowCount: number): ArrayLike<number> {
  const formula = getFormula(field);
  if (formula !== undefined) return formula.column.getValues();
  if (field.kind === 'numeric' && !isFieldDecoded(field) && isNumberArray(field.values)) return field.values;
  const numbers = new Float64Array(rowCount);
  for (let start = 0; start < rowCount; start += BLOCK_ROWS) {
    const end = Math.min(rowCount, start + BLOCK_ROWS);
    read(start, end - start, numbers.subarray(start, end));
  }
  return numbers;
}

interface OrderedRows {
  /** Null for the active rows as they are. */
  readonly rows: Uint32Array | null;
  isSamePartition(row: number, other: number): boolean;
}

function orderRows(partitions: readonly ClientDataField[], order: ClientDataField | null, context: TransformationContext): OrderedRows {
  if (partitions.length === 0 && order === null) return { isSamePartition: () => true, rows: null };
  const active = getRowMaskIndices(context.activeMask);
  const partitionKeys = partitions.map((field) => createSortKey(field, active, context));
  const keys = order === null ? partitionKeys : [...partitionKeys, createSortKey(order, active, context)];
  if (keys.some((key) => key === null)) return orderMixedRows(partitions, order, active);
  const isSamePartition = (row: number, other: number) => {
    for (const key of partitionKeys) if (key![row] !== key![other]) return false;
    return true;
  };
  if (isInOrder(active, keys as readonly ArrayLike<number>[])) return { isSamePartition, rows: null };
  const rows = active.slice();
  // Every sort keeps the order of equal rows, so the last key comes first.
  for (let index = keys.length - 1; index >= 0; index -= 1) sortRows(rows, keys[index]!);
  return { isSamePartition, rows };
}

function isInOrder(rows: Uint32Array, keys: readonly ArrayLike<number>[]): boolean {
  for (let index = 1; index < rows.length; index += 1) {
    for (const key of keys) {
      const value = key[rows[index]!]!;
      const previous = key[rows[index - 1]!]!;
      if (value < previous) return false;
      if (value > previous) break;
    }
  }
  return true;
}

/** Numbers in the order of the values, or null for a column that has rows without a value. */
function createSortKey(
  field: ClientDataField, active: Uint32Array, { cache, rowCount }: TransformationContext,
): ArrayLike<number> | null {
  if (field.kind === 'numeric' || field.kind === 'datetime-ns') {
    const read = field.kind === 'numeric' ? createNumberReader(field) : getTimeNumbers(field)?.read;
    const numbers = read === undefined ? createEpochKey(field, rowCount) : getNumbers(field, read, rowCount);
    if (numbers === null) return null;
    for (let index = 0; index < active.length; index += 1) if (!Number.isFinite(numbers[active[index]!])) return null;
    return numbers;
  }
  const codes = getColumnCodes(field, cache);
  // The order of booleans next to other values depends on which ones meet.
  if (codes === null || (field.kind === 'boolean' && codes.values.some((value) => typeof value !== 'boolean'))) return null;
  const compare = (code: number, other: number) => compareValues(codes.values[code], codes.values[other], field.kind);
  const sorted = [...codes.values.keys()].sort(compare);
  const ranks = new Uint16Array(sorted.length);
  // Several codes can stand for the same value.
  for (let index = 1, rank = 0; index < sorted.length; index += 1) {
    if (compare(sorted[index - 1]!, sorted[index]!) !== 0) rank += 1;
    ranks[sorted[index]!] = rank;
  }
  return codes.codes.map((code) => ranks[code]!) as Uint16Array;
}

/** Times next to the first one, or null when they are too far apart for a number to tell all of them. */
function createEpochKey(field: ClientDataField, rowCount: number): Float64Array | null {
  const halves = getEpochHalves(field);
  if (halves === null) return null;
  const numbers = new Float64Array(rowCount);
  for (let row = 0; row < rowCount; row += 1) {
    const number = (halves[row * 2 + 1]! - halves[1]!) * HIGH + ((halves[row * 2]! >>> 0) - (halves[0]! >>> 0));
    if (Math.abs(number) > Number.MAX_SAFE_INTEGER) return null;
    numbers[row] = number;
  }
  return numbers;
}

/** Compares row by row, for columns in which some rows have no value. */
function orderMixedRows(partitions: readonly ClientDataField[], order: ClientDataField | null, active: Uint32Array): OrderedRows {
  const columns = [...partitions, ...(order === null ? [] : [order])].map((field) => {
    const read = createFieldReader(field);
    return (row: number, other: number) => compareValues(read(row), read(other), field.kind);
  });
  const compareRows = (row: number, other: number) => {
    for (const compare of columns) {
      const result = compare(row, other);
      if (result !== 0) return result;
    }
    return row - other;
  };
  let rows: Uint32Array | null = null;
  for (let index = 1; index < active.length && rows === null; index += 1) {
    if (compareRows(active[index - 1]!, active[index]!) > 0) rows = active.slice().sort(compareRows);
  }
  return {
    isSamePartition: (row, other) => columns.slice(0, partitions.length).every((compare) => compare(row, other) === 0),
    rows,
  };
}
