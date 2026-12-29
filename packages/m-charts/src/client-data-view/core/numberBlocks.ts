import { BINARY_STEPS, UNARY_STEPS, type KernelTimes, type NumberKernel } from '../../plot-engine/core/rowKernels.js';
import { BLOCK_ROWS, BLOCK_WORDS, createRowReader, withNumber, type BlockReader, type BlockTest } from './columnScan.js';
import { compileDataExpression } from './expressions.js';
import { createNumberReader, getExactTimes, getKernelTimes, pickTimed, type ColumnCache, type ExactTimes } from './fieldAccess.js';
import type { ClientDataExpression, ClientDataField, ClientDataPredicate } from './types.js';

export interface NumberBlockContext {
  readonly cache: ColumnCache;
  readonly fields: Readonly<Record<string, ClientDataField>>;
  /** Compiles the condition of a branch. */
  compileBlocks(predicate: ClientDataPredicate): BlockTest;
  /** Compiles the same condition for single rows. */
  compileRows(predicate: ClientDataPredicate, fields: NumberBlockContext['fields']): (row: number) => boolean;
}

type Step = (count: number, a: Float64Array, b: Float64Array) => void;

/** Not a number for every value that is not finite. A finite value stays as it is. */
const finite = (value: number) => value * 0 + value;

const UNARY: Partial<Record<string, (value: number) => number>> = {
  abs: Math.abs, ceil: Math.ceil, exp: Math.exp, floor: Math.floor, log: Math.log, log10: Math.log10,
  negate: (value) => -value, round: Math.round, sqrt: Math.sqrt,
};

// One loop per operation, so that none of them calls a function for each row.
// A sum, a difference and a product with a missing value are missing as well.
const BINARY: Partial<Record<string, Step>> = {
  add(count, a, b) { for (let i = 0; i < count; i += 1) a[i]! += b[i]!; },
  divide(count, a, b) { for (let i = 0; i < count; i += 1) a[i]! /= finite(b[i]!); },
  max(count, a, b) { for (let i = 0; i < count; i += 1) a[i] = Math.max(finite(a[i]!), finite(b[i]!)); },
  min(count, a, b) { for (let i = 0; i < count; i += 1) a[i] = Math.min(finite(a[i]!), finite(b[i]!)); },
  modulo(count, a, b) { for (let i = 0; i < count; i += 1) a[i] = a[i]! % finite(b[i]!); },
  multiply(count, a, b) { for (let i = 0; i < count; i += 1) a[i]! *= b[i]!; },
  power(count, a, b) {
    // A missing value to the power of zero stays missing.
    for (let i = 0; i < count; i += 1) a[i] = a[i]! - a[i]! === 0 ? Math.pow(a[i]!, finite(b[i]!)) : NaN;
  },
  subtract(count, a, b) { for (let i = 0; i < count; i += 1) a[i]! -= b[i]!; },
};

/**
 * Calculates a numeric expression for whole blocks of rows. Missing values are
 * not finite. Returns null for an expression of another kind.
 */
export function compileNumberBlocks(expression: ClientDataExpression, context: NumberBlockContext): BlockReader | null {
  const { fields } = context;
  const { kind, read } = compileDataExpression(expression, fields, context.compileRows);
  if (kind !== 'numeric') return null;
  const compile = (part: ClientDataExpression) => compileNumberBlocks(part, context);
  if (expression.op === 'field') return createNumberReader(fields[expression.field]!);
  if (expression.op === 'literal') {
    const value = typeof expression.value === 'number' ? expression.value : NaN;
    return withNumber((_, count, out) => { out.fill(value, 0, count); }, { op: 'number', value });
  }
  if ('input' in expression) {
    const input = compile(expression.input);
    const step = UNARY[expression.op];
    if (input !== null && step !== undefined) {
      const kernelStep = UNARY_STEPS.find((name) => name === expression.op);
      return withNumber((start, count, out) => {
        input(start, count, out);
        for (let index = 0; index < count; index += 1) out[index] = step(finite(out[index]!));
      }, kernelStep && input.number && { number: input.number, op: kernelStep });
    }
  }
  if ('left' in expression && expression.op === 'subtract') {
    const elapsed = getElapsed(expression.right, expression.left, context);
    if (elapsed !== undefined) return withNumber(createRowReader(read), elapsed);
  }
  if ('left' in expression) {
    const left = compile(expression.left);
    const right = compile(expression.right);
    const step = BINARY[expression.op];
    if (left !== null && right !== null && step !== undefined) {
      const values = new Float64Array(BLOCK_ROWS);
      // A number for all rows stays where it is.
      const isLiteral = expression.right.op === 'literal';
      if (isLiteral) right(0, BLOCK_ROWS, values);
      const kernelStep = BINARY_STEPS.find((name) => name === expression.op);
      return withNumber((start, count, out) => {
        left(start, count, out);
        if (!isLiteral) right(start, count, values);
        step(count, out, values);
      }, kernelStep && left.number && right.number && { numbers: [left.number, right.number], op: kernelStep });
    }
  }
  if (expression.op === 'coalesce') {
    const args = expression.args.map(compile);
    if (args.every((arg) => arg !== null)) {
      const values = new Float64Array(BLOCK_ROWS);
      const numbers = args.map((arg) => arg.number);
      return withNumber((start, count, out) => {
        args[0]!(start, count, out);
        for (const arg of args.slice(1)) {
          arg(start, count, values);
          for (let index = 0; index < count; index += 1) if (out[index]! - out[index]! !== 0) out[index] = values[index]!;
        }
      }, numbers.reduce((first, second) => first && second && { numbers: [first, second], op: 'coalesce' }));
    }
  }
  if (expression.op === 'case') {
    const branches = expression.branches.map(({ value, when }) => ({ test: context.compileBlocks(when), value: compile(value) }));
    const fallback = compile(expression.fallback);
    if (fallback !== null && branches.every(({ value }) => value !== null)) {
      const values = new Float64Array(BLOCK_ROWS);
      const words = new Uint32Array(BLOCK_WORDS);
      const picked = branches.reduceRight<NumberKernel | undefined>((otherwise, { test, value }) =>
        otherwise && test.kernel && value!.number && { number: value!.number, op: 'pick', otherwise, rows: test.kernel }, fallback.number);
      return withNumber((start, count, out) => {
        fallback(start, count, out);
        // The first branch that matches wins, so it writes last.
        for (let branch = branches.length - 1; branch >= 0; branch -= 1) {
          const { test, value } = branches[branch]!;
          test(start, count, words, 0);
          value!(start, count, values);
          for (let index = 0; index < count; index += 1) {
            if ((words[index >>> 5]! >>> (index & 31) & 1) !== 0) out[index] = values[index]!;
          }
        }
      }, picked);
    }
  }
  return createRowReader(read);
}

/** The time between two columns, or undefined when no kernel can tell it. */
export function getElapsed(from: ClientDataExpression, to: ClientDataExpression, { cache, fields }: Pick<NumberBlockContext, 'cache' | 'fields'>): NumberKernel | undefined {
  const [first, second] = [from, to].map((part): KernelTimes & Partial<ExactTimes> | undefined => {
    const field = part.op === 'field' ? fields[part.field] : undefined;
    return field && (getKernelTimes(field) ?? getExactTimes(field, cache));
  });
  return first && second && [first, second].reduce(pickTimed, { op: 'elapsed', times: [first, second] });
}

/** The same with one mark for missing values, for comparisons with them. */
export function markMissing(read: BlockReader): BlockReader {
  return (start, count, out) => {
    read(start, count, out);
    for (let index = 0; index < count; index += 1) out[index] = finite(out[index]!);
  };
}
