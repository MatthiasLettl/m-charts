const SIZE_SCALES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8] as const;

/** The next larger (`delta` 1) or smaller (`delta` -1) size for a `sizeadjustrequest`. */
export function stepMapSizeScale(scale: number, delta: number): number {
  const next = delta > 0
    ? SIZE_SCALES.find((step) => step > scale)
    : SIZE_SCALES.filter((step) => step < scale).at(-1);
  return next ?? (delta > 0 ? SIZE_SCALES.at(-1)! : SIZE_SCALES[0]);
}
