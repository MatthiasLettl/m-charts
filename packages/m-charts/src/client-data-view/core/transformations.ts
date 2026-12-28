import { extendList } from '../../plot-engine/core/growingColumn.js';
import { KERNEL_ROWS } from '../../plot-engine/core/rowKernels.js';
import { createRowReader, withNumber, type BlockReader } from './columnScan.js';
import { calculateCodes, type CodeContext } from './codeFormula.js';
import { calculateDifferences } from './differences.js';
import { compileDataExpression, datetimeBigInt, finiteNumeric, type CompiledExpression } from './expressions.js';
import { createNumberReader, getExactTimes, getTimeNumbers, pickTimed, type ColumnCache } from './fieldAccess.js';
import { createFieldReader, getFieldDecoding, getFieldLength, isFieldDecoded } from './fieldDecoding.js';
import {
  createFormulaColumn, createFormulaField, createValueColumn, createValueField, getFieldIdentity, getFormula, getValueFormula, writeNumbers, type FormulaColumn, type ValueColumn,
} from './formulaColumn.js';
import { compileNumberBlocks } from './numberBlocks.js';
import { compileBlockTest, requireField, type RowPredicateCompiler } from './predicates.js';
import { isRowMarked, type RowMask } from './rowMask.js';
import type { ClientDataField, ClientDataTransformation, ClientDataValue } from './types.js';

type Fields = Readonly<Record<string, ClientDataField>>;
type CalculateTransformation = Extract<ClientDataTransformation, { readonly op: 'calculate' }>;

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

/** A filter does not change the column of a formula. */
function reuseColumn<Column extends FormulaColumn | ValueColumn>(
  transformation: ClientDataTransformation, { fields, formulas, rowCount }: TransformationContext, create: () => Column,
): Column {
  const key = JSON.stringify(transformation);
  const inputs = findFields(transformation).map((name) => getFieldIdentity(requireField(fields, name)));
  const last = formulas?.known.get(key);
  const column = last?.column.length === rowCount && last.inputs.length === inputs.length && last.inputs.every((input, index) => input === inputs[index])
    ? last.column as Column : create();
  formulas?.used.set(key, { column, inputs });
  return column;
}

/** `readRow` gives the value of a single row. */
function createNumbers(
  read: BlockReader, readRow: (row: number) => ClientDataValue, transformation: ClientDataTransformation, context: TransformationContext, known?: ClientDataField,
): ClientDataField {
  const { activeMask, rowCount } = context;
  const { number } = read;
  const knownColumn = known && getFormula(known)?.column;
  if (number === undefined || rowCount < KERNEL_ROWS) {
    const first = knownColumn === undefined ? known?.values as Float64Array | undefined : undefined;
    return { kind: 'numeric', values: writeNumbers(read, number, activeMask, rowCount, first) };
  }
  return createFormulaField(reuseColumn(transformation, context, () => createFormulaColumn(read, number, rowCount, knownColumn)), activeMask, readRow, known);
}

/** The same for other values, or a list of them for a few rows. */
function createValues(
  { kind, read }: CompiledExpression, blocks: CodeContext, transformation: CalculateTransformation, context: TransformationContext, known?: ClientDataField,
): ClientDataField {
  const { activeMask, rowCount } = context;
  if (rowCount >= KERNEL_ROWS) {
    const knownColumn = known && getValueFormula(known)?.column;
    const column = reuseColumn(transformation, context, () => createValueColumn(
      kind, rowCount, kind === 'datetime-ns' ? null : calculateCodes(transformation.expression, blocks, knownColumn?.codes), read, knownColumn,
    ));
    return createValueField(column, activeMask, known);
  }
  const from = known === undefined ? 0 : getFieldLength(known);
  const values = new Array<ClientDataValue>(rowCount - from).fill(null);
  for (let row = from; row < rowCount; row += 1) if (isRowMarked(activeMask, row)) values[row - from] = read(row);
  return { kind, values: known === undefined ? values : extendList(known.values, values) };
}

/**
 * Calculates the active rows. All others have no value. `known` is the result for the first rows, which have not changed.
 * Fields keep the functions of this scope, so none of these may mention `known` or `context`: each field would keep the one before it.
 */
export function evaluateTransformation(
  transformation: ClientDataTransformation, context: TransformationContext, known?: ClientDataField,
): ClientDataField {
  const { activeMask, cache, compileNested, fields, rowCount } = context;
  if (transformation.op === 'calculate') {
    const { expression } = transformation;
    const blocks: CodeContext = {
      cache, compileBlocks: (predicate) => compileBlockTest(predicate, fields, compileNested, cache), compileRows: compileNested, fields, rowCount,
    };
    const readNumbers = compileNumberBlocks(expression, blocks);
    const compiled = compileDataExpression(expression, fields, compileNested);
    return readNumbers === null ? createValues(compiled, blocks, transformation, context, known)
      : createNumbers(readNumbers, compiled.read, transformation, context, known);
  }
  const input = requireField(fields, transformation.input);
  if (input.kind !== 'numeric' && input.kind !== 'datetime-ns') {
    throw new TypeError(
      `Client transformation "${transformation.id}" requires a numeric or datetime input.`,
    );
  }
  if (transformation.op === 'difference') {
    const [order, ...parts] = [transformation.orderBy, ...transformation.partitionBy ?? []].map((name) => name === undefined ? undefined : requireField(fields, name));
    return { kind: 'numeric', values: calculateDifferences(
      { ...transformation, input, order, parts: parts as ClientDataField[] }, activeMask, cache, rowCount, known?.values as Float64Array | undefined,
    ) };
  }
  const { factor, offset } = transformation;
  const read = input.kind === 'numeric' ? createNumberReader(input) : createEpochReader(input, cache);
  const readInput = createFieldReader(input);
  return createNumbers(withNumber((start, count, out) => {
    read(start, count, out);
    for (let index = 0; index < count; index += 1) out[index] = out[index]! * factor + offset;
  }, read.number && {
    numbers: [{ numbers: [read.number, { op: 'number', value: factor }], op: 'multiply' }, { op: 'number', value: offset }], op: 'add',
  }), (row) => {
    const value = input.kind === 'numeric' ? finiteNumeric(readInput(row)) : datetimeBigInt(readInput(row));
    return value === null ? null : finiteNumeric(Number(value) * factor + offset);
  }, transformation, context, known);
}

/** All fields that a definition names. */
export function findFields(definition: unknown): string[] {
  if (Array.isArray(definition)) return definition.flatMap(findFields);
  if (definition === null || typeof definition !== 'object') return [];
  return Object.entries(definition).flatMap(([key, value]: [string, unknown]) =>
    key === 'partitionBy' ? value as string[] | undefined ?? [] : typeof value !== 'string' ? findFields(value) : FIELD_KEYS.has(key) ? [value] : []);
}

const FIELD_KEYS: ReadonlySet<string> = new Set(['field', 'input', 'orderBy', 'xField', 'yField']);

/** Nanoseconds since 1970, rounded once to the closest number as a conversion of the exact time is. */
function createEpochReader(field: ClientDataField, cache: ColumnCache): BlockReader {
  const readRow = createFieldReader(field);
  const times = getTimeNumbers(field) === null ? getExactTimes(field, cache) : undefined;
  if (times !== undefined) return withNumber(createRowReader((row) => datetimeBigInt(readRow(row))), pickTimed({ op: 'column', values: times.epochs }, times));
  if (getFieldDecoding(field)?.numbers || !isFieldDecoded(field) && field.values instanceof BigInt64Array) return createNumberReader(field);
  return getTimeNumbers(field)?.read ?? createRowReader((row) => datetimeBigInt(readRow(row)));
}
