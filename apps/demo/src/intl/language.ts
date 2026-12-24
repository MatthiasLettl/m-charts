/** English is the default and stays out of the URL. */
export const LANGUAGES = ['en', 'de'] as const;
export type Language = (typeof LANGUAGES)[number];
export const LANGUAGE_PARAM_NAME = 'lang';
export const LOCALES: Readonly<Record<Language, string>> = { de: 'de-DE', en: 'en-US' };

export const parseLanguage = (params: URLSearchParams): Language =>
  LANGUAGES.find((language) => language === params.get(LANGUAGE_PARAM_NAME)) ?? LANGUAGES[0];

export function writeLanguage(params: URLSearchParams, language: Language): URLSearchParams {
  const next = new URLSearchParams(params);
  if (language === LANGUAGES[0]) next.delete(LANGUAGE_PARAM_NAME);
  else next.set(LANGUAGE_PARAM_NAME, language);
  return next;
}
