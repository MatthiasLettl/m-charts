import { RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '../../components/ui/button.tsx';
import { SENSOR_KEYS, SENSOR_RANGE, type SensorKey } from '../../data/lab/sensors.ts';
import { isSmallDevice } from '../../data/loadTable.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getLabTexts, type LabText } from '../../intl/texts/lab.ts';
import { useDemoRenderer } from '../../state/demoRenderer.ts';
import { useThemeMode } from '../../theme/ThemeModeProvider.tsx';
import { LabChoice, LabField } from './LabControls.tsx';
import { PlotHost } from './PlotHost.tsx';
import { PROGRESS } from './progress.ts';
import { Stage } from './Stage.tsx';
import { useSteeringKeys } from './steering.ts';
import { createStream, SENSOR_COLORS, type Stream } from './streamPlot.ts';
import { useLabParam } from './useLabParam.ts';
import { useLabRun, type LabTools } from './useLabRun.ts';

const SENSOR_NAMES = { center: 'Center', east: 'East', north: 'North', south: 'South', west: 'West' } as const satisfies Record<SensorKey, LabText>;
const RATES = { fast: 100_000, slow: 10_000, torrent: 1_000_000 } as const;
type Rate = keyof typeof RATES;
const BYTES_PER_ROW = 8 + SENSOR_KEYS.length * 4;

export function StreamExperiment() {
  const t = useTexts(getLabTexts);
  const { themeMode } = useThemeMode();
  const [renderer] = useDemoRenderer();
  const [isSmall] = useState(isSmallDevice);
  const rates = isSmall ? ['slow', 'fast'] as const : ['slow', 'fast', 'torrent'] as const;
  const [rate, setRate] = useLabParam<Rate>('rate', rates, isSmall ? 'slow' : 'fast');
  const rowsPerSecond = RATES[rate];
  const maxRows = isSmall ? 1_500_000 : 25_000_000;
  const [follows, setFollows] = useState<'all' | 'latest' | null>('latest');
  const formatRef = useRef<(seconds: number, digits: number) => string>(String);
  useEffect(() => {
    formatRef.current = (seconds, digits) => t('{$value} s', { value: t.number(seconds, { maximumFractionDigits: digits, minimumFractionDigits: digits }) });
  }, [t]);

  const create = useCallback((host: HTMLElement, { fail, meter, signal }: LabTools) => {
    setFollows('latest');
    return createStream(host, {
      fail, formatTime: (seconds, digits) => formatRef.current(seconds, digits), maxRows, meter, onFollow: setFollows, renderer, rowsPerSecond, signal, themeMode,
    });
  }, [maxRows, renderer, rowsPerSecond, themeMode]);
  const session = useLabRun(create);
  const { hostRef, restart, run } = session;
  useEffect(() => { run?.redrawAxes(); }, [run, t]);
  useSteeringKeys(hostRef, run?.steering ?? null);
  return (
    <Stage
      busy={t('Connecting the sensors…')}
      controls={(
        <>
          <LabChoice<Rate> label={t('New rows per second')} onChange={setRate} options={rates.map((value) => [value, t.number(RATES[value])] as const)} testId="lab-rate" value={rate} />
          <LabChoice<'all' | 'latest' | 'own'>
            label={t('Show')}
            onChange={(what) => run?.follow(what === 'own' ? null : what)}
            options={[['latest', t('the latest')], ['all', t('everything')], ['own', t('your view')]]} testId="lab-follow" value={follows ?? 'own'}
          />
          <Arrived maxRows={maxRows} onRestart={restart} run={run} />
        </>
      )}
      facts={[
        { isShort: true, label: t('New rows per second'), value: t('{$count :number} rows per second', { count: rowsPerSecond }) },
        { label: t('New values per second'), value: t.number(rowsPerSecond * SENSOR_KEYS.length) },
      ]}
      session={session}
      text={t('Five simulated earthquake sensors at work. Scroll or pinch to zoom into any moment, down to single measurements, while new ones keep pouring in.')}
      title={t('Data stream')}
    >
      <div className="absolute inset-y-0 right-0 -left-6 sm:left-0"><PlotHost hostRef={hostRef} /></div>
      {run === null ? null : (
        <ul className="pointer-events-none absolute top-3 bottom-12 left-0 m-0 w-20 list-none p-0 sm:w-24">
          {SENSOR_KEYS.map((key, index) => (
            <li className="absolute right-2 -translate-y-1/2 text-xs font-medium" key={key} style={{ color: `rgb(${SENSOR_COLORS[themeMode][index]!.join(' ')})`, top: `${(SENSOR_RANGE.max - SENSOR_KEYS.length + 1 + index) / (SENSOR_RANGE.max - SENSOR_RANGE.min) * 100}%` }}>
              {t(SENSOR_NAMES[key])}
            </li>
          ))}
        </ul>
      )}
    </Stage>
  );
}

/** What has arrived so far. */
function Arrived({ maxRows, onRestart, run }: { maxRows: number; onRestart: () => void; run: Stream | null }) {
  const t = useTexts(getLabTexts);
  const [rows, setRows] = useState(0);
  useEffect(() => {
    if (run === null) return undefined;
    const timer = setInterval(() => setRows(run.getRowCount()), 100);
    return () => {
      clearInterval(timer);
      setRows(0);
    };
  }, [run]);
  const isFull = rows >= maxRows;
  return (
    <LabField className="w-72 max-sm:w-full sm:ml-auto" label={isFull ? t('That is all this page keeps') : t('Arrived so far')}>
      <div className="flex h-9 pointer-coarse:h-10 items-center gap-3 text-[0.8125rem] tabular-nums" data-testid="lab-arrived">
        <div className="grid flex-1 gap-1.5">
          <span>{t('{$count :number} rows', { count: rows })} <span className="text-muted-foreground">· {t('{$count :number} MB', { count: Math.round(rows * BYTES_PER_ROW / 1e6) })}</span></span>
          <progress aria-label={t('Arrived so far')} className={`${PROGRESS} w-full`} max={maxRows} value={rows} />
        </div>
        <Button className={isFull ? undefined : 'hidden'} onClick={onRestart} size="sm" variant="outline"><RotateCcw aria-hidden="true" />{t('Again')}</Button>
      </div>
    </LabField>
  );
}
