import type { ReactNode } from 'react';

import { cn } from '../lib/utils.ts';

/** Details next to a place on a plot. */
export function Tooltip({ children, layout: { heightCssPx, widthCssPx }, place: { canvasX, canvasY }, subtitle, testId, title }: {
  children: ReactNode;
  layout: { readonly heightCssPx: number; readonly widthCssPx: number };
  place: { readonly canvasX: number; readonly canvasY: number };
  subtitle?: string | undefined;
  testId: string;
  title: string;
}) {
  // Away from the nearer edge. Percentages are the size of the details themselves.
  const x = canvasX < widthCssPx / 2 ? `${canvasX + 14}px` : `${canvasX - 14}px - 100%`;
  const y = canvasY < heightCssPx / 2 ? `${canvasY + 10}px` : `${canvasY - 10}px - 100%`;
  return (
    <div
      className="pointer-events-none absolute top-0 left-0 z-4 w-max max-w-64 rounded-lg border border-border bg-popover px-3 py-2 text-xs text-foreground shadow-lg"
      data-testid={testId}
      role="status"
      style={{ transform: `translate(clamp(8px, ${x}, ${widthCssPx - 8}px - 100%), clamp(8px, ${y}, ${heightCssPx - 8}px - 100%))` }}
    >
      <p className="m-0 mb-1 font-semibold tabular-nums">{title}</p>
      {subtitle === undefined ? null : <p className="m-0 mb-1 font-medium">{subtitle}</p>}
      <dl className="m-0 grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5">{children}</dl>
    </div>
  );
}

export function Value({ color, isActive = false, label, value }: { color?: readonly number[]; isActive?: boolean; label: string; value: string }) {
  return (
    <div className="contents">
      <dt className={cn('m-0 flex items-center gap-1.5', isActive ? 'font-semibold' : 'text-muted-foreground')}>
        {color === undefined ? null : <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ background: `rgb(${color.slice(0, 3).join(' ')})` }} />}
        {label}
      </dt>
      <dd className={cn('m-0 text-right tabular-nums', isActive ? 'font-semibold' : 'font-medium')}>{value}</dd>
    </div>
  );
}
