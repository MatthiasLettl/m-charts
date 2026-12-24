import { messages } from '@ccssmnn/intl';
import { createIntlForReact } from '@ccssmnn/intl/react';
import type { ReactNode } from 'react';

import { LOCALES } from './language.ts';
import { useLanguage } from './LanguageProvider.tsx';

type TextWithLink = `${string}{#link}${string}{/link}${string}`;

const { IntlProvider, T } = createIntlForReact(messages({ text: '{#link}link{/link}' }), LOCALES.en);

/** One sentence with a link in it, which every language can put somewhere else. */
export function LinkText<const German extends Readonly<Record<TextWithLink, TextWithLink>>>({ german, link, text }: {
  german: German;
  link: (props: { children: ReactNode }) => ReactNode;
  text: keyof German & string;
}) {
  const { language } = useLanguage();
  return (
    <IntlProvider locale={LOCALES[language]} messages={messages({ text: (language === 'de' ? german[text as TextWithLink] : text) as '{#link}link{/link}' })}>
      <T components={{ link }} k="text" />
    </IntlProvider>
  );
}
