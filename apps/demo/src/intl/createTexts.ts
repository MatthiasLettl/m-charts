import { createIntl, type messages } from '@ccssmnn/intl';

import { createFormats } from './formats.ts';
import { LOCALES, type Language } from './language.ts';

type Catalog = Readonly<Record<string, string>>;
/** What stands in braces: parameters and markup. */
type Placeholders<Text> = Text extends `${string}{${infer Name}}${infer Rest}` ? Name | Placeholders<Rest> : never;
/** Both languages need the same placeholders, in any order. */
type Checked<German extends Catalog> = {
  readonly [Text in keyof German]: [Placeholders<Text>, Placeholders<German[Text]>] extends [Placeholders<German[Text]>, Placeholders<Text>]
    ? German[Text] : 'The placeholders differ from the English text';
};
/** The English texts are the keys, so the code of a page reads like the page. */
type English<German extends Catalog> = { readonly [Text in keyof German & string]: Text };

/** The texts without placeholders, for constants that a component translates later. */
export type PlainText<Texts extends (key: never, ...rest: never) => string> = Exclude<Parameters<Texts>[0], `${string}{${string}`>;

/** Takes the German texts by their English ones. */
export function createTexts<const German extends Catalog>(german: Checked<German> & German) {
  const catalogs = { de: german, en: Object.fromEntries(Object.keys(german).map((text) => [text, text])) };
  const create = (language: Language) => {
    const formats = createFormats(LOCALES[language]);
    const translate = createIntl(catalogs[language] as unknown as ReturnType<typeof messages<English<German>>>, LOCALES[language]);
    const read = (text: string) => (Object.hasOwn(german, text) ? (translate as unknown as (key: string) => string)(text) : null);
    return Object.assign(translate, formats, {
      /** For text from a table or a chart, such as `# Distance (km)` or `1.5K`. It stays as it is when nothing is known about it. */
      known: (text: string): string => read(text)
        ?? text.replace(/^(# )?(.+?)( \([^)]*\))?$/u, (all: string, sign = '', name: string, unit = '') => {
          const translated = read(name);
          return translated === null ? formats.label(all) : `${sign}${translated}${unit}`;
        }),
    });
  };
  const created: Partial<Record<Language, ReturnType<typeof create>>> = {};
  /** The same function for the same language, so effects and memos can depend on it. */
  return Object.assign((language: Language) => (created[language] ??= create(language)), { english: Object.keys(german) });
}
