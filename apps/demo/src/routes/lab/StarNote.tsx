import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getLabTexts, type LabText } from '../../intl/texts/lab.ts';

export interface StarDetails { readonly kelvin: number; readonly row: number; readonly xCssPx: number; readonly yCssPx: number }

/** The upper end of each kind in Kelvin. */
const KINDS = [[3700, 'Red dwarf'], [5200, 'Orange star'], [6000, 'Like our sun'], [7500, 'Yellow-white star'], [10_000, 'White star'], [Infinity, 'Blue giant']] as const satisfies readonly (readonly [number, LabText])[];

/** What is known about a single star, next to it. */
export function StarNote({ note: { kelvin, row, xCssPx, yCssPx } }: { note: StarDetails }) {
  const t = useTexts(getLabTexts);
  return (
    <div className="pointer-events-none absolute z-10" data-testid="lab-star" role="status" style={{ left: xCssPx, top: yCssPx }}>
      <span aria-hidden="true" className="absolute -top-2.5 -left-2.5 size-5 rounded-full border-2 border-foreground" />
      <div className="absolute bottom-4 left-0 w-max -translate-x-1/2 rounded-lg border border-border bg-popover px-3 py-2 text-xs text-foreground shadow-lg">
        <strong className="block font-semibold">{t(KINDS.find(([end]) => kelvin <= end)![1])}</strong>
        <span className="text-muted-foreground tabular-nums">{t('{$kelvin :number} K · row {$row :number}', { kelvin, row: row + 1 })}</span>
      </div>
    </div>
  );
}
