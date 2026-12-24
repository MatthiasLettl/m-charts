import type { DefaultHistogramBindingsOptions, DefaultMapBindingsOptions, DefaultParallelBindingsOptions, DefaultScatterBindingsOptions, DefaultTableBindingsOptions } from '@matthiaslettl/m-charts';

/** What dragging does. The right button, or holding a finger first, always selects. */
export type DragMode = 'select' | 'zoom';

export interface Controls {
  readonly drag: DragMode;
  /** Whether the wheel is free, as nothing on the page scrolls. */
  readonly wheel: boolean;
}

type Gestures<Options extends { gestures?: unknown }> = NonNullable<Options['gestures']>;

/** The same in every chart. Controls.tsx tells visitors about it. */
const SHARED = {
  click: 'inspect',
  // Goes back one zoom step.
  'double-click': 'undo',
  // The page clears the selection of all charts, see ExplorerCharts.tsx.
  'key:escape': false,
  // The plots report these drags. The page turns them into one selection for all charts, see dragBoxes.ts.
  'ctrl+right-drag': 'event', 'right-drag': 'event', 'shift+drag': 'event', 'shift+right-drag': 'event', 'touch-hold-drag': 'event',
  'alt+shift+drag': 'event',
  // The size of points and bars, or the opacity of lines.
  'alt+wheel': 'adjust',
  // Other ways to do the same, which nobody would find here.
  'key:q': false, 'middle-click': false, 'shift+wheel': false,
} as const;

// On a phone the charts fill the page, which must still scroll.
const pageScroll = true;

export function getScatterOptions({ drag: mode, wheel }: Controls): DefaultScatterBindingsOptions {
  const drag = mode === 'zoom' ? 'zoom' : 'event';
  const gestures: Gestures<DefaultScatterBindingsOptions> = {
    ...SHARED, drag, 'meta+wheel': 'zoom', 'touch-drag': drag, wheel: wheel && 'adjust',
  };
  return { gestures, pageScroll };
}

export function getMapOptions({ drag: mode, wheel }: Controls): DefaultMapBindingsOptions {
  const drag = mode === 'zoom' ? 'zoom' : 'event';
  return { gestures: { ...SHARED, drag, 'meta+wheel': 'zoom', 'touch-drag': drag, wheel: wheel && 'adjust' }, pageScroll };
}

/** The bars always fill the height, so only the horizontal axis zooms and moves. */
export function getHistogramOptions({ drag: mode, wheel }: Controls): DefaultHistogramBindingsOptions {
  const zoom = { action: 'zoom', axisMode: 'x' } as const;
  const drag = mode === 'zoom' ? zoom : 'event';
  const gestures: Gestures<DefaultHistogramBindingsOptions> = {
    ...SHARED,
    'ctrl+wheel': zoom, drag, 'meta+wheel': zoom, 'middle-drag': { action: 'pan', axisMode: 'x' },
    // A bar is easy to hit.
    move: 'inspect',
    'touch-drag': drag, 'touch-pinch': zoom, wheel: wheel && 'adjust',
  };
  return { gestures, pageScroll };
}

export function getParallelOptions({ drag: mode, wheel }: Controls): DefaultParallelBindingsOptions {
  const drag = mode === 'zoom' ? 'zoom' : 'event';
  const gestures: Gestures<DefaultParallelBindingsOptions> = {
    ...SHARED,
    'ctrl+wheel': 'zoom', drag, 'key:+': false, 'key:,': false, 'key:-': false, 'key:.': false, 'key:0': false,
    'meta+wheel': 'zoom', 'touch-drag': drag, wheel: wheel && 'adjust',
  };
  return { gestures, pageScroll };
}

/** The wheel and fingers scroll the rows here. Their boxes and the usual keys with a click select single ones. */
export function getTableOptions({ drag: mode }: Controls): DefaultTableBindingsOptions {
  const append = { action: 'select', kind: 'append' } as const;
  return {
    gestures: { click: 'inspect', 'double-click': 'undo', drag: mode, 'key:escape': false, 'key:q': false, 'middle-click': false, 'shift+drag': append, 'shift+right-drag': append },
  };
}
