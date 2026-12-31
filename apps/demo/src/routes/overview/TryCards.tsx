import { ArrowRight, Gauge, Wind, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';

// scripts/capture-start-page.ts takes these pictures from the running explorer and lab.
import explorer from '../../assets/explorer.webp';
import wall from '../../assets/lab.webp';
import { Button } from '../../components/ui/button.tsx';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getOverviewTexts } from '../../intl/texts/overview.ts';

const withParam = (to: string, param: string) => `${to}${to.includes('?') ? '&' : '?'}${param}`;

/** The explorer and the lab, equally large. */
export function TryCards({ explorerTo, labTo }: { explorerTo: string; labTo: string }) {
  const t = useTexts(getOverviewTexts);
  return (
    <div className="grid gap-5 md:grid-cols-2 lg:gap-6">
      <TryCard
        id="explorer-card" more={{ icon: Wind, label: t('See wind turbines'), to: withParam(explorerTo, 'sample=wind') }}
        open={{ label: t('Open the explorer'), to: explorerTo }} picture={{ height: 1308, src: explorer, width: 2324 }}
        text={t('Open a CSV or Parquet file, or start with sample data. Select in one chart, and the same rows light up in all others. Your file stays in your browser.')}
        title={t('What is in your data?')}
      />
      <TryCard
        id="lab-card" more={{ icon: Gauge, label: t('Test my device'), to: withParam(labTo, 'experiment=test') }}
        open={{ label: t('Open the lab'), to: withParam(labTo, 'experiment=wall') }} picture={{ height: 1036, src: wall, width: 3000 }}
        text={t('Drag across a wall of linked charts, let half a million new rows arrive per second, or write your name with points. The device test shows where the limit is, and why.')}
        title={t('How far does your device go?')}
      />
    </div>
  );
}

interface TryCardProps {
  id: string;
  more: { icon: LucideIcon; label: string; to: string };
  open: { label: string; to: string };
  picture: { height: number; src: string; width: number };
  text: string;
  title: string;
}

/** A picture with words below it. Always dark, as the picture is. */
function TryCard({ id, more, open, picture, text, title }: TryCardProps) {
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col overflow-hidden rounded-2xl border border-border bg-card text-foreground shadow-xs" data-theme="dark">
      <img alt="" className="block aspect-video h-auto w-full object-cover object-[74%_50%]" loading="lazy" {...picture} />
      <div className="flex flex-1 flex-col border-t border-border p-5 sm:p-6 lg:p-8">
        <h2 className="m-0 text-[1.75rem] leading-[1.15] font-semibold tracking-[-0.02em] text-balance xl:text-[2rem]" id={`${id}-title`}>{title}</h2>
        <p className="m-0 mt-3 mb-6 text-base leading-relaxed text-pretty text-muted-foreground">{text}</p>
        <div className="mt-auto grid gap-2.5 sm:max-md:flex lg:flex">
          <Button asChild size="lg"><Link to={open.to}>{open.label}<ArrowRight aria-hidden="true" /></Link></Button>
          <Button asChild size="lg" variant="outline"><Link to={more.to}><more.icon aria-hidden="true" />{more.label}</Link></Button>
        </div>
      </div>
    </section>
  );
}
