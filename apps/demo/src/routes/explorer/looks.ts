export type ScatterMode = 'bubble' | 'heatmap' | 'points';

/** How a chart draws its rows. The page keeps it, and the plots only ask for another size. */
export interface Look {
  readonly mode: ScatterMode;
  /** How far the size is from the one the chart starts with. */
  readonly steps: number;
}

/** The steps a chart can take, or null when it has only one size. */
export type StepRange = { readonly max: number; readonly min: number } | null;

const GROWTH = 1.25;
const MAX_BARS = 400;
export const STEPS = { max: 8, min: -8 } as const;

export const scale = (base: number, steps: number) => base * GROWTH ** steps;

export const getStepName = (id: string, mode: ScatterMode) => (id === 'parallel' ? 'Line opacity'
  : id !== 'scatter' ? 'Bar width' : mode === 'heatmap' ? 'Cell size' : mode === 'bubble' ? 'Bubble size' : 'Point size');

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
  for (let width = 1; width <= step; width += 1) {
    if (step % width === 0 && (width === first || span / width <= MAX_BARS)) widths.push(width);
  }
  return { start: widths.indexOf(first), widths };
}
