import { ArrowRight } from 'lucide-react';

import { Button } from '../../components/ui/button.tsx';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getOverviewTexts } from '../../intl/texts/overview.ts';
import { cn, FOCUS_OUTLINE } from '../../lib/utils.ts';
import { useDocsUrl } from '../../state/useDocsUrl.ts';

/** One page of each part of the documentation. */
const PARTS = [
  ['tutorials/first-chart', 'Your first chart', 'From an empty project to a million points.'],
  ['guides/loading-data', 'Recipes', 'Load data, link charts, change gestures and colors.'],
  ['explanation/how-it-works', 'How it works', 'Why it is fast, and what happens to your rows.'],
  ['reference/common', 'Reference', 'Every option, command and event.'],
] as const;

export function DocsLinks() {
  const t = useTexts(getOverviewTexts);
  const getUrl = useDocsUrl();
  return (
    <section aria-labelledby="start-docs" className="mt-12 lg:mt-16">
      <div className="flex flex-wrap items-end justify-between gap-x-12 gap-y-4">
        <div className="max-w-xl">
          <h3 className="m-0 text-lg leading-snug font-semibold tracking-tight" id="start-docs">{t('Read up on it')}</h3>
          <p className="m-0 mt-1 text-[0.9375rem] leading-normal text-pretty text-muted-foreground">
            {t('The documentation is searchable and has running examples.')}
          </p>
        </div>
        <Button asChild className="max-sm:w-full" size="lg" variant="outline">
          <a href={getUrl()} rel="noreferrer" target="_blank">{t('Open the documentation')}<ArrowRight aria-hidden="true" /></a>
        </Button>
      </div>
      <ul className="m-0 mt-5 grid list-none overflow-hidden rounded-xl border border-border bg-border p-0 shadow-xs max-sm:gap-y-px sm:grid-cols-2 sm:gap-px lg:grid-cols-4">
        {PARTS.map(([page, title, text]) => (
          <li className="flex" key={page}>
            <a
              className={cn('group/part grow bg-card p-4 no-underline transition-colors hover:bg-accent sm:p-5', FOCUS_OUTLINE, 'focus-visible:outline-offset-[-2px]')}
              href={getUrl(page)} rel="noreferrer" target="_blank"
            >
              <span className="flex items-center gap-1.5 text-[0.9375rem] font-semibold text-foreground">
                {t(title)}
                <ArrowRight aria-hidden="true" className="size-4 text-muted-foreground transition-transform duration-200 group-hover/part:translate-x-0.5 motion-reduce:transition-none" />
              </span>
              <span className="mt-1 block text-sm leading-normal text-pretty text-muted-foreground">{t(text)}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
