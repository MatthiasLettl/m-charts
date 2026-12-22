import { useId, type ComponentProps, type ReactNode, type ToggleEvent } from 'react';

import { cn } from '../../lib/utils.ts';
import { Button } from './button.tsx';

const GAP = 6;

/** A button with a panel below it. The browser closes the panel on Escape and on a click outside. */
export function Popover({ children, content, contentClassName, ...button }: Omit<ComponentProps<typeof Button>, 'content'> & {
  content: ReactNode;
  contentClassName?: string;
}) {
  const id = useId();
  const place = ({ currentTarget, newState }: ToggleEvent<HTMLDivElement>) => {
    const anchor = document.querySelector(`[popovertarget="${CSS.escape(id)}"]`)?.getBoundingClientRect();
    if (newState !== 'open' || anchor === undefined) return;
    currentTarget.style.top = `${anchor.bottom + GAP}px`;
    currentTarget.style.right = `${Math.max(GAP, document.documentElement.clientWidth - anchor.right)}px`;
    currentTarget.style.maxHeight = `${Math.max(160, window.innerHeight - anchor.bottom - 2 * GAP)}px`;
  };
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
