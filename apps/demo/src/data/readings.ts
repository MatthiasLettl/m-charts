/** The ways to understand the text of a cell. */
type Parse = (text: string) => number;
/** How a file writes what can be read in two ways. */
export type Style = 'comma' | 'day' | 'month' | 'point';
interface Reading { readonly parse: Parse; readonly style: Style | null }

const plainNumber: Parse = (text) => {
  const value = Number(text);
  // Ids can have more digits than a number holds. Rounded they would be other ids.
  if (Math.abs(value) > Number.MAX_SAFE_INTEGER && !/e/iu.test(text)) return NaN;
  return /^[+-]?0[box]/iu.test(text) ? NaN : value;
};
/** 1234.5 and 1,234.5 */
const pointNumber: Parse = (text) => (!text.includes(',') ? plainNumber(text)
  : /^[+-]?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/u.test(text) ? plainNumber(text.replaceAll(',', '')) : NaN);
/** 1234,5 and 1.234,5 */
const commaNumber: Parse = (text) => (!text.includes(',') && !text.includes('.') ? plainNumber(text)
  : /^[+-]?(\d+|[1-9]\d{0,2}(\.\d{3})+)(,\d+)?$/u.test(text) ? plainNumber(text.replaceAll('.', '').replace(',', '.')) : NaN);

const TIME = String.raw`(?:[T ]+(\d{1,2}):(\d{2})(?::(\d{2})(\.\d+)?)?\s*([AaPp][Mm])?)?\s*(Z|UTC|[+-]\d{2}(?::?\d{2})?)?$`;
const ISO_DATE = new RegExp(String.raw`^(\d{4})-(\d{1,2})-(\d{1,2})${TIME}`, 'u');
const ISO_SLASHED = new RegExp(String.raw`^(\d{4})/(\d{1,2})/(\d{1,2})${TIME}`, 'u');
const DOTTED_DATE = new RegExp(String.raw`^(\d{1,2})\.(\d{1,2})\.(\d{4})${TIME}`, 'u');
const SLASHED_DATE = new RegExp(String.raw`^(\d{1,2})/(\d{1,2})/(\d{4})${TIME}`, 'u');

/** Reads dates as UTC unless they name another zone, so that every visitor sees the same clock times. */
const dateParser = (pattern: RegExp, [year, month, day]: readonly [number, number, number]): Parse => (text) => {
  const match = pattern.exec(text);
  if (match === null) return NaN;
  const [y, m, d] = [Number(match[year]), Number(match[month]), Number(match[day])];
  const [clock, minutes, seconds] = [match[4], match[5], match[6]].map((part) => Number(part ?? 0)) as [number, number, number];
  // Some programs write the year 1 for no date.
  if (y < 100 || m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return NaN;
  const half = match[8]?.toLowerCase();
  if (minutes > 59 || seconds > 59 || (half === undefined ? clock > 23 : clock < 1 || clock > 12)) return NaN;
  const hours = half === undefined ? clock : clock % 12 + (half === 'pm' ? 12 : 0);
  const zone = /^([+-])(\d{2}):?(\d{2})?$/u.exec(match[9] ?? '');
  const [zoneHours, zoneMinutes] = [Number(zone?.[2] ?? 0), Number(zone?.[3] ?? 0)];
  if (zoneHours > 14 || zoneMinutes > 59) return NaN;
  const offset = (zoneHours * 60 + zoneMinutes) * (zone?.[1] === '-' ? -1 : 1);
  return Date.UTC(y, m - 1, d, hours, minutes - offset, seconds) + Number(match[7] ?? 0) * 1000;
};

/** `csv-wasm` knows them by their place. */
export const READINGS: readonly Reading[] = [
  { parse: dateParser(ISO_DATE, [1, 2, 3]), style: null },
  { parse: dateParser(ISO_SLASHED, [1, 2, 3]), style: null },
  { parse: dateParser(DOTTED_DATE, [3, 2, 1]), style: null },
  { parse: dateParser(SLASHED_DATE, [3, 1, 2]), style: 'month' },
  { parse: dateParser(SLASHED_DATE, [3, 2, 1]), style: 'day' },
  { parse: pointNumber, style: 'point' },
  { parse: commaNumber, style: 'comma' },
];
const DATES = [0, 1, 2, 3, 4];
const NUMBERS = [5, 6];

/** Values up to this count decide what a column holds. */
export const SAMPLE_SIZE = 2000;
/** Columns can start with many empty rows. */
export const MAX_SAMPLE_ROWS = 200_000;
/** Plots draw with single precision, which ends soon after. */
export const MAX_NUMBER = 1e37;
const MISSING = new Set(['', '-', 'n/a', 'na', 'nan', 'none', 'null']);

/** What a column holds. */
export type ColumnContent =
  | { readonly kind: 'category' }
  | { readonly kind: 'text' }
  /**
   * Texts have one or two readings. Dates such as 1/2/2024 and numbers such as 1.234 keep both until the end.
   * Without one the file has the numbers itself.
   */
  | { readonly kind: 'number' | 'time'; readonly readings: readonly number[] };

export function isMissing(value: unknown): boolean {
  if (typeof value !== 'string') return value === null || value === undefined || Number.isNaN(value);
  const first = value.charCodeAt(0);
  // Most cells start with a digit.
  return !(first >= 48 && first <= 57) && MISSING.has(value.trim().toLowerCase());
}

/** What the texts of a column are. Leaves out missing ones. */
export function decideTexts(known: readonly string[]): ColumnContent {
  if (known.length === 0) return { kind: 'text' };
  const texts = known.map((text) => text.trim());
  // The ways to read the column that fit almost every value.
  const find = (readings: readonly number[]) => {
    const hits = readings.map((reading) => texts.reduce((sum, text) => sum + (Number.isNaN(READINGS[reading]!.parse(text)) ? 0 : 1), 0));
    return { fitting: readings.filter((_, index) => hits[index]! >= texts.length * 0.95), most: Math.max(...hits) };
  };
  const [dates, numbers] = [find(DATES), find(NUMBERS)];
  if (dates.fitting.length > 0 && dates.most > numbers.most) return { kind: 'time', readings: dates.fitting };
  return numbers.fitting.length > 0 ? { kind: 'number', readings: numbers.fitting } : { kind: 'category' };
}

/** Neither a number nor a date. */
export const isName = (cell: string) => {
  const text = cell.trim();
  return !/^\d+$/u.test(text) && READINGS.every(({ parse }) => Number.isNaN(parse(text)));
};
