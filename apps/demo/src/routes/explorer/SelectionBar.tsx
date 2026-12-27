import { X } from 'lucide-react';
import { type Ref, useSyncExternalStore } from 'react';

import { Button } from '../../components/ui/button.tsx';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getExplorerTexts } from '../../intl/texts/explorer.ts';
import type { Selection } from './selection.ts';

/** What can be done with the selected rows. Close to the thumb on phones, between the charts on wide screens. */
export function SelectionBar({ onLimit, ref, selection }: { onLimit: () => void; ref: Ref<HTMLDivElement>; selection: Selection }) {
  const t = useTexts(getExplorerTexts);
  const { count } = useSyncExternalStore(selection.subscribe, selection.get);
  if (count === null) return null;
  return (
    <div
      aria-label={t('Selection')}
      className="flex items-center gap-1 rounded-full border border-selection/50 bg-popover py-1 pr-1 pl-3.5 text-sm whitespace-nowrap text-foreground max-lg:fixed max-lg:inset-x-0 max-lg:bottom-[max(1rem,env(safe-area-inset-bottom))] max-lg:z-20 max-lg:mx-auto max-lg:w-fit max-lg:shadow-lg lg:-my-1"
      data-testid="explorer-selection"
      ref={ref}
      role="group"
    >
      <span aria-hidden="true" className="mr-1 size-2 rounded-full bg-selection" />
      <span className="mr-2 font-semibold tabular-nums">{t.number(count)}<span className="max-[23rem]:sr-only"> {t('selected')}</span></span>
      <Button className="h-7 rounded-full px-3 pointer-coarse:h-9" disabled={count === 0} onClick={onLimit} size="sm">{t('Show only these')}</Button>
      <Button aria-label={t('Clear the selection')} className="size-7 rounded-full pointer-coarse:size-9" onClick={selection.clear} size="icon" title={t('Clear the selection')} variant="ghost">
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}
