import { Languages } from 'lucide-react';

import { Popover } from '../components/ui/popover.tsx';
import { SegmentedControl, SegmentedControlItem } from '../components/ui/segmented-control.tsx';
import { LANGUAGES, type Language } from './language.ts';
import { useLanguage, useTexts } from './LanguageProvider.tsx';
import { getCommonTexts } from './texts/common.ts';

/** Every language in its own words, so that everyone finds theirs. */
const NAMES: Readonly<Record<Language, string>> = { de: 'Deutsch', en: 'English' };

/** The language choice behind one icon button, for the page headers. */
export function LanguageSwitch() {
  const { language } = useLanguage();
  const t = useTexts(getCommonTexts);
  const label = t('Language: {$name}', { name: NAMES[language] });
  return (
    <Popover aria-label={label} content={<LanguageOptions />} data-testid="language-switch" size="icon" title={label} variant="ghost">
      <Languages aria-hidden="true" />
    </Popover>
  );
}

export function LanguageOptions() {
  const { language, setLanguage } = useLanguage();
  const t = useTexts(getCommonTexts);
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-xs text-muted-foreground">{t('Language')}</p>
      <SegmentedControl aria-label={t('Language')} className="gap-0.5 p-0.5" onValueChange={(value) => setLanguage(value as Language)} value={language}>
        {LANGUAGES.map((value) => (
          <SegmentedControlItem className="px-2 py-1 pr-5 pointer-coarse:py-2 pointer-coarse:[&>span]:top-2.5 font-medium whitespace-nowrap" key={value} lang={value} value={value}>{NAMES[value]}</SegmentedControlItem>
        ))}
      </SegmentedControl>
    </div>
  );
}
