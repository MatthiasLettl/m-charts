import { nextNumber } from '../../plot-engine/core/nextNumber.js';
import {
  BLOCK_ROWS, createAllTest, createAnyTest, createNotTest, createRangeTest, createRowwiseTest, createShapeTest, withKernel, writeCodes,
  writeLess, writeMembers, type BlockReader, type BlockTest,
} from './columnScan.js';
import { compileCodeTest, type CodeContext } from './codeFormula.js';
import { compileDataExpression, datetimeBigInt, finiteNumeric, validFieldValue } from './expressions.js';
import {
  createEpochRangeTest, createNumberReader, createRangeColumn, getColumnCodes, getColumnKey, getTimeNumbers,
  type ColumnCache, type RangeColumn,
} from './fieldAccess.js';
import { createFieldReader, getFieldDecoding, getFieldLength, isFieldDecoded } from './fieldDecoding.js';
import { compileNumberBlocks, getElapsed, markMissing } from './numberBlocks.js';
import { createMaskTest } from './filterRows.js';
import { createOutlineTest, createPolygonGrid, createPolygonOutline, NARROW_REACH, resolvePolygonGridSize } from './polygonGrid.js';
import { createSourceSelection } from './sourceSelection.js';
import { findTexts, type TextPredicate } from './textColumn.js';
import type { ClientDataField, ClientDataPredicate, ClientDataValue } from './types.js';

type Fields = Readonly<Record<string, ClientDataField>>;
type Comparison = 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'ne';
/** Compiles a nested predicate, after a check of its definition where that is due. */
export type RowPredicateCompiler = (predicate: ClientDataPredicate, fields: Fields) => (row: number) => boolean;
/** Predicates about one field, which only depend on its value. */
type ValuePredicate = Exclude<ClientDataPredicate, { readonly op: 'and' | 'compare' | 'not' | 'or' | 'pointInPolygon' }>;

/** Tests single rows. `compileBlockTest` gives the same answers for many rows in a fraction of the time. */
export function compilePredicate(
  predicate: ClientDataPredicate, fields: Fields, compileNested: RowPredicateCompiler,
): (row: number) => boolean {
  if (predicate.op === 'compare') {
    const left = compileDataExpression(predicate.left, fields, compileNested);
    const right = compileDataExpression(predicate.right, fields, compileNested);
    const kind = left.kind === 'datetime-ns' || right.kind === 'datetime-ns' ? 'datetime-ns' : left.kind;
    return (row) => {
      const a = left.read(row); const b = right.read(row);
      if (!validFieldValue(a, kind) || !validFieldValue(b, kind)) return false;
      return matchesComparison(compareValues(a, b, kind), predicate.comparison);
    };
  }
  if (predicate.op === 'and' || predicate.op === 'or') {
    const args = predicate.args.map((argument) => compilePredicate(argument, fields, compileNested));
    return predicate.op === 'and'
      ? (row) => args.every((argument) => argument(row))
      : (row) => args.some((argument) => argument(row));
  }
  if (predicate.op === 'not') {
    const arg = compilePredicate(predicate.arg, fields, compileNested);
    return (row) => !arg(row);
  }
  if (predicate.op === 'pointInPolygon') {
    const x = createFieldReader(requireField(fields, predicate.xField));
    const y = createFieldReader(requireField(fields, predicate.yField));
    return (row) => {
      const xValue = finiteNumeric(x(row));
      const yValue = finiteNumeric(y(row));
      return xValue !== null && yValue !== null && pointInPolygon(xValue, yValue, predicate.points);
    };
  }
  const field = requireField(fields, predicate.field);
  const matches = compileValueTest(predicate, field);
  const read = createFieldReader(field);
  return (row) => matches(read(row));
}

function compileValueTest(predicate: ValuePredicate, field: ClientDataField): (value: ClientDataValue) => boolean {
  const { kind } = field;
  if (predicate.op === 'contains' || predicate.op === 'startsWith' || predicate.op === 'endsWith') {
    const { caseSensitive, op } = predicate;
    const needle = caseSensitive === false ? predicate.value.toLowerCase() : predicate.value;
    return (value) => {
      if (typeof value !== 'string') return false;
      const text = caseSensitive === false ? value.toLowerCase() : value;
      return op === 'contains' ? text.includes(needle) : op === 'startsWith' ? text.startsWith(needle) : text.endsWith(needle);
    };
  }
  if (predicate.op === 'isNull') return (value) => !validFieldValue(value, kind);
  if (predicate.op === 'isValid') return (value) => validFieldValue(value, kind);
  if (predicate.op === 'in' || predicate.op === 'notIn') {
    const isIn = predicate.op === 'in';
    // Normalize once so large selection membership filters remain linear in
    // rows + selected values, while retaining boolean/datetime coercion.
    if (kind === 'numeric') {
      // Numeric operands are validated before compilation. A selection can
      // include more source rows than a JavaScript Set can hold.
      const members = createSourceSelection(predicate.values as readonly number[], getFieldLength(field));
      return (value) => {
        const numeric = finiteNumeric(value);
        return numeric !== null && members.has(numeric) === isIn;
      };
    }
    const key = (value: ClientDataValue) => {
      if (kind === 'boolean') return toBoolean(value) ?? canonicalValue(value);
      if (kind === 'datetime-ns') return datetimeBigInt(value) ?? canonicalValue(value);
      return canonicalValue(value);
    };
    const members = new Set(predicate.values.map(key));
    return (value) => validFieldValue(value, kind) && members.has(key(value)) === isIn;
  }
  if (predicate.op === 'between') {
    const { inclusive, max, min } = predicate;
    return (value) => {
      if (!validFieldValue(value, kind)) return false;
      const lower = compareValues(value, min, kind);
      const upper = compareValues(value, max, kind);
      return inclusive === false ? lower > 0 && upper < 0 : lower >= 0 && upper <= 0;
    };
  }
  if (!('value' in predicate)) return () => false;
  const { op, value: operand } = predicate;
  return (value) => validFieldValue(value, kind) && matchesComparison(compareValues(value, operand, kind), op);
}

/**
 * Tests whole blocks of rows. Numbers and times become ranges, and texts,
 * booleans and categories a lookup of the few different values they have.
 */
export function compileBlockTest(
  predicate: ClientDataPredicate, fields: Fields, compileNested: RowPredicateCompiler, cache: ColumnCache,
): BlockTest {
  const compile = (nested: ClientDataPredicate) => compileBlockTest(nested, fields, compileNested, cache);
  if (predicate.op === 'and') return createAllTest(predicate.args.map(compile));
  if (predicate.op === 'or') return createAnyTest(predicate.args.map(compile));
  if (predicate.op === 'not') return createNotTest(compile(predicate.arg));
  const test = predicate.op === 'compare'
    ? compileComparison(predicate, { cache, compileBlocks: compile, compileRows: compileNested, fields, rowCount: getRowCount(fields) })
    : predicate.op === 'pointInPolygon' ? compilePolygon(predicate, fields, cache)
      : compileFieldTest(predicate, requireField(fields, predicate.field), cache);
  return test ?? createRowwiseTest(compilePredicate(predicate, fields, compileNested));
}

function compileFieldTest(predicate: ValuePredicate, field: ClientDataField, cache: ColumnCache): BlockTest | null {
  if (field.kind === 'numeric') return compileNumberTest(predicate, field, cache);
  if (field.kind === 'datetime-ns') return compileTimeTest(predicate, field, cache);
  return createCodeTest(predicate, field, compileValueTest(predicate, field), cache) ?? createTextTest(predicate, field, cache);
}

/** For a column with many different texts. */
function createTextTest(predicate: ValuePredicate, field: ClientDataField, { texts }: ColumnCache): BlockTest | null {
  const isText = predicate.op === 'contains' || predicate.op === 'startsWith' || predicate.op === 'endsWith' ||
    ((predicate.op === 'eq' || predicate.op === 'ne') && typeof predicate.value === 'string');
  const mask = isText && field.kind === 'categorical' && !isFieldDecoded(field) ? findTexts(texts, field.values, predicate as TextPredicate) : null;
  return mask && createMaskTest(mask);
}

const MAX = Number.MAX_VALUE;
/** More single values than this are looked up instead of compared one after the other. */
const MAX_COMPARED_VALUES = 4;
/** Up to 16 MB for a set of numbers. */
const MAX_MEMBER = 2 ** 27;

function compileNumberTest(predicate: ValuePredicate, field: ClientDataField, cache: ColumnCache): BlockTest | null {
  const read = createNumberReader(field);
  const range = createColumnRange(createRangeColumn(field, read, cache));
  const isValid = range(-MAX, MAX);
  switch (predicate.op) {
    case 'isValid': return isValid;
    case 'isNull': return createNotTest(isValid);
    case 'between': {
      const min = predicate.min as number;
      const max = predicate.max as number;
      return predicate.inclusive === false ? range(nextNumber(min, 1), nextNumber(max, -1)) : range(min, max);
    }
    case 'in':
    case 'notIn': {
      const isIn = createMemberTest(predicate, field, read, range, cache);
      return isIn === null || predicate.op === 'in' ? isIn : createAllTest([isValid, createNotTest(isIn)]);
    }
    case 'eq': case 'gt': case 'gte': case 'lt': case 'lte': case 'ne':
      return compareNumbers(predicate.op, predicate.value as number, range);
    default: return null;
  }
}

/** Rows of a field from `min` to `max`, both included. */
function createColumnRange({ read, toSource, zones }: RangeColumn): (min: number, max: number) => BlockTest {
  return (min, max) => {
    const range = toSource(min, max);
    return range === null ? createAnyTest([]) : createRangeTest(read, range.min, range.max, zones);
  };
}

function compareNumbers(comparison: Comparison, value: number, range: (min: number, max: number) => BlockTest): BlockTest {
  switch (comparison) {
    case 'eq': return range(value, value);
    case 'gt': return range(nextNumber(value, 1), MAX);
    case 'gte': return range(value, MAX);
    case 'lt': return range(-MAX, nextNumber(value, -1));
    case 'lte': return range(-MAX, value);
    case 'ne': return createAnyTest([range(-MAX, nextNumber(value, -1)), range(nextNumber(value, 1), MAX)]);
  }
}

function createMemberTest(
  predicate: Extract<ValuePredicate, { readonly op: 'in' | 'notIn' }>, field: ClientDataField, read: BlockReader, range: (min: number, max: number) => BlockTest,
  cache: ColumnCache,
): BlockTest | null {
  const values = predicate.values as readonly number[];
  const column = getColumnKey(field);
  if (values.length > 1 && (column instanceof Uint8Array || column instanceof Uint16Array)) {
    const members = new Set(values);
    return createCodeTest(predicate, field, (value) => members.has(value as number), cache);
  }
  if (values.length <= MAX_COMPARED_VALUES) return createAnyTest(values.map((value) => range(value, value)));
  let highest = 0;
  for (const value of values) {
    if (!(Number.isInteger(value) && value >= 0 && value < MAX_MEMBER)) return null;
    highest = Math.max(highest, value);
  }
  const members = new Uint32Array((highest >>> 5) + 1);
  for (const value of values) members[value >>> 5]! |= 1 << (value & 31);
  const block = new Float64Array(BLOCK_ROWS);
  return withKernel((start, count, out, at) => {
    read(start, count, block);
    writeMembers(block, count, members, out, at);
  }, read.values && { members, op: 'members', values: read.values });
}

function compileTimeTest(predicate: ValuePredicate, field: ClientDataField, cache: ColumnCache): BlockTest | null {
  const times = getTimeNumbers(field);
  const rangeTime = times && createColumnRange(createRangeColumn(field, times.read, cache));
  /** Times between two bounds, which are included, or null for none. */
  const range = (min: bigint | null, max: bigint | null): BlockTest | null => {
    if (times === null) return createEpochRangeTest(field, min, max, cache);
    return rangeTime!(
      min === null ? -MAX : toNumber(min - times.origin, 1), max === null ? MAX : toNumber(max - times.origin, -1),
    );
  };
  const not = (test: BlockTest | null) => test && createNotTest(test);
  const any = (tests: readonly (BlockTest | null)[]) =>
    tests.some((test) => test === null) ? null : createAnyTest(tests as readonly BlockTest[]);
  switch (predicate.op) {
    case 'isValid': return range(null, null);
    case 'isNull': return not(range(null, null));
    case 'between': {
      const min = datetimeBigInt(predicate.min)!;
      const max = datetimeBigInt(predicate.max)!;
      return predicate.inclusive === false ? range(min + 1n, max - 1n) : range(min, max);
    }
    case 'in':
      return predicate.values.length > MAX_COMPARED_VALUES ? null : any(predicate.values.map((value) => {
        const time = datetimeBigInt(value)!;
        return range(time, time);
      }));
    case 'eq': case 'gt': case 'gte': case 'lt': case 'lte': case 'ne': {
      const time = datetimeBigInt(predicate.value)!;
      switch (predicate.op) {
        case 'eq': return range(time, time);
        case 'gt': return range(time + 1n, null);
        case 'gte': return range(time, null);
        case 'lt': return range(null, time - 1n);
        case 'lte': return range(null, time);
        case 'ne': return any([range(null, time - 1n), range(time + 1n, null)]);
      }
    }
    // eslint-disable-next-line no-fallthrough
    default: return null;
  }
}

/** The closest number that is not smaller (1) or not larger (-1). */
function toNumber(value: bigint, direction: -1 | 1): number {
  const result = Number(value);
  if (!Number.isFinite(result)) return direction > 0 === result > 0 ? result : -MAX * direction;
  const isBeyond = direction > 0 ? BigInt(result) >= value : BigInt(result) <= value;
  return isBeyond ? result : nextNumber(result, direction);
}

/** Tests each different value once, also when more rows come. Null for a column with too many of them. */
function createCodeTest(
  predicate: ValuePredicate, field: ClientDataField, matches: (value: ClientDataValue) => boolean, cache: ColumnCache,
): BlockTest | null {
  const columnCodes = getColumnCodes(field, cache);
  if (columnCodes === null) return null;
  const { codes, values } = columnCodes;
  const { kind } = field;
  const known = cache.tests.get(predicate);
  const before = known?.kind === kind ? known : undefined;
  let marks = before?.marks;
  if (marks === undefined || before!.values !== values) {
    marks = new Uint8Array(values.length);
    const count = before?.values.length ?? 0;
    for (let code = 0; code < values.length; code += 1) {
      const value = values[code];
      marks[code] = code < count && value === before!.values[code] ? before!.marks[code]! : Number(matches(value));
    }
  }
  cache.tests.set(predicate, { kind, marks, values });
  const block = new Uint16Array(BLOCK_ROWS);
  return withKernel((start, count, out, at) => {
    block.set(codes.subarray(start, start + count));
    writeCodes(block, count, marks, out, at);
  }, { marks, op: 'codes', values: codes });
}

const MIRRORED = { eq: 'eq', gt: 'lt', gte: 'lte', lt: 'gt', lte: 'gte', ne: 'ne' } as const;

function compileComparison(
  predicate: Extract<ClientDataPredicate, { readonly op: 'compare' }>, context: CodeContext,
): BlockTest | null {
  const { comparison, left, right } = predicate;
  if (left.op === 'field' && right.op === 'literal' && right.value !== null) {
    return context.compileBlocks({ field: left.field, op: comparison, value: right.value });
  }
  if (left.op === 'literal' && right.op === 'field' && left.value !== null) {
    return context.compileBlocks({ field: right.field, op: MIRRORED[comparison], value: left.value });
  }
  // Two times compare like the time between them and zero.
  const elapsed = getElapsed(right, left, context.fields);
  if (elapsed !== undefined) {
    const zero = { op: 'number', value: 0 } as const;
    return withKernel(createRowwiseTest(context.compileRows(predicate, context.fields)), comparison === 'gt' || comparison === 'gte'
      ? { numbers: [zero, elapsed], op: MIRRORED[comparison] as 'lt' | 'lte' } : { numbers: [elapsed, zero], op: comparison });
  }
  const compile = (expression: typeof left) => compileNumberBlocks(expression, context);
  // The check of the definition made sure that both sides have the same kind.
  const readLeft = compile(left);
  if (readLeft === null) return compileCodeTest(predicate, context);
  if (right.op === 'literal' && typeof right.value === 'number') {
    return compareNumbers(comparison, right.value, (min, max) => createRangeTest(readLeft, min, max));
  }
  const readRight = compile(right);
  if (readRight === null) return null;
  const a = new Float64Array(BLOCK_ROWS);
  const b = new Float64Array(BLOCK_ROWS);
  const compare = (first: Float64Array, second: Float64Array, equal: boolean): BlockTest =>
    (_, count, out, at) => writeLess(first, second, count, equal, out, at);
  const test = comparison === 'lt' ? compare(a, b, false) : comparison === 'lte' ? compare(a, b, true)
    : comparison === 'gt' ? compare(b, a, false) : comparison === 'gte' ? compare(b, a, true)
      : comparison === 'eq' ? createAllTest([compare(a, b, true), compare(b, a, true)])
        : createAnyTest([compare(a, b, false), compare(b, a, false)]);
  const readA = markMissing(readLeft);
  const readB = markMissing(readRight);
  const numbers = readLeft.number && readRight.number && ([readLeft.number, readRight.number] as const);
  const kernel = numbers && (comparison === 'gt' || comparison === 'gte'
    ? { numbers: [numbers[1], numbers[0]], op: comparison === 'gt' ? 'lt' : 'lte' } as const : { numbers, op: comparison });
  return withKernel((start, count, out, at) => {
    readA(start, count, a);
    readB(start, count, b);
    test(start, count, out, at);
  }, kernel);
}

function compilePolygon(
  { points, xField, yField }: Extract<ClientDataPredicate, { readonly op: 'pointInPolygon' }>, fields: Fields, cache: ColumnCache,
): BlockTest {
  const x = requireField(fields, xField);
  const y = requireField(fields, yField);
  const grid = createPolygonGrid(points, resolvePolygonGridSize(getFieldLength(x)), undefined, NARROW_REACH);
  const outline = grid && createPolygonOutline(points, false);
  const column = (field: ClientDataField, min: number, size: number) => {
    const read = createNumberReader(field);
    // The zones of a decoded field are about the numbers behind it.
    const zones = getFieldDecoding(field) === undefined
      ? createRangeColumn({ kind: 'numeric', values: field.values }, read, cache).zones : undefined;
    return { max: grid === null ? MAX : min + size, min: grid === null ? -MAX : min, read, zones };
  };
  return createShapeTest(
    column(x, grid?.minX ?? 0, (grid?.size ?? 0) * (grid?.cellWidth ?? 0)),
    column(y, grid?.minY ?? 0, (grid?.size ?? 0) * (grid?.cellHeight ?? 0)),
    { grid, isInside: outline ? createOutlineTest(outline) : (xValue, yValue) => pointInPolygon(xValue, yValue, points), outline },
  );
}

function pointInPolygon(
  x: number,
  y: number,
  points: readonly { readonly x: number; readonly y: number }[],
): boolean {
  if (points.length < 3) return false;
  let inside = false;
  for (let current = 0, previous = points.length - 1; current < points.length; previous = current++) {
    const left = points[current]!;
    const right = points[previous]!;
    if (isPointOnSegment(x, y, left, right)) return true;
    if (
      (left.y > y) !== (right.y > y) &&
      x < ((right.x - left.x) * (y - left.y)) / (right.y - left.y) + left.x
    ) inside = !inside;
  }
  return inside;
}

function isPointOnSegment(
  x: number,
  y: number,
  start: { readonly x: number; readonly y: number },
  end: { readonly x: number; readonly y: number },
): boolean {
  const cross = (y - start.y) * (end.x - start.x) -
    (x - start.x) * (end.y - start.y);
  if (Math.abs(cross) > 1e-9) return false;
  return x >= Math.min(start.x, end.x) - 1e-9 &&
    x <= Math.max(start.x, end.x) + 1e-9 &&
    y >= Math.min(start.y, end.y) - 1e-9 &&
    y <= Math.max(start.y, end.y) + 1e-9;
}

export function compareValues(
  left: ClientDataValue,
  right: ClientDataValue,
  kind: ClientDataField['kind'],
): number {
  if (kind === 'boolean') {
    const leftBoolean = toBoolean(left);
    const rightBoolean = toBoolean(right);
    if (leftBoolean !== null && rightBoolean !== null) {
      return leftBoolean === rightBoolean ? 0 : leftBoolean ? 1 : -1;
    }
  }
  if (kind === 'datetime-ns') {
    const leftBigInt = datetimeBigInt(left);
    const rightBigInt = datetimeBigInt(right);
    if (leftBigInt !== null && rightBigInt !== null) {
      return leftBigInt < rightBigInt ? -1 : leftBigInt > rightBigInt ? 1 : 0;
    }
  }
  if (kind === 'numeric') {
    const leftNumber = finiteNumeric(left);
    const rightNumber = finiteNumeric(right);
    if (leftNumber !== null && rightNumber !== null) {
      return leftNumber < rightNumber ? -1 : leftNumber > rightNumber ? 1 : 0;
    }
  }
  const leftCanonical = canonicalValue(left);
  const rightCanonical = canonicalValue(right);
  return leftCanonical < rightCanonical ? -1 : leftCanonical > rightCanonical ? 1 : 0;
}

function matchesComparison(value: number, op: Comparison): boolean {
  return op === 'eq' ? value === 0 : op === 'ne' ? value !== 0 : op === 'gt' ? value > 0 : op === 'gte' ? value >= 0 : op === 'lt' ? value < 0 : value <= 0;
}

export function toBoolean(value: ClientDataValue): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value === 0 || value === 1) return value === 1;
  return null;
}

export function canonicalValue(value: ClientDataValue): string {
  if (value === null) return 'null:null';
  if (value === undefined) return 'undefined:undefined';
  return `${typeof value}:${String(value)}`;
}

function getRowCount(fields: Fields): number {
  const [field] = Object.values(fields);
  return field === undefined ? 0 : getFieldLength(field);
}

export function requireField(fields: Fields, key: string): ClientDataField {
  const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
  if (field === undefined) throw new TypeError(`Unknown client data field "${key}".`);
  return field;
}
