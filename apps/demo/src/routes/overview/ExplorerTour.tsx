import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { cn, FOCUS_OUTLINE } from '../../lib/utils.ts';
import { useThemeMode } from '../../theme/ThemeModeProvider.tsx';
import type { Language } from '../../intl/language.ts';
import { useLanguage, useTexts } from '../../intl/LanguageProvider.tsx';
import { getOverviewTexts } from '../../intl/texts/overview.ts';

// scripts/capture-start-page.ts takes these pictures from the running explorer.
const PICTURES = import.meta.glob<string>('../../assets/tour-*.webp', { eager: true, import: 'default' });
const picture = (language: Language, step: number, size: 'desktop' | 'phone' | 'tablet', theme: string) =>
  PICTURES[`../../assets/tour-${language}-${step + 1}-${size}-${theme}.webp`];

const STEPS = [
  { label: 'All rides', text: 'A million simulated taxi rides in linked charts.' },
  { label: 'Rush hour', text: 'Select the morning in one chart, and the others follow.' },
  { label: 'Airport', text: 'Zoom in on the flat line: rides at a fixed price.' },
] as const;
const STEP_MS = 3200;
/** How much of the pictures must be on the screen. */
const VISIBLE_SHARE = 0.4;
const wantsNoMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Three pictures of the explorer that tell what linked charts do. They play once while visible, until the
 * visitor picks a step. Without motion or the later pictures the first one stays, and every step can be picked.
 */
export function ExplorerTour({ explorerTo }: { explorerTo: string }) {
  const t = useTexts(getOverviewTexts);
  const { language } = useLanguage();
  const { themeMode } = useThemeMode();
  const [step, setStep] = useState(0);
  const [plays, setPlays] = useState(true);
  const [loaded, setLoaded] = useState<ReadonlySet<number>>(new Set());
  const frameRef = useRef<HTMLAnchorElement>(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    // One call can report several changes, and the last one counts.
    const observer = new IntersectionObserver((entries) => setIsVisible(entries.at(-1)!.intersectionRatio >= VISIBLE_SHARE), {
      threshold: VISIBLE_SHARE,
    });
    observer.observe(frameRef.current!);
    return () => observer.disconnect();
  }, []);

  const isReady = loaded.size === STEPS.length;
  useEffect(() => {
    if (!plays || !isVisible || !isReady || step === STEPS.length - 1) return;
    let timer = 0;
    const wait = () => {
      window.clearTimeout(timer);
      // Nobody watches a tab in the background.
      if (document.hidden) return;
      timer = window.setTimeout(() => {
        // The setting can change at any time.
        if (!wantsNoMotion()) setStep(step + 1);
      }, STEP_MS);
    };
    wait();
    document.addEventListener('visibilitychange', wait);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', wait);
    };
  }, [isReady, isVisible, plays, step]);

  return (
    <figure className="m-0">
      {/* The steps sit on an axis, and the current one is selected like a range in a chart. */}
      <div aria-label={t('Steps')} className="relative grid grid-cols-3 border-t border-border-strong" role="group">
        <span
          aria-hidden="true"
          className="absolute -top-0.5 left-0 h-[3px] w-1/3 bg-selection transition-transform duration-300 ease-out motion-reduce:transition-none"
          style={{ transform: `translateX(${step * 100}%)` }}
        />
        {STEPS.map(({ label, text }, index) => (
          <button
            aria-pressed={index === step}
            className={cn(
              'group/step relative flex min-h-0 flex-col items-start justify-start gap-0.5 rounded-none border-0 bg-transparent px-0 pt-3 pb-3 text-left font-sans shadow-none before:absolute before:top-0 before:left-0 before:h-2 before:w-px before:bg-border-strong hover:bg-transparent sm:pr-6 sm:pb-5',
              index > 0 && 'pl-3 sm:pl-4',
              FOCUS_OUTLINE,
            )}
            key={label}
            onClick={() => {
              setPlays(false);
              setStep(index);
            }}
            type="button"
          >
            <span className="text-sm leading-snug font-semibold text-muted-foreground transition-colors group-hover/step:text-foreground group-aria-pressed/step:text-foreground sm:text-base">
              {t(label)}
            </span>
            <span className="text-sm leading-normal font-normal text-pretty text-muted-foreground max-sm:hidden">{t(text)}</span>
          </button>
        ))}
      </div>
      {/* Phones show one text at a time. Each keeps its place, so the page never moves. */}
      <div className="grid pb-4 text-sm leading-normal text-muted-foreground sm:hidden">
        {STEPS.map(({ label, text }, index) => (
          <p aria-hidden={index !== step} className={cn('m-0 [grid-area:1/1]', index !== step && 'invisible')} key={label}>{t(text)}</p>
        ))}
      </div>
      <Link
        aria-label={t('The explorer: linked charts of a million rides')}
        className={cn(
          'relative block aspect-[780/1092] overflow-hidden rounded-xl border border-border bg-background shadow-lg transition-colors hover:border-border-strong sm:aspect-[2048/1155] lg:aspect-[2560/1606]',
          FOCUS_OUTLINE,
        )}
        ref={frameRef}
        to={explorerTo}
      >
        {STEPS.map(({ label }, index) => (index > 0 && !loaded.has(0) ? null : (
          <picture key={label}>
            <source media="(max-width: 639px)" srcSet={picture(language, index, 'phone', themeMode)} />
            <source media="(max-width: 1023px)" srcSet={picture(language, index, 'tablet', themeMode)} />
            <img
              alt=""
              className={cn(
                // A step fades in over the ones before it, which stay opaque below.
                'absolute inset-0 size-full object-cover object-top transition-opacity duration-300 motion-reduce:transition-none',
                index > step && 'opacity-0',
              )}
              fetchPriority={index === 0 ? 'high' : 'low'}
              onLoad={() => setLoaded((before) => (before.has(index) ? before : new Set([...before, index])))}
              src={picture(language, index, 'desktop', themeMode)}
            />
          </picture>
        )))}
      </Link>
      <figcaption className="mt-3 text-sm text-muted-foreground">
        {t('The explorer: select in one chart and the others follow. It also opens your own CSV and Parquet files.')}
      </figcaption>
    </figure>
  );
}
