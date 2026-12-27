import { useSyncExternalStore } from 'react';

import { useTexts } from '../intl/LanguageProvider.tsx';
import { getWorkbenchTexts } from '../intl/texts/workbench.ts';
import type { createLastFrame } from '../state/lastFrame.ts';

type LastFrameStore = ReturnType<typeof createLastFrame>;

/** An entry of a list with diagnostics. */
export function LastFrameTime({ digits = 1, frame, label, testId }: {
  readonly digits?: number; readonly frame: LastFrameStore; readonly label: string; readonly testId?: string;
}) {
  const t = useTexts(getWorkbenchTexts);
  const { durationMs } = useSyncExternalStore(frame.subscribe, frame.get) ?? {};
  return <div><dt>{label}</dt><dd data-testid={testId}>{durationMs === undefined ? t('pending') : `${t.fixed(durationMs, digits)} ms`}</dd></div>;
}

/** Entries of a list with diagnostics. */
export function LastFrameNumbers({ frame }: { readonly frame: LastFrameStore }) {
  const t = useTexts(getWorkbenchTexts);
  const { detail, drawCalls } = useSyncExternalStore(frame.subscribe, frame.get) ?? {};
  return (
    <>
      <div><dt>{t('Drawn points')}</dt><dd>{detail === undefined ? t('pending') : t.number((JSON.parse(detail) as { drawnPoints: number }).drawnPoints)}</dd></div>
      <div><dt>{t('Draw calls')}</dt><dd>{drawCalls ?? t('pending')}</dd></div>
      <LastFrameTime frame={frame} label={t('Time per frame on the CPU')} />
    </>
  );
}
