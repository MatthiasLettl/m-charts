import { createReadonlyArrayView } from '../../plot-engine/core/growingColumn.js';
import { createPlaceCounter, createPlaceCounts, createRowPainter, PLACE_ROWS, writeRows, type NumberKernel, type RowKernel } from '../../plot-engine/core/rowKernels.js';
import { createArrayLike, createSharedArray } from '../../plot-engine/core/rowKernelThreads.js';
import { createBlockReader, createRowReader, isNumberArray, measureColumn, withNumber } from './columnScan.js';
import { datetimeBigInt, finiteNumeric } from './expressions.js';
import { getColumnCodes, getKernelTimes, type ColumnCache } from './fieldAccess.js';
import { createFieldReader, getFieldDecoding, getFieldLength, setFieldDecoding, type FieldDecoding } from './fieldDecoding.js';
import { getFormula, getValueFormula, isFormulaField } from './formulaColumn.js';
import type { ClientDataField, ClientDataFieldKind, ClientDataValue } from './types.js';

export interface ClientAxisEncoding {
  kind: ClientDataFieldKind;
  categories?: readonly { encoded: number; label: string; value: string | number | boolean }[];
  datetimeOriginNs?: string;
  epochNsValues?: readonly (string | undefined)[];
  encodedScaleMs?: number;
  encodedScale?: number;
  encodedOffset?: number;
  domain?: { min: number; max: number };
}
/** Decode display coordinates when they are read; retain the original column for a no-op projection. */
export function decodeClientField(values: ArrayLike<ClientDataValue>, encoding?: ClientAxisEncoding, lazy = false): ClientDataField {
  const kind = encoding?.kind ?? 'numeric';
  if (kind === 'numeric' && encoding?.encodedScale === undefined && encoding?.encodedOffset === undefined) return { kind, values };
  const decoding = createDecoding(values, kind, encoding);
  const { decode, readSource } = decoding;
  if (!lazy) {
    // Filters read the numbers behind a field. Its own values can take many times their memory, so they wait for an application that wants them.
    let decoded: readonly ClientDataValue[] | undefined;
    const field: ClientDataField = {
      kind,
      get values() { return decoded ??= Array.from({ length: values.length }, (_, row) => decode(readSource(row), row)); },
    };
    setFieldDecoding(field, decoding);
    return field;
  }
  // Compact parallel columns can describe tens of millions of rows. Decode
  // semantics on access; an untouched view must not allocate boxed columns.
  const decoded: ArrayLike<ClientDataValue> = new Proxy({ length: values.length }, {
    get(target, property) {
      if (property === 'length') return target.length;
      if (typeof property !== 'string') return undefined;
      const row = Number(property);
      return Number.isInteger(row) && row >= 0 && row < target.length && String(row) === property ? decode(readSource(row), row) : undefined;
    },
  });
  setFieldDecoding(decoded, decoding);
  return { kind, values: decoded };
}

function createDecoding(values: ArrayLike<ClientDataValue>, kind: ClientDataFieldKind, encoding: ClientAxisEncoding | undefined): FieldDecoding {
  const categories = new Map(encoding?.categories?.map((c) => [c.encoded, c.value]));
  const origin = encoding?.datetimeOriginNs === undefined ? null : BigInt(encoding.datetimeOriginNs);
  const compactRead = (values as { __parallelCompactGetValue?: (index: number) => number }).__parallelCompactGetValue;
  const readSource = compactRead ?? ((row: number) => values[row]);
  const { encodedOffset = 0, encodedScale = 1, encodedScaleMs = 1, epochNsValues } = encoding ?? {};
  const isNumbers = compactRead !== undefined || isNumberArray(values);
  const read = compactRead === undefined ? createBlockReader(values) : createRowReader(compactRead);
  const hasOwnTimes = kind === 'datetime-ns' && Boolean(epochNsValues?.length);
  const apply = (op: 'add' | 'multiply', first: NumberKernel, second: number): NumberKernel => ({ numbers: [first, { op: 'number', value: second }], op });
  const convert = kind === 'numeric' ? (value: number) => value * encodedScale + encodedOffset
    : kind === 'datetime-ns' && isNumbers && origin !== null && !hasOwnTimes
      ? (value: number) => Math.round(value * encodedScaleMs * 1_000_000) : null;
  // The same steps as in `convert`.
  const number = read.number && (kind === 'numeric' ? apply('add', apply('multiply', read.number, encodedScale), encodedOffset)
    : { number: apply('multiply', apply('multiply', read.number, encodedScaleMs), 1_000_000), op: 'round' } as const);
  return {
    hasOwnTimes,
    length: values.length,
    numbers: convert && {
      convert, isFalling: (kind === 'numeric' ? encodedScale : encodedScaleMs) < 0, read, result: withNumber((start, count, out) => {
        read(start, count, out);
        for (let index = 0; index < count; index += 1) out[index] = convert(out[index]!);
      }, number),
    },
    origin: origin ?? undefined,
    readSource,
    source: values,
    // Encoded chart columns use numbers; semantic raw string arrays have no
    // reusable numeric representation and must be encoded on projection.
    sourceNumbers: ArrayBuffer.isView(values) || values.length === 0 || typeof values[0] === 'number' ? values as ArrayLike<number> : undefined,
    decode(value, row) {
      if (value == null || typeof value === 'number' && !Number.isFinite(value)) return null;
      if (kind === 'boolean') return value === true || value === 1 ? true : value === false || value === 0 ? false : null;
      if (kind === 'categorical') {
        return typeof value === 'number' && encoding?.categories !== undefined ? categories.get(value) ?? null : value;
      }
      if (kind === 'datetime-ns') {
        // The encoded values are all there is without an exact one.
        const exact = epochNsValues?.[row];
        if (exact) return datetimeBigInt(exact);
        if (typeof value === 'number' && origin !== null) return origin + BigInt(Math.round(value * encodedScaleMs * 1_000_000));
        return datetimeBigInt(value);
      }
      const numeric = finiteNumeric(value);
      return numeric === null ? null : numeric * encodedScale + encodedOffset;
    },
  };
}

export function originalClientValues(field: ClientDataField): ArrayLike<number> | undefined {
  return getFieldDecoding(field)?.sourceNumbers;
}

/** Whether a field shows a column as it is. Reads its own values last, as that can decode all of them. */
export function isClientSource(field: ClientDataField, source: ArrayLike<ClientDataValue>): boolean {
  if (isFormulaField(field)) return false;
  return originalClientValues(field) === source || field.values === source;
}

interface Projection {
  readonly values: ArrayLike<number>;
  readonly encoding: ClientAxisEncoding;
  readonly changed: boolean;
  /** The values as integers for a column of categories. Rows without one have `0xffff_ffff`. */
  getCodes?(): Uint32Array;
}

export function projectClientField(field: ClientDataField, source: ArrayLike<ClientDataValue>, encoding?: ClientAxisEncoding): Projection {
  if (isClientSource(field, source)) {
    return { values: source as ArrayLike<number>, encoding: encoding ?? { kind: field.kind }, changed: false };
  }
  if (field.kind === 'numeric') {
    // The values of hidden rows do not matter for the range, but they are there, so that a chart keeps the column after a filter.
    const formula = getFormula(field);
    const values = formula?.column.getValues() ?? field.values;
    if (values instanceof Float64Array || values instanceof Float32Array || values instanceof Uint32Array || values instanceof Uint16Array || values instanceof Uint8Array) {
      const domain = measureColumn(values.length, createBlockReader(values), formula?.activeMask) ?? { max: 1, min: 0 };
      return { changed: true, encoding: { domain, kind: 'numeric' }, values };
    }
  }
  return field.kind === 'categorical' || field.kind === 'boolean' ? projectValues(field, encoding) : projectTimes(field, encoding);
}

/** A number for each different value, in the order in which the rows have them. */
function projectValues(field: ClientDataField, encoding: ClientAxisEncoding | undefined): Projection {
  const { kind } = field;
  const isBoolean = kind === 'boolean';
  const categories = isBoolean
    ? [{ encoded: 0, label: 'False', value: false }, { encoded: 1, label: 'True', value: true }]
    : [...(encoding?.kind === 'categorical' ? encoding.categories ?? [] : [])];
  const categoryCodes = new Map(categories.map(({ encoded, value }) => [`${typeof value}:${value}`, encoded]));
  let nextCode = categories.reduce((max, { encoded }) => Math.max(max, encoded + 1), 0);
  let [min, max] = [Infinity, -Infinity];
  const encode = (value: ClientDataValue): number => {
    let encoded = NaN;
    if (isBoolean) encoded = value === true || value === 1 ? 1 : value === false || value === 0 ? 0 : NaN;
    else if (value != null) {
      const key = `${typeof value}:${value}`;
      encoded = categoryCodes.get(key) ?? nextCode;
      if (encoded === nextCode && !categoryCodes.has(key)) {
        nextCode += 1;
        categoryCodes.set(key, encoded);
        categories.push({ encoded, label: String(value), value: value as string | number | boolean });
      }
    }
    if (Number.isFinite(encoded)) [min, max] = [Math.min(min, encoded), Math.max(max, encoded)];
    return encoded;
  };
  const { getCodes, getValues } = projectCodes(field, encode) ?? projectRows(field, encode);
  return { changed: true, getCodes, get values() { return getValues(); }, encoding: { categories, domain: { max: Number.isFinite(max) ? max : 1, min: Number.isFinite(min) ? min : 0 }, kind } };
}

/** What the evaluation of a view found out about the fields of its data. */
const cacheByField = new WeakMap<ClientDataField, ColumnCache>();

/** Lets projections use the codes that filters and styles have. */
export function shareColumnCache(fields: Iterable<ClientDataField>, cache: ColumnCache): void {
  for (const field of fields) cacheByField.set(field, cache);
}

/** Written when something reads them. */
interface ProjectedValues {
  getCodes(): Uint32Array;
  getValues(): Float64Array;
}

/** The last numbers of each column of codes. Codes without a row have none in the table. */
const projectedCodes = new WeakMap<object, ProjectedValues & { readonly table: Float64Array }>();

/** Null for a field without codes. */
function projectCodes(field: ClientDataField, encode: (value: ClientDataValue) => number): ProjectedValues | null {
  const formula = getValueFormula(field);
  const cache = cacheByField.get(field);
  const codes = formula?.column.codes ?? (cache && formula === undefined ? getColumnCodes(field, cache) : null);
  if (codes === null) return null;
  const { codes: column, values } = codes;
  const { length } = column;
  const count = values.length;
  const all: RowKernel = { op: 'all' };
  const palette = Uint32Array.from({ length: count }, (_, code) => code);
  const sums = createPlaceCounts(count);
  const counter = createPlaceCounter({
    places: { base: 0, count, paints: [{ op: 'codes', palette, rows: all, values: column }] },
    rows: formula === undefined ? all : { mask: formula.activeMask, op: 'mask' },
  });
  if (counter === null) return null;
  counter.add(sums, 0, length);
  const getFirstRow = (code: number) => sums.firstRows[code * PLACE_ROWS]!;
  const table = new Float64Array(count).fill(NaN);
  const used = [...palette].filter((code) => sums.counts[code]! > 0).sort((left, right) => getFirstRow(left) - getFirstRow(right));
  for (const code of used) table[code] = encode(values[code]);
  // A chart keeps its numbers after a filter that changes none of them.
  const known = projectedCodes.get(codes);
  if (known !== undefined && used.every((code) => Object.is(known.table[code], table[code]))) return known;
  let numbers: Float64Array | undefined;
  let words: Uint32Array | undefined;
  const projected = {
    getCodes() {
      if (words !== undefined) return words;
      words = createArrayLike(Uint32Array, length, column);
      const painter = createRowPainter({ base: NO_CATEGORY, paints: [{ op: 'codes', palette: Uint32Array.from(table, toCategory), rows: all, values: column }] });
      if (painter === null) writeCategories(projected.getValues(), words);
      else painter.paint(0, length, words);
      return words;
    },
    getValues() {
      if (numbers !== undefined) return numbers;
      numbers = createArrayLike(Float64Array, length, column);
      if (writeRows({ number: { number: { op: 'column', values: column }, op: 'lookup', table }, rows: all }, length, numbers) === null) {
        for (let row = 0; row < length; row += 1) numbers[row] = table[column[row]!]!;
      }
      return numbers;
    },
    table,
  };
  projectedCodes.set(codes, projected);
  return projected;
}

const NO_CATEGORY = 0xffff_ffff;
const toCategory = (value: number) => value - value === 0 ? value : NO_CATEGORY;

function writeCategories(values: Float64Array, out: Uint32Array): void {
  for (let row = 0; row < out.length; row += 1) out[row] = toCategory(values[row]!);
}

function projectRows({ values: source }: ClientDataField, encode: (value: ClientDataValue) => number): ProjectedValues {
  const known = new Map<ClientDataValue, number>();
  const values = new Float64Array(source.length);
  for (let row = 0; row < values.length; row += 1) {
    const value = source[row];
    let encoded = known.get(value);
    if (encoded === undefined) {
      encoded = encode(value);
      if (known.size < 65_536) known.set(value, encoded);
    }
    values[row] = encoded;
  }
  return {
    getCodes() {
      const words = new Uint32Array(values.length);
      writeCategories(values, words);
      return words;
    },
    getValues: () => values,
  };
}

function projectTimes(field: ClientDataField, encoding: ClientAxisEncoding | undefined): Projection {
  const length = getFieldLength(field);
  const read = createFieldReader(field);
  let origin: bigint | null = encoding?.kind === 'datetime-ns' && encoding.datetimeOriginNs !== undefined ? BigInt(encoding.datetimeOriginNs) : null;
  for (let row = 0; origin === null && row < length; row += 1) origin = datetimeBigInt(read(row));
  origin ??= 0n;
  const { activeMask } = getValueFormula(field) ?? {};
  const readTime = (row: number): bigint | null =>
    activeMask !== undefined && (activeMask[row >>> 5]! >>> (row & 31) & 1) === 0 ? null : datetimeBigInt(read(row));
  const values = writeTimes(field, origin) ?? Float64Array.from({ length }, (_, row) => {
    const time = readTime(row);
    return time === null ? NaN : Number(time - origin) / 1_000_000;
  });
  return { changed: true, values, encoding: {
    datetimeOriginNs: String(origin), domain: measureColumn(length, createBlockReader(values)) ?? { max: 1, min: 0 },
    epochNsValues: createReadonlyArrayView(length, (row) => readTime(row)?.toString() ?? ''), kind: 'datetime-ns',
  } };
}

/** Milliseconds since `origin`, or null when no kernel can tell them. */
function writeTimes(field: ClientDataField, origin: bigint): Float64Array | null {
  const time = getKernelTimes(field);
  if (time === undefined) return null;
  const length = getFieldLength(field);
  const values = createSharedArray(Float64Array, length);
  const elapsed = { op: 'elapsed', times: [{ number: { op: 'number', value: 0 }, origin }, time] } as const;
  return writeRows({ number: { numbers: [elapsed, { op: 'number', value: 1_000_000 }], op: 'divide' }, rows: { op: 'all' } }, length, values) && values;
}
