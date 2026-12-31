import { ArrowRight, Gauge } from 'lucide-react';
import { Link } from 'react-router-dom';

// scripts/capture-start-page.ts takes this picture from the running lab.
import wall from '../../assets/lab.webp';
import { Button } from '../../components/ui/button.tsx';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getOverviewTexts } from '../../intl/texts/overview.ts';

/** Words next to a wall of charts, or below it where the room is short. Always dark, as its picture is. */
export function LabBanner({ labTo }: { labTo: string }) {
  const t = useTexts(getOverviewTexts);
  const open = (experiment: string) => `${labTo}${labTo.includes('?') ? '&' : '?'}experiment=${experiment}`;
  return (
    <section aria-labelledby="lab-banner-title" className="relative overflow-hidden rounded-2xl border border-border bg-card text-foreground shadow-xs" data-theme="dark">
      <img
        alt="" className="block aspect-video h-auto w-full object-cover object-[74%_50%] sm:max-lg:aspect-[5/2] lg:absolute lg:inset-0 lg:aspect-auto lg:h-full" height={1036} loading="lazy"
        src={wall} width={3000}
      />
      <div aria-hidden="true" className="absolute inset-y-0 left-0 w-[42rem] bg-linear-to-r from-card from-66% to-transparent max-lg:hidden" />
      <div className="relative p-5 max-lg:border-t max-lg:border-border sm:p-8 lg:flex lg:min-h-[27rem] lg:max-w-[29rem] lg:flex-col lg:justify-center lg:p-12">
        <h2 className="m-0 text-[1.75rem] leading-[1.15] font-semibold tracking-[-0.02em] text-balance sm:text-4xl" id="lab-banner-title">{t('How far does your device go?')}</h2>
        <p className="m-0 mt-4 text-base leading-relaxed text-pretty text-muted-foreground">
          {t('Drag across a wall of linked charts, let half a million new rows arrive per second, or write your name with points. The device test shows where the limit is, and why.')}
        </p>
        <div className="mt-6 grid gap-2.5 sm:flex">
          <Button asChild size="lg"><Link to={open('wall')}>{t('Open the lab')}<ArrowRight aria-hidden="true" /></Link></Button>
          <Button asChild size="lg" variant="outline"><Link to={open('test')}><Gauge aria-hidden="true" />{t('Test my device')}</Link></Button>
        </div>
      </div>
    </section>
  );
}
