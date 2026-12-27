import { useSyncExternalStore } from 'react';

import { useTexts } from '../intl/LanguageProvider.tsx';
import { getWorkbenchTexts } from '../intl/texts/workbench.ts';
import type { createLastFrame } from '../state/lastFrame.ts';

/** Entries of a list with diagnostics. */
export function LastFrameNumbers({ frame }: { readonly frame: ReturnType<typeof createLastFrame> }) {
  const t = useTexts(getWorkbenchTexts);
  const { detail, drawCalls, durationMs } = useSyncExternalStore(frame.subscribe, frame.get) ?? {};
  return (
    <>
      <div><dt>{t('Drawn points')}</dt><dd>{detail === undefined ? t('pending') : t.number((JSON.parse(detail) as { drawnPoints: number }).drawnPoints)}</dd></div>
      <div><dt>{t('Draw calls')}</dt><dd>{drawCalls ?? t('pending')}</dd></div>
      <div><dt>{t('Time per frame on the CPU')}</dt><dd>{durationMs === undefined ? t('pending') : `${t.fixed(durationMs, 1)} ms`}</dd></div>
    </>
  );
}
