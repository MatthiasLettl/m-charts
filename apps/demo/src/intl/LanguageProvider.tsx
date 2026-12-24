import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';

import { parseLanguage, writeLanguage, type Language } from './language.ts';

interface LanguageContextValue {
  readonly language: Language;
  readonly setLanguage: (language: Language) => void;
}

const LanguageContext = createContext<LanguageContextValue | null>(null);

/** Keeps the language in the address, like the theme. Only the visitor changes it. */
export function LanguageProvider({ children }: { children: ReactNode }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const language = parseLanguage(searchParams);
  useEffect(() => { document.documentElement.lang = language; }, [language]);
  const value = useMemo<LanguageContextValue>(() => ({
    language,
    setLanguage(next) {
      // Routes write some state straight to history, so start from the live URL.
      setSearchParams(writeLanguage(new URLSearchParams(window.location.search), next), { replace: true });
    },
  }), [language, setSearchParams]);
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useLanguage(): LanguageContextValue {
  const value = useContext(LanguageContext);
  if (value === null) throw new Error('useLanguage must be used within LanguageProvider.');
  return value;
}

/** The texts of a page in the language of the visitor, for example `useTexts(getMapTexts)`. */
// eslint-disable-next-line react-refresh/only-export-components
export const useTexts = <Texts,>(getTexts: (language: Language) => Texts): Texts => getTexts(useLanguage().language);
