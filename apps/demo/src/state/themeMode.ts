import { LANGUAGE_PARAM_NAME } from '../intl/language.ts';

export type ThemeMode = 'light' | 'dark';

/** What the user chose. `system` follows the device and stays out of the URL. */
export const THEME_PREFERENCES = ['system', 'light', 'dark'] as const;

export type ThemePreference = (typeof THEME_PREFERENCES)[number];

// apps/demo/index.html repeats this default in its pre-paint theme script.
export const DEFAULT_THEME_PREFERENCE: ThemePreference = 'system';
export const THEME_PARAM_NAME = 'theme';
const SCATTER_ROUTE_SEARCH_KEYS = [
  'mode',
  'axis',
  'xMin',
  'xMax',
  'aMin',
  'aMax',
  'bMin',
  'bMax',
  'cMin',
  'cMax',
  // The renderer choice is a view setting like the mode and viewport.
  'renderer',
] as const;

interface CreateThemeAwareToOptions {
  preserveKeys?: readonly string[];
}

export function parseThemePreference(params: URLSearchParams): ThemePreference {
  const value = params.get(THEME_PARAM_NAME);

  return isThemePreference(value) ? value : DEFAULT_THEME_PREFERENCE;
}

export function writeThemePreference(
  params: URLSearchParams,
  preference: ThemePreference,
): URLSearchParams {
  const nextParams = new URLSearchParams(params);

  if (preference === DEFAULT_THEME_PREFERENCE) {
    nextParams.delete(THEME_PARAM_NAME);
  } else {
    nextParams.set(THEME_PARAM_NAME, preference);
  }

  return nextParams;
}

export function createThemeAwareTo(
  path: string,
  currentSearch: string | URLSearchParams,
  preference: ThemePreference,
  options: CreateThemeAwareToOptions = {},
): string {
  const currentParams =
    typeof currentSearch === 'string'
      ? new URLSearchParams(currentSearch)
      : new URLSearchParams(currentSearch);
  const params = new URLSearchParams();
  const preserveKeys = new Set<string>([
    LANGUAGE_PARAM_NAME,
    ...getDefaultSearchKeys(path),
    ...(options.preserveKeys ?? []),
  ]);

  for (const key of preserveKeys) {
    const values = currentParams.getAll(key);

    for (const value of values) {
      params.append(key, value);
    }
  }

  const search = writeThemePreference(params, preference).toString();

  return search === '' ? path : `${path}?${search}`;
}

export function isThemePreference(value: string | null): value is ThemePreference {
  return THEME_PREFERENCES.includes(value as ThemePreference);
}

function getDefaultSearchKeys(path: string): readonly string[] {
  if (path === '/m-scatter') {
    return SCATTER_ROUTE_SEARCH_KEYS;
  }

  return [];
}
