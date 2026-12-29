import { Maximize, Plane, Sparkles, TriangleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createSharedGpu } from '@matthiaslettl/m-charts';

import { Button } from '../../components/ui/button.tsx';
import { createLazyIndexedArray } from '../../data/identity.ts';
import { SECRET, type Stars } from '../../data/lab/galaxy.ts';
import { colorStars, loadStars } from '../../data/lab/loadLabRows.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getLabTexts, type LabText, type LabTexts } from '../../intl/texts/lab.ts';
import { useDemoRenderer } from '../../state/demoRenderer.ts';
import { checkRows } from '../../state/demoRows.ts';
import { cn } from '../../lib/utils.ts';
import type { ThemeMode } from '../../state/themeMode.ts';
import { useThemeMode } from '../../theme/ThemeModeProvider.tsx';
import { prefersReducedMotion, wait, type Place } from './camera.ts';
import { DragShape } from './DragShape.tsx';
import { LabChoice } from './LabControls.tsx';
import { PlotHost } from './PlotHost.tsx';
import { PROGRESS } from './progress.ts';
import { BLEED, createSky, getSkyTheme, SKY, toCssColor, type Sky } from './skyPlot.ts';
import { Stage } from './Stage.tsx';
import { getStarCounts } from './starCounts.ts';
import { StarNote, type StarDetails } from './StarNote.tsx';
import { steerSky, useSteeringKeys } from './steering.ts';
import { useLabParam } from './useLabParam.ts';
import { isMemoryError, useLabRun, type LabRun, type LabTools } from './useLabRun.ts';

const FIRST = 1_000_000;
const LOOKS = ['density', 'points', 'heatmap'] as const;
type Look = (typeof LOOKS)[number];
const LOOK_NAMES = { density: 'Density', heatmap: 'Heatmap', points: 'Points' } as const satisfies Record<Look, LabText>;

/** Far out in an arm, where young stars light up the gas around them. */
const CLUSTER: Place = { span: 0.075, x: 0.8, y: -0.427 };
const toSecret = ({ span }: Place): Place => ({ span: SECRET.radius * (span > 2.2 ? 5 : 3), x: SECRET.x, y: SECRET.y });

interface Galaxy extends LabRun {
  readonly change: (stars: Stars) => Promise<void>;
  readonly dim: () => void;
  readonly getStars: () => Stars;
  /** Stays with the stars that show, whatever is on its way. */
  readonly keep: () => void;
  readonly setTheme: (themeMode: ThemeMode) => Promise<void>;
  readonly sky: Sky;
}

const toColumns = ({ size, x, y }: Stars, color: Uint32Array) => ({
  color, colorFormat: 'rgba32' as const, ids: createLazyIndexedArray(x.length, String), size, x, y: { y },
});
const toLook = (look: Look) => ({
  heatmapBinSizePx: 6, heatmapPalette: 'magma' as const, overviewMode: look === 'points' ? 'points' as const : 'density' as const,
  pointSizeScale: 0.5, visualizationMode: look === 'heatmap' ? look : 'points' as const,
});

/** What there is to say about the stars, above them. */
const PILL = 'absolute top-3 left-1/2 z-10 m-0 inline-flex -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-card py-1 pr-1 pl-4 text-[0.8125rem] whitespace-nowrap tabular-nums shadow-sm roomy:top-5 roomy:max-lg:top-36';

// Once per visit. Afterwards the button starts it again.
let hasFlown = false;

export function GalaxyExperiment() {
  const t = useTexts(getLabTexts);
  const { themeMode } = useThemeMode();
  const [isStill] = useState(prefersReducedMotion);
  const [renderer] = useDemoRenderer();
  const [counts] = useState(getStarCounts);
  const [points, setPoints] = useLabParam('points', counts);
  const [look, setLook] = useLabParam('look', LOOKS);
  const [tool, setTool] = useState<'lasso' | 'move'>('move');
  /** Written when it shows, as someone may change the language during a flight. */
  const [caption, setCaption] = useState<{ readonly write: (t: LabTexts) => string } | null>(null);
  const [stars, setStars] = useState(0);
  const [note, setNote] = useState<StarDetails | null>(null);
  const [selected, setSelected] = useState<{ readonly count: number; readonly milliseconds: number } | null>(null);
  /** From 0 to 1 while more stars are on their way. */
  const [arriving, setArriving] = useState<number | null>(null);
  const [problem, setProblem] = useState<{ readonly count: number; readonly isMemory: boolean } | null>(null);
  const flightRef = useRef<AbortController | null>(null);
  const latestRef = useRef({ look, setPoints, themeMode });
  useEffect(() => { latestRef.current = { look, setPoints, themeMode }; });

  const create = useCallback(async (host: HTMLElement, { fail, meter, onProgress, signal }: LabTools): Promise<Galaxy> => {
    onProgress(0);
    let current = await loadStars(Math.min(FIRST, Number(counts[0])), signal);
    const { look: startLook, themeMode: startTheme } = latestRef.current;
    const startColor = await colorStars(current.kelvin, startTheme === 'dark', signal);
    const isShow = !hasFlown && !prefersReducedMotion();
    let shownTheme = startTheme;
    let opacityScale = 1;
    /** A few stars leave room between them, and many would glare without the density. */
    const dim = () => {
      if (sky === null) return;
      const { max, min } = sky.plot.commands.getStateSnapshot().viewport.x;
      const width = max - min;
      const next = current.x.length > FIRST || latestRef.current.look !== 'density' ? 1 : width > 1.4 ? (host.clientWidth < 700 ? 0.25 : 0.4) : width > 0.4 ? 0.7 : 1;
      if (next === opacityScale) return;
      opacityScale = next;
      sky.plot.update({ opacityScale });
    };
    let sky: Sky | null = null;
    sky = await createSky(host, {
      canvasLabel: '', columns: toColumns(current, startColor), fail, meter, radius: 1, renderer, signal, theme: getSkyTheme(startTheme),
      // Its device also takes more stars than the first ones need.
      sharedGpu: renderer === 'webgl2' ? undefined : createSharedGpu(),
      ...(isShow ? { start: (home: Place, span: number) => ({ ...home, span }) } : {}), ...toLook(startLook),
    });
    sky.plot.on('viewportchange', ({ phase }) => { if (phase === 'commit') dim(); });
    dim();
    setStars(current.x.length);
    let wanted = current;
    let paintedTheme = startTheme;
    /** Shows the latest stars in the latest theme. */
    const paint = async () => {
      const [next, theme] = [wanted, shownTheme];
      const color = await colorStars(next.kelvin, theme === 'dark', signal);
      if (signal.aborted || next !== wanted || theme !== shownTheme) return;
      if (next !== current) {
        // The same row is another star from now on.
        sky.plot.commands.clearSelection();
        setNote(null);
      }
      // Large ones take a moment to reach the graphics card.
      const arrived = new Promise<void>((resolve) => {
        const stop = sky.plot.on('metrics', ({ phase, pointCount }) => {
          if (next === current && (phase !== 'buffer-upload' || pointCount !== next.x.length)) return;
          stop();
          resolve();
        });
      });
      sky.plot.update({ columns: toColumns(next, color), theme: getSkyTheme(theme) });
      current = next;
      paintedTheme = theme;
      dim();
      await arrived;
      if (!signal.aborted && next === current) setStars(next.x.length);
    };
    return {
      async change(next) {
        wanted = next;
        try {
          await paint();
        } catch (error) {
          if (wanted === next) wanted = current;
          throw error;
        }
      },
      keep() {
        wanted = current;
        if (paintedTheme !== shownTheme) paint().catch(() => {});
      },
      dim, dispose: sky.dispose, getStars: () => current, info: sky.plot.getDiagnostics(),
      async setTheme(next) {
        if (next === shownTheme) return;
        shownTheme = next;
        await paint();
      },
      sky,
    };
  }, [counts, renderer]);
  const session = useLabRun(create);
  const { hostRef, run } = session;
  const sky = run?.sky ?? null;

  const stopFlight = useCallback(() => {
    flightRef.current?.abort();
    flightRef.current = null;
    sky?.stopFlight();
    setCaption(null);
  }, [sky]);
  /** One flight at a time, and none once someone else steers. */
  const fly = useCallback(async (plan: (signal: AbortSignal) => Promise<unknown>) => {
    flightRef.current?.abort();
    const flight = new AbortController();
    flightRef.current = flight;
    setNote(null);
    setCaption(null);
    await plan(flight.signal);
    if (flightRef.current === flight) stopFlight();
  }, [stopFlight]);

  const showAround = useCallback(async (galaxy: Galaxy, signal: AbortSignal) => {
    const say = (write: (t: LabTexts) => string) => { if (!signal.aborted) setCaption({ write }); };
    // More of them can arrive while a caption shows.
    const getCount = () => galaxy.getStars().x.length;
    const home = galaxy.sky.home();
    const isStill = prefersReducedMotion();
    if (!isStill) {
      say((t) => t('{$count :number} stars.', { count: getCount() }));
      await galaxy.sky.fly(home, 3200);
      // The next stars arrive while nothing moves.
      await wait(900, signal);
      say((t) => t('{$count :number} stars. Each one is a row of data.', { count: getCount() }));
      await wait(1300, signal);
      if (signal.aborted) return;
      await galaxy.sky.fly(CLUSTER, 5200);
      say((t) => t('Close enough to pick one.'));
      await wait(1700, signal);
      if (signal.aborted) return;
      await galaxy.sky.fly({ ...home, span: home.span * 1.02 }, 3400);
    }
    say((t) => t('Now you.'));
    await wait(2200, signal);
  }, []);

  // The other stars, and the first flight.
  useEffect(() => {
    if (run === null) return;
    const loading = new AbortController();
    if (run.getStars().x.length !== Number(points)) {
      const { signal } = loading;
      checkRows(Number(points), run.sky.plot.renderer).then(() => loadStars(Number(points), signal, setArriving)).then(async (next) => { if (!signal.aborted) await run.change(next); }).catch((error: unknown) => {
        if (signal.aborted) return;
        console.warn(error);
        const count = Number(points);
        setProblem({ count, isMemory: isMemoryError(error) });
        latestRef.current.setPoints(String(run.getStars().x.length));
      }).finally(() => { if (!signal.aborted) setArriving(null); });
    }
    return () => {
      loading.abort();
      run.keep();
      setArriving(null);
    };
  }, [points, run]);
  useEffect(() => {
    if (run === null) return;
    const frame = hasFlown ? 0 : requestAnimationFrame(() => {
      hasFlown = true;
      void fly((signal) => showAround(run, signal));
    });
    return () => {
      cancelAnimationFrame(frame);
      stopFlight();
    };
  }, [fly, run, showAround, stopFlight]);

  useEffect(() => { run?.setTheme(themeMode).catch(() => {}); }, [run, themeMode]);
  useEffect(() => {
    run?.sky.plot.update(toLook(look));
    run?.dim();
  }, [look, run]);
  useEffect(() => {
    sky?.setGestures({
      click: 'event', 'double-click': false, drag: tool === 'lasso' ? 'select' : 'pan', 'shift+move': false, 'touch-double-tap': false,
      'touch-drag': tool === 'lasso' ? 'select' : 'pan', 'touch-tap': 'event',
    });
  }, [sky, tool]);
  useEffect(() => {
    if (run === null) return;
    const { plot } = run.sky;
    const stops = [
      plot.on('selectionchange', ({ durationMs = 0, selectedCount }) => setSelected(selectedCount === 0 ? null : { count: selectedCount, milliseconds: durationMs })),
      // A turn of the wheel ends a moment later, when the visitor may have started a flight already.
      plot.on('viewportchange', ({ phase, reason }) => { if (reason !== 'programmatic' && phase === 'preview') stopFlight(); setNote(null); }),
      plot.on('brushstart', stopFlight),
      plot.on('gesture', ({ gesture, point }) => {
        if (point === undefined || (gesture !== 'click' && gesture !== 'touch-tap')) return;
        stopFlight();
        const hit = plot.commands.hoverAtPoint({ pointerCssX: point.xCssPx, pointerCssY: point.yCssPx, source: 'shift-hover' });
        plot.commands.clearHover();
        if (hit === null || hit.aggregate !== undefined) {
          setNote(null);
          return;
        }
        const { sourceIndex } = hit.point;
        const found = run.getStars();
        setNote({ kelvin: found.kelvin[sourceIndex]!, row: sourceIndex, xCssPx: hit.canvasPoint.canvasX + BLEED.left, yCssPx: hit.canvasPoint.canvasY + BLEED.top });
      }),
    ];
    return () => {
      for (const stop of stops) stop();
      setSelected(null);
      setNote(null);
    };
  }, [run, stopFlight]);
  useSteeringKeys(hostRef, useMemo(() => (sky === null ? null : steerSky(sky)), [sky]), stopFlight);

  return (
    <Stage
      background={toCssColor(SKY[themeMode])}
      busy={t('Placing the stars…')}
      caption={caption?.write(t) ?? null}
      controls={(
        <>
          <LabChoice label={t('Stars')} onChange={(next) => { setProblem(null); setPoints(next); }} options={[...counts].sort((a, b) => Number(a) - Number(b)).map((count) => [count, t.compact(Number(count))] as const)} testId="lab-points" value={points} />
          <LabChoice label={t('Shown as')} onChange={setLook} options={LOOKS.map((value) => [value, t(LOOK_NAMES[value])] as const)} testId="lab-look" value={look} />
          <LabChoice label={t('Drag to')} onChange={setTool} options={[['move', t('Move')], ['lasso', t('Lasso')]]} testId="lab-tool" value={tool} />
          <div className="flex gap-2 max-sm:w-full max-sm:flex-wrap">
            {isStill ? null : (
            <Button className="h-9 pointer-coarse:h-10 px-3 max-sm:flex-1" disabled={run === null} onClick={() => { if (run !== null) void fly((signal) => showAround(run, signal)); }} title={t('Fly again')} variant="outline">
              <Plane aria-hidden="true" /><span className="lg:max-xl:sr-only">{t('Fly again')}</span>
            </Button>
            )}
            <Button className="h-9 pointer-coarse:h-10 px-3 max-sm:flex-1" disabled={sky === null} onClick={() => { if (sky !== null) void fly(() => sky.fly(sky.home(), 1400)); }} title={t('Whole galaxy')} variant="outline">
              <Maximize aria-hidden="true" /><span className="lg:max-xl:sr-only">{t('Whole galaxy')}</span>
            </Button>
          </div>
        </>
      )}
      facts={[{ isShort: true, label: t('Stars'), value: t('{$count :number} stars', { count: stars }) }]}
      isImmersive
      session={session}
      text={(
        <>
          {tool === 'lasso'
            ? look === 'heatmap' ? t('Draw around stars to select them. Scroll or pinch to zoom. One of the stars is not a star.') : t('Draw around stars to select them. Scroll or pinch to zoom. Click a star to see its values. One of the stars is not a star.')
            : look === 'heatmap' ? t('Drag to move. Scroll or pinch to zoom. One of the stars is not a star.') : t('Drag to move. Scroll or pinch to zoom. Click a star to see its values. One of the stars is not a star.')}{' '}
          <button
            className="pointer-events-auto inline min-h-0 border-0 bg-transparent p-0 text-[length:inherit] font-medium text-foreground underline decoration-border-strong underline-offset-4 shadow-none hover:bg-transparent hover:decoration-foreground"
            data-testid="lab-secret"
            disabled={sky === null}
            onClick={() => {
              if (sky !== null) void fly(async (signal) => {
                await sky.fly(toSecret(sky.home()), 6500);
                if (!signal.aborted) setCaption({ write: (t) => t('Found it: our logo, made of 6,000 stars.') });
                await wait(4000, signal);
              });
            }}
            type="button"
          >
            <Sparkles aria-hidden="true" className="mr-1 inline size-3.5 align-[-2px]" />{t('Show me')}
          </button>
        </>
      )}
      title={t('Fly into a galaxy')}
    >
      <div className="absolute" style={BLEED}>
        <PlotHost hostRef={hostRef} />
        <DragShape plot={sky?.plot ?? null} />
      </div>
      {note === null ? null : <StarNote note={note} />}
      {problem !== null ? (
        <p className={cn(PILL, 'w-max max-w-[calc(100%-1.5rem)] rounded-xl pl-3 whitespace-normal roomy:max-w-88')} data-testid="lab-problem" role="alert">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          {problem.isMemory ? t('The memory of this browser is not enough for {$count :number} stars. The ones you see stay.', { count: problem.count })
            : t('{$count :number} stars could not be loaded. The ones you see stay.', { count: problem.count })}
          <Button aria-label={t('Close')} className="size-7 rounded-full" onClick={() => setProblem(null)} size="icon" variant="ghost"><X aria-hidden="true" /></Button>
        </p>
      ) : arriving !== null ? (
        <p className={cn(PILL, 'py-2 pr-4')} data-testid="lab-arriving" role="status">
          {t('Placing the stars…')}<progress aria-label={t('Placing the stars…')} className={cn(PROGRESS, 'w-24')} max={1} value={arriving} />
        </p>
      ) : selected === null ? null : (
        <p className={PILL} data-testid="lab-selected" role="status">
          {t('{$count :number} stars selected in {$time :number} ms', { count: selected.count, time: Math.max(1, Math.round(selected.milliseconds)) })}
          <Button aria-label={t('Clear selection')} className="size-7 rounded-full" onClick={() => sky?.plot.commands.clearSelection()} size="icon" variant="ghost"><X aria-hidden="true" /></Button>
        </p>
      )}
    </Stage>
  );
}
