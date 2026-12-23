import { ChartLine, ChartScatter, CircleDot, Grid2x2, MapPinned } from 'lucide-react';

import { SegmentedControl, SegmentedControlItem } from '../../components/ui/segmented-control.tsx';
import type { XyMode } from './looks.ts';

const MODES = [
  ['points', 'Points', ChartScatter], ['bubble', 'Bubbles', CircleDot], ['heatmap', 'Heat map', Grid2x2],
  ['line', 'Lines', ChartLine], ['map', 'Map', MapPinned],
] as const;

export function ModeSwitch({ hasPlaces, mode, onChange }: {
  /** Whether the table has longitudes and latitudes. */
  hasPlaces: boolean;
  mode: XyMode;
  onChange: (mode: XyMode) => void;
}) {
  return (
    <SegmentedControl aria-label="Draw as" className="gap-0.5 p-0.5" onValueChange={(value) => onChange(value as XyMode)} value={mode}>
      {MODES.filter(([value]) => value !== 'map' || hasPlaces).map(([value, label, Icon]) => (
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
