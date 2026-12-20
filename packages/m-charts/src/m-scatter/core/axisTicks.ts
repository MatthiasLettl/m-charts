import type {
  FastScatterCategoricalAxis,
  FastScatterDatetimeNsAxis,
  FastScatterEncodedAxis,
  FastScatterNumericAxis,
} from './axisSchema.js';
import type { FastScatterRange } from './types.js';

export interface FastScatterAxisTick {
  label: string;
  value: number;
}

export interface FastScatterAxisTickOptions {
  count?: number;
  range: FastScatterRange;
}

export interface FastScatterDatetimeTickContext {
  sharedDateLabel?: string;
}

export function createFastScatterAxisTicks(
  axis: FastScatterEncodedAxis | undefined,
  options: FastScatterAxisTickOptions,
): FastScatterAxisTick[] {
  if (axis === undefined || axis.kind === 'numeric') {
    return createNumericTicks(axis, options);
  }

  if (axis.kind === 'datetime-ns') {
    return createDatetimeNsTicks(axis, options);
  }

  return createCategoricalTicks(axis, options.range);
}

export function formatFastScatterAxisValue(
  axis: FastScatterEncodedAxis | undefined,
  encodedValue: number,
): string {
  if (axis === undefined || axis.kind === 'numeric') {
    return formatNumericValue(
      encodedValue * (axis?.encodedScale ?? 1) + (axis?.encodedOffset ?? 0),
      axis?.unit,
    );
  }

  if (axis.kind === 'datetime-ns') {
    return formatDatetimeNsValue(axis, encodedValue);
  }

  const category = axis.categories.find(
    (candidate) => candidate.encoded === Math.round(encodedValue),
  );

  if (axis.kind === 'boolean') {
    return formatBooleanCategoryLabel(category?.value, encodedValue);
  }

  return category?.label ?? String(encodedValue);
}

export function formatFastScatterDatetimeNsEpochValue(epochNsValue: string): string {
  const epochNs = BigInt(epochNsValue);

  return formatDatetimeNsEpochValue(epochNs);
}

export function createFastScatterDatetimeTickContext(
  axis: FastScatterEncodedAxis | undefined,
  { count = 5, range }: FastScatterAxisTickOptions,
): FastScatterDatetimeTickContext {
  if (axis?.kind !== 'datetime-ns') {
    return {};
  }

  const ticks = createDatetimeNsTicks(axis, { count, range });
  const sharedDateLabel = getSharedUtcDateLabel(axis, ticks);

  return sharedDateLabel === undefined ? {} : { sharedDateLabel };
}

function createNumericTicks(
  axis: FastScatterNumericAxis | undefined,
  { count = 5, range }: FastScatterAxisTickOptions,
): FastScatterAxisTick[] {
  const safeCount = Math.max(2, Math.floor(count));
  const span = Math.max(1e-9, range.max - range.min);

  const values = Array.from({ length: safeCount }, (_, index) => range.min + (span * index) / (safeCount - 1));
  // Positions stay encoded; labels show the decoded value. Add digits until no
  // two ticks share a label, e.g. on a narrow zoom.
  const decoded = values.map((value) => value * (axis?.encodedScale ?? 1) + (axis?.encodedOffset ?? 0));
  let labels = decoded.map((value) => formatNumericValue(value, axis?.unit));
  for (let extraDigits = 1; extraDigits <= 8 && new Set(labels).size < labels.length; extraDigits += 1) {
    const candidate = decoded.map((value) => formatNumericValue(value, axis?.unit, extraDigits));
    // A near-constant range never separates; keep the short labels then.
    if (new Set(candidate).size === candidate.length) labels = candidate;
  }
  return values.map((value, index) => ({ label: labels[index]!, value }));
}

function createCategoricalTicks(
  axis: FastScatterCategoricalAxis,
  range: FastScatterRange,
): FastScatterAxisTick[] {
  return axis.categories
    .filter((category) => category.encoded >= range.min && category.encoded <= range.max)
    .map((category) => ({
      label:
        axis.kind === 'boolean'
          ? formatBooleanCategoryLabel(category.value, category.encoded)
          : category.label,
      value: category.encoded,
    }));
}

function formatBooleanCategoryLabel(
  categoryValue: string | undefined,
  encodedValue: number,
): string {
  if (categoryValue === 'false' || categoryValue === 'true') {
    return categoryValue;
  }

  return Math.round(encodedValue) === 0 ? 'false' : 'true';
}

function createDatetimeNsTicks(
  axis: FastScatterDatetimeNsAxis,
  { count = 5, range }: FastScatterAxisTickOptions,
): FastScatterAxisTick[] {
  const safeCount = Math.max(2, Math.floor(count));
  const span = Math.max(1e-9, range.max - range.min);
  const spanMs = span * (axis.encodedScaleMs ?? 1);
  const ticks = Array.from({ length: safeCount }, (_, index) => ({
    label: '',
    value: range.min + (span * index) / (safeCount - 1),
  }));
  // Start at the precision the span suggests and add detail until no two
  // ticks share a label, e.g. "2024-06-02" becomes "06-02 07:12".
  const withDate = spanMs >= ONE_DAY_MS;
  const precisions = DATETIME_TICK_PRECISIONS.slice(
    DATETIME_TICK_PRECISIONS.indexOf(selectDatetimeTickPrecision(spanMs)),
  );
  for (const precision of precisions) {
    const labels = ticks.map((tick) => formatDatetimeNsTickValue(axis, tick.value, precision, withDate));
    ticks.forEach((tick, index) => {
      tick.label = labels[index]!;
    });
    if (new Set(labels).size === labels.length) break;
  }
  return ticks;
}

function formatNumericValue(value: number, unit: string | undefined, extraDigits = 0): string {
  const magnitude = Math.abs(value);
  const digits = (magnitude >= 1000 ? 0 : magnitude >= 10 ? 1 : 2) + extraDigits;
  const formatted = value.toFixed(Math.min(20, digits));

  return unit === undefined || unit === '' ? formatted : `${formatted} ${unit}`;
}

function formatDatetimeNsValue(
  axis: FastScatterDatetimeNsAxis,
  encodedMs: number,
): string {
  const offsetNs = BigInt(Math.round(encodedMs * (axis.encodedScaleMs ?? 1) * 1_000_000));
  const epochNs = axis.datetimeOriginNsBigInt + offsetNs;

  return formatDatetimeNsEpochValue(epochNs);
}

type DatetimeTickPrecision = 'date' | 'minute' | 'second' | 'fractional';

const DATETIME_TICK_PRECISIONS: readonly DatetimeTickPrecision[] = [
  'date',
  'minute',
  'second',
  'fractional',
];

const ONE_SECOND_MS = 1000;
const ONE_HOUR_MS = 3_600_000;
const ONE_DAY_MS = 86_400_000;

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

function formatDatetimeNsTickValue(
  axis: FastScatterDatetimeNsAxis,
  encodedMs: number,
  precision: DatetimeTickPrecision,
  withDate = false,
): string {
  const epochNs = axis.datetimeOriginNsBigInt + BigInt(
    Math.round(encodedMs * (axis.encodedScaleMs ?? 1) * 1_000_000),
  );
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

function getSharedUtcDateLabel(
  axis: FastScatterDatetimeNsAxis,
  ticks: readonly FastScatterAxisTick[],
): string | undefined {
  if (ticks.length === 0) {
    return undefined;
  }

  const dates = new Set(
    ticks.map((tick) =>
      getUtcDateTimeParts(
        axis.datetimeOriginNsBigInt + BigInt(
          Math.round(tick.value * (axis.encodedScaleMs ?? 1) * 1_000_000),
        ),
      ).date,
    ),
  );

  if (dates.size !== 1) {
    return undefined;
  }

  const [date] = dates;

  return date === undefined ? undefined : `${date} UTC`;
}

function getUtcDateTimeParts(epochNs: bigint): {
  date: string;
  fractionalSecond: string;
  hour: string;
  minute: string;
  second: string;
} {
  const epochMs = epochNs / 1_000_000n;
  const subMsNs = epochNs % 1_000_000n;
  const iso = new Date(Number(epochMs)).toISOString();

  return {
    date: iso.slice(0, 10),
    fractionalSecond: `${iso.slice(20, 23)}${subMsNs.toString().padStart(6, '0')}`,
    hour: iso.slice(11, 13),
    minute: iso.slice(14, 16),
    second: iso.slice(17, 19),
  };
}

function formatDatetimeNsEpochValue(epochNs: bigint): string {
  const epochMs = epochNs / 1_000_000n;
  const subMsNs = epochNs % 1_000_000n;
  const date = new Date(Number(epochMs));
  const iso = date.toISOString();

  if (subMsNs === 0n) {
    return iso.replace('T', ' ').replace('Z', ' UTC');
  }

  const nsRemainder = subMsNs.toString().padStart(6, '0');

  return `${iso.replace('Z', '')}${nsRemainder} UTC`;
}
