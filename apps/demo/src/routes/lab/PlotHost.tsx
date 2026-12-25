import type { RefObject } from 'react';

import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getLabTexts } from '../../intl/texts/lab.ts';

/** Where the chart goes. The keyboard can reach it, and the stage shows when it did. */
export function PlotHost({ hostRef }: { hostRef: RefObject<HTMLDivElement | null> }) {
  const t = useTexts(getLabTexts);
  return (
    <div
      aria-label={t('Chart: arrow keys move, plus and minus zoom, 0 shows everything')}
      className="size-full outline-hidden" data-steers="" data-testid="lab-plot" ref={hostRef} role="group" tabIndex={0}
    />
  );
}
