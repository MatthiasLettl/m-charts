import { useCallback, useEffect, useId, type ComponentProps, type ReactNode, type ToggleEvent } from 'react';

import { cn } from '../../lib/utils.ts';
import { Button } from './button.tsx';

const GAP = 6;

const MIN_HEIGHT = 240;

/** Enough for a field with its label, and a bit of what comes next. */
const MIN_ROOM = 120;

/** A button with a panel next to it. The browser closes the panel on Escape and on a click outside. */
export function Popover({ children, content, contentClassName, ...button }: Omit<ComponentProps<typeof Button>, 'content'> & {
  content: ReactNode;
  contentClassName?: string;
}) {
  const id = useId();
  const place = useCallback((panel: HTMLElement) => {
    const anchor = document.querySelector(`[popovertarget="${CSS.escape(id)}"]`)?.getBoundingClientRect();
    if (anchor === undefined) return;
    const { style } = panel;
    // A keyboard on the screen covers a part of the page. Zooming in with two fingers does not.
    const view = window.visualViewport;
    const [top, bottom] = view?.scale === 1 ? [view.offsetTop, view.offsetTop + view.height] : [0, window.innerHeight];
    // The button itself can be out of sight.
    const [anchorTop, anchorBottom] = [Math.min(anchor.top, bottom), Math.max(anchor.bottom, top)];
    const [above, below] = [anchorTop - top - 2 * GAP, bottom - anchorBottom - 2 * GAP];
    const isBelow = below >= MIN_HEIGHT || below >= above;
    // With hardly any room on both sides, the panel covers its button.
    const isOver = Math.max(above, below) < MIN_ROOM;
    style.top = isOver ? `${top + GAP}px` : isBelow ? `${anchorBottom + GAP}px` : 'auto';
    style.bottom = isOver || isBelow ? 'auto' : `${window.innerHeight - anchorTop + GAP}px`;
    const { clientWidth } = document.documentElement;
    // The browser has not laid out the panel yet. It takes the room to its right.
    style.left = '0';
    style.display = 'block';
    const { offsetWidth } = panel;
    style.display = '';
    // Opens towards the middle of the page, and never over its edge.
    const left = anchor.left + anchor.right < clientWidth ? anchor.left : anchor.right - offsetWidth;
    style.left = `${Math.max(GAP, Math.min(left, clientWidth - offsetWidth - GAP))}px`;
    style.maxHeight = `${isOver ? bottom - top - 2 * GAP : isBelow ? below : above}px`;
  }, [id]);
  useEffect(() => {
    const getPanel = () => {
      const panel = document.getElementById(id);
      return panel?.matches(':popover-open') ? panel : null;
    };
    const follow = () => {
      const panel = getPanel();
      if (panel) place(panel);
    };
    // The panel would stay behind when the page moves on. A phone also moves it to make room for its keyboard.
    const leave = () => {
      const panel = getPanel();
      if (panel?.querySelector('input:focus')) place(panel);
      else panel?.hidePopover();
    };
    window.addEventListener('scroll', leave);
    window.visualViewport?.addEventListener('resize', follow);
    return () => {
      window.removeEventListener('scroll', leave);
      window.visualViewport?.removeEventListener('resize', follow);
    };
  }, [id, place]);
  // A chart on the page may use Escape as well. It must neither keep the panel open nor lose its selection,
  // wherever the focus is.
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      const panel = document.getElementById(id);
      if (event.key !== 'Escape' || panel?.matches(':popover-open') !== true) return;
      event.preventDefault();
      panel.hidePopover();
    };
    document.addEventListener('keydown', close, true);
    return () => document.removeEventListener('keydown', close, true);
  }, [id]);
  return (
    <>
      <Button popoverTarget={id} type="button" {...button}>{children}</Button>
      <div
        className={cn(
          'fixed inset-auto m-0 max-w-[calc(100vw-0.75rem)] overflow-auto rounded-xl border border-border bg-popover p-3 text-sm text-foreground shadow-lg',
          contentClassName,
        )}
        id={id}
        onBeforeToggle={({ currentTarget, newState }: ToggleEvent<HTMLDivElement>) => { if (newState === 'open') place(currentTarget); }}
        popover="auto"
      >
        {content}
      </div>
    </>
  );
}
