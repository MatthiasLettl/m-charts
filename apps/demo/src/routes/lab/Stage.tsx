import { RotateCcw, TriangleAlert } from 'lucide-react';
import { use, useEffect, type CSSProperties, type ReactNode } from 'react';

import { Button } from '../../components/ui/button.tsx';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getLabTexts } from '../../intl/texts/lab.ts';
import { cn } from '../../lib/utils.ts';
import { Hud, type Fact } from './Hud.tsx';
import { LabReportContext } from './labReport.ts';
import { PROGRESS } from './progress.ts';
import type { LabRun, LabSession, PlotInfo } from './useLabRun.ts';

/**
 * The place of an experiment: its name, what it draws, and at most three controls. A picture that fills the
 * page has them on top of it where there is room. Everywhere else they stand above and below.
 */
export function Stage<Run extends LabRun>({ background, busy, caption, children, controls, facts, hasVeil = true, hidesState = false, hudInfo, isImmersive = false, pinsControls = false, session, stageClassName, text, title }: {
  background?: string;
  /** What happens while there is nothing to see. */
  busy: string;
  /** Large words in the lower third, for a moment. */
  caption?: ReactNode;
  /** What lies on the picture. */
  children: ReactNode;
  controls: ReactNode;
  facts: readonly Fact[];
  /** Whether the picture gets darker or brighter behind the words, so that they stay readable. */
  hasVeil?: boolean;
  /** While something else on the picture is more important than how the chart is doing. */
  hidesState?: boolean;
  /** While something else than the run draws, what that draws with. */
  hudInfo?: PlotInfo | null;
  isImmersive?: boolean;
  /** Keeps the controls in sight where the page is taller than the window. */
  pinsControls?: boolean;
  session: LabSession<Run>;
  stageClassName?: string;
  text: ReactNode;
  title: string;
}) {
  const t = useTexts(getLabTexts);
  const { failure, progress, restart, run } = session;
  const report = use(LabReportContext);
  const info = hudInfo === undefined ? run?.info ?? null : hudInfo;
  useEffect(() => { report(info); }, [info, report]);
  useEffect(() => () => report(null), [report]);
  const style: CSSProperties | undefined = background === undefined ? undefined : { background };
  return (
    <section aria-labelledby="lab-title" className="relative flex min-h-0 flex-1 flex-col" style={style}>
      {isImmersive && hasVeil ? (
        <div aria-hidden="true" className="pointer-events-none absolute top-0 left-0 z-5 h-56 w-[38rem] cramped:hidden roomy:max-lg:h-72 roomy:max-lg:w-[46rem]" style={{ background: `radial-gradient(ellipse at 0 0, ${background} 45%, transparent 71%)`, opacity: 0.9 }} />
      ) : null}
      <div className={cn(
        'z-20 grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 px-4 pt-3 pb-3 sm:px-5',
        isImmersive ? 'pointer-events-none roomy:absolute roomy:inset-x-0 roomy:top-0 roomy:pt-5' : 'border-b border-border bg-card',
      )}
        data-testid="lab-words"
      >
        <h1 className={cn('m-0 font-semibold tracking-tight text-foreground max-sm:self-center', isImmersive ? 'text-lg roomy:text-2xl' : 'text-lg')} id="lab-title">{title}</h1>
        <div className="sm:row-span-2"><Hud facts={facts} info={info} session={session} /></div>
        <p className={cn('m-0 mt-0.5 text-[0.8125rem] leading-snug text-pretty text-muted-foreground max-sm:col-span-2 max-sm:mt-2', isImmersive ? 'max-w-[26rem] roomy:mt-1 roomy:text-sm' : 'max-w-[52rem]')}>{text}</p>
      </div>
      <div className={cn(
        'relative min-h-[min(16rem,80dvh)] flex-1 overflow-hidden',
        // Parts of the chart lie outside of the stage, and its own outline with them.
        'has-[[data-steers]:focus-visible]:after:pointer-events-none has-[[data-steers]:focus-visible]:after:absolute has-[[data-steers]:focus-visible]:after:inset-0 has-[[data-steers]:focus-visible]:after:z-10 has-[[data-steers]:focus-visible]:after:border-2 has-[[data-steers]:focus-visible]:after:border-ring',
        stageClassName,
      )}
        data-testid="lab-stage">
        {children}
        {caption === undefined || caption === null ? null : (
          <p
            aria-live="polite"
            className="lab-caption pointer-events-none absolute inset-x-4 bottom-6 z-10 m-0 text-center text-xl font-semibold tracking-tight text-balance text-foreground roomy:bottom-32 roomy:max-lg:bottom-52 roomy:text-4xl"
            data-testid="lab-caption"
          >
            {caption}
          </p>
        )}
        {run !== null || hidesState ? null : (
          <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center p-6 text-center">
            {failure === null ? (
              <p className="m-0 grid justify-items-center gap-3 text-sm text-muted-foreground" role="status">
                {busy}
                <progress aria-label={busy} className={cn(PROGRESS, 'w-40')} max={1} value={progress ?? undefined} />
              </p>
            ) : (
              <div className="pointer-events-auto grid max-w-md justify-items-center gap-3 rounded-xl border border-border bg-card p-6 text-sm text-foreground" role="alert">
                <TriangleAlert aria-hidden="true" className="size-6 text-amber-600 dark:text-amber-400" />
                {failure === 'memory' ? t('The memory of this browser is not enough for that.')
                  : t('Something went wrong, and this experiment stopped.')}
                <Button onClick={restart} size="sm" variant="outline"><RotateCcw aria-hidden="true" />{t('Try again')}</Button>
              </div>
            )}
          </div>
        )}
      </div>
      {controls === null ? null : (
      <div className={cn(
        'z-10',
        pinsControls && 'cramped:sticky cramped:bottom-0 cramped:z-30',
        isImmersive ? 'pointer-events-none cramped:border-t cramped:border-border cramped:bg-card roomy:absolute roomy:inset-x-4 roomy:bottom-5 roomy:flex roomy:justify-center'
          : 'border-t border-border bg-card',
      )}
      >
        <div
          className={cn(
            'pointer-events-auto flex flex-wrap items-end gap-x-5 gap-y-3 px-4 py-3',
            isImmersive ? 'roomy:rounded-2xl roomy:border roomy:border-border roomy:bg-card roomy:shadow-lg' : 'sm:px-5',
          )}
          data-testid="lab-controls"
        >
          {controls}
        </div>
      </div>
      )}
    </section>
  );
}
