import { CircleHelp } from 'lucide-react';
import type { ReactNode } from 'react';

import { Popover } from '../../components/ui/popover.tsx';
import { SegmentedControl, SegmentedControlItem } from '../../components/ui/segmented-control.tsx';
import { REPOSITORY_URL } from '../../state/demoRouteMeta.ts';
import type { DragMode } from './gestures.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getExplorerTexts, type ExplorerText } from '../../intl/texts/explorer.ts';

const GESTURES_URL = `${REPOSITORY_URL}/blob/main/packages/m-charts/GESTURES.md`;
const isMac = /Mac/u.test(navigator.userAgent);

type Entry = readonly [keys: readonly (ExplorerText | '⌘' | '⌥' | 'Alt')[], effect: ExplorerText];

const SELECTS = 'Select in all charts';
const MOUSE: readonly Entry[] = [
  [['Right-drag'], SELECTS],
  [['Shift', 'drag'], 'Add to the selection'],
  [['Space', 'drag'], 'Draw a free shape in the first chart'],
  [['Click'], 'Show details, or hold Shift and point'],
  [['Double-click'], 'Go back one zoom step'],
  [['Middle-drag'], 'Move'],
  [[isMac ? '⌘' : 'Ctrl', 'wheel'], 'Zoom at the pointer, also by pinching a trackpad'],
  [['Esc'], 'Clear the selection'],
];
/** The last chart has vertical axes, and a vertical swipe scrolls the page. */
const TOUCH_DRAGS: Readonly<Record<DragMode, readonly Entry[]>> = {
  select: [[['Drag sideways'], 'Select, except in the last chart'], [['Hold, then drag'], SELECTS]],
  zoom: [[['Drag sideways'], 'Zoom in, except in the last chart'], [['Hold, then drag'], SELECTS]],
};
const TOUCH: readonly Entry[] = [
  [['Pinch'], 'Zoom and move'],
  [['Tap'], 'Show details'],
  [['Double tap'], 'Go back one zoom step'],
];

/** What dragging does, and on demand everything else that the charts react to. */
export function Controls({ children, dragMode, onDragModeChange, wheelIsFree }: {
  /** What comes behind them, also when the line has no room for the filters. */
  children?: ReactNode;
  dragMode: DragMode;
  onDragModeChange: (mode: DragMode) => void;
  /** Whether the wheel does not have to scroll the page. */
  wheelIsFree: boolean;
}) {
  const t = useTexts(getExplorerTexts);
  const drags = dragMode === 'zoom' ? 'Zoom in' : SELECTS;
  return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground md:mr-auto">
      <span className="max-md:sr-only" id="drag-mode">{t('Drag to')}</span>
      <SegmentedControl
        aria-labelledby="drag-mode"
        className="gap-0.5 p-0.5"
        onValueChange={(value) => onDragModeChange(value as DragMode)}
        value={dragMode}
      >
        <SegmentedControlItem className="py-1 pr-5 font-medium pointer-coarse:py-2 pointer-coarse:[&>span]:top-2.5" value="zoom">{t('Zoom')}</SegmentedControlItem>
        <SegmentedControlItem className="py-1 pr-5 font-medium pointer-coarse:py-2 pointer-coarse:[&>span]:top-2.5" value="select">{t('Select')}</SegmentedControlItem>
      </SegmentedControl>
      <Popover
        className="h-7 px-2 pointer-coarse:h-9"
        content={(
          <div className="w-80 max-w-full">
            <h2 className="m-0 text-sm font-semibold">{t('Controls')}</h2>
            <p className="m-0 mt-1 mb-3.5 text-[0.8125rem] leading-normal text-pretty text-muted-foreground">
              {t('Zooming changes one chart. A selection marks the same rows in all of them. Filters hide rows everywhere.')}
            </p>
            <Entries
              className="grid pointer-coarse:hidden"
              entries={[
                [['Drag'], drags],
                // Two ways to select are one too many to read.
                ...MOUSE.filter(([, effect]) => effect !== drags),
                [wheelIsFree ? ['Wheel'] : [isMac ? '⌥' : 'Alt', 'wheel'], 'Size of points and bars, width or opacity of lines'],
              ]}
            />
            <Entries className="hidden pointer-coarse:grid" entries={[...TOUCH_DRAGS[dragMode], ...TOUCH]} />
            <p className="m-0 mt-3 border-t border-border pt-2.5 text-xs text-muted-foreground">
              {t('Your app can assign every gesture.')}{' '}
              <a className="font-medium text-foreground underline underline-offset-3" href={GESTURES_URL} rel="noreferrer" target="_blank">
                {t('Read how')}
              </a>
            </p>
          </div>
        )}
        contentClassName="p-4"
        size="sm"
        variant="ghost"
      >
        <CircleHelp aria-hidden="true" />
        <span className="max-[25rem]:sr-only">{t('Controls')}</span>
      </Popover>
      {children}
    </div>
  );
}

function Entries({ className, entries }: { className: string; entries: readonly Entry[] }): ReactNode {
  const t = useTexts(getExplorerTexts);
  return (
    <dl className={`m-0 grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-2 ${className}`}>
      {entries.map(([keys, effect]) => (
        <div className="contents" key={keys.join()}>
          <dt className="m-0 flex items-center gap-1 text-xs whitespace-nowrap text-muted-foreground">
            {keys.map((key, index) => (
              <span className="contents" key={key}>
                {index === 0 ? null : '+'}
                <kbd className="rounded-md border border-border bg-muted px-1.5 py-0.5 font-sans text-xs font-medium text-foreground">{t.known(key)}</kbd>
              </span>
            ))}
          </dt>
          <dd className="m-0 text-[0.8125rem] leading-snug">{t(effect)}</dd>
        </div>
      ))}
    </dl>
  );
}
