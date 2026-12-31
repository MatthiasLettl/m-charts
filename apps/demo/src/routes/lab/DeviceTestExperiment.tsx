import { Check, ChevronsUp, Copy, Gauge, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';

import { Button } from '../../components/ui/button.tsx';
import { loadSwarm } from '../../data/lab/loadLabRows.ts';
import { drawsOnCpu, isSmallDevice } from '../../data/loadTable.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getLabTexts, type LabTexts } from '../../intl/texts/lab.ts';
import { cn } from '../../lib/utils.ts';
import { shortenGpuName } from '../../state/demoGpu.ts';
import { useDemoRenderer } from '../../state/demoRenderer.ts';
import { checkRows, getLargeSizes, hasGpuMemory } from '../../state/demoRows.ts';
import { useThemeMode } from '../../theme/ThemeModeProvider.tsx';
import { createCrashGuard, type TestResult } from './deviceTest/crashGuard.ts';
import { describeHeadline, describeNotes, formatMs, writeReport, type DeviceInfo } from './deviceTest/describeReport.ts';
import { describeSwarm } from './deviceTest/describeSwarm.ts';
import { GraphicsLostError, measureScreen, measureStep, until } from './deviceTest/measureStep.ts';
import { runDeviceTest, type Outlook, type Step, type StepResult, type StopReason, type TestReport } from './deviceTest/runDeviceTest.ts';
import { LabChoice } from './LabControls.tsx';
import { PROGRESS } from './progress.ts';
import { BLEED, createSky, getSkyTheme, SKY, toCssColor, type Sky } from './skyPlot.ts';
import { Stage } from './Stage.tsx';
import { useLabParam } from './useLabParam.ts';
import { findWebgpuProblem, IN_SOFTWARE, NOT_STARTED } from './webgpuAdapter.ts';
import { isMemoryError, useLabRun, type LabRun, type LabTools, type PlotInfo } from './useLabRun.ts';

const LEVELS = [1_000_000, 2_500_000, 5_000_000, 10_000_000, 25_000_000, 50_000_000, 100_000_000] as const;
const SMALL_LEVELS = [200_000, 500_000, 1_000_000, 2_500_000, 5_000_000, 10_000_000, 25_000_000] as const;
/** The largest one that fits into a texture of WebGL2. */
const MAX_WEBGL_COUNT = 250_000_000;
/** Only after asking, as they need a lot of memory. Small devices get to the first ones that way, too. */
const HUGE_LEVELS = [50_000_000, 100_000_000, MAX_WEBGL_COUNT, 500_000_000, 1_000_000_000] as const;
/** Without a graphics card the page stands still for each picture, so these are small enough to cancel at any time. */
const CPU_LEVELS = [1000, 2000, 5000, 10_000, 20_000, 50_000, 100_000] as const;
const LOOKS = ['points', 'density'] as const;
/** The least it takes: coordinates and lights, in the page and on the graphics card. */
const BYTES_PER_POINT = 10;
/** Of the coordinates and lights on the graphics card. */
const ROW_BYTES = [2, 2, 1] as const;

type Phase = 'cause' | 'levels' | 'repeat';
interface Running {
  readonly phase: Phase | 'screen';
  readonly results: readonly StepResult[];
  /** The share of the test that is done, from 0 to 1. */
  readonly share: number;
  readonly step: Step | null;
}

const guard = createCrashGuard();

/** Whether the graphics card has room for so many points. */
const hasRoom = (count: number, renderer: DeviceInfo['renderer']) => (renderer === 'webgpu' ? hasGpuMemory(count, ROW_BYTES)
  : checkRows(count, renderer).then(() => true, (error: unknown) => {
    if (error instanceof RangeError) return false;
    throw error;
  }));

/**
 * Which levels can come after `last`. Browsers hide how much memory and how many cores there are, so only computers that are
 * known to be strong get all of them at once, and others one at a time.
 */
async function lookAhead(last: number, renderer: DeviceInfo['renderer']): Promise<Outlook> {
  const rest = HUGE_LEVELS.filter((count) => count > last && (renderer === 'webgpu' || count <= MAX_WEBGL_COUNT));
  const isStrong = !isSmallDevice() && getLargeSizes().at(-1) === HUGE_LEVELS.at(-1);
  const next = isStrong ? rest : rest.slice(0, 1);
  while (next.length > 0 && !await hasRoom(next.at(-1)!, renderer)) next.pop();
  return { blockedAt: next.length > 0 ? null : rest[0] ?? null, next };
}
/** Without shared memory or a graphics card there is nothing more, and nobody knows why when the question fails. */
const END: Outlook = { blockedAt: null, next: [] };

type Pixels = DeviceInfo['pixels'];
/** Those of the picture, without the room for axes. */
const countPixels = ({ clientHeight, clientWidth }: HTMLElement): Pixels => [
  Math.round((clientWidth + BLEED.left + BLEED.right) * devicePixelRatio), Math.round((clientHeight + BLEED.top + BLEED.bottom) * devicePixelRatio),
];
/** The bars of a phone may come and go. */
const isSameSize = ([width, height]: Pixels, [nextWidth, nextHeight]: Pixels) => Math.abs(nextWidth / width - 1) < 0.02 && Math.abs(nextHeight / height - 1) < 0.35;

export function DeviceTestExperiment() {
  const t = useTexts(getLabTexts);
  const { themeMode } = useThemeMode();
  const [renderer] = useDemoRenderer();
  const [isSmall] = useState(isSmallDevice);
  const [looks, setLooks] = useLabParam('look', LOOKS);
  const [running, setRunning] = useState<Running | null>(null);
  /** What the running level draws with. The other renderer has its turn, too. */
  const [levelInfo, setLevelInfo] = useState<PlotInfo | null>(null);
  /** At first the result of a test that ended with the page. */
  const [done, setDone] = useState<TestResult | null>(guard.read);
  const testRef = useRef<AbortController | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  /** Whoever wants to change the test goes on at its button, once that is there. */
  const isChangingRef = useRef(false);
  const startRef = useCallback((button: HTMLElement | null) => {
    if (button === null || !isChangingRef.current) return;
    isChangingRef.current = false;
    button.focus();
  }, []);
  /** In CSS pixels. It stays the same during a test, and for the levels after it. */
  const sizeRef = useRef({ height: '', width: '' });
  // Told once is enough.
  useEffect(() => guard.clear(), []);

  // Behind the words, while no test runs.
  const create = useCallback(async (host: HTMLElement, { fail, meter, signal }: LabTools): Promise<LabRun & { readonly sky: Sky }> => {
    const swarm = describeSwarm(await loadSwarm(drawsOnCpu() ? 30_000 : 300_000, signal), themeMode === 'dark');
    const sky = await createSky(host, {
      ...swarm, canvasLabel: '', fail, meter,
      opacityScale: 0.3, pointSizeScale: 0.4, radius: 0.9, renderer, signal, theme: getSkyTheme(themeMode),
    });
    return {
      dispose() {
        sky.dispose();
        swarm.clientView.view.dispose();
      },
      info: sky.plot.getDiagnostics(), sky,
    };
  }, [renderer, themeMode]);
  const session = useLabRun(create);
  const { failure, hostRef, meter, restart, run } = session;
  // A test can also start when the picture behind it could not.
  const info = run?.info ?? (failure === null ? null : done?.device.info ?? null);

  // The name says nothing in browsers that hide it.
  const isSoftware = info?.software === true || (info?.renderer !== 'webgpu' && drawsOnCpu());

  const start = async (counts: readonly number[], before: readonly StepResult[] = []) => {
    if (info === null || testRef.current !== null) return;
    const test = new AbortController();
    testRef.current = test;
    const { signal } = test;
    const hide = () => {
      if (!document.hidden) return;
      test.abort('hidden');
      // The browser may end a hidden page without another word.
      guard.clear();
    };
    document.addEventListener('visibilitychange', hide, { signal });
    // Leaving the page is no crash.
    window.addEventListener('pagehide', guard.clear, { signal });
    setDone(null);
    setLevelInfo(info);
    setRunning({ phase: 'screen', results: before, share: 0.02, step: null });
    run?.dispose();
    const stage = stageRef.current!;
    const screenMs = await measureScreen(signal);
    // Without the graphics card, the comparison would draw for minutes.
    const other = info.renderer === 'webgpu' ? (drawsOnCpu() ? IN_SOFTWARE : null) : await until(findWebgpuProblem(), signal).catch(() => NOT_STARTED);
    const canCompare = other === null || (other === IN_SOFTWARE && isSoftware);
    // The controls of the running test have their place by now. All levels get the same size, also when the bars of a phone come or go.
    const frame = stage.parentElement!;
    // In low windows the picture gets the room.
    if (!signal.aborted) frame.parentElement!.scrollIntoView({ block: 'start' });
    const room = countPixels(frame);
    if (before.length === 0) sizeRef.current = { height: `${frame.clientHeight}px`, width: `${frame.clientWidth}px` };
    Object.assign(stage.style, sizeRef.current);
    const pixels = countPixels(stage);
    const watching = new ResizeObserver(() => { if (!isSameSize(room, countPixels(frame))) test.abort('resized'); });
    signal.addEventListener('abort', () => watching.disconnect(), { once: true });
    if (!signal.aborted) watching.observe(frame);
    // Another screen, or a larger page: more pixels at the same size. Not every browser tells about it.
    const ratio = devicePixelRatio;
    requestAnimationFrame(function watch() {
      if (signal.aborted) return;
      if (devicePixelRatio === ratio) requestAnimationFrame(watch);
      else test.abort('resized');
    });
    // More levels only belong to the ones before at the same size.
    const last = before.length > 0 && done !== null && (String(done.device.pixels) !== String(pixels) || !isSameSize(room, pixels)) ? done : null;
    if (last !== null) test.abort('resized');
    const device: DeviceInfo = last?.device ?? {
      gpu: shortenGpuName(info.gpu), info, isSoftware, looks, pixels, renderer: info.renderer,
    };
    const report = last !== null ? { ...last.report, end: signal.reason as StopReason } : await runDeviceTest({
      before, counts, screenMs, signal,
      hasOtherRenderer: (count) => canCompare && (info.renderer !== 'webgpu' || count <= MAX_WEBGL_COUNT),
      explain: (error) => (isMemoryError(error) ? 'memory' : error instanceof GraphicsLostError ? 'lost' : 'failed'),
      async lookAhead() {
        guard.clear();
        return globalThis.crossOriginIsolated && !isSoftware ? lookAhead(counts.at(-1)!, info.renderer).catch(() => END) : END;
      },
      measure: (step, stepSignal) => measureStep(step, { looks, meter, onStart: setLevelInfo, renderer: info.renderer, signal: stepSignal, stage, themeMode }),
      onStep(step, phase, results, ifClosed) {
        const share = phase === 'levels' ? (results.length - before.length + 0.5) / (counts.length + 1) : (counts.length + 0.5) / (counts.length + 1);
        if (signal.aborted) return;
        guard.enter({ device, report: ifClosed });
        setRunning({ phase, results: [...results], share, step });
      },
    });
    guard.clear();
    if (testRef.current === null || testRef.current === test) stage.removeAttribute('style');
    if (testRef.current !== test) return;
    testRef.current = null;
    // Ends the listeners above.
    test.abort('aborted');
    setRunning(null);
    setDone({ device, report });
    restart();
  };
  // Nothing goes on when the experiment, the theme or the renderer changes.
  useEffect(() => () => {
    testRef.current?.abort('aborted');
    testRef.current = null;
    guard.clear();
    setRunning(null);
  }, [create]);

  const levels = isSoftware ? CPU_LEVELS : isSmall ? SMALL_LEVELS : LEVELS;
  // The levels only belong together when everything else stays the same.
  const next = done?.report.end === 'top' && done.device.renderer === (info ?? done.device.info).renderer && done.device.looks === looks ? done.report.next : [];
  return (
    <Stage
      background={toCssColor(SKY[themeMode])}
      busy={t('Getting ready…')}
      controls={running === null ? null : (
        <div className="flex w-full items-center gap-4 roomy:w-[34rem]">
          <div className="min-w-0 flex-1" role="status">
            <p className="m-0 text-sm font-medium text-foreground" data-testid="lab-test-status">{describeRunning(running, t)}</p>
            <progress
              aria-label={t('Progress of the test')} className={cn(PROGRESS, 'mt-2 w-full')}
              max={1} value={running.share}
            />
          </div>
          <Button className="shrink-0" data-testid="lab-test-cancel" ref={takeFocus} onClick={() => testRef.current?.abort('aborted')} onKeyDown={ignoreRepeats} variant="outline"><X aria-hidden="true" />{t('Cancel')}</Button>
        </div>
      )}
      facts={[]}
      hudInfo={running === null ? undefined : levelInfo}
      hidesState={running !== null || done !== null}
      isImmersive
      pinsControls
      session={session}
      stageClassName={cn(running === null && 'cramped:overflow-x-clip cramped:overflow-y-visible')}
      text={t('Draws more and more points until this device cannot keep up, and says why. Nothing leaves your browser.')}
      title={t('Device test')}
    >
      <div className="absolute inset-0 overflow-hidden">
        <div className="absolute" style={BLEED}>
          <div className="absolute inset-0"><div className="size-full" ref={hostRef} /></div>
          <div className="absolute inset-0" ref={stageRef} />
        </div>
      </div>
      {running !== null ? (
        <div className="pointer-events-none absolute top-3 left-4 z-10 roomy:top-28 roomy:left-5"><LiveResults results={running.results} t={t} /></div>
      ) : run === null && done === null ? null : (
        <div className="relative z-10 grid min-h-full grid-cols-[minmax(0,1fr)] place-items-center p-4 roomy:absolute roomy:inset-0 roomy:overflow-auto roomy:pt-28 roomy:pb-8">
          <div className="w-full max-w-[46rem] rounded-2xl border border-border bg-card p-5 text-foreground shadow-lg max-[24rem]:p-4 sm:p-7" data-testid="lab-test-card">
            {done === null ? (
              <>
                <h2 className="m-0 text-2xl font-semibold tracking-tight text-balance sm:text-3xl">{t('How many points can this device handle?')}</h2>
                <p className="m-0 mt-3 text-[0.9375rem] leading-relaxed text-pretty text-muted-foreground">
                  {t('The test flies through a galaxy of {$from :number} to {$to :number} points and measures every picture. It usually takes less than a minute. Keep this page visible.', { from: levels[0], to: levels.at(-1)! })}
                </p>
                <div className="mt-6 flex flex-wrap items-end gap-4">
                  <LabChoice label={t('What it draws')} onChange={setLooks} options={[['points', t('Points')], ['density', t('Density')]]} testId="lab-test-look" value={looks} />
                  <Button className="max-sm:w-full" data-testid="lab-test-start" onClick={() => void start(levels)} onKeyDown={ignoreRepeats} ref={startRef} size="lg"><Gauge aria-hidden="true" />{t('Start the test')}</Button>
                </div>
                <p className="m-0 mt-3 text-[0.8125rem] text-muted-foreground">
                  {looks === 'points' ? t('Points: like a normal scatter plot. The graphics card leaves out points that others cover completely.') : t('Density: counts the points in each pixel when more than a million are visible. Much harder for the graphics card.')}
                </p>
              </>
            ) : (
              <Result
                device={done.device}
                onAgain={() => void start(levels)}
                isReady={info !== null}
                onChange={() => {
                  isChangingRef.current = true;
                  setDone(null);
                }}
                mostCount={next.at(-1) ?? null}
                onMore={() => void start(next, done.report.steps)}
                report={done.report}
                t={t}
              />
            )}
          </div>
        </div>
      )}
    </Stage>
  );
}

function describeRunning({ phase, step }: Running, t: LabTexts): string {
  if (phase === 'screen' || step === null) return t('Measuring the screen…');
  if (phase === 'repeat') return t('The first level once more');
  if (phase === 'levels') return t('{$count :number} points', { count: step.count });
  return step.isSmall ? t('Comparing: ¼ of the pixels') : step.isOtherRenderer ? t('Comparing: other renderer') : t('Comparing: ¼ of the points');
}

/** Enter may still be down from the button before. */
const ignoreRepeats = (event: KeyboardEvent) => { if (event.repeat && event.key === 'Enter') event.preventDefault(); };

/** The button that was pressed is gone, and the next step is here. */
const takeFocus = (element: HTMLElement | null) => element?.focus({ preventScroll: true });

/** What is known so far, small enough to stay out of the way. */
function LiveResults({ results, t }: { results: readonly StepResult[]; t: LabTexts }) {
  if (results.length === 0) return null;
  return (
    <table className="border-separate border-spacing-x-3 border-spacing-y-0.5 rounded-lg border border-border bg-card/95 px-1 py-2 text-xs text-foreground tabular-nums" data-testid="lab-test-live">
      <tbody>
        {results.map(({ count, fps }) => (
          <tr key={count}><th className="text-right font-normal text-muted-foreground" scope="row">{t.compact(count)}</th><td>{t('{$fps :number} fps', { fps: Math.round(fps) })}</td></tr>
        ))}
      </tbody>
    </table>
  );
}

function Result({ device, isReady, mostCount, onAgain, onChange, onMore, report, t }: {
  device: DeviceInfo; isReady: boolean; mostCount: number | null; onAgain: () => void; onChange: () => void; onMore: () => void; report: TestReport; t: LabTexts;
}) {
  const [isCopied, setIsCopied] = useState(false);
  const text = useMemo(() => writeReport(report, device, t), [device, report, t]);
  const { steps } = report;
  const headline = describeHeadline(report, t);
  return (
    <>
      <p className="m-0 font-mono text-xs text-muted-foreground">
        {[device.renderer === 'webgpu' ? 'WebGPU' : 'WebGL2', device.gpu, `${device.pixels[0]} × ${device.pixels[1]} px`, device.looks === 'density' ? t('Density') : t('Points')].filter((part) => part !== null).join(' · ')}
      </p>
      <h2 className="m-0 mt-2 text-2xl font-semibold tracking-tight text-balance outline-hidden sm:text-3xl" data-testid="lab-test-result" ref={takeFocus} tabIndex={-1}>{headline}</h2>
      {mostCount === null ? null : (
        <Button className="mt-4 h-auto min-h-9 max-w-full py-2 whitespace-normal max-sm:w-full" data-testid="lab-test-more" disabled={!isReady} onClick={onMore}>
          <ChevronsUp aria-hidden="true" />{t('Go on to {$count} (at least {$gigabytes :number} GB of memory)', { count: t.compact(mostCount), gigabytes: mostCount * BYTES_PER_POINT / 1e9 })}
        </Button>
      )}
      {steps.length === 0 ? null : (
        <div className="-mx-5 mt-5 overflow-x-auto px-5 max-[24rem]:-mx-4 max-[24rem]:px-4 sm:-mx-7 sm:px-7">
          <table className="w-full border-collapse text-[0.8125rem] tabular-nums max-[24rem]:text-xs sm:whitespace-nowrap">
            <thead>
              <tr className="text-left text-xs text-muted-foreground align-bottom max-[24rem]:text-[0.6875rem] [&>th]:pr-2.5 max-[24rem]:[&>th]:pr-1.5 [&>th]:pb-2 [&>th]:font-medium sm:[&>th]:pr-4">
                <th scope="col">{t('Points')}</th>
                <th className="w-full sm:min-w-32" scope="col">{t('Slowest pictures')}</th>
                <th className="text-right max-sm:hidden" scope="col">{t('Drawn anew')}</th>
                <th className="text-right" scope="col">{t('Start')}</th>
                <th className="text-right" scope="col">{t('Complete')}</th>
                <th className="pr-0! text-right" scope="col">{t('Selection')}</th>
              </tr>
            </thead>
            <tbody>
              {steps.map((step) => (
                <tr className="border-t border-border whitespace-nowrap [&>*]:py-2 [&>*]:pr-2.5 max-[24rem]:[&>*]:pr-1.5 sm:[&>*]:pr-4" key={step.count}>
                  <th className="text-left font-medium" scope="row">{t.compact(step.count)}</th>
                  <td><TimeBar isOver={step.slowestMs > report.limitMs} limit={report.limitMs} text={formatMs(step.slowestMs, t)} value={step.slowestMs} /></td>
                  <td className="text-right max-sm:hidden">{t('{$count :number}/s', { count: Math.round(step.newPointsPerSecond) })}</td>
                  <td className="text-right">{formatMs(step.startMs, t)}</td>
                  <td className="text-right">{formatMs(step.completeMs, t)}</td>
                  <td className="pr-0! text-right">{formatMs(step.selectMs, t)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {steps.length === 0 ? null : (
        <p className="m-0 mt-2.5 text-xs text-pretty text-muted-foreground">
          {t('19 of 20 pictures took no longer than the time shown. The line marks the limit of {$limit}\u00A0ms. Complete: how long the finished picture takes once the camera stops.', { limit: String(Math.round(report.limitMs)) })}
          {/* The column is hidden there, too. */}
          <span className="max-sm:hidden"> {t('Drawn anew: how often every point got its new place. In between the chart moves the last picture.')}</span>
        </p>
      )}
      <ul className="m-0 mt-5 grid list-none gap-1.5 p-0 text-[0.8125rem] leading-relaxed text-pretty text-muted-foreground">
        {describeNotes(report, device, t).map((note) => <li key={note}>{note}</li>)}
      </ul>
      <div className="mt-6 flex flex-wrap gap-2">
        <Button
          data-testid="lab-test-copy"
          variant={mostCount === null ? 'default' : 'outline'}
          onClick={() => {
            void navigator.clipboard?.writeText(text).then(() => {
              setIsCopied(true);
              setTimeout(() => setIsCopied(false), 2000);
            }, () => {});
          }}
        >
          {isCopied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}{isCopied ? t('Copied') : t('Copy result')}
        </Button>
        <Button disabled={!isReady} onClick={onAgain} variant="outline"><RotateCcw aria-hidden="true" />{t('Test again')}</Button>
        <Button data-testid="lab-test-change" onClick={onChange} variant="outline"><SlidersHorizontal aria-hidden="true" />{t('Change the test')}</Button>
      </div>
    </>
  );
}

/** Up to the line it is fast enough. */
function TimeBar({ isOver, limit, text, value }: { isOver: boolean; limit: number; text: string; value: number }) {
  const full = limit * 1.5;
  return (
    <span className="flex items-center gap-2 max-sm:flex-col-reverse max-sm:items-stretch max-sm:gap-1">
      <span aria-hidden="true" className="relative h-2.5 max-sm:h-1.5 max-sm:flex-none sm:flex-1 rounded-xs bg-muted">
        <span className={cn('absolute inset-y-0 left-0 rounded-xs', isOver ? 'bg-amber-500' : 'bg-emerald-600 dark:bg-emerald-400')} style={{ width: `${Math.min(1, value / full) * 100}%` }} />
        <span className="absolute -inset-y-1 w-px bg-foreground/60" style={{ left: `${limit / full * 100}%` }} />
      </span>
      <span className="sm:w-13 sm:text-right">{text}</span>
    </span>
  );
}
