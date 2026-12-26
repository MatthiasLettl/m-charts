import { extendColumn } from '../../plot-engine/core/growingColumn.js';
import { createSharedArray } from '../../plot-engine/core/rowKernelThreads.js';
import { KERNEL_ROWS, writeRows, type NumberKernel } from '../../plot-engine/core/rowKernels.js';
import { createRowwiseTest, withKernel, type BlockTest } from './columnScan.js';
import { compileDataExpression } from './expressions.js';
import { getColumnCodes, getUsedValues, type ColumnCache, type ColumnCodes } from './fieldAccess.js';
import type { NumberBlockContext } from './numberBlocks.js';
import { compilePredicate } from './predicates.js';
import { findFields } from './transformations.js';
import type { ClientDataExpression, ClientDataField, ClientDataPredicate, ClientDataValue } from './types.js';

/**
 * Formulas with texts and conditions. Their columns have few different values,
 * so a formula has few different results as well. It is calculated once for each
 * combination of its inputs, and each row looks its result up.
 */

/** More combinations than this have no codes. */
const MAX_COMBINATIONS = 0x1_0000;

/** What a result depends on: the value of a field, or whether a row passes a condition. */
interface Input {
  /** The place of the value in `values`. */
  readonly number: NumberKernel;
  readonly values: readonly ClientDataValue[];
}

/** One row for each combination of inputs. */
interface Combinations extends Pick<NumberBlockContext, 'compileRows' | 'fields'> {
  readonly count: number;
  /** The number of the combination that a row has. */
  readonly number: NumberKernel;
  /** The codes of the only field that the result depends on. */
  readonly only?: ColumnCodes;
}

/** @internal */
export type CodeContext = NumberBlockContext & { readonly cache: ColumnCache; readonly rowCount: number };

/** Null when the results have to be calculated row by row. `known` has the results of the first rows. */
export function calculateCodes(expression: ClientDataExpression, context: CodeContext, known?: ColumnCodes | null): ColumnCodes | null {
  const combinations = combine(findParts(expression), context);
  if (combinations === null) return null;
  const { compileRows, count, fields, number, only } = combinations;
  const { kind, read } = compileDataExpression(expression, fields, compileRows);
  // The codes of an answer are zero and one, as in a column of numbers.
  const places = new Map<ClientDataValue, number>(known ? known.values.map((value, place) => [value, place]) : kind === 'boolean' ? [[false, 0], [true, 1]] : []);
  const table = Float64Array.from({ length: count }, (_, combination) => {
    const value = read(combination) ?? null;
    const place = places.get(value) ?? places.size;
    places.set(value, place);
    return place;
  });
  const values = [...places.keys()];
  // Each value of the field has a result of its own.
  if (only !== undefined && kind !== 'boolean' && values.length === count && table.every((place, code) => place === code)) return { codes: only.codes, values };
  const Type = values.length <= 256 ? Uint8Array : Uint16Array;
  const { rowCount } = context;
  const isKnown = known?.codes instanceof Type;
  const from = isKnown ? known.codes.length - known.codes.length % 32 : 0;
  const codes = isKnown ? extendColumn(known.codes, rowCount, from) : createSharedArray<Uint8Array | Uint16Array>(Type, rowCount);
  return writeRows({ codes: Type, number: { number, op: 'lookup', table }, rows: { op: 'all' } }, rowCount, codes, from) && { codes, values };
}

/** The rows where two results compare like this, or null when they have to be calculated row by row. */
export function compileCodeTest(predicate: Extract<ClientDataPredicate, { readonly op: 'compare' }>, context: CodeContext): BlockTest | null {
  const [left, right] = [predicate.left, predicate.right].map(findParts) as [Parts, Parts];
  const combinations = combine({ conditions: [...left.conditions, ...right.conditions], names: [...left.names, ...right.names] }, context);
  if (combinations === null) return null;
  const { compileRows, count, fields, number } = combinations;
  const matches = compilePredicate(predicate, fields, compileRows);
  const table = Float64Array.from({ length: count }, (_, combination) => Number(matches(combination)));
  return withKernel(
    createRowwiseTest(compilePredicate(predicate, context.fields, context.compileRows)),
    { max: 1, min: 1, number: { number, op: 'lookup', table }, op: 'between' },
  );
}

interface Parts {
  readonly conditions: readonly ClientDataPredicate[];
  /** Fields whose values are part of the result. */
  readonly names: readonly string[];
}

function findParts(expression: ClientDataExpression): Parts {
  if (expression.op === 'field') return { conditions: [], names: [expression.field] };
  if (expression.op === 'literal') return { conditions: [], names: [] };
  const parts = (expression.op === 'case' ? [...expression.branches.map(({ value }) => value), expression.fallback]
    : 'args' in expression ? expression.args : 'input' in expression ? [expression.input] : [expression.left, expression.right]).map(findParts);
  const own = expression.op === 'case' ? expression.branches.map(({ when }) => when) : [];
  return { conditions: [...own, ...parts.flatMap(({ conditions }) => conditions)], names: parts.flatMap(({ names }) => names) };
}

function combine({ conditions, names }: Parts, context: CodeContext): Combinations | null {
  const { cache, compileBlocks, compileRows, fields, rowCount } = context;
  if (rowCount < KERNEL_ROWS) return null;
  const known = new Set(names);
  const inputs = new Map<ClientDataPredicate | string, Input>();
  let count = 1;
  let only: ColumnCodes | undefined;
  for (const name of known) {
    only = getColumnCodes(fields[name]!, cache) ?? undefined;
    const input = only && readCodes(only);
    if (input === undefined || (count *= input.values.length) > MAX_COMBINATIONS) return null;
    inputs.set(name, input);
  }
  for (const condition of conditions) {
    // The value of the fields tells the answer already.
    if (inputs.has(condition) || findFields(condition).every((name) => known.has(name))) continue;
    const { kernel } = compileBlocks(condition);
    if (kernel === undefined || (count *= 2) > MAX_COMBINATIONS) return null;
    inputs.set(condition, { number: { number: { op: 'number', value: 1 }, op: 'pick', otherwise: { op: 'number', value: 0 }, rows: kernel }, values: [false, true] });
  }
  let step = 1;
  let number: NumberKernel | undefined;
  const combined: Record<string, ClientDataField> = { ...fields };
  const answers = new Map<ClientDataPredicate, ArrayLike<ClientDataValue>>();
  for (const [key, input] of inputs) {
    const { length } = input.values;
    const size = step;
    const values = Array.from({ length: count }, (_, combination) => input.values[Math.floor(combination / size) % length]!);
    if (typeof key === 'string') combined[key] = { kind: fields[key]!.kind, values };
    else answers.set(key, values);
    const part: NumberKernel = size === 1 ? input.number : { numbers: [input.number, { op: 'number', value: size }], op: 'multiply' };
    number = number === undefined ? part : { numbers: [number, part], op: 'add' };
    step *= length;
  }
  return {
    compileRows: (predicate, own) => {
      const values = answers.get(predicate);
      return values === undefined ? compileRows(predicate, own) : (combination) => values[combination] === true;
    },
    count, fields: combined, number: number ?? { op: 'number', value: 0 }, only: inputs.size === 1 ? only : undefined,
  };
}

const readCodes = (column: ColumnCodes): Input => ({ number: { op: 'column', values: column.codes }, values: getUsedValues(column) });
