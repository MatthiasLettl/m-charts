import { useEffect, useRef } from 'react';
import type { TableCell } from '@matthiaslettl/m-charts';

import { Button } from '../../components/ui/button.tsx';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getTableTexts } from '../../intl/texts/table.ts';

/** A menu of this page. The table only reports the click and says where the cell is. */
export function CellMenu({ cell: { rect, text }, onClose, onOnly }: { cell: TableCell; onClose: () => void; onOnly: (() => void) | null }) {
  const t = useTexts(getTableTexts);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector('button')?.focus();
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key !== 'Escape' : ref.current?.contains(event.target as Node)) return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener('keydown', close, true);
    document.addEventListener('pointerdown', close, true);
    return () => {
      document.removeEventListener('keydown', close, true);
      document.removeEventListener('pointerdown', close, true);
    };
  }, [onClose]);
  const run = (action: () => void) => () => {
    action();
    onClose();
  };
  return (
    <div
      aria-label={t('Actions for {$value}', { value: text })}
      className="absolute z-5 grid min-w-40 rounded-lg border border-border bg-popover p-1 shadow-lg"
      data-testid="table-cell-menu"
      ref={ref}
      role="group"
      style={{ left: `clamp(0px, ${rect.xCssPx}px, 100% - 14rem)`, top: `clamp(0px, ${rect.yCssPx + rect.heightCssPx}px, 100% - 5rem)` }}
    >
      {onOnly === null ? null : <Button className="justify-start" onClick={run(onOnly)} size="sm" variant="ghost">{t('Only {$value}', { value: text })}</Button>}
      <Button className="justify-start" onClick={run(() => void navigator.clipboard.writeText(text).catch(() => undefined))} size="sm" variant="ghost">
        {t('Copy {$value}', { value: text })}
      </Button>
    </div>
  );
}
