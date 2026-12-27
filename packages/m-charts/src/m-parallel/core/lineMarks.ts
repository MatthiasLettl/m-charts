/** Lines that hide what is below them as well as any number of further ones, see `ParallelWebgl2HoverOverlayRenderer`. */
export const MAX_MARKS = 2;

/** Pixels of a canvas, from the lowest row to the highest, with how many lines they have, at most `MAX_MARKS`. */
export interface LineMarks {
  readonly height: number;
  readonly marks: Uint8Array;
  readonly width: number;
}

/** Marks the pixels of a line like a graphics card: one per column whose middle it passes, or one per row where it is steep. */
export function markLine({ height, marks, width }: LineMarks, fromX: number, fromY: number, toX: number, toY: number): void {
  const [riseX, riseY] = [toX - fromX, toY - fromY];
  if (Math.abs(riseY) <= riseX) {
    const slope = riseY / riseX;
    const last = Math.min(width, Math.ceil(toX - 0.5));
    for (let x = Math.max(0, Math.ceil(fromX - 0.5)); x < last; x++) {
      const y = Math.floor(fromY + (x + 0.5 - fromX) * slope);
      if (y >= 0 && y < height && marks[y * width + x]! < MAX_MARKS) marks[y * width + x]!++;
    }
    return;
  }
  const slope = riseX / riseY;
  const last = Math.min(height, Math.ceil(Math.max(fromY, toY) - 0.5));
  for (let y = Math.max(0, Math.ceil(Math.min(fromY, toY) - 0.5)); y < last; y++) {
    const x = Math.floor(fromX + (y + 0.5 - fromY) * slope);
    if (x >= 0 && x < width && marks[y * width + x]! < MAX_MARKS) marks[y * width + x]!++;
  }
}
