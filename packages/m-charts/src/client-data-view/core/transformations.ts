import { extendList } from '../../plot-engine/core/growingColumn.js';
import { KERNEL_ROWS } from '../../plot-engine/core/rowKernels.js';
import { createRowReader, withNumber, type BlockReader } from './columnScan.js';
import { calculateCodes, type CodeContext } from './codeFormula.js';
import { calculateDifferences } from './differences.js';
import { compileDataExpression, datetimeBigInt, finiteNumeric } from './expressions.js';
import { createNumberReader, getTimeNumbers, type ColumnCache } from './fieldAccess.js';
import { createFieldReader, getFieldLength, isFieldDecoded } from './fieldDecoding.js';
import {
  createFormulaColumn, createFormulaField, createValueColumn, createValueField, getFieldIdentity, getFormula, getValueFormula, writeNumbers, type FormulaColumn, type ValueColumn,
} from './formulaColumn.js';
import { compileNumberBlocks } from './numberBlocks.js';
import { compileBlockTest, requireField, type RowPredicateCompiler } from './predicates.js';
import { isRowMarked, type RowMask } from './rowMask.js';
import type { ClientDataField, ClientDataTransformation, ClientDataValue } from './types.js';

type Fields = Readonly<Record<string, ClientDataField>>;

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

/** Calculates the active rows. All others have no value. `known` is the result for the first rows, which have not changed. */
export function evaluateTransformation(
  transformation: ClientDataTransformation, context: TransformationContext, known?: ClientDataField,
): ClientDataField {
  const { activeMask, cache, compileNested, fields, formulas, rowCount } = context;
  /** A filter does not change the column of a formula. */
  const reuse = <Column extends FormulaColumn | ValueColumn>(create: () => Column): Column => {
    const key = JSON.stringify(transformation);
    const inputs = findFields(transformation).map((name) => getFieldIdentity(requireField(fields, name)));
    const last = formulas?.known.get(key);
    const column = last?.inputs.length === inputs.length && last.inputs.every((input, index) => input === inputs[index])
      ? last.column as Column : create();
    formulas?.used.set(key, { column, inputs });
    return column;
  };
  /** `readRow` gives the value of a single row. */
  const calculate = (read: BlockReader, readRow: (row: number) => ClientDataValue): ClientDataField => {
    const { number } = read;
    const knownColumn = known && getFormula(known)?.column;
    if (number === undefined || rowCount < KERNEL_ROWS) {
      const first = knownColumn === undefined ? known?.values as Float64Array | undefined : undefined;
      return { kind: 'numeric', values: writeNumbers(read, number, activeMask, rowCount, first) };
    }
    return createFormulaField(reuse(() => createFormulaColumn(read, number, rowCount, knownColumn)), activeMask, readRow, known);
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
      const knownColumn = known && getValueFormula(known)?.column;
      const column = reuse(() => createValueColumn(
        kind, rowCount, kind === 'datetime-ns' ? null : calculateCodes(expression, blocks, knownColumn?.codes), read, knownColumn,
      ));
      return createValueField(column, activeMask, known);
    }
    const from = known === undefined ? 0 : getFieldLength(known);
    const values = new Array<ClientDataValue>(rowCount - from).fill(null);
    for (let row = from; row < rowCount; row += 1) if (isRowMarked(activeMask, row)) values[row - from] = read(row);
    return { kind, values: known === undefined ? values : extendList(known.values, values) };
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

/** Nanoseconds since 1970, rounded once to the closest number as a conversion of the exact time is. */
function createEpochReader(field: ClientDataField): BlockReader {
  if (isFieldDecoded(field) || field.values instanceof BigInt64Array) return createNumberReader(field);
  const readRow = createFieldReader(field);
  return getTimeNumbers(field)?.read ?? createRowReader((row) => datetimeBigInt(readRow(row)));
}
