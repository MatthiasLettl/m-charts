import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createDefaultLineAxes, createDefaultLineBindings, createLinePlot, type LinePlotInstance } from '@matthiaslettl/m-charts';

import { createLazyIndexedArray } from '../../data/identity.ts';
import { FIRST_STRANGE, getHabit, HABITS, homeMaker, KILOWATTS, type Habit, type HomeRows } from '../../data/lab/homes.ts';
import { loadRows } from '../../data/loadRows.ts';
import { drawsOnCpu, isSmallDevice } from '../../data/loadTable.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getLabTexts, type LabText } from '../../intl/texts/lab.ts';
import { useDemoRenderer } from '../../state/demoRenderer.ts';
import { createLiveValue, type LiveValue, useLiveValue } from '../../state/liveValue.ts';
import type { ThemeMode } from '../../state/themeMode.ts';
import { useThemeMode } from '../../theme/ThemeModeProvider.tsx';
import { getLineTheme } from '../../theme/plotTheme.ts';
import { DragShape } from './DragShape.tsx';
import { LabChoice, LabSlider } from './LabControls.tsx';
import { PlotHost } from './PlotHost.tsx';
import { Stage } from './Stage.tsx';
import { fitTicks, moveRange, stayInside, type Steering, useSteeringKeys } from './steering.ts';
import { useLabParam } from './useLabParam.ts';
import { reportLoss, useLabRun, type LabRun, type LabTools } from './useLabRun.ts';

/** More lines have fewer points each, so that a page can hold them. */
const SIZES: Readonly<Record<'few' | 'many' | 'most', { readonly homes: number; readonly steps: number }>> = { few: { homes: 1000, steps: 1441 }, many: { homes: 10_000, steps: 481 }, most: { homes: 50_000, steps: 97 } };
/** A phone starts with less than a million points. */
const SMALL_SIZES: typeof SIZES = { few: { homes: 1000, steps: 241 }, many: { homes: 10_000, steps: 97 }, most: SIZES.most };
type Size = keyof typeof SIZES;
/** Lines that lie on top of each other need to be faint, or they turn into one area. */
const OPACITY: Readonly<Record<Size, number>> = { few: 25, many: 6, most: 2 };
const HABIT_NAMES = {
  night: 'Awake at night', outage: 'Power cut', pulse: 'Something switches on and off', solar: 'Solar panels', stuck: 'Something runs all day', usual: 'Usual day',
} as const satisfies Record<Habit, LabText>;
const COLORS = {
  dark: { night: [186, 140, 255], solar: [255, 196, 84], strange: [255, 86, 86], usual: [92, 170, 255] },
  light: { night: [124, 58, 237], solar: [202, 128, 4], strange: [220, 20, 40], usual: [28, 100, 226] },
} as const satisfies Record<ThemeMode, Record<string, readonly [number, number, number]>>;
const getColor = (themeMode: ThemeMode, habit: Habit) => COLORS[themeMode][habit === 'night' || habit === 'solar' || habit === 'usual' ? habit : 'strange'];
const LEGEND = ['usual', 'solar', 'night'] as const satisfies readonly Habit[];

const ID = 'power';
/** The whole day, with every reading in it. Closer than the shortest, all times and values at the axes would read the same. */
const DAY = { max: 24, min: 0, shortest: 0.25 };
const POWER = { ...KILOWATTS, shortest: 0.5 };
const VIEWPORT = { x: { max: DAY.max, min: DAY.min }, yByPlot: { [ID]: { max: POWER.max, min: POWER.min } } };

interface Look { readonly opacity: number; readonly shows: 'all' | 'strange' }
interface Lines extends LabRun { readonly rows: HomeRows; readonly plot: LinePlotInstance; readonly redrawAxes: () => void; readonly setLook: (look: Look) => void }

export function LinesExperiment() {
  const t = useTexts(getLabTexts);
  const { themeMode } = useThemeMode();
  const [renderer] = useDemoRenderer();
  const [isSmall] = useState(isSmallDevice);
  const sizes = isSmall ? ['few', 'many'] as const : ['few', 'many', 'most'] as const;
  const [size, setSize] = useLabParam<Size>('lines', sizes, drawsOnCpu() ? 'few' : 'many');
  const { homes: count, steps } = (isSmall ? SMALL_SIZES : SIZES)[size];
  const [opacity, setOpacity] = useState(OPACITY[size]);
  const [shows, setShows] = useLabParam('show', ['all', 'strange'] as const);
  const [hovered] = useState(() => createLiveValue<HoveredHome | null>(null));
  const formatRef = useRef<(axis: string, value: number) => string>((_, value) => String(value));
  useEffect(() => {
    formatRef.current = (axis, value) => (axis === 'x' ? formatClock(value) : t('{$value} kW', { value: t.number(value, { maximumFractionDigits: 2 }) }));
  }, [t]);

  const create = useCallback(async (host: HTMLElement, { fail, meter, onProgress, signal }: LabTools): Promise<Lines> => {
    onProgress(0);
    const rows = await loadRows(homeMaker, { homes: count, steps }, signal, { onProgress });
    const habits = Uint8Array.from({ length: count }, (_, home) => getHabit(home, count));
    onProgress(null);
    // Below 0.01, rounding would change the colors.
    const toFaint = (strength: number) => 0.008 + strength / 500;
    const describe = ({ opacity: strength, shows: what }: Look) => {
      const looks = HABITS.map((habit, code) => {
        const isShown = what === 'strange' && code >= FIRST_STRANGE;
        return { color: [...getColor(themeMode, habit), 255] as const, label: habit, opacity: isShown ? 1 : what === 'strange' ? toFaint(strength) : strength / 100, width: isShown ? 2 : 1.25 };
      });
      return { plots: [{ id: ID, label: '', yKey: 'power' }], series: Array.from(habits, (code) => looks[code]!), xLabel: '' };
    };
    let look: Look = { opacity: OPACITY[size], shows: 'all' };
    const plot = await createLinePlot(host, {
      axisMode: 'xy', canvasLabel: '', columns: { ids: createLazyIndexedArray(rows.hour.length, String), series: rows.home, x: rows.hour, y: { power: rows.power } },
      dataDomain: VIEWPORT, mode: 'zoom', navigatorCssPx: 0, onMetrics: (event) => { if (!signal.aborted) meter.metrics(event); }, renderer, requestTimestampQuery: true, signal, spec: describe(look), theme: getLineTheme(themeMode), viewport: VIEWPORT,
    });
    reportLoss(plot, fail);
    plot.on('viewportundorequest', () => plot.commands.setViewport(VIEWPORT, 'programmatic'));
    plot.on('hoverchange', (event) => hovered.set(event === null ? null : { home: rows.home[event.point.sourceIndex]!, hour: rows.hour[event.point.sourceIndex]!, power: rows.power[event.point.sourceIndex]! }));
    const axes = createDefaultLineAxes({ formatTick: ({ axis, value }) => formatRef.current(axis, value), yTickCount: 4, yTitle: false });
    plot.use(axes);
    const stopFitting = fitTicks(host, axes, 7);
    stayInside(plot, ID, () => ({ x: DAY, y: POWER }));
    plot.use(createDefaultLineBindings({
      gestures: { click: 'inspect', 'ctrl+right-drag': false, 'ctrl+shift+right-drag': false, 'double-click': 'undo', drag: 'zoom', move: 'inspect', 'right-drag': false, 'shift+right-drag': false, 'touch-drag': 'pan', 'touch-hold-drag': false, 'touch-tap': 'inspect', wheel: { action: 'zoom', axisMode: 'xy' } },
      inputElement: host, suppressContextMenu: true,
    }));
    return {
      dispose() {
        stopFitting();
        plot.dispose();
        hovered.set(null);
      },
      info: plot.getDiagnostics(), plot, redrawAxes: axes.redraw, rows,
      setLook(next) {
        if (next.opacity === look.opacity && next.shows === look.shows) return;
        look = next;
        plot.update({ spec: describe(next) });
      },
    };
  }, [count, hovered, renderer, size, steps, themeMode]);
  const session = useLabRun(create);
  const { hostRef, run } = session;
  useSteeringKeys(hostRef, useMemo(() => (run === null ? null : steer(run.plot)), [run]));
  // The numbers follow the language.
  useEffect(() => { run?.redrawAxes(); }, [run, t]);
  useEffect(() => { run?.setLook({ opacity, shows }); }, [opacity, run, shows]);
  return (
    <Stage
      busy={t('Reading {$count :number} electricity meters…', { count })}
      controls={(
        <>
          <LabChoice<Size>
            label={t('Lines')} onChange={(next) => { setSize(next); setOpacity(OPACITY[next]); }}
            options={sizes.map((value) => [value, t.number(SIZES[value].homes)] as const)} testId="lab-lines" value={size}
          />
          <LabSlider format={(value) => t.number(value / 100, { style: 'percent' })} label={t('Opacity of each line')} max={60} min={1} onChange={setOpacity} step={1} testId="lab-opacity" value={opacity} />
          <LabChoice label={t('Highlight')} onChange={setShows} options={[['all', t('the habits')], ['strange', t('the strange ones')]]} testId="lab-highlight" value={shows} />
          <p className="m-0 flex h-5 w-full items-center gap-2 text-[0.8125rem] leading-5 max-[90rem]:cramped:-order-1 max-sm:h-auto max-sm:min-h-10 max-sm:items-start text-muted-foreground tabular-nums min-[90rem]:ml-auto min-[90rem]:h-9 min-[90rem]:w-auto" data-testid="lab-home">
            <HoveredLine count={count} home={hovered} themeMode={themeMode} />
          </p>
        </>
      )}
      facts={[
        { isShort: true, label: t('Lines'), value: t('{$count :number} lines', { count }) },
        { isShort: true, label: t('Points'), value: t('{$count :number} points', { count: count * steps }) },
      ]}
      session={session}
      text={(
        <>
          {t('One simulated day of electricity in {$count :number} homes. Nine of them behave strangely. Can you spot them?', { count })}
          <span className="mt-1 flex flex-wrap gap-x-4">
            {LEGEND.map((name) => (
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap" key={name}>
                <span aria-hidden="true" className="size-2 rounded-full" style={{ background: `rgb(${getColor(themeMode, name).join(' ')})` }} />{t(HABIT_NAMES[name])}
              </span>
            ))}
          </span>
        </>
      )}
      title={t('{$count :number} lines', { count })}
    >
      <div className="absolute inset-y-0 right-0 -left-8 sm:left-0">
        <PlotHost hostRef={hostRef} />
        <DragShape plot={run?.plot ?? null} />
      </div>
    </Stage>
  );
}

interface HoveredHome { readonly home: number; readonly hour: number; readonly power: number }

/** It changes with each move of the pointer. */
function HoveredLine({ count, home, themeMode }: { count: number; home: LiveValue<HoveredHome | null>; themeMode: ThemeMode }) {
  const t = useTexts(getLabTexts);
  const hover = useLiveValue(home);
  if (hover === null) return t('Tap or point at a line');
  const habit = HABITS[getHabit(hover.home, count)]!;
  return (
    <>
      <span aria-hidden="true" className="size-2 shrink-0 rounded-full max-sm:mt-1.5" style={{ background: `rgb(${getColor(themeMode, habit).join(' ')})` }} />
      <span className="whitespace-nowrap text-foreground">{t('Home {$home :number}', { home: hover.home + 1 })}</span>
      <span>{t(HABIT_NAMES[habit])} · <span className="whitespace-nowrap">{formatClock(hover.hour)} · {t('{$value} kW', { value: t.number(hover.power, { maximumFractionDigits: 2, minimumFractionDigits: 2 }) })}</span></span>
    </>
  );
}

function steer({ commands }: LinePlotInstance): Steering {
  const move = (right: number, up: number, factor: number) => {
    const { x, yByPlot } = commands.getStateSnapshot().viewport;
    commands.setViewport({
      x: moveRange(x, { by: right, factor, limits: DAY }), yByPlot: { [ID]: moveRange(yByPlot[ID]!, { by: up, factor, limits: POWER }) },
    }, 'programmatic');
  };
  return { home: () => commands.setViewport(VIEWPORT, 'programmatic'), pan: (right, up) => move(right, up, 1), zoom: (factor) => move(0, 0, factor) };
}

function formatClock(hour: number): string {
  const minutes = Math.round(hour * 60);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}
