import { ChartScatter, CircleDot, Grid2x2 } from 'lucide-react';

import { SegmentedControl, SegmentedControlItem } from '../../components/ui/segmented-control.tsx';
import type { ScatterMode } from './looks.ts';

const MODES = [
  ['points', 'Points', ChartScatter], ['bubble', 'Bubbles', CircleDot], ['heatmap', 'Heat map', Grid2x2],
] as const;

export function ModeSwitch({ mode, onChange }: { mode: ScatterMode; onChange: (mode: ScatterMode) => void }) {
  return (
    <SegmentedControl aria-label="Draw as" className="gap-0.5 p-0.5" onValueChange={(value) => onChange(value as ScatterMode)} value={mode}>
      {MODES.map(([value, label, Icon]) => (
        <SegmentedControlItem
          aria-label={label}
          // The frame shows the choice. A check would cover the picture.
          className="h-6 w-7.5 px-0 py-0 pointer-coarse:h-8 pointer-coarse:w-10 [&>span]:hidden"
          key={value}
          title={label}
          value={value}
        >
          <Icon aria-hidden="true" className="size-4" />
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}
