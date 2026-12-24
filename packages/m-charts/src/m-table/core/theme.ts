import { SERIES_COLORS, SERIES_COLORS_DARK } from '../../xy-plot/core/seriesColors.js';
import type { TableFont, TableTheme } from './types.js';

export type ResolvedTableTheme = Required<TableTheme> & { readonly isDark: boolean };

export interface TableFonts {
  readonly base: TableFont;
  /** For numbers and times, so that digits line up. */
  readonly number: TableFont;
}

export const DEFAULT_FONT_SIZE = 13;
export const DEFAULT_NUMBER_FAMILY = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';

/** Follows the text color of the page, so that a table fits into light and dark pages. */
export function resolveTableTheme(theme: TableTheme | undefined, pageColor: string, isLightText: boolean): ResolvedTableTheme {
  const isDark = isLightText;
  const colors = (isDark ? SERIES_COLORS_DARK : SERIES_COLORS).map(([red, green, blue]) => `rgb(${red} ${green} ${blue})`);
  const textColor = theme?.textColor ?? (pageColor || (isDark ? '#f8fafc' : '#0f172a'));
  return {
    backgroundColor: 'transparent',
    barColor: colors[0]!,
    categoryColors: colors,
    hoverColor: isDark ? 'rgb(148 163 184 / 0.16)' : 'rgb(100 116 139 / 0.12)',
    lineColor: isDark ? 'rgb(148 163 184 / 0.2)' : 'rgb(100 116 139 / 0.2)',
    mutedTextColor: isDark ? '#94a3b8' : '#64748b',
    negativeBarColor: colors[1]!,
    // The color of selections in the other charts, dark enough for a white tick.
    selectionColor: isDark ? '#c98500' : '#b27d00',
    ...Object.fromEntries(Object.entries(theme ?? {}).filter(([, value]) => value !== undefined)),
    isDark,
    textColor,
  };
}

export function toCssFont({ family = 'sans-serif', size = DEFAULT_FONT_SIZE, style = 'normal', weight = 400 }: TableFont): string {
  return `${style} ${weight} ${size}px ${family}`;
}
