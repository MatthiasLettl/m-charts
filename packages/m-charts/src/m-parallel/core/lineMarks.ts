/** Lines that hide what is below them as well as any number of further ones, see `ParallelWebgl2HoverOverlayRenderer`. */
export const MAX_MARKS = 2;

/** Pixels of a canvas, from the lowest row to the highest. Each line that has a pixel sets its next lower bit, at most eight. */
export interface LineMarks {
  readonly height: number;
  readonly marks: Uint8Array;
  readonly width: number;
}

/** The smallest mark of pixels with this many lines. */
export const markOf = (lines: number): number => 2 ** lines - 1;

/** Marks the pixels of a line like a graphics card: one per column whose middle it passes, or one per row where it is steep. */
export function markLine({ height, marks, width }: LineMarks, fromX: number, fromY: number, toX: number, toY: number): void {
  const [riseX, riseY] = [toX - fromX, toY - fromY];
  if (Math.abs(riseY) <= riseX) {
    const slope = riseY / riseX;
    let [first, last] = [Math.max(0, Math.ceil(fromX - 0.5)), Math.min(width, Math.ceil(toX - 0.5))];
    // Leaves out the columns where the line is above or below the canvas.
    if (slope !== 0) {
      const [low, high] = [-fromY / slope, (height - fromY) / slope];
      first = Math.max(first, Math.ceil(fromX + Math.min(low, high) - 0.5));
      last = Math.min(last, Math.ceil(fromX + Math.max(low, high) - 0.5));
    } else if (fromY < 0 || fromY >= height) return;
    let y = fromY + (first + 0.5 - fromX) * slope;
    for (let x = first; x < last; x++, y += slope) {
      const at = (y | 0) * width + x;
      marks[at] = marks[at]! << 1 | 1;
    }
    return;
  }
  const slope = riseX / riseY;
  const last = Math.min(height, Math.ceil(Math.max(fromY, toY) - 0.5));
  for (let y = Math.max(0, Math.ceil(Math.min(fromY, toY) - 0.5)); y < last; y++) {
    const x = fromX + (y + 0.5 - fromY) * slope;
    if (x < 0 || x >= width) continue;
    const at = y * width + (x | 0);
    marks[at] = marks[at]! << 1 | 1;
  }
}
