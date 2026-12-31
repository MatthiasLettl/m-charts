import { useLanguage } from '../intl/LanguageProvider.tsx';
import { useThemeMode } from '../theme/ThemeModeProvider.tsx';
import { getDocsUrl } from './demoRouteMeta.ts';

/** Pages of the documentation, or its start page, in the language and the theme that someone chose here. */
export function useDocsUrl(): (page?: string) => string {
  const { language } = useLanguage();
  const { themePreference } = useThemeMode();
  return (page) => getDocsUrl(language, themePreference, page);
}
