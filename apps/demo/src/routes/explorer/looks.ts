/** The first chart shows the same two columns in one of these ways. Lines and maps are plots of their own. */
export type XyMode = 'bubble' | 'heatmap' | 'line' | 'map' | 'points';

/** How a chart draws its rows. The page keeps it, and the plots only ask for another size. */
export interface Look {
  readonly mode: XyMode;
  /** How far the size is from the one the chart starts with. */
  readonly steps: number;
}

/** The steps a chart can take, or null when it has only one size. */
export type StepRange = { readonly max: number; readonly min: number } | null;

const GROWTH = 1.25;
const MAX_BARS = 400;
export const STEPS = { max: 8, min: -8 } as const;

export const scale = (base: number, steps: number) => base * GROWTH ** steps;

/** The library's size of a point at scale 1, in CSS pixels. */
const POINT_PX = 4;
/** The library draws points this much smaller when very many of them share a pixel. */
const getDenseScale = (rowCount: number) => (rowCount > 1_000_000 ? 0.75 : 1);

/** Many points pile up less when they are small. */
export const getPointScale = (rowCount: number) => (rowCount > 100_000 ? 0.4 : rowCount > 5000 ? 0.7 : 1.2);

/** Points and lines cannot get smaller than a pixel of the screen, and cells not smaller than a few. */
export function getXySteps(mode: XyMode, rowCount: number): StepRange {
  if (mode === 'bubble') return STEPS;
  if (mode === 'heatmap' || mode === 'line') return { ...STEPS, min: -4 };
  const first = POINT_PX * getPointScale(rowCount) * getDenseScale(rowCount) * window.devicePixelRatio;
  const smallest = Math.log(1 / first) / Math.log(GROWTH);
  return { ...STEPS, min: Math.max(STEPS.min, Math.min(0, Math.ceil(smallest))) };
}

export const getStepName = (id: string, mode: XyMode) => (id === 'parallel' ? 'Line opacity'
  : id !== 'scatter' ? 'Bar width' : mode === 'line' ? 'Line width' : mode === 'heatmap' ? 'Cell size' : mode === 'bubble' ? 'Bubble size' : 'Point size');

/** Widths that fill the axis evenly, from narrow to wide, and the place of the first one. */
export function getBarWidths(span: number, first: number): { readonly start: number; readonly widths: readonly number[] } {
  const bars = Math.max(1, Math.round(span / first));
  const counts = Array.from({ length: STEPS.max - STEPS.min + 1 }, (_, index) => Math.round(scale(bars, STEPS.max - index)))
    .filter((count) => count === bars || (count >= 4 && count <= MAX_BARS));
  const widths = [...new Set(counts)].map((count) => span / count);
  return { start: widths.indexOf(span / bars), widths };
}

/** Bars of whole numbers must hold equally many of them, and every step of the axis starts with a new bar. */
export function getIntegerBarWidths(span: number, step: number, first: number) {
  const widths: number[] = [];
  for (let bars = Math.floor(MAX_BARS / (span / step)); bars >= 1; bars -= 1) if (step % bars === 0) widths.push(step / bars);
  return { start: widths.indexOf(first), widths };
}
