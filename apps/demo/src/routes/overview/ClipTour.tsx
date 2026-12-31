import { ArrowRight, Pause, Play, RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { Button } from '../../components/ui/button.tsx';
import { Code } from '../../components/ui/code.tsx';
import type { Language } from '../../intl/language.ts';
import { useLanguage, useTexts } from '../../intl/LanguageProvider.tsx';
import { getOverviewTexts } from '../../intl/texts/overview.ts';
import { cn, FOCUS_OUTLINE } from '../../lib/utils.ts';
import { getClipRule } from './clipRule.ts';

// scripts/capture-clips.ts films them in the running demo.
const FILES = import.meta.glob<string>('../../assets/clip-*', { eager: true, import: 'default', query: '?url' });
type Size = 'tall' | 'wide';
const getFile = (name: string, size: Size, kind: string) => FILES[`../../assets/clip-${name}-${size}${kind}`];

function writeRule(share: number): string {
  const { above, look } = getClipRule(share);
  const rule = `{ field: 'kelvin', op: 'gt', value: ${above} }`;
  return look === 'color' ? `view.updateStyle('hot', { when: ${rule}, … });` : `view.updateFilter('hot', { predicate: ${rule}, … });`;
}

const CLIPS = [
  {
    id: 'galaxy', label: '10M points', open: 'Fly it yourself', text: 'Fly through ten million stars. Each one is a row of data.',
    code: "createDefaultScatterBindings({ gestures: { wheel: 'zoom' } });",
  },
  {
    id: 'linked', label: 'Linked charts', open: 'Open the explorer', text: 'Select in one chart, and a million rides follow in all others.',
    code: "plot.on('selectionchange', ({ sourceIndices }) => showInTable(sourceIndices));",
  },
  {
    id: 'rules', label: 'Your rules', open: 'Change the rule', text: 'A few lines of code color ten million rows, or hide them.',
    code: null,
  },
  {
    id: 'globe', label: 'Globe', open: 'Turn the globe', text: 'City lights, routes and planes on a globe that you can turn.',
    code: "await createMapPlot(host, { projection: 'globe', columns, spec, viewport });",
  },
] as const;
const LAST = CLIPS.length - 1;
const CAPTION_LINK = cn('rounded-sm underline decoration-border-strong underline-offset-4 hover:text-foreground', FOCUS_OUTLINE);
/** The explorer has words in its picture. */
const getName = (id: (typeof CLIPS)[number]['id'], language: Language) => (id === 'linked' ? `${id}-${language}` : id);

/** How much of the picture must be on the screen. */
const VISIBLE_SHARE = 0.4;
/** How long the picture of a clip stays when the clip itself does not arrive or start. */
const PATIENCE_MS = 5000;

const PHONE = '(max-width: 639px)';
const getSize = (): Size => (window.matchMedia(PHONE).matches ? 'tall' : 'wide');

/** Visitors who want little motion or little data, or have a very slow connection, start a clip themselves. */
function isReluctant(): boolean {
  const { connection } = navigator as Navigator & { connection?: { readonly effectiveType?: string; readonly saveData?: boolean } };
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches || connection?.saveData === true || /2g$/u.test(connection?.effectiveType ?? '');
}

/**
 * Four clips of the running demo, one after the other, until the visitor picks one. Each starts with a picture, and
 * a clip only loads shortly before its turn. So the page is there at once, and slow connections go on with the pictures.
 */
export function ClipTour({ explorerTo, labTo }: { explorerTo: string; labTo: string }) {
  const t = useTexts(getOverviewTexts);
  const { language } = useLanguage();
  const [step, setStep] = useState(0);
  /** The clip that the current one fades in over. */
  const [last, setLast] = useState(0);
  const [isTour, setIsTour] = useState(() => !isReluctant());
  const [plays, setPlays] = useState(() => !isReluctant());
  const [hasEnded, setHasEnded] = useState(false);
  /** The clips to load. */
  const [wanted, setWanted] = useState<ReadonlySet<number>>(new Set());
  const [hasPicture, setHasPicture] = useState(false);
  const [isVisible, setIsVisible] = useState(false);
  const [rule, setRule] = useState(() => writeRule(0));
  const [size, setSize] = useState(getSize);
  const frameRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLSpanElement>(null);

  const rewind = () => {
    setRule(writeRule(0));
    if (barRef.current !== null) barRef.current.style.scale = '';
  };

  useEffect(() => {
    let isInView = false;
    // Nobody watches a tab in the background.
    const update = () => setIsVisible(isInView && !document.hidden);
    // One call can report several changes, and the last one counts.
    const observer = new IntersectionObserver((entries) => {
      isInView = entries.at(-1)!.intersectionRatio >= VISIBLE_SHARE;
      update();
    }, { threshold: VISIBLE_SHARE });
    observer.observe(frameRef.current!);
    document.addEventListener('visibilitychange', update);
    // Phones turn.
    const media = window.matchMedia(PHONE);
    const resize = () => {
      setSize(getSize());
      setWanted(new Set());
      rewind();
    };
    media.addEventListener('change', resize);
    return () => {
      observer.disconnect();
      media.removeEventListener('change', resize);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);

  const runs = plays && isVisible && hasPicture;
  const want = (index: number) => setWanted((before) => (before.has(index) || index > LAST ? before : new Set([...before, index])));
  if (runs && !wanted.has(step)) want(step);

  const show = (index: number) => {
    if (index !== step) setLast(step);
    setStep(index);
    setHasEnded(false);
    rewind();
  };
  const goOn = () => {
    if (isTour && step < LAST && !isReluctant()) show(step + 1);
    else {
      setPlays(false);
      setHasEnded(true);
    }
  };
  /** Leaves out a clip that does not arrive, so the others get its bandwidth. Playing it again loads it anew. */
  const leaveOut = (video: HTMLVideoElement, hasFailed: boolean) => {
    // Who picked a clip waits for it, unless it cannot come.
    if (!isTour && !hasFailed) return;
    // A removed video would load on.
    video.replaceChildren();
    video.load();
    setWanted((before) => new Set([...before].filter((index) => index !== step)));
    if (isTour) goOn();
    else setPlays(false);
  };
  const press = () => {
    if (hasEnded) {
      // After the last one of the tour, all of them play again.
      show(isTour ? 0 : step);
    }
    setPlays(!plays);
  };
  const button = plays ? t('Pause') : hasEnded ? t('Play again') : t('Play');
  const Icon = plays ? Pause : hasEnded ? RotateCcw : Play;

  return (
    <figure className="m-0">
      {/* The clips sit on an axis, and the current one fills its part while it plays. */}
      <div aria-label={t('Clips')} className="relative flex justify-between gap-x-3 border-t border-border-strong sm:grid sm:grid-cols-4 sm:gap-x-0" role="group">
        {CLIPS.map(({ id, label, text }, index) => (
          <button
            aria-pressed={index === step}
            className={cn(
              'group/step relative flex min-h-0 flex-col items-start justify-start gap-0.5 rounded-none border-0 bg-transparent px-0 pt-3 pb-3 text-left font-sans shadow-none before:absolute before:top-0 before:left-0 before:h-2 before:w-px before:bg-border-strong hover:bg-transparent sm:pr-6 lg:pb-5',
              index > 0 && 'sm:pl-4',
              FOCUS_OUTLINE,
            )}
            key={id}
            onClick={() => {
              setIsTour(false);
              setPlays(!isReluctant());
              // The current one goes on from where it is.
              if (index !== step || hasEnded) show(index);
            }}
            type="button"
          >
            <span aria-hidden="true" className="absolute inset-x-0 -top-0.5 h-[3px] bg-selection/30 opacity-0 transition-opacity duration-300 group-aria-pressed/step:opacity-100 motion-reduce:transition-none">
              {index === step ? <span className="block size-full origin-left scale-x-0 bg-selection" ref={barRef} /> : null}
            </span>
            <span className="text-sm leading-snug font-semibold text-muted-foreground transition-colors group-hover/step:text-foreground group-aria-pressed/step:text-foreground sm:text-base">
              {t(label)}
            </span>
            <span className="text-sm leading-normal font-normal text-pretty text-muted-foreground max-lg:hidden">{t(text)}</span>
          </button>
        ))}
      </div>
      {/* Narrow screens show one text at a time. Each keeps its place, so the page never moves. */}
      <div className="grid pb-4 text-sm leading-normal text-muted-foreground lg:hidden">
        {CLIPS.map(({ id, text }, index) => (
          <p aria-hidden={index !== step} className={cn('m-0 [grid-area:1/1]', index !== step && 'invisible')} key={id}>{t(text)}</p>
        ))}
      </div>
      {/* Always dark, because space is. */}
      <div
        className="group/clip relative overflow-hidden rounded-xl border border-border bg-card text-foreground shadow-lg transition-colors hover:border-border-strong"
        data-theme="dark" ref={frameRef}
      >
        <div className="relative isolate aspect-[4/5] sm:aspect-video">
          {CLIPS.map(({ id }, index) => (index > 0 && index !== step && !hasPicture ? null : (
            <div
              aria-hidden="true"
              className={cn(
                'absolute inset-0 bg-[#05060a]',
                index === step ? 'z-[1] transition-opacity duration-500 motion-reduce:transition-none' : index !== last && 'opacity-0',
              )}
              key={id}
              // The one below hides again, so it can fade in the next time.
              onTransitionEnd={() => setLast(step)}
            >
              <picture>
                <source media={PHONE} srcSet={getFile(getName(id, language), 'tall', '.webp')} />
                <img
                  alt="" className="absolute inset-0 size-full object-cover" fetchPriority={index === 0 ? 'high' : 'low'}
                  onError={() => setHasPicture(true)} onLoad={() => setHasPicture(true)} src={getFile(getName(id, language), 'wide', '.webp')}
                />
              </picture>
              {wanted.has(index) ? (
                <Clip
                  isCurrent={index === step}
                  key={`${getName(id, language)}-${size}`}
                  name={getName(id, language)}
                  onEnd={goOn}
                  onProgress={(share) => {
                    if (barRef.current !== null) barRef.current.style.scale = `${share} 1`;
                    if (id === 'rules') setRule(writeRule(share));
                  }}
                  onStart={() => { if (isTour) want(index + 1); }}
                  onStuck={leaveOut}
                  runs={runs && index === step}
                  size={size}
                />
              ) : null}
            </div>
          )))}
        </div>
        <div className="flex items-center justify-between gap-x-6 gap-y-3 border-t border-border px-4 py-3 max-lg:flex-col max-lg:items-stretch sm:px-5">
          <div className="grid min-w-0 font-mono text-xs leading-relaxed sm:text-[0.8125rem]">
            {CLIPS.map(({ code, id }, index) => (
              <code aria-hidden={index !== step} className={cn('bg-transparent p-0 text-[length:inherit] [grid-area:1/1] [overflow-wrap:anywhere]', index !== step && 'invisible')} key={id}>
                <Code source={code ?? rule} />
              </code>
            ))}
            {/* The rule grows while its clip plays. This keeps the room for it. */}
            <code aria-hidden="true" className="invisible bg-transparent p-0 text-[length:inherit] [grid-area:1/1] [overflow-wrap:anywhere]">{writeRule(1)}</code>
          </div>
          <div className="flex shrink-0 items-center justify-between gap-4 lg:flex-row-reverse">
            {/* It covers the picture and leaves the button on top. */}
            <Link
              className={cn('inline-flex items-center gap-1.5 rounded-sm text-[0.9375rem] font-semibold text-foreground no-underline after:absolute after:inset-0', FOCUS_OUTLINE)}
              to={CLIPS[step]!.id === 'linked' ? explorerTo : `${labTo}${labTo.includes('?') ? '&' : '?'}experiment=${CLIPS[step]!.id}`}
            >
              {t(CLIPS[step]!.open)}
              <ArrowRight aria-hidden="true" className="size-4 transition-transform duration-200 group-hover/clip:translate-x-0.5 motion-reduce:transition-none" />
            </Link>
            <Button aria-label={button} className="z-10 -my-1" onClick={press} size="icon" title={button} variant="ghost"><Icon aria-hidden="true" /></Button>
          </div>
        </div>
      </div>
      <figcaption className="mt-3 text-sm text-muted-foreground">
        {t('Four examples of many, filmed in this demo with simulated data. Coastlines: Natural Earth.')}
        <span className="mt-1.5 flex flex-wrap gap-x-5 gap-y-1.5">
          <a className={CAPTION_LINK} href="#chart-gallery">{t('See all charts')}</a>
          <Link className={CAPTION_LINK} to={explorerTo}>{t('Open your own CSV or Parquet file in the explorer')}</Link>
        </span>
      </figcaption>
    </figure>
  );
}

/** Lies on the picture that it starts with, and shows once it moves. */
function Clip({ isCurrent, name, onEnd, onProgress, onStart, onStuck, runs, size }: {
  isCurrent: boolean;
  name: string;
  onEnd: () => void;
  onProgress: (share: number) => void;
  onStart: () => void;
  onStuck: (video: HTMLVideoElement, hasFailed: boolean) => void;
  runs: boolean;
  size: Size;
}) {
  const [isShown, setIsShown] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const latest = useRef({ onProgress, onStuck });
  useEffect(() => { latest.current = { onProgress, onStuck }; });

  useEffect(() => {
    const video = videoRef.current!;
    if (!runs) {
      video.pause();
      return;
    }
    // Some browsers refuse, for example to save the battery. The picture stays then. A pause also ends up here.
    let isRefused = false;
    video.play().catch(({ name }: DOMException) => { isRefused = name !== 'AbortError'; });
    let [frame, seen, since] = [0, video.currentTime, performance.now()];
    const watch = (now: number) => {
      if (video.currentTime !== seen) {
        [seen, since] = [video.currentTime, now];
        latest.current.onProgress(video.duration > 0 ? seen / video.duration : 0);
      } else if (now - since > PATIENCE_MS) {
        since = now;
        latest.current.onStuck(video, isRefused || video.error !== null || video.networkState === HTMLMediaElement.NETWORK_NO_SOURCE);
      }
      frame = requestAnimationFrame(watch);
    };
    frame = requestAnimationFrame(watch);
    return () => cancelAnimationFrame(frame);
  }, [runs]);

  // The next time it starts from the beginning, once the clip on top of it covers it.
  useEffect(() => {
    if (isCurrent) return;
    const timer = window.setTimeout(() => {
      videoRef.current!.currentTime = 0;
      setIsShown(false);
    }, 600);
    return () => window.clearTimeout(timer);
  }, [isCurrent]);

  return (
    <video
      // Safari leaves a thin gap at the edges otherwise.
      className={cn('absolute -inset-px size-[calc(100%+2px)] max-w-none object-cover', !isShown && 'opacity-0')} disablePictureInPicture disableRemotePlayback muted
      onEnded={onEnd} onPlaying={() => { setIsShown(true); onStart(); }} playsInline preload="auto" ref={videoRef} tabIndex={-1}
    >
      <source src={getFile(name, size, '.av1.mp4')} type={'video/mp4; codecs="av01.0.08M.08"'} />
      <source src={getFile(name, size, '.mp4')} type="video/mp4" />
    </video>
  );
}
