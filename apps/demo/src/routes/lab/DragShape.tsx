import { useEffect, useState } from 'react';
import type { BrushEventBase } from '@matthiaslettl/m-charts';

import type { Shape } from '../explorer/dragBoxes.ts';

type Drag = Pick<BrushEventBase<unknown, unknown>, 'cssGeometry' | 'defaultAction'>;
/** Every kind of chart reports its drags like this. */
export interface DragSource { on: (event: 'brushcancel' | 'brushcommit' | 'brushpreview' | 'brushstart', handler: (event: Drag) => void) => () => void }

/** The outline of a running drag. The chart reports it, and the page draws it. */
export function DragShape({ plot }: { plot: DragSource | null }) {
  const [drag, setDrag] = useState<{ readonly action: string; readonly shape: Shape } | null>(null);
  useEffect(() => {
    if (plot === null) return;
    const show = ({ cssGeometry, defaultAction }: Drag) => {
      setDrag(cssGeometry === undefined || cssGeometry.shape === 'axis-range' ? null : { action: defaultAction, shape: cssGeometry });
    };
    const hide = () => setDrag(null);
    const stops = [plot.on('brushstart', show), plot.on('brushpreview', show), plot.on('brushcommit', hide), plot.on('brushcancel', hide)];
    return () => {
      for (const stop of stops) stop();
      hide();
    };
  }, [plot]);
  if (drag === null) return null;
  const { action, shape } = drag;
  const path = shape.shape === 'rectangle'
    ? `M${shape.rect.xCssPx} ${shape.rect.yCssPx}h${shape.rect.widthCssPx}v${shape.rect.heightCssPx}h${-shape.rect.widthCssPx}z`
    : `M${shape.points.map(({ xCssPx, yCssPx }) => `${xCssPx} ${yCssPx}`).join('L')}z`;
  return (
    <svg aria-hidden="true" className="pointer-events-none absolute inset-0 z-5 size-full overflow-visible" data-testid="lab-drag">
      <path className="fill-none stroke-card/80" d={path} strokeLinejoin="round" strokeWidth={4} />
      <path className={action === 'zoom' ? 'fill-zoom/12 stroke-zoom' : 'fill-selection/15 stroke-selection'} d={path} strokeLinejoin="round" strokeWidth={1.5} />
    </svg>
  );
}
