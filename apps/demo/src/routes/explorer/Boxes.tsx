import { useId } from 'react';

import { cn } from '../../lib/utils.ts';
import type { DragBoxes, Shape } from './dragBoxes.ts';

/** Shows what a drag covers while it runs, and what stays selected afterwards. */
export function Boxes({ boxes: { drag, frame, isReplacing, selected } }: { boxes: DragBoxes }) {
  const clip = useId();
  if (drag === null && selected.length === 0) return null;
  return (
    <svg aria-hidden="true" className="pointer-events-none absolute inset-0 z-5 size-full overflow-visible" data-testid="explorer-boxes">
      {/* A zoomed plot can show only a part of a selection. */}
      <clipPath id={clip}>
        <rect height={frame.heightCssPx + 2} width={frame.widthCssPx + 2} x={frame.xCssPx - 1} y={frame.yCssPx - 1} />
      </clipPath>
      <g clipPath={`url(#${clip})`}>
        {selected.map((shape, index) => (
          // A box that a running drag is about to replace steps back.
          <Box action="select" isQuiet={isReplacing} key={index} name="selected" shape={shape} />
        ))}
        {drag?.shapes.map((shape, index) => <Box action={drag.action} key={index} name="drag" shape={shape} />)}
      </g>
    </svg>
  );
}

function Box({ action, isQuiet = false, name, shape }: {
  action: 'select' | 'zoom';
  isQuiet?: boolean;
  name: 'drag' | 'selected';
  shape: Shape;
}) {
  const outline = shape.shape === 'rectangle' ? {
    d: `M${shape.rect.xCssPx} ${shape.rect.yCssPx}h${shape.rect.widthCssPx}v${shape.rect.heightCssPx}h${-shape.rect.widthCssPx}z`,
  } : { d: `M${shape.points.map(({ xCssPx, yCssPx }) => `${xCssPx} ${yCssPx}`).join('L')}z` };
  return (
    <g className={cn(isQuiet && 'opacity-40')} data-action={action} data-testid={`explorer-box-${name}`} strokeLinejoin="round">
      {/* The light rim keeps the line visible on points of the same color. */}
      <path {...outline} className="fill-none stroke-card/80" strokeWidth={4} />
      <path
        {...outline}
        className={action === 'zoom' ? 'fill-zoom/12 stroke-zoom' : name === 'drag' ? 'fill-selection/15 stroke-selection' : 'fill-selection/8 stroke-selection'}
        strokeWidth={1.5}
      />
    </g>
  );
}
