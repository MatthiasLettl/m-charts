import type {
  HistogramBinDescriptor,
  HistogramParameterSpec,
  HistogramRange,
} from './types.js';

export interface HistogramAxisTick {
  readonly label: string;
  readonly value: number;
}

const ONE_SECOND_MS = 1000;
const ONE_HOUR_MS = 3_600_000;
const ONE_DAY_MS = 86_400_000;

export function createHistogramAxisTicks(
  parameter: HistogramParameterSpec | undefined,
  range: HistogramRange,
  count = 5,
): readonly HistogramAxisTick[] {
  if (parameter === undefined || parameter.kind === 'numeric') {
    return createNumericTicks(parameter, range, count);
  }
  if (parameter.kind === 'datetime-ns') {
    return createDatetimeTicks(parameter, range, count);
  }
  return createCategoryTicks(parameter, range);
}

export function formatHistogramAxisValue(
  parameter: HistogramParameterSpec | undefined,
  value: number,
): string {
  if (parameter === undefined || parameter.kind === 'numeric') {
    return formatNumericValue(value, parameter?.unit);
  }
  if (parameter.kind === 'datetime-ns') {
    return formatDatetimeAxisValue(parameter, value);
  }
  return formatCategoryValue(parameter, value);
}

export function formatHistogramBinLabel(
  parameter: HistogramParameterSpec | undefined,
  descriptor: HistogramBinDescriptor,
): string {
  if (descriptor.category !== undefined) {
    return formatCategoryLabel(descriptor.category.value, descriptor.category.label);
  }
  return formatHistogramAxisValue(parameter, descriptor.center);
}

export function formatHistogramBinRange(
  parameter: HistogramParameterSpec | undefined,
  descriptor: HistogramBinDescriptor,
): string {
  if (descriptor.category !== undefined) {
    return formatCategoryLabel(descriptor.category.value, descriptor.category.label);
  }
  return `${formatHistogramAxisValue(parameter, descriptor.min)} to ${formatHistogramAxisValue(parameter, descriptor.max)}`;
}

function createNumericTicks(
  parameter: HistogramParameterSpec | undefined,
  range: HistogramRange,
  count: number,
): readonly HistogramAxisTick[] {
  const safeCount = Math.max(2, Math.floor(count));
  const span = Math.max(1e-9, range.max - range.min);
  const values = Array.from({ length: safeCount }, (_, index) => range.min + (span * index) / (safeCount - 1));
  // Add digits until no two ticks share a label, e.g. on a narrow zoom.
  const labels = uniqueNumericLabels((extraDigits) =>
    values.map((value) => formatNumericValue(value, parameter?.unit, extraDigits)));
  return values.map((value, index) => ({ label: labels[index]!, value }));
}

function uniqueNumericLabels(format: (extraDigits: number) => string[]): string[] {
  const plain = format(0);
  for (let extraDigits = 1; extraDigits <= 8 && new Set(plain).size < plain.length; extraDigits += 1) {
    const labels = format(extraDigits);
    if (new Set(labels).size === labels.length) return labels;
  }
  // A near-constant range never separates; keep the short labels.
  return plain;
}

function createDatetimeTicks(
  parameter: HistogramParameterSpec,
  range: HistogramRange,
  count: number,
): readonly HistogramAxisTick[] {
  const safeCount = Math.max(2, Math.floor(count));
  const span = Math.max(1e-9, range.max - range.min);
  const values = Array.from({ length: safeCount }, (_, index) => range.min + (span * index) / (safeCount - 1));
  // Start at the precision the span suggests and add detail until no two
  // ticks share a label, e.g. "2024-06-02" becomes "06-02 07:12".
  const withDate = span >= ONE_DAY_MS;
  let labels: string[] = [];
  for (const precision of DATETIME_TICK_PRECISIONS.slice(
    DATETIME_TICK_PRECISIONS.indexOf(selectDatetimeTickPrecision(span)),
  )) {
    labels = values.map((value) => formatDatetimeTickValue(parameter, value, precision, withDate));
    if (new Set(labels).size === labels.length) break;
  }
  return values.map((value, index) => ({ label: labels[index]!, value }));
}

function createCategoryTicks(
  parameter: HistogramParameterSpec,
  range: HistogramRange,
): readonly HistogramAxisTick[] {
  return (parameter.categories ?? [])
    .filter((category) => category.encoded >= range.min && category.encoded <= range.max)
    .map((category) => ({
      label: formatCategoryLabel(category.value, category.label),
      value: category.encoded,
    }));
}

function formatCategoryValue(
  parameter: HistogramParameterSpec,
  encodedValue: number,
): string {
  const category = (parameter.categories ?? []).find(
    (candidate) => candidate.encoded === Math.round(encodedValue),
  );
  if (category === undefined) {
    return String(encodedValue);
  }
  return formatCategoryLabel(category.value, category.label);
}

function formatCategoryLabel(
  value: boolean | number | string,
  fallbackLabel: string | undefined,
): string {
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  return fallbackLabel ?? String(value);
}

function formatNumericValue(value: number, unit: string | undefined, extraDigits = 0): string {
  const magnitude = Math.abs(value);
  const digits = (magnitude >= 1000 ? 0 : magnitude >= 10 ? 1 : 2) + extraDigits;
  const formatted = value.toFixed(Math.min(20, digits));
  return unit === undefined || unit === '' ? formatted : `${formatted} ${unit}`;
}

function formatDatetimeAxisValue(
  parameter: HistogramParameterSpec,
  encodedMs: number,
): string {
  const origin = BigInt(parameter.datetimeOriginNs ?? '0');
  const epochNs = origin + BigInt(Math.round(encodedMs * 1_000_000));
  return formatDatetimeNsEpochValue(epochNs);
}

type DatetimeTickPrecision = 'date' | 'minute' | 'second' | 'fractional';

const DATETIME_TICK_PRECISIONS: readonly DatetimeTickPrecision[] = ['date', 'minute', 'second', 'fractional'];

function selectDatetimeTickPrecision(spanMs: number): DatetimeTickPrecision {
  if (spanMs >= ONE_DAY_MS) {
    return 'date';
  }
  if (spanMs >= ONE_HOUR_MS) {
    return 'minute';
  }
  if (spanMs >= ONE_SECOND_MS) {
    return 'second';
  }
  return 'fractional';
}

function formatDatetimeTickValue(
  parameter: HistogramParameterSpec,
  encodedMs: number,
  precision: DatetimeTickPrecision,
  withDate = false,
): string {
  const origin = BigInt(parameter.datetimeOriginNs ?? '0');
  const epochNs = origin + BigInt(Math.round(encodedMs * 1_000_000));
  const parts = getUtcDateTimeParts(epochNs);
  if (precision === 'date') {
    return parts.date;
  }
  const fractional = parts.fractionalSecond.replace(/0+$/, '');
  const time =
    precision === 'minute'
      ? `${parts.hour}:${parts.minute}`
      : precision === 'second'
        ? `${parts.hour}:${parts.minute}:${parts.second}`
        : `${parts.hour}:${parts.minute}:${parts.second}${fractional === '' ? '' : `.${fractional}`}`;
  // Multi-day spans keep the month and day once they need a time of day.
  return withDate ? `${parts.date.slice(5)} ${time}` : time;
}

function getUtcDateTimeParts(epochNs: bigint): {
  readonly date: string;
  readonly fractionalSecond: string;
  readonly hour: string;
  readonly minute: string;
  readonly second: string;
} {
  const epochMs = epochNs / 1_000_000n;
  const subMsNs = epochNs % 1_000_000n;
  const date = new Date(Number(epochMs));
  return {
    date: date.toISOString().slice(0, 10),
    fractionalSecond: `${date.getUTCMilliseconds().toString().padStart(3, '0')}${subMsNs.toString().padStart(6, '0')}`,
    hour: date.getUTCHours().toString().padStart(2, '0'),
    minute: date.getUTCMinutes().toString().padStart(2, '0'),
    second: date.getUTCSeconds().toString().padStart(2, '0'),
  };
}

function formatDatetimeNsEpochValue(epochNs: bigint): string {
  const epochMs = epochNs / 1_000_000n;
  const subMsNs = epochNs % 1_000_000n;
  const date = new Date(Number(epochMs));
  const fractionalSecond = `${date.getUTCMilliseconds().toString().padStart(3, '0')}${subMsNs.toString().padStart(6, '0')}`.replace(
    /0+$/u,
    '',
  );
  const iso = date.toISOString().slice(0, 19);
  return fractionalSecond === '' ? `${iso}Z` : `${iso}.${fractionalSecond}Z`;
}

const compactCountFormat = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const standardCountFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const smallCountFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

function formatCompactCount(value: number): string {
  const magnitude = Math.abs(value);
  const formatter = magnitude >= 1_000
    ? compactCountFormat
    : magnitude < 10 ? smallCountFormat : standardCountFormat;
  return formatter.format(value);
}

/**
 * Evenly spaced ticks for a count axis, labelled compactly (`1.2K`). When
 * zooming makes neighbours round to the same label, the whole axis switches
 * to one shared precision so labels stay distinct.
 */
export function createHistogramCountTicks(
  range: HistogramRange,
  count = 5,
): readonly HistogramAxisTick[] {
  const safeCount = Math.max(2, Math.floor(count));
  const span = range.max - range.min;
  const values = Number.isFinite(span) && span > 0
    ? Array.from({ length: safeCount }, (_, index) => range.min + span * (index / (safeCount - 1)))
    : [range.min];
  const ticks = values.map((value) => ({ label: formatCompactCount(value), value }));
  if (new Set(ticks.map(({ label }) => label)).size === ticks.length) return ticks;

  const formatter = new Intl.NumberFormat('en-US', {
    maximumFractionDigits: Math.min(
      20,
      Math.max(1, 1 - Math.floor(Math.log10(span / (safeCount - 1)))),
    ),
    useGrouping: Math.max(Math.abs(range.min), Math.abs(range.max)) < 1_000_000,
  });
  const precise = values.map((value) => ({ label: formatter.format(value), value }));
  // Long grouped labels would not fit the left margin.
  return precise.some(({ label }) => label.length > 8)
    ? precise.map((tick) => ({ ...tick, label: tick.label.replaceAll(',', '') }))
    : precise;
}

/** Parameter label with its unit, unless the label already ends with it. */
export function formatHistogramAxisTitle(
  parameter: HistogramParameterSpec | undefined,
  fallback: string,
): string {
  if (parameter === undefined) return fallback;
  const { label, unit } = parameter;
  if (unit === undefined || unit === '') return label;
  const normalizedLabel = label.trim().toLowerCase();
  const normalizedUnit = unit.trim().toLowerCase();
  if (normalizedLabel.endsWith(`(${normalizedUnit})`) || normalizedLabel.endsWith(` ${normalizedUnit}`)) {
    return label;
  }
  return `${label} (${unit})`;
}

/** Count axis title for a histogram subplot, such as `# Temperature (°C)`. */
export function formatHistogramCountAxisTitle(
  parameter: HistogramParameterSpec | undefined,
  fallback: string,
): string {
  return `# ${formatHistogramAxisTitle(parameter, fallback)}`;
}
