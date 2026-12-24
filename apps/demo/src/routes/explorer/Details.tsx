import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from 'react';

import { formatValue, type ExplorerTable, type TableColumn } from '../../data/explorerTable.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getExplorerTexts } from '../../intl/texts/explorer.ts';
import type { DetailsStore } from './detailsStore.ts';

const GAP = 14;
const EDGE = 8;
/** What stays at the top of a scrolled page. */
const TOOLBAR_PX = 60;
const MAX_VALUES = 8;

/** The app draws the details. The plots only report what the pointer is on. */
export function Details({ columns, selectionBarRef, store, table }: {
  /** What the charts show, in the order of the details. */
  columns: readonly TableColumn[];
  /** On small screens it floats above the page. */
  selectionBarRef: RefObject<HTMLElement | null>;
  store: DetailsStore;
  table: ExplorerTable;
}) {
  const t = useTexts(getExplorerTexts);
  const shown = useSyncExternalStore(store.subscribe, store.get);
  const panelRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (shown === null || panel === null) return;
    const place = () => {
      const charts = panel.offsetParent!;
      const { offsetHeight, offsetWidth } = panel;
      // Away from the edge that is nearer, and never over it.
      const left = shown.x > window.innerWidth / 2 ? shown.x - offsetWidth - GAP : shown.x + GAP;
      panel.style.left = `${Math.max(0, Math.min(left, charts.clientWidth - offsetWidth))}px`;
      // Above the pointer, or below it where a scrolled page leaves too little room, or next to it on a low screen.
      const { top } = charts.getBoundingClientRect();
      const bar = selectionBarRef.current;
      const bottom = bar !== null && getComputedStyle(bar).position === 'fixed' ? bar.getBoundingClientRect().top - EDGE : window.innerHeight;
      const above = shown.y - offsetHeight - GAP;
      panel.style.top = `${Math.min(top + above >= TOOLBAR_PX ? above : shown.y + GAP, bottom - offsetHeight - top)}px`;
    };
    place();
    window.addEventListener('scroll', place, { passive: true });
    return () => window.removeEventListener('scroll', place);
  }, [selectionBarRef, shown]);
  const isShown = shown !== null;
  useEffect(() => {
    if (!isShown) return;
    // A finger never leaves a chart like a mouse does, and what it does next must be visible.
    const close = ({ pointerType }: PointerEvent) => { if (pointerType !== 'mouse') store.clear(); };
    window.addEventListener('pointerdown', close, true);
    return () => window.removeEventListener('pointerdown', close, true);
  }, [isShown, store]);
  if (shown === null) return null;
  const { details } = shown;
  return (
    <div
      className="pointer-events-none absolute z-20 w-max max-w-64 rounded-lg border border-border bg-popover px-3 py-2 text-xs text-foreground shadow-lg"
      data-testid="explorer-details"
      ref={panelRef}
      role="status"
    >
      {details.type === 'bar' ? (
        <>
          <p className="m-0 font-semibold">{details.range}</p>
          <p className="m-0 text-muted-foreground">{t('{$count :number} {$rows}', { count: details.count, rows: table.rowsLabel })}</p>
        </>
      ) : (
        <>
          <p className="m-0 mb-1 font-semibold tabular-nums">
            {details.count > 1 ? t('One of {$count :number} {$rows} here', { count: details.count, rows: table.rowsLabel }) : t('Row {$number :number}', { number: details.row + 1 })}
          </p>
          <dl className="m-0 grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5">
            {columns.slice(0, MAX_VALUES).map((column) => (
              <div className="contents" key={column.key}>
                <dt className="m-0 truncate text-muted-foreground">{column.label}</dt>
                <dd className="m-0 truncate text-right font-medium tabular-nums">{formatValue(column, column.values[details.row]!, t.locale) ?? t('missing')}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </div>
  );
}
