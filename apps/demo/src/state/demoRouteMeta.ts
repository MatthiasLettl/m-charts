import type { Language } from '../intl/language.ts';
import { THEME_PARAM_NAME, type ThemePreference } from './themeMode.ts';
import { SITE_URL } from '../pageMeta.ts';

export const REPOSITORY_URL = 'https://github.com/MatthiasLettl/m-charts';
/** The documentation belongs to the hosted site. `pnpm dev` only serves the demo. */
export const getDocsUrl = (language: Language, theme: ThemePreference, page = '') =>
  `${import.meta.env.DEV ? SITE_URL : ''}/docs/${language === 'en' ? '' : `${language}/`}${page && `${page}/`}${theme === 'system' ? '' : `?${THEME_PARAM_NAME}=${theme}`}`;

/** All of it in one file, for agents. */
export const DOCS_FILE_URL = `${import.meta.env.DEV ? SITE_URL : ''}/docs/llms-full.txt`;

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

export function parseStreamKind(params: URLSearchParams): 'function' | 'local' | null {
  const value = params.get('webgpuData');
  if (value === 'stream-local') return 'local';
  if (value === 'stream-function') return 'function';
  return null;
}
