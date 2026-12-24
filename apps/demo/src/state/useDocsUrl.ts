import { useLanguage } from '../intl/LanguageProvider.tsx';
import { useThemeMode } from '../theme/ThemeModeProvider.tsx';
import { getDocsUrl } from './demoRouteMeta.ts';

/** The documentation in the language and the theme that someone chose here. */
export function useDocsUrl(): string {
  const { language } = useLanguage();
  const { themePreference } = useThemeMode();
  return getDocsUrl(language, themePreference);
}
