import { Gauge } from 'lucide-react';
import { Suspense, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';

import { Button } from '../components/ui/button.tsx';
import { useTexts } from '../intl/LanguageProvider.tsx';
import { getLabTexts } from '../intl/texts/lab.ts';
import { cn, FOCUS_OUTLINE } from '../lib/utils.ts';
import { createThemeAwareTo } from '../state/themeMode.ts';
import { useDemoRenderer } from '../state/demoRenderer.ts';
import { useThemeMode } from '../theme/ThemeModeProvider.tsx';
import { ExplorerHeader } from './explorer/ExplorerHeader.tsx';
import { EXPERIMENTS, findExperiment } from './lab/experiments.ts';
import { LabReportContext } from './lab/labReport.ts';
import type { PlotInfo } from './lab/useLabRun.ts';

export function LabPage() {
  const t = useTexts(getLabTexts);
  const { search } = useLocation();
  const [params] = useSearchParams();
  const { themePreference } = useThemeMode();
  const [info, setInfo] = useState<PlotInfo | null>(null);
  const { id, Page } = findExperiment(params);
  // What an experiment keeps in the address means nothing to the next one.
  const linkTo = (experiment: string) => {
    const to = createThemeAwareTo('/lab', search, themePreference, { preserveKeys: ['renderer'] });
    return experiment === EXPERIMENTS[0]!.id ? to : `${to}${to.includes('?') ? '&' : '?'}experiment=${experiment}`;
  };
  const isDrawn = info !== null;
  // Between two pictures the header keeps what it said.
  const [requested] = useDemoRenderer();
  const [last, setLast] = useState<PlotInfo['renderer'] | null>(null);
  if (info !== null && info.renderer !== last) setLast(info.renderer);
  // After the first picture comes the rest of the lab, which is small. Then it asks for nothing from the network any more.
  useEffect(() => {
    if (!isDrawn) return;
    for (const { load } of EXPERIMENTS) load().catch(() => {});
    document.fonts.load('1em "Geist Mono Variable"').catch(() => {});
    // Someone may write a word with letters from all over Europe.
    for (const font of document.fonts) if (/^"?Geist Variable"?$/u.test(font.family)) font.load().catch(() => {});
  }, [isDrawn]);
  const tabsRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const tabs = tabsRef.current!;
    const show = () => {
      const active = tabs.querySelector<HTMLElement>('[aria-current]')!;
      tabs.scrollTo({ left: active.offsetLeft - (tabs.clientWidth - active.offsetWidth) / 2 });
    };
    // Also after a phone was turned, and with the names in another language.
    const resizing = new ResizeObserver(show);
    resizing.observe(tabs);
    show();
    return () => resizing.disconnect();
  }, [id, t]);
  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground roomy:h-dvh">
      <ExplorerHeader
        gpu={info}
        // In low windows the charts need its room.
        isPinned={false}
        links={<Button asChild size="sm" variant="ghost"><Link to={createThemeAwareTo('/explorer', search, themePreference, { preserveKeys: ['renderer'] })}>{t('Explorer')}</Link></Button>}
        openButton={id === 'test' ? null : (
          <Button asChild size="sm"><Link to={linkTo('test')}><Gauge aria-hidden="true" />{t('Test my device')}</Link></Button>
        )}
        overviewTo={createThemeAwareTo('/', search, themePreference)}
        renderer={info?.renderer ?? (requested === 'auto' ? last : requested)}
        sentence={(
          <>
            <span className="xl:hidden">{t('Lab: millions of points to play with')}</span>
            <span className="hidden xl:inline">{t('Lab: play with millions of points, and see how far this device goes')}</span>
          </>
        )}
      />
      <nav aria-label={t('Experiments')} className="relative flex shrink-0 gap-1 overflow-x-auto border-b border-border bg-card px-2 [scrollbar-width:none] sm:px-3" ref={tabsRef}>
        {EXPERIMENTS.map(({ Icon, id: experiment, name }) => (
          <Link
            aria-current={experiment === id ? 'page' : undefined}
            className={cn(
              'relative inline-flex h-11 shrink-0 items-center gap-2 rounded-md px-3 text-[0.8125rem] font-medium whitespace-nowrap text-muted-foreground no-underline hover:text-foreground',
              FOCUS_OUTLINE, 'focus-visible:-outline-offset-2',
              experiment === id && 'text-foreground after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full after:bg-foreground',
            )}
            key={experiment}
            to={linkTo(experiment)}
          >
            <Icon aria-hidden="true" className="size-4" />
            {t(name)}
          </Link>
        ))}
      </nav>
      <main className="flex min-h-0 flex-1 flex-col">
        <LabReportContext value={setInfo}>
          <Suspense fallback={<div className="flex-1" />}><Page key={id} /></Suspense>
        </LabReportContext>
      </main>
    </div>
  );
}
