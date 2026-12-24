import { ListFilter, X } from 'lucide-react';

import { Button } from '../../components/ui/button.tsx';
import { Popover } from '../../components/ui/popover.tsx';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getExplorerTexts } from '../../intl/texts/explorer.ts';

export interface FilterButton { readonly id: string; readonly isOn: boolean; readonly label: string; readonly toggle: () => void }

/** What hides rows in all charts. Phones keep it behind a button. */
export function Filters({ canClear, disabled, filters, isLimited, onClear, onUnlimit }: {
  canClear: boolean;
  disabled: boolean;
  filters: readonly FilterButton[];
  /** Whether the charts show only what was selected. */
  isLimited: boolean;
  onClear: () => void;
  onUnlimit: () => void;
}) {
  const t = useTexts(getExplorerTexts);
  const buttons = (
    <>
      {filters.map(({ id, isOn, label, toggle }) => (
        <Button
          aria-pressed={isOn}
          className="aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground"
          disabled={disabled}
          key={id}
          onClick={toggle}
          size="sm"
          variant="outline"
        >
          {label}
        </Button>
      ))}
      {isLimited ? (
        <Button aria-label={t('Show all rows again')} className="gap-1 pr-2" onClick={onUnlimit} size="sm">
          {t('Selected rows only')}
          <X aria-hidden="true" />
        </Button>
      ) : null}
      {filters.length === 0 && !isLimited ? null : (
        <Button className="text-foreground" disabled={!canClear} onClick={onClear} size="sm" variant="ghost">{t('Clear all')}</Button>
      )}
    </>
  );
  const onCount = filters.filter(({ isOn }) => isOn).length + (isLimited ? 1 : 0);
  return (
    <>
      <div aria-label={t('Filters')} className="flex flex-wrap items-center gap-2 max-md:hidden" role="group">{buttons}</div>
      {filters.length === 0 && !isLimited ? null : (
        <Popover
          className="md:hidden"
          content={(
            <div className="w-72 max-w-full">
              <h2 className="m-0 mb-2.5 text-sm font-semibold">{t('Filters')}</h2>
              <div aria-label={t('Filters')} className="flex flex-wrap items-center gap-2" role="group">{buttons}</div>
            </div>
          )}
          contentClassName="p-4"
          size="sm"
          variant="outline"
        >
          <ListFilter aria-hidden="true" />
          {t('Filters')}{onCount === 0 ? '' : ` (${onCount})`}
        </Popover>
      )}
    </>
  );
}
