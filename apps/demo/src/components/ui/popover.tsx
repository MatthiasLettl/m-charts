import { useEffect, useId, type ComponentProps, type ReactNode, type ToggleEvent } from 'react';

import { cn } from '../../lib/utils.ts';
import { Button } from './button.tsx';

const GAP = 6;

const MIN_HEIGHT = 240;

/** A button with a panel next to it. The browser closes the panel on Escape and on a click outside. */
export function Popover({ children, content, contentClassName, ...button }: Omit<ComponentProps<typeof Button>, 'content'> & {
  content: ReactNode;
  contentClassName?: string;
}) {
  const id = useId();
  const place = ({ currentTarget, newState }: ToggleEvent<HTMLDivElement>) => {
    const anchor = document.querySelector(`[popovertarget="${CSS.escape(id)}"]`)?.getBoundingClientRect();
    if (newState !== 'open' || anchor === undefined) return;
    const { style } = currentTarget;
    const [above, below] = [anchor.top, window.innerHeight - anchor.bottom].map((space) => space - 2 * GAP) as [number, number];
    const isBelow = below >= MIN_HEIGHT || below >= above;
    style.top = isBelow ? `${anchor.bottom + GAP}px` : 'auto';
    style.bottom = isBelow ? 'auto' : `${window.innerHeight - anchor.top + GAP}px`;
    const { clientWidth } = document.documentElement;
    // The browser has not laid out the panel yet. It takes the room to its right.
    style.left = '0';
    style.display = 'block';
    const { offsetWidth } = currentTarget;
    style.display = '';
    // Opens towards the middle of the page, and never over its edge.
    const left = anchor.left + anchor.right < clientWidth ? anchor.left : anchor.right - offsetWidth;
    style.left = `${Math.max(GAP, Math.min(left, clientWidth - offsetWidth - GAP))}px`;
    style.maxHeight = `${isBelow ? below : above}px`;
    // The panel would stay behind when the page moves on.
    window.addEventListener('scroll', () => { if (currentTarget.isConnected) currentTarget.hidePopover(); }, { once: true });
  };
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
        onBeforeToggle={place}
        popover="auto"
      >
        {content}
      </div>
    </>
  );
}
