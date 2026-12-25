import { Pause, Play, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { Button } from '../../components/ui/button.tsx';
import { loadLabRows } from '../../data/lab/loadLabRows.ts';
import type { RideColumn } from '../../data/lab/rides.ts';
import { drawsOnCpu, isSmallDevice, isSoftwareName } from '../../data/loadTable.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getLabTexts, type LabText } from '../../intl/texts/lab.ts';
import { cn } from '../../lib/utils.ts';
import { useDemoRenderer } from '../../state/demoRenderer.ts';
import { useThemeMode } from '../../theme/ThemeModeProvider.tsx';
import { prefersReducedMotion } from './camera.ts';
import { DragShape, type DragSource } from './DragShape.tsx';
import { LabChoice } from './LabControls.tsx';
import { Stage } from './Stage.tsx';
import { useLabParam } from './useLabParam.ts';
import { isMemoryError, useLabRun, type LabRun, type LabTools, type PlotInfo } from './useLabRun.ts';
import { createWall, getColumns, getTiles, getZoneColors, TILE_BLEED, type Tile, type Wall } from './wall.ts';

const COLUMN_NAMES = {
  distance: 'Distance', dropoffX: 'Where rides end', dropoffY: 'Where rides end', duration: 'Duration', fare: 'Fare', hour: 'Time of day',
  pickupX: 'Where rides start', pickupY: 'Where rides start', price: 'Price per km', speed: 'Speed', tip: 'Tip', wait: 'Waiting time',
} as const satisfies Record<RideColumn, LabText>;
const ZONES = ['City', 'Suburbs', 'Airport'] as const satisfies readonly LabText[];
const ROWS = { large: 1_000_000, medium: 300_000, small: 100_000 } as const;
type Rows = keyof typeof ROWS;

interface WallRun extends LabRun, Omit<Wall, 'dispose'> {}

/** `fallbackReason` says why it is not WebGPU, in the words of the library. */
interface Found { readonly fallbackReason?: string; readonly renderer: 'webgl2' | 'webgpu' }

/** The number of charts has to be known before the first one starts, so the wall chooses as the library does. */
async function findRenderer(): Promise<Found> {
  const failed: Found = { fallbackReason: 'WebGPU did not start.', renderer: 'webgl2' };
  if (!('gpu' in navigator)) return { fallbackReason: 'WebGPU is unavailable.', renderer: 'webgl2' };
  try {
    // Older browsers have no `info`, or keep the flag on the adapter itself.
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }) as (Partial<Pick<GPUAdapter, 'info'>> & { readonly isFallbackAdapter?: boolean }) | null;
    if (adapter === null) return failed;
    const { info } = adapter;
    // Some offer WebGPU without the graphics card, while WebGL2 has it.
    return ((info?.isFallbackAdapter ?? adapter.isFallbackAdapter) === true || isSoftwareName([info?.description, info?.vendor, info?.architecture, info?.device].join(' '))) && !drawsOnCpu()
      ? { fallbackReason: 'WebGPU would draw in software.', renderer: 'webgl2' } : { renderer: 'webgpu' };
  } catch {
    return failed;
  }
}

export function WallExperiment() {
  const [renderer] = useDemoRenderer();
  const [found, setFound] = useState<Found | null>(null);
  useEffect(() => {
    let isActive = true;
    if (renderer === 'auto') void findRenderer().then((next) => { if (isActive) setFound(next); });
    return () => { isActive = false; };
  }, [renderer]);
  const chosen: Found | null = useMemo(() => (renderer === 'auto' ? found : { renderer }), [found, renderer]);
  const giveUpWebgpu = useCallback(() => setFound({ fallbackReason: 'WebGPU did not start.', renderer: 'webgl2' }), []);
  // The number of charts depends on it.
  return chosen === null ? null : <WallStage found={chosen} key={chosen.renderer} onRefused={renderer === 'auto' && chosen.renderer === 'webgpu' ? giveUpWebgpu : null} />;
}

function WallStage({ found, onRefused }: {
  found: Found;
  /** The browser offered WebGPU, but it does not start. */
  onRefused: (() => void) | null;
}) {
  const { renderer } = found;
  const t = useTexts(getLabTexts);
  const { themeMode } = useThemeMode();
  const [isSmall] = useState(isSmallDevice);
  // Each WebGL2 chart needs a context of its own, and browsers only keep 8 to 16. With WebGPU all charts share one device.
  const counts = renderer === 'webgl2' ? (isSmall ? ['6'] : ['6', '12']) : isSmall ? ['6', '12', '24'] : ['12', '24', '48'];
  const [count, setCount] = useLabParam('charts', counts, renderer === 'webgl2' ? counts.at(-1)! : counts[1]!);
  const [rows, setRows] = useLabParam<Rows>('rides', isSmall ? ['small', 'medium'] : ['small', 'medium', 'large'], 'small');
  const rowCount = ROWS[rows];
  const tiles = useMemo(() => getTiles(Number(count)), [count]);

  const create = useCallback(async (host: HTMLElement, { fail, meter, onProgress, signal }: LabTools): Promise<WallRun> => {
    const rides = await loadLabRows({ count: rowCount, kind: 'rides' }, signal);
    const hosts = new Map([...host.querySelectorAll<HTMLElement>('[data-tile]')].map((element) => [element.dataset.tile!, element]));
    const wall = await createWall(hosts, tiles, rides, { fail, meter, onProgress, renderer, signal, themeMode }).catch((error: unknown) => {
      if (!signal.aborted && !isMemoryError(error)) onRefused?.();
      throw error;
    });
    return { ...wall, info: { ...getInfo(wall), ...found } };
  }, [found, onRefused, renderer, rowCount, themeMode, tiles]);
  const session = useLabRun(create);
  const { hostRef, run } = session;

  const [columns, setColumns] = useState(4);
  useLayoutEffect(() => {
    const host = hostRef.current!;
    const fit = () => setColumns(getColumns(tiles.length, host.clientWidth, host.clientHeight));
    const resizing = new ResizeObserver(fit);
    resizing.observe(host);
    fit();
    return () => resizing.disconnect();
  }, [hostRef, tiles]);

  const [isPlaying, setIsPlaying] = useState(() => !prefersReducedMotion());
  const colors = getZoneColors(themeMode);
  return (
    <Stage
      busy={t('Hanging up {$count :number} charts…', { count: tiles.length })}
      controls={(
        <>
          {counts.length < 2 ? null : (
            <LabChoice label={t('Charts')} onChange={setCount} options={counts.map((value) => [value, value] as const)} testId="lab-charts" value={count} />
          )}
          <LabChoice<Rows>
            label={t('Rides in each')} onChange={setRows}
            options={(isSmall ? ['small', 'medium'] as const : ['small', 'medium', 'large'] as const).map((value) => [value, t.number(ROWS[value], { notation: 'compact' })] as const)}
            testId="lab-rides" value={rows}
          />
          <DayControl isPlaying={isPlaying} onPlay={setIsPlaying} run={run} />
          <Matches onClear={() => { setIsPlaying(false); run?.link.clear(); }} rowCount={rowCount} run={run} />
        </>
      )}
      facts={[
        { isShort: true, label: t('Charts'), value: t('{$count :number} charts', { count: tiles.length }) },
        { isShort: true, label: t('Rides'), value: t('{$count :number} rides', { count: rowCount }) },
        { label: t('Values on this wall'), value: t.number(tiles.reduce((sum, { y }) => sum + (y === null ? 1 : 2), 0) * rowCount) },
      ]}
      session={session}
      text={(
        <>
          {t('Every chart shows the same simulated taxi rides. Drag across any of them, and all the others show only the rides you picked.')}
          <span className="mt-1 flex flex-wrap gap-x-4">
            {ZONES.map((zone, index) => (
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap" key={zone}>
                <span aria-hidden="true" className="size-2 rounded-full" style={{ background: colors[index] }} />{t(zone)}
              </span>
            ))}
          </span>
        </>
      )}
      title={t('Chart wall')}
    >
      <div
        className="absolute inset-0 grid gap-px bg-border" data-testid="lab-wall"
        onPointerDownCapture={() => { setIsPlaying(false); run?.showHours(null); }}
        ref={hostRef}
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${tiles.length / columns}, minmax(0, 1fr))` }}
      >
        {tiles.map((tile) => <WallTile key={tile.id} plot={run?.plots.get(tile.id) ?? null} tile={tile} />)}
      </div>
    </Stage>
  );
}

function getInfo({ plots }: Pick<Wall, 'plots'>): PlotInfo {
  const [first] = plots.values();
  return first!.getDiagnostics();
}

function WallTile({ plot, tile: { id, look, x, y } }: { plot: DragSource | null; tile: Tile }) {
  const t = useTexts(getLabTexts);
  const name = look === 'map' || y === null ? t(COLUMN_NAMES[x]) : t('{$y} by {$x}', { x: t(COLUMN_NAMES[x]), y: t(COLUMN_NAMES[y]) });
  const label = 'pointer-events-none absolute z-6 max-w-[calc(100%-0.75rem)] truncate rounded-sm bg-card/75 px-1 text-[0.6875rem] leading-4 text-muted-foreground';
  return (
    <div aria-label={name} className="@container relative overflow-hidden bg-card" role="group">
      <div className="absolute" style={TILE_BLEED[look === 'bars' ? 'bars' : 'xy']}>
        <div className="size-full" data-tile={id} />
        <DragShape plot={plot} />
      </div>
      {look === 'map' ? (
        <span aria-hidden="true" className={`${label} top-1 left-1`}>
          <span className="@max-[9rem]:hidden">{t(COLUMN_NAMES[x])}</span><span className="@min-[9rem]:hidden">{t(id === 'pickup' ? 'Start' : 'End')}</span>
        </span>
      ) : <span aria-hidden="true" className={`${label} top-1 left-1`}>{t(COLUMN_NAMES[y ?? x])}</span>}
      {y === null || look === 'map' ? null : <span aria-hidden="true" className={`${label} right-1 bottom-1`}>{t(COLUMN_NAMES[x])}</span>}
    </div>
  );
}

/** How many rides are left. */
function Matches({ onClear, rowCount, run }: { onClear: () => void; rowCount: number; run: WallRun | null }) {
  const t = useTexts(getLabTexts);
  const [found, setFound] = useState<number | null>(null);
  useEffect(() => {
    if (run === null) return undefined;
    let frame = 0;
    const count = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setFound(run.link.getCount()));
    };
    const stop = run.link.on('change', count);
    // The time of day may have come before.
    count();
    return () => {
      stop();
      cancelAnimationFrame(frame);
      setFound(null);
    };
  }, [run]);
  const matches = found ?? rowCount;
  return (
    <p className="m-0 flex h-9 pointer-coarse:h-10 items-center gap-3 text-[0.8125rem] text-muted-foreground tabular-nums sm:ml-auto" data-testid="lab-matches">
      {t('{$matches :number} of {$count :number} rides', { count: rowCount, matches })}
      <Button className={cn('sm:-order-1', matches === rowCount && 'invisible')} onClick={onClear} size="sm" variant="outline"><X aria-hidden="true" />{t('Show all')}</Button>
    </p>
  );
}

const DAY_HOURS = 24;
const WINDOW_HOURS = 1.5;
const DAY_MS = 16_000;

/** Runs through the day, or stands still where someone puts it. */
function DayControl({ isPlaying, onPlay, run }: { isPlaying: boolean; onPlay: (isPlaying: boolean) => void; run: WallRun | null }) {
  const t = useTexts(getLabTexts);
  const [from, setFrom] = useState<number | null>(null);
  const placeRef = useRef(5);
  const show = useCallback((hour: number) => {
    placeRef.current = hour;
    setFrom(hour);
    run?.showHours({ from: hour, to: hour + WINDOW_HOURS });
  }, [run]);
  useEffect(() => {
    if (run === null || !isPlaying) return undefined;
    let last = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const next = placeRef.current + Math.min(100, Math.max(0, now - last)) / DAY_MS * DAY_HOURS;
      last = now;
      show(next > DAY_HOURS - WINDOW_HOURS ? 0 : next);
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [isPlaying, run, show]);
  // A new wall takes over the time that the last one stood at.
  const isStillRef = useRef(false);
  useEffect(() => { isStillRef.current = !isPlaying && from !== null; }, [from, isPlaying]);
  useEffect(() => { if (run !== null && isStillRef.current) show(placeRef.current); }, [run, show]);
  useEffect(() => run?.link.on('change', () => { if (run.link.getSelection('day') === null) setFrom(null); }), [run]);
  const clock = (hour: number) => `${String(Math.floor(hour) % DAY_HOURS).padStart(2, '0')}:${String(Math.floor(hour % 1 * 60)).padStart(2, '0')}`;
  const value = from === null ? t('all day') : t('{$from} to {$to}', { from: clock(from), to: clock(from + WINDOW_HOURS) });
  return (
    <div className="flex items-end gap-2 max-sm:w-full">
      <Button aria-label={isPlaying ? t('Pause') : t('Play a whole day')} className="size-9 pointer-coarse:size-10 shrink-0" data-testid="lab-play" disabled={run === null} onClick={() => onPlay(!isPlaying)} size="icon" variant="outline">
        {isPlaying ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
      </Button>
      <label className="grid w-64 gap-1 max-sm:w-full">
        <span className="flex justify-between gap-3 text-xs text-muted-foreground">{t('Time of day')}<span className="text-foreground tabular-nums">{value}</span></span>
        <input
          aria-label={t('Time of day')} aria-valuetext={value} className="m-0 h-9 pointer-coarse:h-10 w-full accent-foreground" data-testid="lab-hour" disabled={run === null}
          max={DAY_HOURS - WINDOW_HOURS} min={0} onChange={({ target }) => { onPlay(false); show(Number(target.value)); }} step={0.25} type="range" value={from ?? placeRef.current}
        />
      </label>
    </div>
  );
}
