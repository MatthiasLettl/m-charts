import { LOCALES } from './language.ts';

const GERMAN_SIGNS: Readonly<Record<string, string>> = { ',': '.', '.': ',' };
const GERMAN_UNITS: Readonly<Record<string, string>> = { B: ' Mrd.', K: ' Tsd.', M: ' Mio.', T: ' Bio.' };

/** Rewrites numbers in English style, such as `1,250.5`, `1.5M`, `2.5 kW` or `1 to 2`. Other text stays as it is. */
export function localizeNumber(text: string, locale: string): string {
  if (locale === LOCALES.en) return text;
  // Dates stay as they are.
  if (/^\d{4}-\d\d-\d\d.* to \d{4}-\d\d-\d\d/u.test(text)) return text.replace(' to ', ' bis ');
  const parts = text.split(' to ').map((part) => /^([+\-−]?\d[\d.,]*(?:e[+-]\d+|[KMBT])?)( \D.*|x)?$/u.exec(part));
  if (parts.includes(null)) return text;
  return parts.map((part) => `${part![1]!.replace(/[.,KMBT]/gu, (sign) => GERMAN_SIGNS[sign] ?? GERMAN_UNITS[sign]!)}${part![2]?.replace('normalized', 'normiert') ?? ''}`).join(' bis ');
}

/** What the texts of a page know about the numbers of their language. */
export const createFormats = (locale: string) => ({
  /** A short name for many rows, such as 5M. */
  compact: (value: number) => localizeNumber(
    value >= 999_995_000 ? `${Number((value / 1e9).toFixed(2))}B` : value >= 999_500 ? `${Number((value / 1e6).toFixed(2))}M` : `${Math.round(value / 1000)}K`, locale,
  ),
  /** With exactly as many digits. */
  fixed: (value: number, digits: number) => localizeNumber(value.toFixed(digits), locale),
  label: (text: string) => localizeNumber(text, locale),
  locale,
  number: (value: number, options?: Intl.NumberFormatOptions) => value.toLocaleString(locale, options),
});
export type Formats = ReturnType<typeof createFormats>;
