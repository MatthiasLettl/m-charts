import { Activity } from 'lucide-react';
import { useEffect } from 'react';

import { useTexts } from '../intl/LanguageProvider.tsx';
import { getCommonTexts } from '../intl/texts/common.ts';
import { startLiveNumbers, useLiveNumbers, useLiveNumbersSwitch } from '../state/liveNumbers.ts';
import { Button } from './ui/button.tsx';

/** Browsers do not measure shorter times on every page. */
const SHORTEST_MS = 5;
const RENDERERS = { canvas2d: 'Canvas 2D', webgl2: 'WebGL2', webgpu: 'WebGPU' } as const;

/** Shows and hides how fast the charts of the page are. */
export function LiveNumbersSwitch({ className }: { className?: string }) {
  const t = useTexts(getCommonTexts);
  const [isOn, setIsOn] = useLiveNumbersSwitch();
  return (
    <Button
      aria-label={t('Live numbers')} aria-pressed={isOn} className={`aria-pressed:bg-accent aria-pressed:text-foreground ${className ?? ''}`}
      data-testid="live-numbers-switch" onClick={() => setIsOn(!isOn)} size="icon" title={t('Live numbers')} variant="ghost"
    >
      <Activity aria-hidden="true" />
    </Button>
  );
}

interface Chart {
  /** What draws the charts, or null while they start. */
  readonly renderer: keyof typeof RENDERERS | null;
  /** Null while the rows are on their way. */
  readonly rows: number | null;
}

/** One quiet line below the header, the same on every page. */
export function LiveNumbersBar(chart: Chart) {
  const [isOn] = useLiveNumbersSwitch();
  return isOn ? <Numbers {...chart} /> : null;
}

function Numbers({ renderer, rows }: Chart) {
  const t = useTexts(getCommonTexts);
  useEffect(startLiveNumbers, []);
  const { blockedMs, fps, isMoving, stepMs } = useLiveNumbers();
  const formatMs = (ms: number | null) => (ms === null ? '–' : ms < SHORTEST_MS + 1 ? t('under {$count :number} ms', { count: SHORTEST_MS }) : `${t.fixed(ms, 0)} ms`);
  const isShared = globalThis.crossOriginIsolated;
  const numbers = [
    [t('Rows'), rows === null ? '–' : t.number(rows)],
    [t('Drawn with'), renderer === null ? '–' : RENDERERS[renderer]],
    [t('Cores'), isShared ? t('{$count :number}, shared memory', { count: navigator.hardwareConcurrency }) : t('1, no shared memory')],
    [t('Last step'), formatMs(stepMs)],
    [t('Page blocked'), formatMs(blockedMs)],
    [t('Pictures/s'), fps === 0 ? '–' : <span className={isMoving ? undefined : 'text-muted-foreground'} key="fps">{t.number(fps)}</span>],
  ] as const;
  return (
    <dl
      className="m-0 grid grid-cols-3 gap-x-6 gap-y-1.5 border-t border-border px-[clamp(0.6rem,1.2vw,1rem)] py-1.5 text-xs min-[860px]:flex min-[860px]:flex-wrap"
      data-testid="live-numbers"
    >
      {numbers.map(([label, value]) => (
        <div className="min-w-0 min-[860px]:flex min-[860px]:items-baseline min-[860px]:gap-1.5" key={label}>
          <dt className="truncate text-muted-foreground">{label}</dt>
          <dd className="m-0 font-medium text-foreground tabular-nums min-[860px]:min-w-14">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
