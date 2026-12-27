import { localizeNumber } from '../intl/formats.ts';

/** Columns of any table, encoded once so that every plot can draw them. */
export type ColumnKind = 'category' | 'number' | 'time';
export interface Range { readonly max: number; readonly min: number }

export interface TableColumn {
  /** Names for `category` columns, whose values count from 0. */
  readonly categories?: readonly string[];
  /** How many of them the page made up for a file, such as the one for empty cells. They come last. */
  readonly madeUp?: number;
  /** Digits after the point, where all values get by with a few. */
  readonly decimals?: number;
  /** What the axes show at first. */
  readonly domain: Range;
  /** The smallest and largest of `values`, where somebody knows them already. */
  readonly extent?: Range;
  /** Whole numbers only, also the origin. */
  readonly integer?: boolean;
  readonly key: string;
  readonly kind: ColumnKind;
  readonly label: string;
  /** How many numbers or times are missing, where somebody knows it already. */
  readonly missing?: number;
  /**
   * What the values count from: epoch milliseconds for `time`, 0 by default for numbers. Plots draw with single
   * precision, which cannot tell apart large values that are close together.
   */
  readonly origin?: number;
  /** How much one step of the values is worth, for compact columns. */
  readonly scale?: number;
  readonly unit?: string;
  /** One value per row. Missing numbers and times are NaN. */
  readonly values: Float32Array | Float64Array | Uint8Array | Uint32Array;
}

export interface ExplorerTable {
  readonly columns: readonly TableColumn[];
  readonly name: string;
  readonly rowCount: number;
  /** What a row is called, in the plural. */
  readonly rowsLabel: string;
  /** Rows of the whole table for each one here, 1 by default. */
  readonly step?: number;
}

/** What each plot shows, as column keys. The visitor can change all of it. */
export interface ChartColumns {
  readonly axes: readonly string[];
  readonly color: string | null;
  readonly histograms: readonly string[];
  readonly x: string;
  readonly y: string;
}

export const MAX_AXES = 8;
const MAX_HISTOGRAMS = 3;

/** Distinct on light and dark plots, also with color blindness. The legend names each one. */
const CATEGORY_COLORS = [
  [37, 99, 235], [5, 150, 105], [234, 88, 12], [124, 92, 240], [202, 138, 4], [219, 39, 119], [8, 145, 178],
] as const;
const OTHER_COLOR = [128, 134, 145] as const;
const LOW_COLOR = [132, 185, 243] as const;
const HIGH_COLOR = [23, 87, 172] as const;

/** Numbers that end on round steps, so that an axis with five ticks has round labels. */
export function roundDomain({ max, min }: Range): Range {
  if (!(max > min)) {
    const pad = Math.abs(min) * 0.1 || 1;
    return { max: min + pad, min: min - pad };
  }
  const unit = 10 ** Math.floor(Math.log10((max - min) / 4));
  for (const factor of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 10, 20, 25, 50]) {
    const step = factor * unit;
    const start = clean(Math.floor(min / step + 1e-9) * step);
    const end = clean(start + 4 * step);
    if (start <= min && end >= max && Number.isFinite(end - start)) return { max: end, min: start };
  }
  return { max, min };
}
/** Without the noise of floating-point multiples such as 0.30000000000000004. */
const clean = (value: number) => Number(value.toPrecision(14));

/** The smallest and largest value. Reads all of them unless the column knows. */
export function findExtent({ extent, values }: TableColumn): Range {
  if (extent !== undefined) return extent;
  let [min, max] = [Infinity, -Infinity];
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return { max, min };
}

export function countMissing({ kind, missing, values }: TableColumn): number {
  if (missing !== undefined || kind === 'category') return missing ?? 0;
  let count = 0;
  for (const value of values) if (Number.isNaN(value)) count += 1;
  return count;
}

export function categoryDomain(count: number): Range {
  return { max: count - 0.5, min: -0.5 };
}

const pad = (value: number) => String(value).padStart(2, '0');

/** A range that ends on whole numbers with round steps between them, for bars that start on them. */
export function roundIntegerDomain({ max, min }: Range): Range & { readonly steps: number } {
  // The end of the last bar. In wide bars one more number does not show.
  const end = max - min >= 1000 ? max : max + 1;
  let best: (Range & { readonly steps: number }) | null = null;
  for (let unit = 10 ** Math.max(0, Math.floor(Math.log10((end - min) / 5))); best === null; unit *= 10) {
    for (const factor of [1, 2, 2.5, 3, 4, 5, 6, 10]) {
      const step = factor * unit;
      if (!Number.isInteger(step)) continue;
      const start = Math.floor(min / step) * step;
      const steps = Math.max(3, Math.ceil((end - start) / step));
      if (steps <= 5 && (best === null || steps * step < best.max - best.min)) best = { max: start + steps * step, min: start, steps };
    }
  }
  return best;
}

const DAY_MS = 86_400_000;
/** The latest time that a date can hold. */
const MAX_DATE_MS = 8.64e15;

function formatTime(epochMs: number, step: number, span: number): string {
  const date = new Date(epochMs);
  if (Number.isNaN(date.getTime())) return '';
  const day = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  const time = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
  // Ticks that are far apart leave out the rest. Closer ones need it, unless all of them lie on a full unit.
  const isFull = (unit: number, far: number) => step >= far * unit || (step >= unit && step % unit === 0 && epochMs % unit === 0);
  if (isFull(DAY_MS, 3)) return day;
  if (span >= 86_400_000) return `${day.slice(5)} ${time}`;
  if (isFull(60_000, 10)) return time;
  const seconds = `${time}:${pad(date.getUTCSeconds())}`;
  return step >= 1000 ? seconds : `${seconds}.${String(date.getUTCMilliseconds()).padStart(3, '0')}`;
}

/** A tick label with as many digits as the visible range needs. */
export function formatTick(column: TableColumn, place: number, range: Range, locale: string): string {
  if (column.kind === 'category') return column.categories?.[Math.round(place)] ?? '';
  const { scale = 1 } = column;
  const [position, max, min] = [place * scale, range.max * scale, range.min * scale];
  const step = Math.max((max - min) / 4, Number.MIN_VALUE);
  const origin = column.origin ?? 0;
  const value = origin + position;
  // A formula can move a time further than a date reaches.
  if (column.kind === 'time' && Math.abs(value) <= MAX_DATE_MS) return formatTime(value, step, max - min);
  const size = Math.max(Math.abs(origin + min), Math.abs(origin + max));
  if (size >= 1e15) return localizeNumber(String(Math.abs(value) < step / 1000 ? 0 : Number(value.toPrecision(3))), locale);
  if (size >= 1e5 && step >= size / 1000) {
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 2, notation: 'compact' }).format(value);
  }
  const digits = 1 - Math.floor(Math.log10(step));
  if (digits > 8) return localizeNumber(value.toExponential(2), locale);
  return localizeNumber(String(Number(value.toFixed(Math.max(0, digits)))), locale);
}

/** One value for a tooltip, or null when it is missing. */
export function formatValue(column: TableColumn, position: number, locale: string): string | null {
  if (column.kind === 'category') return column.categories?.[position] ?? null;
  if (!Number.isFinite(position)) return null;
  const value = (column.origin ?? 0) + position * (column.scale ?? 1);
  if (column.kind === 'time' && Math.abs(value) <= MAX_DATE_MS) {
    return new Date(value).toISOString().replace('T', ' ').replace(/(:00)?\.000Z$|Z$/u, '');
  }
  // Single precision and the origin add digits that the value never had.
  const exact = column.decimals !== undefined ? Number(value.toFixed(column.decimals))
    : Number(value.toPrecision(column.values instanceof Float32Array ? 7 : 15));
  const text = (Math.abs(exact) >= 1e-4 && Math.abs(exact) < 1e15) || exact === 0
    ? exact.toLocaleString(locale, { maximumFractionDigits: 12, useGrouping: Math.abs(exact) >= 10_000 })
    : localizeNumber(String(exact), locale);
  return column.unit === undefined ? text : `${text} ${column.unit}`;
}

/** The color of each category from 0, and at the end the one of missing values. */
export const getCategoryColors = ({ categories = [] }: TableColumn): readonly (readonly [number, number, number])[] =>
  Array.from({ length: categories.length + 1 }, (_, index) => (index < categories.length ? CATEGORY_COLORS[index] : undefined) ?? OTHER_COLOR);

/**
 * Whether lines show the rows better than points: they are in order of time, and each value is close to the one
 * before. With a category every one of them has its own line.
 */
export function suitsLines(x: TableColumn, y: TableColumn, series: TableColumn | null): boolean {
  if (x.kind !== 'time' || y.kind !== 'number') return false;
  const last = new Map<number, number>();
  let [steps, before, count] = [0, -Infinity, 0];
  let [min, max] = [Infinity, -Infinity];
  for (let row = 0; row < Math.min(x.values.length, 20_000); row += 1) {
    if (x.values[row]! < before) return false;
    before = x.values[row]!;
    const value = y.values[row]!;
    if (Number.isNaN(value)) continue;
    const line = series === null ? 0 : series.values[row]!;
    const previous = last.get(line);
    last.set(line, value);
    [min, max] = [Math.min(min, value), Math.max(max, value)];
    if (previous === undefined) continue;
    steps += Math.abs(value - previous);
    count += 1;
  }
  return count > 1 && steps / count < (max - min) * 0.1;
}

export interface LegendItem { readonly color: string; readonly label: string }
const css = (color: readonly number[]) => `rgb(${color.join(' ')})`;

/** `nameRest` names the categories that have no color of their own. */
export function createLegend(column: TableColumn, locale: string, nameRest: (count: number) => string): readonly LegendItem[] {
  if (column.kind !== 'category') {
    const { max, min } = column.domain;
    return [
      { color: css(LOW_COLOR), label: formatTick(column, min, column.domain, locale) },
      { color: css(HIGH_COLOR), label: formatTick(column, max, column.domain, locale) },
    ];
  }
  const categories = column.categories ?? [];
  const items = categories.slice(0, CATEGORY_COLORS.length)
    .map((label, index) => ({ color: css(CATEGORY_COLORS[index]!), label }));
  const rest = categories.length - items.length;
  if (rest > 0) items.push({ color: css(OTHER_COLOR), label: nameRest(rest) });
  return items;
}

/** One color per row: a hue per category, or light to dark for numbers. */
export function createRowColors(column: TableColumn, rowCount: number): Uint8Array {
  const colors = new Uint8Array(rowCount * 4);
  const packed = new Uint32Array(colors.buffer);
  const pack = (color: readonly number[]) => new Uint32Array(Uint8Array.of(...color, 255).buffer)[0]!;
  const other = pack(OTHER_COLOR);
  const { values } = column;
  if (column.kind === 'category') {
    const palette = CATEGORY_COLORS.map(pack);
    for (let row = 0; row < rowCount; row += 1) packed[row] = palette[values[row]!] ?? other;
    return colors;
  }
  const ramp = Array.from({ length: 256 }, (_, index) =>
    pack(LOW_COLOR.map((low, channel) => Math.round(low + (HIGH_COLOR[channel]! - low) * index / 255))));
  const { max, min } = column.domain;
  const scale = 255 / (max - min || 1);
  for (let row = 0; row < rowCount; row += 1) {
    const value = values[row]!;
    packed[row] = Number.isNaN(value) ? other : ramp[Math.max(0, Math.min(255, Math.round((value - min) * scale)))]!;
  }
  return colors;
}

/** Counts that only number the rows say little, so they come last. */
function isRowNumber({ integer, kind, values }: TableColumn): boolean {
  if (kind !== 'number' || integer !== true || values.length < 3) return false;
  const step = values[1]! - values[0]!;
  if (step !== 1) return false;
  for (let row = 2; row < Math.min(values.length, 10_000); row += 1) {
    if (values[row]! - values[row - 1]! !== step) return false;
  }
  return true;
}

export interface PlaceColumns { readonly x: string; readonly y: string }

const LONGITUDE = /^(?:lon|lng|long|longitude|laengengrad|längengrad)$/u;
const LATITUDE = /^(?:lat|latitude|breitengrad)$/u;

/** Longitude and latitude in degrees, by the names and the values of the columns. */
export function findPlaces(columns: readonly TableColumn[]): PlaceColumns | null {
  const find = (names: RegExp, limit: number) => columns.flatMap((column) => {
    if (column.kind !== 'number') return [];
    const words = column.label.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const at = words.findIndex((word) => names.test(word));
    if (at < 0) return [];
    const { max, min } = findExtent(column);
    const { origin = 0 } = column;
    if (min + origin < -limit || max + origin > limit) return [];
    // A table can have more than one pair, such as a start and an end.
    return [{ key: column.key, rest: words.filter((_, index) => index !== at).join(' ') }];
  });
  const latitudes = find(LATITUDE, 90);
  for (const { key, rest } of find(LONGITUDE, 180)) {
    const latitude = latitudes.find((other) => other.rest === rest);
    if (latitude !== undefined) return { x: key, y: latitude.key };
  }
  return null;
}

/** Enough for the look of a chart with many more, and drawn in a moment. */
const SAMPLE_ROWS = 2_000_000;

export type TableSample = Pick<ExplorerTable, 'columns' | 'rowCount' | 'step'>;

/** Every so many rows of a large table, with the axes of all of them, or null when drawing all of them is quick, too. */
export function sampleRows(table: TableSample): TableSample | null {
  const step = Math.floor(table.rowCount / SAMPLE_ROWS);
  if (step < 3) return null;
  const rowCount = Math.ceil(table.rowCount / step);
  const columns = table.columns.map((column): TableColumn => {
    const values = new (column.values.constructor as Float64ArrayConstructor)(rowCount);
    let missing = 0;
    for (let row = 0; row < rowCount; row += 1) {
      const value = column.values[row * step]!;
      values[row] = value;
      if (Number.isNaN(value)) missing += 1;
    }
    return { ...column, missing, values };
  });
  return { columns, rowCount, step };
}

export function suggestCharts({ columns }: ExplorerTable): ChartColumns {
  const useful = columns.filter((column) => !isRowNumber(column));
  const ordered = [...useful, ...columns.filter((column) => !useful.includes(column))];
  const times = useful.filter(({ kind }) => kind === 'time');
  const numbers = ordered.filter(({ kind }) => kind === 'number');
  const spread = [...times, ...numbers, ...ordered];
  const places = findPlaces(columns);
  const x = columns.find(({ key }) => key === places?.x) ?? spread[0]!;
  const y = columns.find(({ key }) => key === places?.y) ?? [...numbers, ...spread].find((column) => column !== x) ?? x;
  const color = useful.find(({ categories, kind }) =>
    kind === 'category' && categories!.length > 1 && categories!.length <= CATEGORY_COLORS.length);
  // First what the scatter plot does not show yet.
  const rest = [...ordered.filter((column) => column !== x && column !== y && column !== color), y, x];
  if (color !== undefined) rest.push(color);
  const axes = ordered.filter(({ categories }) => (categories?.length ?? 0) <= 12).slice(0, 6);
  return {
    axes: (axes.length > 1 ? axes : ordered.slice(0, 2)).map(({ key }) => key),
    color: color?.key ?? null,
    histograms: [...new Set(rest)].slice(0, MAX_HISTOGRAMS).map(({ key }) => key),
    x: x.key,
    y: y.key,
  };
}
