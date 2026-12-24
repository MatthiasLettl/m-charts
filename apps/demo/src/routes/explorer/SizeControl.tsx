import { SlidersHorizontal } from 'lucide-react';

import { Popover } from '../../components/ui/popover.tsx';
import type { StepRange } from './looks.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getExplorerTexts } from '../../intl/texts/explorer.ts';

/** What the wheel does, for fingers and for everyone who did not find it. */
export function SizeControl({ hint, name, onChange, range, steps }: {
  hint: string;
  name: string;
  onChange: (steps: number) => void;
  range: StepRange;
  steps: number;
}) {
  const t = useTexts(getExplorerTexts);
  return (
    <Popover
      aria-label={name}
      className="size-7 text-muted-foreground pointer-coarse:size-9"
      content={(
        <div className="flex w-52 flex-col gap-2">
          <span className="flex items-center justify-between font-semibold">
            {name}
            <button
              className="min-h-0 rounded-sm border-0 bg-transparent p-0 text-xs font-medium text-muted-foreground underline-offset-2 shadow-none hover:underline disabled:invisible"
              disabled={steps === 0}
              onClick={() => onChange(0)}
              type="button"
            >
              {t('Reset')}
            </button>
          </span>
          <input
            aria-label={name}
            className="w-full accent-foreground pointer-coarse:h-9"
            max={range?.max}
            min={range?.min}
            onChange={({ target }) => onChange(Number(target.value))}
            type="range"
            value={steps}
          />
          <span className="text-xs text-muted-foreground pointer-coarse:hidden">{hint}</span>
        </div>
      )}
      disabled={range === null}
      size="icon"
      title={range === null ? t('One bar per value') : name}
      variant="ghost"
    >
      <SlidersHorizontal aria-hidden="true" className="size-3.5" />
    </Popover>
  );
}
