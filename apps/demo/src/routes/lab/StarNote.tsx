import { useLayoutEffect, useRef, useState } from 'react';

import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getLabTexts, type LabText } from '../../intl/texts/lab.ts';
import { cn } from '../../lib/utils.ts';

export interface StarDetails { readonly kelvin: number; readonly row: number; readonly xCssPx: number; readonly yCssPx: number }

/** The upper end of each kind in Kelvin. */
const KINDS = [[3700, 'Red dwarf'], [5200, 'Orange star'], [6000, 'Like our sun'], [7500, 'Yellow-white star'], [10_000, 'White star'], [Infinity, 'Blue giant']] as const satisfies readonly (readonly [number, LabText])[];

const EDGE = 8;

/** What is known about a single star, next to it. */
export function StarNote({ note: { kelvin, row, xCssPx, yCssPx } }: { note: StarDetails }) {
  const t = useTexts(getLabTexts);
  const boxRef = useRef<HTMLDivElement>(null);
  // It stays inside of the picture, below the star where there is no room above.
  const [place, setPlace] = useState({ isBelow: false, shift: 0 });
  useLayoutEffect(() => {
    const box = boxRef.current!;
    const { width: room } = box.offsetParent!.parentElement!.getBoundingClientRect();
    const half = box.offsetWidth / 2 + EDGE;
    setPlace({ isBelow: yCssPx < box.offsetHeight + 2 * EDGE, shift: Math.max(half - xCssPx, Math.min(0, room - half - xCssPx)) });
  }, [xCssPx, yCssPx]);
  return (
    <div className="pointer-events-none absolute z-10" data-testid="lab-star" role="status" style={{ left: xCssPx, top: yCssPx }}>
      <span aria-hidden="true" className="absolute -top-2.5 -left-2.5 size-5 rounded-full border-2 border-foreground" />
      <div
        className={cn('absolute left-0 w-max rounded-lg border border-border bg-popover px-3 py-2 text-xs text-foreground shadow-lg', place.isBelow ? 'top-4' : 'bottom-4')}
        ref={boxRef} style={{ transform: `translateX(calc(-50% + ${place.shift}px))` }}
      >
        <strong className="block font-semibold">{t(KINDS.find(([end]) => kelvin <= end)![1])}</strong>
        <span className="text-muted-foreground tabular-nums">{t('{$kelvin :number} K · row {$row :number}', { kelvin, row: row + 1 })}</span>
      </div>
    </div>
  );
}
