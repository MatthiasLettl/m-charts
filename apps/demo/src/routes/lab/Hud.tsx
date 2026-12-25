import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { diagnoseWebgpuSupport } from '@matthiaslettl/m-charts';

import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getLabTexts, type LabTexts } from '../../intl/texts/lab.ts';
import { cn } from '../../lib/utils.ts';
import { shortenGpuName } from '../../state/demoGpu.ts';
import { MAX_GAPS, type FrameMeter, type FrameStats } from './frameMeter.ts';
import type { LabRun, LabSession, PlotInfo } from './useLabRun.ts';

/** A line of the diagnosis. The first ones also stand next to the frame rate. */
export interface Fact {
  readonly isShort?: boolean;
  readonly label: string;
  readonly value: string;
}

/** How fast it draws, in one line. Everything else opens below it. */
export function Hud<Run extends LabRun>({ facts, info, session }: { facts: readonly Fact[]; info: PlotInfo | null; session: LabSession<Run> }) {
  const t = useTexts(getLabTexts);
  const id = useId();
  const [isOpen, setIsOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  // It stays open while someone plays with the chart, to watch the numbers. Escape closes it.
  useEffect(() => {
    if (!isOpen) return undefined;
    const close = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      setIsOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener('keydown', close, true);
    return () => document.removeEventListener('keydown', close, true);
  }, [isOpen]);
  const { hostRef, meter } = session;
  const stats = useSyncExternalStore(meter.subscribe, meter.getStats);
  const short = facts.filter(({ isShort }) => isShort);
  return (
    <div className="pointer-events-auto relative shrink-0 text-right">
      <button
        aria-controls={id}
        aria-expanded={isOpen}
        aria-label={t('Diagnosis')}
        className="inline-flex h-9 min-h-0 items-center gap-2 rounded-full border border-border bg-card px-3 text-[0.8125rem] font-medium text-foreground tabular-nums shadow-xs hover:bg-accent"
        data-testid="lab-hud"
        onClick={() => setIsOpen((open) => !open)}
        ref={buttonRef}
        type="button"
      >
        <span aria-hidden="true" className={cn('size-2 rounded-full', info === null ? 'bg-muted-foreground' : info.software === true ? 'bg-amber-500' : stats.isMoving ? 'bg-emerald-500' : 'bg-muted-foreground/50')} />
        <span className="min-w-[3.6rem] text-left">{stats.isMoving ? t('{$count :number} fps', { count: stats.fps }) : t('At rest')}</span>
        {short.map(({ label, value }) => <span className="text-muted-foreground max-md:hidden" key={label}>{value}</span>)}
        <ChevronDown aria-hidden="true" className={cn('size-3.5 transition-transform', isOpen && 'rotate-180')} />
      </button>
      {isOpen ? (
        <div
          className="absolute top-full right-0 z-20 mt-2 max-h-[min(36rem,70dvh)] w-[min(23rem,calc(100vw-2rem))] overflow-auto rounded-xl border border-border bg-popover p-4 text-left text-[0.8125rem] text-foreground shadow-lg"
          data-testid="lab-diagnosis"
          id={id}
        >
          <Diagnosis facts={facts} host={hostRef} info={info} meter={meter} stats={stats} t={t} />
        </div>
      ) : null}
    </div>
  );
}

/** The library says it in English, and an unexpected reason in the words of the browser. */
function explainFallback(reason: string, t: LabTexts): string {
  if (reason.includes('in software')) return t('it would draw without the graphics card here');
  return reason.startsWith('WebGPU is unavailable') ? t('not available in this browser') : t('it did not start here');
}

function Diagnosis({ facts, host, info, meter, stats, t }: {
  facts: readonly Fact[]; host: LabSession<LabRun>['hostRef']; info: PlotInfo | null; meter: FrameMeter; stats: FrameStats; t: LabTexts;
}) {
  const limits = useLimits(host, info);
  const milliseconds = (value: number) => t('{$value} ms', { value: t.number(value, { maximumFractionDigits: 1, minimumFractionDigits: 1 }) });
  const { drawnPoints, visiblePoints } = stats;
  const isSample = drawnPoints !== null && visiblePoints !== null && drawnPoints < visiblePoints;
  const rows: readonly (readonly [string, string | null])[] = [
    ...facts.map(({ label, value }) => [label, value] as const),
    [t('Points processed'), visiblePoints === null ? null : t.number(visiblePoints)],
    // WebGL2 does not say how many a filter leaves.
    [t('Of these drawn'), drawnPoints === null || info?.renderer !== 'webgpu' ? null
      : isSample ? t('{$count :number}, a sample. Zoom in and you see all of them.', { count: drawnPoints }) : t('all')],
    [t('One picture in 20 took longer than'), stats.slowestMs === 0 ? null : milliseconds(stats.slowestMs)],
    [t('JavaScript per picture'), stats.cpuMs === null ? null : stats.cpuMs < 0.1 ? t('less than {$value}', { value: milliseconds(0.1) }) : milliseconds(stats.cpuMs)],
    [t('Graphics card per picture'), stats.gpuMs === undefined ? null : stats.gpuMs === null ? t('not reported by this browser') : milliseconds(stats.gpuMs)],
    [t('Drawn with'), info === null ? null : info.renderer === 'webgpu' ? 'WebGPU' : 'WebGL2'],
    [t('Graphics card'), info === null ? null
      : info.software === true ? t('none, the processor draws') : shortenGpuName(info.gpu) ?? t('name hidden by the browser')],
    [t('Why not WebGPU'), info?.fallbackReason === undefined ? null : explainFallback(info.fallbackReason, t)],
    ...limits.map(({ label, value }) => [t(label), value.unit === 'px' ? t('{$count :number} pixels', { count: value.amount })
      : t('{$value} GB', { value: t.number(value.amount / 1e9, { maximumFractionDigits: 2 }) })] as const),
  ];
  return (
    <>
      <FrameTimes meter={meter} stats={stats} t={t} />
      <dl className="m-0 mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        {rows.map(([label, value]) => (value === null ? null : (
          <div className="contents" key={label}>
            <dt className="max-w-44 text-muted-foreground">{label}</dt>
            <dd className="m-0 text-right break-words tabular-nums">{value}</dd>
          </div>
        )))}
      </dl>
      <p className="m-0 mt-3 border-t border-border pt-3 text-xs text-muted-foreground">
        {t('No browser tells a page how much memory is free or how warm the device is.')}
      </p>
    </>
  );
}

const PLOT_HEIGHT = 56;
/** 60 pictures per second leave this much time for each. */
const SMOOTH_MS = 1000 / 60;

/** The times between the last pictures, as bars. */
function FrameTimes({ meter, stats, t }: { meter: FrameMeter; stats: FrameStats; t: LabTexts }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current!;
    const context = canvas.getContext('2d')!;
    const { clientWidth: width } = canvas;
    const scale = Math.min(2, devicePixelRatio);
    canvas.width = width * scale;
    canvas.height = PLOT_HEIGHT * scale;
    context.scale(scale, scale);
    const style = getComputedStyle(canvas);
    const top = Math.max(SMOOTH_MS * 2, ...meter.gaps);
    const step = width / MAX_GAPS;
    meter.gaps.forEach((gap, index) => {
      const height = gap / top * PLOT_HEIGHT;
      context.fillStyle = gap > SMOOTH_MS * 1.5 ? style.getPropertyValue('--preselected') : style.getPropertyValue('--success');
      context.fillRect(width - (meter.gaps.length - index) * step, PLOT_HEIGHT - height, Math.max(1, step - 0.5), height);
    });
    context.fillStyle = style.getPropertyValue('--muted-foreground');
    context.fillRect(0, PLOT_HEIGHT - SMOOTH_MS / top * PLOT_HEIGHT, width, 1);
  }, [meter, stats]);
  return (
    <figure className="m-0">
      <canvas aria-hidden="true" className="block h-14 w-full rounded-sm bg-muted" ref={canvasRef} />
      <figcaption className="mt-1 text-xs text-muted-foreground">
        {t('Time between the last pictures. Below the line it is smoother than 60 per second. The chart only draws when something changes, so slow scrolling gives tall bars, too.')}
      </figcaption>
    </figure>
  );
}

interface Limit { readonly label: 'Largest texture' | 'Largest buffer'; readonly value: { readonly amount: number; readonly unit: 'bytes' | 'px' } }

/** What the graphics card can hold in one piece. */
function useLimits(host: LabSession<LabRun>['hostRef'], info: PlotInfo | null): readonly Limit[] {
  const [limits, setLimits] = useState<readonly Limit[]>([]);
  useEffect(() => {
    if (info === null) return;
    let isActive = true;
    if (info.renderer === 'webgpu') {
      void diagnoseWebgpuSupport().then(({ limits: found }) => {
        if (isActive && found !== undefined) setLimits([{ label: 'Largest buffer', value: { amount: found.maxBufferSize, unit: 'bytes' } }]);
      });
    } else {
      // The device test draws next to the picture that stands there before it.
      const gl = [...host.current?.parentElement?.parentElement?.querySelectorAll('canvas') ?? []].map((canvas) => canvas.getContext('webgl2')).find((context) => context !== null);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Asked once when the panel opens.
      if (gl !== undefined) setLimits([{ label: 'Largest texture', value: { amount: Number(gl!.getParameter(gl!.MAX_TEXTURE_SIZE)), unit: 'px' } }]);
    }
    return () => { isActive = false; };
  }, [host, info]);
  return info === null ? [] : limits;
}
