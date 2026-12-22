/** Columns of any table, encoded once so that every plot can draw them. */
export type ColumnKind = 'category' | 'number' | 'time';
export interface Range { readonly max: number; readonly min: number }

export interface TableColumn {
  /** Names for `category` columns, whose values count from 0. */
  readonly categories?: readonly string[];
  /** What the axes show at first. */
  readonly domain: Range;
  /** Whole numbers only. */
  readonly integer?: boolean;
  readonly key: string;
  readonly kind: ColumnKind;
  readonly label: string;
  /** Epoch milliseconds that the values of a `time` column count from. */
  readonly origin?: number;
  readonly unit?: string;
  /** One value per row. Missing numbers and times are NaN. */
  readonly values: Float32Array | Float64Array | Uint8Array;
}

export interface ExplorerTable {
  readonly columns: readonly TableColumn[];
  readonly name: string;
  readonly rowCount: number;
  /** What a row is called, in the plural. */
  readonly rowsLabel: string;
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

export const formatCount = (count: number) => count.toLocaleString('en-US');

/** Numbers that end on round steps, so that an axis with five ticks has round labels. */
export function roundDomain({ max, min }: Range): Range {
  if (!(max > min)) {
    const pad = Math.abs(min) * 0.1 || 1;
    return { max: min + pad, min: min - pad };
  }
  const unit = 10 ** Math.floor(Math.log10((max - min) / 4));
  for (const factor of [1, 2, 2.5, 5, 10, 20, 25, 50]) {
    const step = factor * unit;
    const start = Math.floor(min / step + 1e-9) * step;
    // Without the noise of floating-point multiples such as 0.30000000000000004.
    if (start + 4 * step >= max - step * 1e-9) return { max: clean(start + 4 * step), min: clean(start) };
  }
  return { max, min };
}
const clean = (value: number) => Number(value.toPrecision(12));

export function categoryDomain(count: number): Range {
  return { max: count - 0.5, min: -0.5 };
}

const pad = (value: number) => String(value).padStart(2, '0');

function formatTime(epochMs: number, step: number, span: number): string {
  const date = new Date(epochMs);
  if (Number.isNaN(date.getTime())) return '';
  const day = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  const time = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
  if (step >= 86_400_000) return day;
  if (span >= 86_400_000) return `${day.slice(5)} ${time}`;
  if (step >= 60_000) return time;
  const seconds = `${time}:${pad(date.getUTCSeconds())}`;
  return step >= 1000 ? seconds : `${seconds}.${String(date.getUTCMilliseconds()).padStart(3, '0')}`;
}

/** A tick label with as many digits as the visible range needs. */
export function formatTick(column: TableColumn, value: number, { max, min }: Range): string {
  if (column.kind === 'category') return column.categories?.[Math.round(value)] ?? '';
  const step = Math.max((max - min) / 4, Number.MIN_VALUE);
  if (column.kind === 'time') return formatTime((column.origin ?? 0) + value, step, max - min);
  const size = Math.max(Math.abs(min), Math.abs(max));
  if (size >= 1e5 && step >= size / 1000) {
    return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2, notation: 'compact' }).format(value);
  }
  const digits = 1 - Math.floor(Math.log10(step));
  if (digits > 8) return value.toExponential(2);
  return String(Number(value.toFixed(Math.max(0, digits))));
}

/** One value for a tooltip. */
export function formatValue(column: TableColumn, value: number): string {
  if (column.kind === 'category') return column.categories?.[value] ?? 'missing';
  if (!Number.isFinite(value)) return 'missing';
  if (column.kind === 'time') {
    return new Date((column.origin ?? 0) + value).toISOString().replace('T', ' ').replace(/(:00)?\.000Z$|Z$/u, '');
  }
  const digits = column.values instanceof Float32Array ? 6 : 12;
  const short = Number(value.toPrecision(digits));
  const text = Math.abs(short) >= 1e-4 || short === 0
    ? short.toLocaleString('en-US', { maximumFractionDigits: 6, useGrouping: Math.abs(short) >= 10_000 })
    : short.toExponential(2);
  return column.unit === undefined ? text : `${text} ${column.unit}`;
}

export interface LegendItem { readonly color: string; readonly label: string }
const css = (color: readonly number[]) => `rgb(${color.join(' ')})`;

export function createLegend(column: TableColumn): readonly LegendItem[] {
  if (column.kind !== 'category') {
    const { max, min } = column.domain;
    return [
      { color: css(LOW_COLOR), label: formatTick(column, min, column.domain) },
      { color: css(HIGH_COLOR), label: formatTick(column, max, column.domain) },
    ];
  }
  const categories = column.categories ?? [];
  const items = categories.slice(0, CATEGORY_COLORS.length)
    .map((label, index) => ({ color: css(CATEGORY_COLORS[index]!), label }));
  const rest = categories.length - items.length;
  if (rest > 0) items.push({ color: css(OTHER_COLOR), label: `${rest} more` });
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

export function suggestCharts({ columns }: ExplorerTable): ChartColumns {
  const useful = columns.filter((column) => !isRowNumber(column));
  const ordered = [...useful, ...columns.filter((column) => !useful.includes(column))];
  const times = useful.filter(({ kind }) => kind === 'time');
  const numbers = ordered.filter(({ kind }) => kind === 'number');
  const spread = [...times, ...numbers, ...ordered];
  const x = spread[0]!;
  const y = [...numbers, ...spread].find((column) => column !== x) ?? x;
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
