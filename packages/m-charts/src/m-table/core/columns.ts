import { isNumberArray } from '../../client-data-view/core/columnScan.js';
import { datetimeBigInt } from '../../client-data-view/core/expressions.js';
import { createCategoryFinder } from '../../client-data-view/core/fieldDecoding.js';
import { isRowMarked, type RowMask } from '../../client-data-view/core/rowMask.js';
import type { ClientDataValue } from '../../client-data-view/core/types.js';
import type { NumberKernel } from '../../plot-engine/core/rowKernels.js';
import type { XyDatetimeNsAxis, XyEncodedAxis } from '../../xy-plot/core/encodedAxis.js';
import type { TableAlign, TableColumnKind, TableColumns, TableColumnSpec, TableColumnValues, TablePlotSpec } from './types.js';

/** Rows that decide the kind, the decimals and the width of a column. */
const SAMPLE_ROWS = 512;
const MAX_DECIMALS = 6;

/** The values of one column with their meaning. */
export interface TableColumnSource {
  readonly axis?: XyEncodedAxis;
  readonly kind: TableColumnKind;
  readonly length: number;
  readonly values: ArrayLike<ClientDataValue>;
  /** What an application gets: numbers, text, booleans, and nanoseconds since 1970 as bigint. */
  read(row: number): ClientDataValue;
  /** For bars and statistics. Not a number for a missing value, null for text. */
  readonly readNumber: ((row: number) => number) | null;
  /** The rows that a formula has a value for, unless it has one for all of them. The others have a number here that nobody should see. */
  readonly valueRows?: RowMask;
  /** The number in `values` that stands for no value, when a formula has such rows. */
  readonly missingCode?: number;
}

export interface ResolvedTableColumn {
  readonly align: TableAlign;
  readonly id: string;
  readonly label: string;
  readonly maxWidth: number;
  readonly minWidth: number;
  readonly sortable: boolean;
  readonly source: TableColumnSource;
  readonly spec: TableColumnSpec;
  readonly unit?: string;
  /** The ones of now. `source` can be older, as its values stay the same when a filter changes. */
  readonly valueRows?: RowMask;
  format(row: number): string;
}

export function getTableRowCount(columns: TableColumns): number {
  return columns.rowCount ?? Object.values(columns.values)[0]?.length ?? columns.ids?.length ?? 0;
}

/** Every column in the order of `values`. */
export function createDefaultTableSpec(columns: TableColumns): TablePlotSpec {
  return { columns: Object.keys(columns.values).map((key) => ({ key })) };
}

export function getColumnId({ id, key }: TableColumnSpec): string {
  const columnId = id ?? key;
  if (columnId === undefined) throw new TypeError('A table column needs a "key" or an "id".');
  return columnId;
}

/** For columns that only have elements of the application. */
export const NO_VALUES: TableColumnSource = { kind: 'categorical', length: 0, read: () => null, readNumber: null, values: [] };

/** The key of a column, or undefined for one without values. */
export function getColumnKey({ id, key, render }: TableColumnSpec): string | undefined {
  if (key === undefined && render === undefined) throw new TypeError(`Table column "${id}" needs a "key" or "render".`);
  return key;
}

const isMissing = (value: ClientDataValue): value is null | undefined => value == null || (typeof value === 'number' && Number.isNaN(value));

function detectKind(values: ArrayLike<ClientDataValue>): TableColumnKind {
  if (ArrayBuffer.isView(values)) return 'numeric';
  for (let row = 0; row < Math.min(values.length, SAMPLE_ROWS * 8); row += 1) {
    const value = values[row];
    if (isMissing(value)) continue;
    return typeof value === 'boolean' ? 'boolean' : typeof value === 'string' ? 'categorical' : typeof value === 'bigint' ? 'datetime-ns' : 'numeric';
  }
  return 'categorical';
}

/** Nanoseconds since 1970 of an encoded time. */
function decodeTime(axis: XyDatetimeNsAxis, encoded: number): bigint {
  return axis.datetimeOriginNsBigInt + BigInt(Math.round(encoded * (axis.encodedScaleMs ?? 1) * 1_000_000));
}

/** Numbers and their meaning. `length` can be shorter than `values` while a stream fills them. */
export function createColumnSource(
  values: TableColumnValues | ArrayLike<ClientDataValue>, length: number, axis?: XyEncodedAxis, requestedKind?: TableColumnKind,
): TableColumnSource {
  const kind = requestedKind ?? axis?.kind ?? detectKind(values);
  const data = values as ArrayLike<ClientDataValue>;
  const base = { axis, kind, length, values: data };
  if (kind === 'categorical') {
    const findCategory = axis?.kind === 'categorical' || axis?.kind === 'boolean' ? createCategoryFinder({ count: axis.categories.length, list: axis.categories }) : null;
    return { ...base, read: (row) => {
      const value = data[row];
      if (isMissing(value)) return null;
      return findCategory !== null && typeof value === 'number' ? findCategory(value)?.value ?? null : value;
    }, readNumber: null };
  }
  if (kind === 'boolean') {
    const read = (row: number) => {
      const value = data[row];
      return value === true || value === 1 ? true : value === false || value === 0 ? false : null;
    };
    return { ...base, read, readNumber: (row) => {
      const value = read(row);
      return value === null ? Number.NaN : Number(value);
    } };
  }
  if (kind === 'datetime-ns') {
    const time = axis?.kind === 'datetime-ns' ? axis : undefined;
    const read = (row: number): bigint | null => {
      const value = data[row];
      if (isMissing(value)) return null;
      if (time === undefined || typeof value !== 'number') return datetimeBigInt(value);
      const exact = time.epochNsValues?.[row];
      return exact === undefined || exact === '' ? Number.isFinite(value) ? decodeTime(time, value) : null : BigInt(exact);
    };
    if (time !== undefined && isNumberArray(values)) {
      // An infinite number is no time.
      const readNumber = (row: number) => Number.isFinite(data[row]) ? data[row] as number : Number.NaN;
      return { ...base, read, readNumber };
    }
    // A number has no room for the nanoseconds of a full date.
    let origin: bigint | null = null;
    for (let row = 0; origin === null && row < length; row += 1) origin = read(row);
    return { ...base, read, readNumber: (row) => {
      const value = read(row);
      return value === null ? Number.NaN : Number(value - origin!) / 1_000_000;
    } };
  }
  const scale = axis?.kind === 'numeric' ? axis.encodedScale ?? 1 : 1;
  const offset = axis?.kind === 'numeric' ? axis.encodedOffset ?? 0 : 0;
  // Row numbers on an axis stand for the values of another column.
  const shown = axis?.kind === 'numeric' ? axis.indexDisplay : undefined;
  if (shown !== undefined) return { ...createColumnSource(shown.sourceValues, length, shown.sourceAxis), axis: shown.sourceAxis };
  const readNumber = scale === 1 && offset === 0
    ? (row: number) => {
      const value = data[row];
      return value == null ? Number.NaN : Number(value);
    }
    : (row: number) => {
      const value = data[row];
      return value == null ? Number.NaN : Number(value) * scale + offset;
    };
  return { ...base, read: (row) => {
    const value = readNumber(row);
    return Number.isNaN(value) ? null : typeof data[row] === 'bigint' ? data[row] : value;
  }, readNumber };
}

/** Calculates the same as `readNumber` for all rows at once. Null for values that no kernel reads. */
export function getNumberKernel({ axis, kind, values }: TableColumnSource): NumberKernel | null {
  if (!(isNumberArray(values) || values instanceof BigInt64Array)) return null;
  const column: NumberKernel = { op: 'column', values };
  if (kind === 'boolean') return { number: column, op: 'lookup', table: Float64Array.of(0, 1) };
  if (kind === 'datetime-ns') {
    if (axis?.kind === 'datetime-ns') {
      if (!(values instanceof Float32Array || values instanceof Float64Array)) return values instanceof BigInt64Array ? null : column;
      // An infinite number is no time, and zero times infinity is no number.
      return { numbers: [column, { numbers: [column, { op: 'number', value: 0 }], op: 'multiply' }], op: 'add' };
    }
    if (!(values instanceof BigInt64Array) || values.length === 0) return null;
    const elapsed: NumberKernel = { op: 'elapsed', times: [{ number: { op: 'number', value: 0 }, origin: values[0]! }, { epochs: values }] };
    return { numbers: [elapsed, { op: 'number', value: 1_000_000 }], op: 'divide' };
  }
  if (kind !== 'numeric') return null;
  const { encodedOffset: offset = 0, encodedScale: scale = 1 } = axis?.kind === 'numeric' ? axis : {};
  const scaled: NumberKernel = scale === 1 ? column : { numbers: [column, { op: 'number', value: scale }], op: 'multiply' };
  return offset === 0 ? scaled : { numbers: [scaled, { op: 'number', value: offset }], op: 'add' };
}

/** What a column shows. Row numbers on an axis stand for the values of another column. */
export function resolveIndexDisplay(values: TableColumnValues, axis: XyEncodedAxis | undefined): { readonly axis?: XyEncodedAxis; readonly values: TableColumnValues } {
  const shown = axis?.kind === 'numeric' ? axis.indexDisplay : undefined;
  return shown === undefined ? { axis, values } : { axis: shown.sourceAxis, values: shown.sourceValues };
}

/** Rows that stand for a whole column, spread over all of it. */
export function sampleRows(length: number, count = SAMPLE_ROWS): number[] {
  return length <= count
    ? Array.from({ length }, (_, row) => row)
    : Array.from({ length: count }, (_, index) => Math.floor((index + 0.5) * length / count));
}

/** Whether a formula or an application has a value for the row, which can still be missing. */
export const hasValue = (valueRows: RowMask | undefined, row: number): boolean => valueRows === undefined || isRowMarked(valueRows, row);

/** Whether both have a value for the same ones of the first rows. */
export function hasSameValueRows(left: RowMask | undefined, right: RowMask | undefined, rowCount: number): boolean {
  if (left === right) return true;
  for (let word = 0; word * 32 < rowCount; word += 1) {
    const different = (left?.[word] ?? -1) ^ (right?.[word] ?? -1);
    if (different !== 0 && (rowCount - word * 32 >= 32 || different << (32 - rowCount % 32) !== 0)) return false;
  }
  return true;
}

const sampleValues = <Value>({ length, valueRows }: TableColumnSource, read: (row: number) => Value): Value[] =>
  sampleRows(length).filter((row) => hasValue(valueRows, row)).map(read);

/** Decimals that show all of the numbers without noise, or null when there are too many. */
function findDecimals(numbers: readonly number[], getNoise: (value: number) => number, from = 0): number | null {
  for (let decimals = from; decimals <= MAX_DECIMALS; decimals += 1) {
    const factor = 10 ** decimals;
    if (numbers.every((value) => Math.abs(Math.round(value * factor) / factor - value) <= getNoise(value))) return decimals;
  }
  return null;
}

function createNumberFormat(source: TableColumnSource, locale: string): (row: number) => string {
  const numbers = sampleValues(source, source.readNumber!).filter(Number.isFinite);
  const largest = numbers.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  const isTiny = largest > 0 && largest < 1e-4;
  // Identifiers have many digits, and all of them count.
  const isHuge = largest >= 1e15 && typeof source.values[0] !== 'bigint';
  const isScientific = isTiny || isHuge;
  const offset = source.axis?.kind === 'numeric' ? source.axis.encodedOffset ?? 0 : 0;
  const isSingle = source.values instanceof Float32Array;
  // Single precision has about seven digits, so 0.1 is stored as 0.10000000149. An offset comes later and does not count.
  // Doubles have about sixteen, and lose the last ones when something calculates with them.
  const getNoise = (value: number) => Math.max(1e-12, Math.abs(value) * 2e-15, isSingle ? Math.abs(value - offset) * 1.2e-7 : 0);
  const exact = isScientific ? null : findDecimals(numbers, getNoise);
  // The same for every row, so that the numbers line up.
  const decimals = exact ?? (largest >= 100 ? 2 : largest >= 1 ? 3 : MAX_DECIMALS - 1);
  const create = (options: object) => new Intl.NumberFormat(locale, options);
  // Years and other short numbers stay without a separator.
  const createFixed = (most: number) => create({ maximumFractionDigits: most, minimumFractionDigits: decimals, useGrouping: 'min2' });
  const formatter = isScientific ? create({ maximumFractionDigits: 3, notation: 'scientific' }) : createFixed(decimals);
  const longer = new Map<number, Intl.NumberFormat>();
  return (row) => {
    const value = source.values[row];
    if (typeof value === 'bigint') return formatter.format(value);
    const number = source.readNumber!(row);
    if (Number.isNaN(number)) return '';
    if (exact === null || !Number.isFinite(number) || findDecimals([number], getNoise, exact) === exact) return formatter.format(number);
    // The sample missed that a few numbers need more. Six digits stand for one that never ends.
    const most = findDecimals([number], getNoise, exact)
      ?? Math.min(20, Math.max(decimals, 5 - Math.floor(Math.log10(Math.abs(number)))));
    let own = longer.get(most);
    if (own === undefined) longer.set(most, own = createFixed(most));
    return own.format(number);
  };
}

const NS_PER_MS = 1_000_000n;

/** Length of a text that ends with the day, minute, second, millisecond or nanosecond. */
const TIME_STEPS = [[10, 86_400_000n * NS_PER_MS], [16, 60_000n * NS_PER_MS], [19, 1000n * NS_PER_MS], [23, NS_PER_MS], [29, 1n]] as const;

/** A time in UTC, as short as the times of the column allow. Times that the sample missed can be longer. */
export function createTimeFormat(sample: readonly bigint[]): (time: bigint) => string {
  const findStep = (times: readonly bigint[], from: number) => {
    let index = from;
    while (!times.every((time) => time % TIME_STEPS[index]![1] === 0n)) index += 1;
    return index;
  };
  const shortest = findStep(sample, 0);
  return (time) => {
    const [length] = TIME_STEPS[findStep([time], shortest)]!;
    const rest = ((time % NS_PER_MS) + NS_PER_MS) % NS_PER_MS;
    const date = new Date(Number((time - rest) / NS_PER_MS));
    if (Number.isNaN(date.getTime())) return String(time);
    const text = date.toISOString().replace('T', ' ').slice(0, Math.min(23, length));
    return length === 29 ? text + String(rest).padStart(6, '0') : text;
  };
}

function createFormat(source: TableColumnSource, { format }: TableColumnSpec, locale: string): (row: number) => string {
  if (format !== undefined) return (row) => format(hasValue(source.valueRows, row) ? source.read(row) : null, row);
  if (source.kind === 'numeric') return createNumberFormat(source, locale);
  if (source.kind === 'datetime-ns') {
    const formatTime = createTimeFormat(sampleValues(source, (row) => source.read(row) as bigint | null).filter((time) => time !== null));
    return (row) => {
      const time = source.read(row) as bigint | null;
      return time === null ? '' : formatTime(time);
    };
  }
  const { axis } = source;
  const findCategory = axis?.kind === 'categorical' ? createCategoryFinder({ count: axis.categories.length, list: axis.categories }) : null;
  return (row) => findCategory?.(source.values[row])?.label ?? String(source.read(row) ?? '');
}

/** Checks the columns of a table and finds out how to show them. */
export function resolveTableColumns(
  columns: TableColumns, { columns: specs }: TablePlotSpec, sources: Readonly<Record<string, TableColumnSource>>, locale: string,
): readonly ResolvedTableColumn[] {
  const ids = new Set<string>();
  return specs.map((spec) => {
    const id = getColumnId(spec);
    if (ids.has(id)) throw new TypeError(`Table column id "${id}" is not unique.`);
    ids.add(id);
    const source = sources[id]!;
    const axis = spec.key === undefined ? undefined : columns.axisByColumn?.[spec.key];
    const { minWidth = spec.key === undefined ? 32 : 48, maxWidth = 1200 } = spec;
    const isRight = source.kind === 'numeric';
    const { valueRows } = source;
    const format = createFormat(source, spec, locale);
    return {
      align: spec.align ?? (isRight ? 'right' : 'left'),
      format: valueRows === undefined || spec.format !== undefined ? format : (row) => isRowMarked(valueRows, row) ? format(row) : '', id,
      label: spec.label ?? axis?.title ?? spec.key ?? '', maxWidth: Math.max(minWidth, maxWidth), minWidth, sortable: spec.sortable !== false && spec.key !== undefined, source, spec,
      unit: spec.unit ?? axis?.unit ?? (source.kind === 'datetime-ns' && spec.format === undefined ? 'UTC' : undefined),
      valueRows,
    };
  });
}

/** Connects each column of the spec with its values, or explains what is missing. */
export function createTableSources(columns: TableColumns, { columns: specs }: TablePlotSpec): Readonly<Record<string, TableColumnSource>> {
  const rowCount = getTableRowCount(columns);
  if (!Number.isSafeInteger(rowCount) || rowCount < 0) throw new TypeError('rowCount must be a whole number.');
  for (const [name, values] of Object.entries({ ids: columns.ids, opacity: columns.opacity, sourceIndex: columns.sourceIndex })) {
    if (values !== undefined && values.length > 0 && values.length < rowCount) throw new TypeError(`"${name}" has ${values.length} values for ${rowCount} rows.`);
  }
  return Object.fromEntries(specs.map((spec) => {
    const key = getColumnKey(spec);
    if (key === undefined) return [getColumnId(spec), NO_VALUES];
    const values = columns.values[key];
    if (values === undefined) throw new TypeError(`Table column "${key}" is not in columns.values.`);
    if (values.length < rowCount) throw new TypeError(`Table column "${key}" has ${values.length} values for ${rowCount} rows.`);
    return [getColumnId(spec), createColumnSource(values, rowCount, columns.axisByColumn?.[key], spec.kind)];
  }));
}
