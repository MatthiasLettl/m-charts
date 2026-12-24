import { SlidersVertical, Table2 } from 'lucide-react';

import { SegmentedControl, SegmentedControlItem } from '../../components/ui/segmented-control.tsx';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getExplorerTexts } from '../../intl/texts/explorer.ts';

/** The last panel shows the rows as lines between axes, or as text. */
export type RowsMode = 'axes' | 'table';

const MODES = [['axes', 'Lines between axes', SlidersVertical], ['table', 'Table', Table2]] as const;

export function RowsSwitch({ mode, onChange }: { mode: RowsMode; onChange: (mode: RowsMode) => void }) {
  const t = useTexts(getExplorerTexts);
  return (
    <SegmentedControl aria-label={t('Show the rows as')} className="gap-0.5 p-0.5" onValueChange={(value) => onChange(value as RowsMode)} value={mode}>
      {MODES.map(([value, label, Icon]) => (
        <SegmentedControlItem
          aria-label={t(label)} className="h-6 w-7.5 px-0 py-0 pointer-coarse:h-8 pointer-coarse:w-10 [&>span]:hidden" key={value} title={t(label)} value={value}
        >
          <Icon aria-hidden="true" className="size-4" />
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}
