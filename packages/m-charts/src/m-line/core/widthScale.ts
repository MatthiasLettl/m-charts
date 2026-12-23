const WIDTH_SCALES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8] as const;

/** The next larger (`delta` 1) or smaller (`delta` -1) line width for a `linewidthadjustrequest`. */
export function stepLineWidthScale(scale: number, delta: number): number {
  const next = delta > 0
    ? WIDTH_SCALES.find((step) => step > scale)
    : WIDTH_SCALES.filter((step) => step < scale).at(-1);
  return next ?? (delta > 0 ? WIDTH_SCALES.at(-1)! : WIDTH_SCALES[0]);
}
