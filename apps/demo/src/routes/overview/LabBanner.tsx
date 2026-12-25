import { ArrowRight, Gauge } from 'lucide-react';
import { Link } from 'react-router-dom';

// scripts/capture-start-page.ts takes these pictures from the running lab.
import galaxyDark from '../../assets/lab-dark.webp';
import galaxyLight from '../../assets/lab-light.webp';
import { Button } from '../../components/ui/button.tsx';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getOverviewTexts } from '../../intl/texts/overview.ts';
import { useThemeMode } from '../../theme/ThemeModeProvider.tsx';

/** Words next to a galaxy, or below it where the room is short. */
export function LabBanner({ labTo }: { labTo: string }) {
  const t = useTexts(getOverviewTexts);
  const { themeMode } = useThemeMode();
  return (
    <section aria-labelledby="lab-banner-title" className="relative overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
      <img
        alt="" className="block aspect-video h-auto w-full object-cover object-[74%_50%] sm:max-lg:aspect-[5/2] lg:absolute lg:inset-0 lg:aspect-auto lg:h-full" height={880} loading="lazy"
        src={themeMode === 'dark' ? galaxyDark : galaxyLight} width={2464}
      />
      <div aria-hidden="true" className="absolute inset-y-0 left-0 w-[36rem] bg-linear-to-r from-[#fbfaf6] from-45% to-transparent max-lg:hidden dark:from-[#05060a]" />
      <div className="relative p-5 max-lg:border-t max-lg:border-border sm:p-8 lg:flex lg:min-h-[27rem] lg:max-w-[29rem] lg:flex-col lg:justify-center lg:p-12">
        <h2 className="m-0 text-[1.75rem] leading-[1.15] font-semibold tracking-[-0.02em] text-balance sm:text-4xl" id="lab-banner-title">{t('How far does your device go?')}</h2>
        <p className="m-0 mt-4 text-base leading-relaxed text-pretty text-muted-foreground">
          {t('Fly into a galaxy of five million stars, let half a million new rows arrive per second, or write your name with points. The device test shows where the limit is, and why.')}
        </p>
        <div className="mt-6 grid gap-2.5 sm:flex">
          <Button asChild size="lg"><Link to={labTo}>{t('Open the lab')}<ArrowRight aria-hidden="true" /></Link></Button>
          <Button asChild size="lg" variant="outline">
            <Link to={`${labTo}${labTo.includes('?') ? '&' : '?'}experiment=test`}><Gauge aria-hidden="true" />{t('Test my device')}</Link>
          </Button>
        </div>
      </div>
    </section>
  );
}
