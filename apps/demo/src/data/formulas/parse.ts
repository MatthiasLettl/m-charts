import type { ClientDataExpression, ClientDataPredicate, ClientDataScalar } from '@matthiaslettl/m-charts';

/** The names that a formula can use, in lower case. */
export interface FormulaScope {
  /** Values that are the same for all rows, such as sliders. */
  readonly constants: ReadonlyMap<string, number>;
  /** Columns by the name that people type. */
  readonly fields: ReadonlyMap<string, string>;
  /** From where to where the values of a column reach. */
  readonly ranges: ReadonlyMap<string, { readonly max: number; readonly min: number }>;
}

export const FORMULA_PROBLEMS = {
  call: '{$name} needs {$count} values.',
  column: '{$name} needs a column of the data.',
  end: 'The formula is not finished.',
  long: 'The formula is too long.',
  name: 'There is no column or function called {$name}.',
  number: 'This has to be a number, not a condition.',
  result: 'A calculation without columns has no result, such as {$name}.',
  sign: 'Something is missing before {$name}.',
  taken: 'A column cannot be called {$name}.',
  test: 'This has to be a condition, such as {$name}.',
} as const;
export class FormulaError extends Error {
  readonly problem: keyof typeof FORMULA_PROBLEMS;
  readonly values: { readonly count: string; readonly name: string };
  constructor(problem: keyof typeof FORMULA_PROBLEMS, name = '', count = 0) {
    super(`${problem}: ${name}`);
    this.problem = problem;
    this.values = { count: String(count), name };
  }
}

type Value = { readonly number: ClientDataExpression } | { readonly test: ClientDataPredicate };
type Token = { readonly text: string; readonly type: 'name' | 'number' | 'sign' | 'text' };
type BinaryOp = 'add' | 'divide' | 'max' | 'min' | 'multiply' | 'power' | 'subtract';
type UnaryOp = 'abs' | 'ceil' | 'exp' | 'floor' | 'log' | 'log10' | 'round' | 'sqrt';

const TOKEN = /\s*(?:(?<number>(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)|(?<name>[a-z_]\w*)|"(?<double>[^"]*)"|'(?<single>[^']*)'|(?<sign><=|>=|!=|<>|==|\S))/giuy;
const COMPARISONS = { '!=': 'ne', '<': 'lt', '<=': 'lte', '<>': 'ne', '=': 'eq', '==': 'eq', '>': 'gt', '>=': 'gte' } as const;
const MIRRORED = { eq: 'eq', gt: 'lt', gte: 'lte', lt: 'gt', lte: 'gte', ne: 'ne' } as const;
const UNARY: readonly string[] = ['abs', 'ceil', 'exp', 'floor', 'log', 'log10', 'round', 'sqrt'] satisfies UnaryOp[];
/** What a formula can call, for the help below it. */
export const FORMULA_FUNCTIONS = ['share', 'wave', 'if', 'min', 'max', 'mix', ...UNARY, 'contains'];
const WORDS = ['and', 'not', 'or', ...FORMULA_FUNCTIONS];
export const canBeName = (text: string, { constants }: Pick<FormulaScope, 'constants'>) =>
  /^[a-z_]\w*$/iu.test(text) && !WORDS.includes(text.toLowerCase()) && !constants.has(text.toLowerCase());

/** Steps of a formula. Some functions use their input twice, so a few letters can stand for millions. */
const MAX_STEPS = 500;
function countSteps(part: unknown, known = new Map<object, number>()): number {
  if (typeof part !== 'object' || part === null) return 0;
  let steps = known.get(part);
  if (steps === undefined) {
    steps = Object.values(part).reduce<number>((sum, value) => sum + countSteps(value, known), 'op' in part ? 1 : 0);
    known.set(part, steps);
  }
  return steps;
}

function literal(value: ClientDataScalar): ClientDataExpression {
  if (typeof value === 'number' && !Number.isFinite(value)) throw new FormulaError('result', '1 / 0');
  return { op: 'literal', value };
}
const readLiteral = (expression: ClientDataExpression) => (expression.op === 'literal' && typeof expression.value === 'number' ? expression.value : null);

const NEUTRAL: Partial<Record<BinaryOp, number>> = { add: 0, divide: 1, multiply: 1, power: 1, subtract: 0 };
/** Factors that never round, like the ones divided by them. */
function isPowerOfTwo(value: number): boolean {
  const size = Math.abs(value);
  return size > 0 && size < Infinity && 2 ** Math.round(Math.log2(size)) === size;
}
/**
 * Works constants out at once, so that sliders cost no time per row. Charts are only quick with formulas of up to 64 steps.
 * Every result stays the same to its last digit, as people compare them: 49 / 49 is 1, but 49 times 1 / 49 is not.
 */
export function binary(op: BinaryOp, left: ClientDataExpression, right: ClientDataExpression): ClientDataExpression {
  const [a, b] = [readLiteral(left), readLiteral(right)];
  if (a !== null && b !== null) {
    return literal({ add: a + b, divide: a / b, max: Math.max(a, b), min: Math.min(a, b), multiply: a * b, power: a ** b, subtract: a - b }[op]);
  }
  if (b === null) return a !== null && (op === 'add' || op === 'multiply') ? binary(op, right, left) : { left, op, right };
  if (b === NEUTRAL[op]) return left;
  if (op === 'divide' && isPowerOfTwo(b) && isPowerOfTwo(1 / b)) return binary('multiply', left, literal(1 / b));
  if (op === 'multiply' && left.op === op) {
    const factor = readLiteral(left.right);
    if (factor !== null && (isPowerOfTwo(factor) || isPowerOfTwo(b)) && factor * b / b === factor) return binary(op, left.left, literal(factor * b));
  }
  if (op === 'subtract') return binary('add', left, literal(-b));
  return { left, op, right };
}
export function unary(op: UnaryOp, input: ClientDataExpression): ClientDataExpression {
  const value = readLiteral(input);
  return value === null ? { input, op } : literal(Math[op](value));
}
/** Never negative, unlike the remainder in JavaScript, and three times as fast. */
const modulo = (left: ClientDataExpression, right: ClientDataExpression) =>
  binary('subtract', left, binary('multiply', right, unary('floor', binary('divide', left, right))));
/** From 0 to 1 and back while the input grows by 1. */
const wave = (input: ClientDataExpression) => binary('multiply', unary('abs', binary('subtract', input, unary('round', input))), literal(2));

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  TOKEN.lastIndex = 0;
  for (let match = TOKEN.exec(text); match !== null; match = TOKEN.exec(text)) {
    const { double, name, number, sign, single } = match.groups!;
    tokens.push(number !== undefined ? { text: number, type: 'number' } : name !== undefined ? { text: name, type: 'name' }
      : sign !== undefined ? { text: sign, type: 'sign' } : { text: double ?? single!, type: 'text' });
  }
  return tokens;
}

const toNumber = (value: Value): ClientDataExpression => {
  if ('test' in value) throw new FormulaError('number');
  return value.number;
};
const toTest = (value: Value): ClientDataPredicate => {
  if ('number' in value) throw new FormulaError('test', 'a > 1');
  return value.test;
};

function compare(left: ClientDataExpression, comparison: keyof typeof MIRRORED, right: ClientDataExpression): ClientDataPredicate {
  if (left.op === 'field' && right.op === 'literal' && right.value !== null) return { field: left.field, op: comparison, value: right.value };
  if (left.op === 'literal' && right.op === 'field') return compare(right, MIRRORED[comparison], left);
  return { comparison, left, op: 'compare', right };
}

/** Reads `text` from left to right. What binds weakest comes first. */
function parse(text: string, { constants, fields, ranges }: FormulaScope): Value {
  const tokens = tokenize(text);
  if (tokens.length > MAX_STEPS) throw new FormulaError('long');
  let at = 0;
  const peek = (sign: string) => tokens[at]?.type !== 'text' && tokens[at]?.text.toLowerCase() === sign;
  const take = (...signs: string[]) => (signs.some(peek) ? tokens[at++]!.text.toLowerCase() : null);
  const expect = (sign: string) => {
    if (take(sign) !== null) return;
    throw tokens[at] === undefined ? new FormulaError('end') : new FormulaError('sign', tokens[at]!.text);
  };

  const readAny = (): Value => {
    let value = readBoth();
    while (take('or') !== null) value = { test: { args: [toTest(value), toTest(readBoth())], op: 'or' } };
    return value;
  };
  const readBoth = (): Value => {
    let value = readNot();
    while (take('and') !== null) value = { test: { args: [toTest(value), toTest(readNot())], op: 'and' } };
    return value;
  };
  const readNot = (): Value => (take('not') !== null ? { test: { arg: toTest(readNot()), op: 'not' } } : readComparison());
  const readComparison = (): Value => {
    const left = readSum();
    const sign = take(...Object.keys(COMPARISONS)) as keyof typeof COMPARISONS | null;
    return sign === null ? left : { test: compare(toNumber(left), COMPARISONS[sign], toNumber(readSum())) };
  };
  const readSum = (): Value => {
    let value = readProduct();
    for (let sign = take('+', '-'); sign !== null; sign = take('+', '-')) {
      value = { number: binary(sign === '+' ? 'add' : 'subtract', toNumber(value), toNumber(readProduct())) };
    }
    return value;
  };
  const readProduct = (): Value => {
    let value = readSigned();
    for (let sign = take('*', '/', '%'); sign !== null; sign = take('*', '/', '%')) {
      const [left, right] = [toNumber(value), toNumber(readSigned())];
      value = { number: sign === '%' ? modulo(left, right) : binary(sign === '*' ? 'multiply' : 'divide', left, right) };
    }
    return value;
  };
  const readSigned = (): Value => (take('-') !== null ? { number: binary('multiply', literal(-1), toNumber(readSigned())) } : readPower());
  const readPower = (): Value => {
    const base = readSingle();
    return take('^') === null ? base : { number: binary('power', toNumber(base), toNumber(readSigned())) };
  };
  const readSingle = (): Value => {
    const token = tokens[at];
    if (token === undefined) throw new FormulaError('end');
    if (take('(') !== null) {
      const value = readAny();
      expect(')');
      return value;
    }
    at += 1;
    if (token.type === 'number') return { number: literal(Number(token.text)) };
    if (token.type === 'text') return { number: literal(token.text) };
    if (token.type === 'sign') throw new FormulaError('sign', token.text);
    const name = token.text.toLowerCase();
    if (peek('(')) return readCall(name, token.text);
    const constant = constants.get(name);
    if (constant !== undefined) return { number: literal(constant) };
    const field = fields.get(name);
    if (field === undefined) throw new FormulaError('name', token.text);
    return { number: { field, op: 'field' } };
  };
  const readCall = (name: string, shownName: string): Value => {
    expect('(');
    const args: Value[] = [];
    if (take(')') === null) {
      do args.push(readAny()); while (take(',') !== null);
      expect(')');
    }
    const needs = (count: number) => {
      if (args.length !== count) throw new FormulaError('call', `${shownName}()`, count);
    };
    if (UNARY.includes(name)) {
      needs(1);
      return { number: unary(name as UnaryOp, toNumber(args[0]!)) };
    }
    switch (name) {
      case 'contains': {
        needs(2);
        const [column, part] = args.map(toNumber);
        if (column!.op !== 'field' || part!.op !== 'literal') throw new FormulaError('column', `${shownName}()`);
        return { test: { caseSensitive: false, field: column!.field, op: 'contains', value: String(part!.value) } };
      }
      case 'if':
        needs(3);
        return { number: { branches: [{ value: toNumber(args[1]!), when: toTest(args[0]!) }], fallback: toNumber(args[2]!), op: 'case' } };
      case 'max':
      case 'min':
        needs(2);
        return { number: binary(name, toNumber(args[0]!), toNumber(args[1]!)) };
      case 'mix': {
        needs(3);
        const [from, to, share] = args.map(toNumber);
        return { number: binary('add', from!, binary('multiply', binary('subtract', to!, from!), share!)) };
      }
      case 'share': {
        needs(1);
        const column = toNumber(args[0]!);
        const range = column.op === 'field' ? ranges.get(column.field) : undefined;
        if (range === undefined) throw new FormulaError('column', `${shownName}()`);
        return { number: binary('divide', binary('subtract', column, literal(range.min)), literal(range.max - range.min)) };
      }
      case 'wave':
        needs(1);
        return { number: wave(toNumber(args[0]!)) };
      default:
        throw new FormulaError('name', shownName);
    }
  };

  const value = readAny();
  if (at < tokens.length) throw new FormulaError('sign', tokens[at]!.text);
  if (countSteps(value) > MAX_STEPS) throw new FormulaError('long');
  return value;
}

export const parseNumber = (text: string, scope: FormulaScope): ClientDataExpression => toNumber(parse(text, scope));
export const parseTest = (text: string, scope: FormulaScope): ClientDataPredicate => toTest(parse(text, scope));

/** The columns that a formula or a condition reads. */
export function listFields(part: unknown, fields = new Set<string>()): ReadonlySet<string> {
  if (Array.isArray(part)) for (const item of part as readonly unknown[]) listFields(item, fields);
  else if (typeof part === 'object' && part !== null) {
    for (const [key, value] of Object.entries(part)) {
      if (key === 'field') fields.add(value as string);
      else listFields(value, fields);
    }
  }
  return fields;
}
