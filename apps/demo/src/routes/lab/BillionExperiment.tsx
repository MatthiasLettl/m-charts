import { Maximize, Orbit, Plane, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { Button } from '../../components/ui/button.tsx';
import { drawsOnCpu, isSmallDevice } from '../../data/loadTable.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getLabTexts, type LabTexts } from '../../intl/texts/lab.ts';
import { createThemeAwareTo } from '../../state/themeMode.ts';
import { useThemeMode } from '../../theme/ThemeModeProvider.tsx';
import { createStarPicture, type Corner, type Counted, type StarPicture } from './billion/starPicture.ts';
import { prefersReducedMotion, wait, type Place } from './camera.ts';
import { DragShape } from './DragShape.tsx';
import { LabChoice } from './LabControls.tsx';
import { PlotHost } from './PlotHost.tsx';
import { BLEED, createSky, getSkyTheme, SKY, toCssColor, type Sky } from './skyPlot.ts';
import { Stage } from './Stage.tsx';
import { steerSky, useSteeringKeys } from './steering.ts';
import { useLabParam } from './useLabParam.ts';
import { isMemoryError, useLabRun, type LabRun, type LabTools } from './useLabRun.ts';
import { findWebgpuProblem } from './webgpuAdapter.ts';

const BILLION = 1_000_000_000;
/** The first one is where the device starts. A billion stars take 4 GB of its memory. */
const LARGE = ['1000000000', '250000000', '100000000'] as const;
const MEDIUM = ['250000000', '100000000', '1000000000'] as const;
const SMALL = ['25000000', '100000000', '250000000'] as const;
const CLUSTER: Place = { span: 0.16, x: 0.62, y: -0.42 };
const CLOSE: Place = { span: 0.004, x: 0.6202, y: -0.4193 };
/** Closer than this, there is mostly empty space. */
const CLOSEST_SPAN = 0.0005;
/** The chart below draws nothing itself. It gives the stars its view, its gestures and its lasso. */
const NO_ROWS = { ids: [], x: new Float32Array(0), y: { y: new Float32Array(0) } };
const PILL = 'absolute top-3 left-1/2 z-10 m-0 inline-flex -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-card py-1 pr-1 pl-4 text-[0.8125rem] whitespace-nowrap tabular-nums shadow-sm roomy:top-5 roomy:max-lg:top-36';

interface Billion extends LabRun { readonly setLight: (isLight: boolean) => void; readonly sky: Sky; readonly stars: StarPicture }
interface Selection { readonly corners: readonly Corner[]; readonly found: Counted; readonly isDone: boolean }

let hasFlown = false;

function getCounts(): readonly string[] {
  if (isSmallDevice() || drawsOnCpu()) return SMALL;
  // Not every browser tells how much memory there is.
  const { deviceMemory = 8 } = navigator as { readonly deviceMemory?: number };
  return deviceMemory >= 8 && navigator.hardwareConcurrency >= 10 ? LARGE : MEDIUM;
}

/** A device of its own, which may use the memory for the stars. */
async function openDevice(starCount: number): Promise<GPUDevice> {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (adapter === null) throw new Error('WebGPU is unavailable.');
  const { maxBufferSize, maxStorageBufferBindingSize } = adapter.limits;
  // A page only gets more than the usual 128 MB in one piece if it asks for it.
  const size = Math.max(2 ** 27, Math.min(2 ** 30, starCount * 4 + 65_536));
  return adapter.requestDevice({ requiredLimits: {
    maxBufferSize: Math.min(maxBufferSize, Math.max(size, 2 ** 28)), maxStorageBufferBindingSize: Math.min(maxStorageBufferBindingSize, size),
  } });
}

/** Where a closed line lies on the stage at the moment. */
function drawOutline(corners: readonly Corner[], { span, x, y }: Place, stage: Element): string {
  const scale = stage.clientHeight / span;
  return `M${corners.map((corner) => `${((corner.x - x) * scale + stage.clientWidth / 2).toFixed(1)} ${((y - corner.y) * scale + stage.clientHeight / 2).toFixed(1)}`).join('L')}z`;
}

export function BillionExperiment() {
  const t = useTexts(getLabTexts);
  const { search } = useLocation();
  const { themeMode, themePreference } = useThemeMode();
  const [counts] = useState(getCounts);
  const [count, setCount] = useLabParam('points', counts);
  const [tool, setTool] = useState<'lasso' | 'move'>('move');
  const [caption, setCaption] = useState<{ readonly write: (t: LabTexts) => string } | null>(null);
  const [counted, setCounted] = useState<Counted | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [isUnsupported, setIsUnsupported] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const outlineRef = useRef<SVGPathElement>(null);
  const flightRef = useRef<AbortController | null>(null);
  /** The newest shape. One is counted at a time. */
  const shapeRef = useRef<Omit<Selection, 'found'> | null>(null);
  const themeRef = useRef(themeMode);
  useEffect(() => { themeRef.current = themeMode; });

  const create = useCallback(async (host: HTMLElement, { fail, meter, onProgress, signal }: LabTools): Promise<Billion> => {
    onProgress(0);
    const problem = await findWebgpuProblem();
    if (problem !== null) {
      setIsUnsupported(true);
      throw new Error(problem);
    }
    const wanted = Number(count);
    const device = await openDevice(wanted);
    device.addEventListener('uncapturederror', ({ error }) => fail(new Error(error.message)));
    void device.lost.then(({ message, reason }) => { if (reason !== 'destroyed') fail(new Error(message)); });
    let sky: Sky | null = null;
    try {
      const settings = { isLight: themeRef.current === 'light', onCounted: setCounted, onFrame: meter.draw, onProgress, signal };
      let stars: StarPicture | null = null;
      // With too little memory there are fewer stars instead of none.
      const amounts = [wanted, ...counts.map(Number).filter((amount) => amount < wanted).sort((left, right) => right - left)];
      for (const [index, amount] of amounts.entries()) {
        try {
          stars = await createStarPicture(canvasRef.current!, device, amount, settings);
          break;
        } catch (error) {
          if (!isMemoryError(error) || index === amounts.length - 1) throw error;
        }
      }
      const picture = stars!;
      // The stars count as pictures, and not what the empty chart below them does.
      sky = await createSky(host, {
        canvasLabel: '', columns: NO_ROWS, fail, meter: { ...meter, draw() {}, metrics() {} }, radius: 1, renderer: 'webgl2', requestTimestampQuery: false, signal, theme: getSkyTheme(themeRef.current),
        ...(!hasFlown && !prefersReducedMotion() ? { start: (home: Place, span: number) => ({ ...home, span }) } : {}),
      });
      const camera = sky;
      camera.plot.on('viewportchange', ({ phase, reason }) => {
        const place = camera.getPlace();
        if (place.span < CLOSEST_SPAN && reason !== 'programmatic') camera.plot.commands.setViewport(camera.toViewport({ ...place, span: CLOSEST_SPAN }), 'programmatic', phase);
        picture.show(camera.getPlace());
      });
      picture.show(camera.getPlace());
      return {
        dispose() {
          camera.dispose();
          picture.dispose();
        },
        info: { ...camera.plot.getDiagnostics(), renderer: 'webgpu' },
        setLight(isLight) {
          camera.plot.update({ theme: getSkyTheme(isLight ? 'light' : 'dark') });
          picture.setLight(isLight);
        },
        sky: camera, stars: picture,
      };
    } catch (error) {
      sky?.dispose();
      device.destroy();
      throw error;
    }
  }, [count, counts]);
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
    setCaption(null);
    await plan(flight.signal);
    if (flightRef.current === flight) stopFlight();
  }, [stopFlight]);
  const showAround = useCallback(async ({ sky: camera, stars }: Billion, signal: AbortSignal) => {
    const say = (write: (t: LabTexts) => string) => { if (!signal.aborted) setCaption({ write }); };
    if (!prefersReducedMotion()) {
      say((t) => t('{$count :number} stars.', { count: stars.starCount }));
      await camera.fly(camera.home(), 3200);
      await wait(700, signal);
      say((t) => t('Every single one is counted for every picture.'));
      await wait(1700, signal);
      if (signal.aborted) return;
      await camera.fly(CLUSTER, 4200);
      await wait(400, signal);
      if (signal.aborted) return;
      await camera.fly(CLOSE, 5200);
      say((t) => t('Each one has a place of its own.'));
      await wait(1900, signal);
      if (signal.aborted) return;
      await camera.fly(camera.home(), 3800);
    }
    say((t) => t('Now you.'));
    await wait(2200, signal);
  }, []);

  useEffect(() => {
    if (run === null) return;
    const frame = hasFlown ? 0 : requestAnimationFrame(() => {
      hasFlown = true;
      void fly((signal) => showAround(run, signal));
    });
    return () => {
      cancelAnimationFrame(frame);
      stopFlight();
      setSelection(null);
      setCounted(null);
    };
  }, [fly, run, showAround, stopFlight]);
  useEffect(() => { run?.setLight(themeMode === 'light'); }, [run, themeMode]);
  useEffect(() => {
    sky?.setGestures({
      click: false, 'double-click': false, drag: tool === 'lasso' ? 'select' : 'pan', move: false, 'shift+move': false, 'touch-double-tap': false,
      'touch-drag': tool === 'lasso' ? 'select' : 'pan', 'touch-tap': false,
    });
  }, [sky, tool]);
  const clearSelection = useCallback(() => {
    shapeRef.current = null;
    setSelection(null);
  }, []);
  useEffect(() => {
    if (run === null) return;
    const { sky: { plot }, stars } = run;
    let isCounting = false;
    const countNext = async () => {
      if (isCounting) return;
      isCounting = true;
      let last: typeof shapeRef.current = null;
      while (shapeRef.current !== null && shapeRef.current !== last) {
        const shape = last = shapeRef.current;
        // The graphics card has no memory for it or is gone. The next shape tries again.
        const found = await stars.select(shape.corners).catch(() => null);
        // Someone cleared it or drew on in the meantime.
        if (shapeRef.current !== shape) continue;
        if (found === null) clearSelection();
        else setSelection({ ...shape, found });
      }
      isCounting = false;
    };
    const follow = (isDone: boolean) => ({ defaultAction, range }: { readonly defaultAction: string; readonly range?: { readonly points?: readonly Corner[] } }) => {
      if (defaultAction !== 'select' || range?.points === undefined) return;
      shapeRef.current = { corners: range.points, isDone };
      void countNext();
    };
    const stops = [
      plot.on('viewportchange', ({ phase, reason }) => { if (reason !== 'programmatic' && phase === 'preview') stopFlight(); }),
      plot.on('brushstart', () => {
        stopFlight();
        clearSelection();
      }),
      plot.on('brushpreview', follow(false)), plot.on('brushcommit', follow(true)), plot.on('brushcancel', clearSelection),
    ];
    return () => {
      shapeRef.current = null;
      for (const stop of stops) stop();
    };
  }, [clearSelection, run, stopFlight]);
  // The outline of the selection stays on its stars.
  const outline = selection?.isDone === true ? selection.corners : null;
  useEffect(() => {
    if (run === null || outline === null) return;
    const path = outlineRef.current!;
    const place = () => path.setAttribute('d', drawOutline(outline, run.sky.getPlace(), path.ownerSVGElement!));
    place();
    const resizing = new ResizeObserver(place);
    resizing.observe(path.ownerSVGElement!);
    const stop = run.sky.plot.on('viewportchange', place);
    return () => {
      resizing.disconnect();
      stop();
    };
  }, [outline, run]);
  useSteeringKeys(hostRef, useMemo(() => (sky === null ? null : steerSky(sky)), [sky]), stopFlight);

  const starCount = run?.stars.starCount ?? Number(count);
  const isLess = run !== null && starCount < Number(count);
  return (
    <Stage
      background={toCssColor(SKY[themeMode])}
      busy={t('Placing the stars…')}
      caption={caption?.write(t) ?? null}
      controls={isUnsupported ? null : (
        <>
          <LabChoice
            label={t('Stars')} onChange={setCount}
            options={[...counts].sort((left, right) => Number(left) - Number(right)).map((value) => [value, Number(value) === BILLION ? t('1 billion') : t.compact(Number(value))] as const)}
            testId="lab-points" value={count}
          />
          <LabChoice label={t('Drag to')} onChange={setTool} options={[['move', t('Move')], ['lasso', t('Lasso')]]} testId="lab-tool" value={tool} />
          <div className="flex gap-2 max-sm:w-full max-sm:flex-wrap">
            <Button className="h-9 pointer-coarse:h-10 px-3 max-sm:flex-1" disabled={run === null} onClick={() => { if (run !== null) void fly((signal) => showAround(run, signal)); }} title={t('Fly again')} variant="outline">
              <Plane aria-hidden="true" /><span className="lg:max-xl:sr-only">{t('Fly again')}</span>
            </Button>
            <Button className="h-9 pointer-coarse:h-10 px-3 max-sm:flex-1" disabled={sky === null} onClick={() => { if (sky !== null) void fly(() => sky.fly(sky.home(), 1400)); }} title={t('Whole galaxy')} variant="outline">
              <Maximize aria-hidden="true" /><span className="lg:max-xl:sr-only">{t('Whole galaxy')}</span>
            </Button>
          </div>
        </>
      )}
      facts={[
        { isShort: true, label: t('Stars'), value: t('{$count :number} stars', { count: starCount }) },
        ...(counted === null ? [] : [{ label: t('Read for the last picture'), value: t('{$count :number} stars in {$time :number} ms', { count: counted.stars, time: Math.max(1, Math.round(counted.milliseconds)) }) }]),
      ]}
      hidesState={isUnsupported}
      isImmersive
      session={session}
      text={tool === 'lasso' ? t('Draw around stars, and their number follows you.')
        : t('Drag to move. Scroll or pinch to zoom. The graphics card makes the stars and counts them again for every picture. The gestures and the lasso are m-charts.')}
      title={starCount === BILLION ? t('One billion stars') : t('Every star counts')}
    >
      <div className="absolute" style={BLEED}>
        <PlotHost hostRef={hostRef} />
      </div>
      <canvas aria-hidden="true" className="pointer-events-none absolute inset-0 size-full mix-blend-multiply dark:mix-blend-screen" data-testid="lab-stars" ref={canvasRef} />
      <div className="pointer-events-none absolute" style={BLEED}><DragShape plot={sky?.plot ?? null} /></div>
      {outline === null ? null : (
        <svg aria-hidden="true" className="pointer-events-none absolute inset-0 z-5 size-full" data-testid="lab-outline">
          <path className="fill-selection/15 stroke-selection" ref={outlineRef} strokeLinejoin="round" strokeWidth={1.5} />
        </svg>
      )}
      {isUnsupported ? (
        <div className="absolute inset-0 z-10 grid place-items-center p-6 text-center">
          <div className="grid max-w-md justify-items-center gap-3 rounded-xl border border-border bg-card p-6 text-sm text-foreground" data-testid="lab-unsupported" role="alert">
            {t('This experiment needs WebGPU, which this browser does not offer with this graphics card. Up to 25 million stars also work without it.')}
            <Button asChild size="sm" variant="outline"><Link to={createThemeAwareTo('/lab', search, themePreference)}><Orbit aria-hidden="true" />{t('Galaxy')}</Link></Button>
          </div>
        </div>
      ) : selection !== null ? (
        <p className={PILL} data-testid="lab-selected" role={selection.isDone ? 'status' : undefined}>
          {t('{$count :number} stars selected in {$time :number} ms', { count: selection.found.stars, time: Math.max(1, Math.round(selection.found.milliseconds)) })}
          <Button aria-label={t('Clear selection')} className="size-7 rounded-full" onClick={clearSelection} size="icon" variant="ghost"><X aria-hidden="true" /></Button>
        </p>
      ) : isLess ? (
        <p className={`${PILL} py-2 pr-4`} data-testid="lab-less" role="status">{t('There is not enough memory for more than {$count :number} stars.', { count: starCount })}</p>
      ) : null}
    </Stage>
  );
}
