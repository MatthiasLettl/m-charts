import { Pause, Play, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import type { PlotLink } from '@matthiaslettl/m-charts';

import { Button } from '../../components/ui/button.tsx';
import { formatTick, type TableColumn } from '../../data/explorerTable.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getExplorerTexts } from '../../intl/texts/explorer.ts';
import { ColumnSelect } from './ColumnSelect.tsx';
import { findWindowColumn, type FindRows } from './rowFinder.ts';

/** Its rows in the link. */
const WINDOW = 'window';
/** From the lowest to the highest value. */
const WAY_MS = 14_000;
/** A page in the background gets no pictures. It goes on where it was. */
const MAX_STEP_MS = 100;
const WIDTHS = [0.02, 0.05, 0.1, 0.25] as const;
const STEPS = 1000;

export interface WindowState {
  readonly isPlaying: boolean;
  readonly key: string;
  /** Share of the way, from 0 to 1. */
  readonly place: number;
  readonly width: number;
}

/** Shows only the rows between two values in all charts, and moves on by itself. */
export function TimeWindow({ columns, findRows, kept, link, onClose }: {
  columns: readonly TableColumn[];
  findRows: FindRows;
  /** Where the window was when it closed. */
  kept: RefObject<WindowState | null>;
  link: PlotLink;
  onClose: () => void;
}) {
  const t = useTexts(getExplorerTexts);
  const [start] = useState<WindowState>(() => kept.current ?? { isPlaying: true, key: findWindowColumn(columns)!.key, place: 0, width: WIDTHS[1] });
  const [key, setKey] = useState(start.key);
  const [width, setWidth] = useState(start.width);
  const [isPlaying, setIsPlaying] = useState(start.isPlaying);
  const [place, setPlace] = useState(start.place);
  const placeRef = useRef(start.place);
  const column = columns.find((candidate) => candidate.key === key)!;
  const { max, min } = column.domain;
  const size = (max - min) * width;
  const from = min + (max - min - size) * place;

  const show = useCallback((next: number) => {
    placeRef.current = next;
    setPlace(next);
    const start = min + (max - min - size) * next;
    link.setSelection(WINDOW, { mask: findRows({ field: key, max: start + size, min: start, op: 'between' }) }, { keepEmpty: true });
  }, [findRows, key, link, max, min, size]);
  // Another column or width starts from the same place.
  useEffect(() => { show(placeRef.current); }, [show]);
  useEffect(() => {
    if (!isPlaying) return undefined;
    let last = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const next = placeRef.current + Math.min(MAX_STEP_MS, Math.max(0, now - last)) / WAY_MS;
      last = now;
      show(next > 1 ? 0 : next);
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [isPlaying, show]);
  useEffect(() => () => link.clear(WINDOW), [link]);
  useEffect(() => { kept.current = { isPlaying, key, place, width }; }, [isPlaying, kept, key, place, width]);

  const range = { max: from + size, min: from };
  const text = `${formatTick(column, range.min, range, t.locale)} – ${formatTick(column, range.max, range, t.locale)}`;
  return (
    <div aria-label={t('Moving window')} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border bg-card px-3 py-2 shadow-xs" data-testid="explorer-window" role="group">
      <Button aria-label={isPlaying ? t('Pause') : t('Play')} className="size-8 shrink-0 pointer-coarse:size-9" onClick={() => setIsPlaying(!isPlaying)} size="icon" title={isPlaying ? t('Pause') : t('Play')}>
        {isPlaying ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
      </Button>
      {/* A phone has the column and the button to close in the first line, the values and the width in the second one, and then the slider. */}
      <ColumnSelect className="max-sm:max-w-none max-sm:flex-1 max-sm:basis-[calc(100%-7rem)]" columns={columns.filter(({ kind }) => kind !== 'category')} label={t('The window moves through')} onChange={setKey} value={key} />
      <input
        aria-label={t('Place of the window')} aria-valuetext={text} className="window-slider min-w-40 flex-1 max-sm:order-2 max-sm:w-full max-sm:flex-none"
        max={STEPS} min={0}
        onChange={({ target }) => {
          setIsPlaying(false);
          show(Number(target.value) / STEPS);
        }}
        style={{ '--window-width': `${width * 100}%` } as CSSProperties} type="range" value={place * STEPS}
      />
      <span className="min-w-36 text-right text-sm font-semibold tabular-nums max-sm:order-1 max-sm:mr-auto max-sm:min-w-0" data-testid="explorer-window-range">{text}</span>
      <select
        aria-label={t('Width of the window')} className="h-7 min-h-0 border-transparent bg-muted py-0 pr-7 pl-2 text-sm shadow-none hover:border-border-strong max-sm:order-1 pointer-coarse:h-9"
        onChange={({ target }) => setWidth(Number(target.value))} value={width}
      >
        {WIDTHS.map((share) => <option key={share} value={share}>{t.number(share, { style: 'percent' })}</option>)}
      </select>
      <Button aria-label={t('Close')} className="size-7 pointer-coarse:size-9" onClick={onClose} size="icon" title={t('Close')} variant="ghost"><X aria-hidden="true" /></Button>
    </div>
  );
}
