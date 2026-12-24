import type { Language } from '../intl/language.ts';
import { THEME_PARAM_NAME, type ThemePreference } from './themeMode.ts';
import { SITE_URL } from '../pageMeta.ts';

export const REPOSITORY_URL = 'https://github.com/MatthiasLettl/m-charts';
/** The documentation belongs to the hosted site. `pnpm dev` only serves the demo. */
export const getDocsUrl = (language: Language, theme: ThemePreference) =>
  `${import.meta.env.DEV ? SITE_URL : ''}/docs/${language === 'en' ? '' : `${language}/`}${theme === 'system' ? '' : `?${THEME_PARAM_NAME}=${theme}`}`;

/** Short label for a dataset metric while no dataset is loaded. */
export function describePendingDataset(status: string) {
  if (status === 'missing') return 'not generated';
  if (status === 'generating') return 'generating';
  if (status === 'error') return 'unavailable';
  return 'loading';
}

export function describeRouteVariant({
  barMode = false,
  streamKind = null,
  tableMode,
}: {
  barMode?: boolean;
  streamKind?: string | null;
  tableMode: string;
}) {
  if (barMode) return 'Pre-aggregated bars';
  if (streamKind === 'function') return 'Server stream';
  if (streamKind === 'http') return 'HTTP stream';
  if (streamKind !== null) return 'Streaming';
  return tableMode === 'multi' ? 'Multiple tables' : 'One table';
}

/** Bare URLs open the sample fixtures. `points` or `webgpuData` open the paged
 * or streaming dataset. The choice never depends on the renderer. */
export function usesPagedDataset(params: URLSearchParams) {
  return params.has('points') || params.has('webgpuData');
}

export function parseStreamKind(params: URLSearchParams): 'function' | 'local' | null {
  const value = params.get('webgpuData');
  if (value === 'stream-local') return 'local';
  if (value === 'stream-function') return 'function';
  return null;
}
