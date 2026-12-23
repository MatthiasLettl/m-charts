import { NO_POSITION, type LineLevels } from './lineLevels.js';
import type { LineColor, LineDash } from './types.js';

/**
 * Words of a point: x and y in device pixels, RGBA bytes, `packLineStyle` and
 * the distance along the dash pattern. A segment has the style of its first
 * point and ends at the next point.
 */
export const LINE_POINT_WORDS = 5;
export const LINE_POINT_BYTES = LINE_POINT_WORDS * 4;
/** Indexes above are kept for marks that must stay in front of every line. */
export const MAX_LINE_INDEX = 0xdfff;

/** Points of an image that nothing waits for. */
export const MAX_POINTS = 1_500_000;
/** A pixel column keeps the gaps between this many parts of a line. More would only be noise. */
const MAX_PARTS = 4;

const WIDTH_BITS = 13;
const WIDTH_STEPS_PER_PX = 32;
const DASH_CODES: Readonly<Record<LineDash, number>> = { solid: 0, dashed: 1, dotted: 2, 'dash-dot': 3 };
/** Adds to the code of a pattern that follows X instead of the length of the line. */
const DASH_ALONG_X = 4;
/** The pattern starts again with the first row of every block of this size, so it needs no sum over all rows before. */
const DASH_RESTART_ROWS = 1024;

/** Kept outside of the plot, so that the ends of cut lines stay invisible. */
const CUT_MARGIN_PX = 1024;

/** Plot area in device pixels with the scale of its axes. */
export interface LineArea {
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly xMin: number;
  /** Device pixels per unit. */
  readonly xScale: number;
  readonly yMax: number;
  readonly yScale: number;
}

export interface LineRun {
  readonly area: LineArea;
  /** Rows that interrupt the line even with `connectGaps`, unless the line contains them. */
  readonly breaks?: LineLevels | undefined;
  /** Positions where pixel columns start. Null draws every row. */
  readonly columnStarts: Uint32Array | null;
  readonly columnCount: number;
  readonly connectGaps: boolean;
  readonly dash: LineDash;
  /** The pattern follows X instead of the length of the line. */
  readonly dashAlongX: boolean;
  readonly dotWidthPx: number;
  /** Positions of the visible rows. */
  readonly end: number;
  /** Lines with a higher index are in front. */
  readonly index: number;
  readonly levels: LineLevels;
  readonly order: Uint32Array | null;
  readonly seriesEnd: number;
  readonly seriesStart: number;
  readonly start: number;
  readonly style: LineRowStyle;
  /** Values by position. */
  readonly x: ArrayLike<number>;
  readonly y: ArrayLike<number>;
}

/** Resolves the color and width of a row. */
export interface LineRowStyle {
  readonly color: number;
  readonly widthPx: number;
  getColor?(row: number): number;
  getWidthPx?(row: number): number;
}

/** @internal RGBA bytes in the order of the GPU. */
export function packLineColor([red, green, blue, alpha]: LineColor, opacity = 1): number {
  const channel = (value: number) => Math.round(Math.min(255, Math.max(0, value)));
  return (channel(red) | (channel(green) << 8) | (channel(blue) << 16) | (channel(alpha * opacity) << 24)) >>> 0;
}

/** @internal Width 0 ends a line. */
export function packLineStyle(index: number, widthPx: number, dash = 0): number {
  const width = Math.min((1 << WIDTH_BITS) - 1, Math.round(widthPx * WIDTH_STEPS_PER_PX));
  return ((index << 16) | (dash << WIDTH_BITS) | width) >>> 0;
}

/** Length of one repetition in device pixels. The shaders draw the same patterns. */
export function getDashPeriodPx(dash: LineDash, widthPx: number): number {
  const exactPx = Math.round(widthPx * WIDTH_STEPS_PER_PX) / WIDTH_STEPS_PER_PX;
  return Math.max(MIN_DASH_WIDTH_PX, exactPx) * { solid: 1, dashed: 6, dotted: 2.5, 'dash-dot': 9 }[dash];
}
const MIN_DASH_WIDTH_PX = 2;

/** Growing list of points that is uploaded as it is. */
export class LinePoints {
  count = 0;
  floats = new Float32Array(0);
  /** Largest width of a line since `reset`. */
  maxWidthPx = 0;
  words = new Uint32Array(0);
  /** Rows without a neighbor: x, y, color and style of each. */
  private dots: number[] = [];

  // The point before the next one.
  private area!: LineArea;
  private color = 0;
  private distance = 0;
  private hasStart = false;
  private isOpen = false;
  private outX = 0;
  private outY = 0;
  /** Start and end of each part of a line in a pixel column. */
  private readonly parts = new Uint32Array(2 * MAX_PARTS);
  private period = 0;
  private position = 0;
  private run!: LineRun;
  private styleWord = 0;
  private x = 0;
  private y = 0;

  reset(): void {
    this.count = 0;
    this.maxWidthPx = 0;
  }

  /** Adds the visible part of one line. */
  addLine(run: LineRun): void {
    const { columnCount, columnStarts, connectGaps, end, levels, seriesEnd, seriesStart, start } = run;
    this.run = run;
    this.area = run.area;
    this.isOpen = false;
    this.distance = 0;
    const before = connectGaps ? levels.last(seriesStart, start)
      : start > seriesStart && levels.isActive(start - 1) ? start - 1 : NO_POSITION;
    this.position = before === NO_POSITION ? start : before;
    if (run.dash !== 'solid' && !run.dashAlongX) this.distance = this.getDistanceBefore(this.position);
    if (before !== NO_POSITION) this.add(before, false);
    if (columnStarts === null) {
      for (let position = start; position < end; position += 1) {
        if (levels.isActive(position)) this.add(position, false);
      }
    } else {
      for (let column = 0; column < columnCount; column += 1) {
        const from = columnStarts[column]!;
        const to = columnStarts[column + 1]!;
        if (from === to) continue;
        const canBreak = !connectGaps || run.breaks !== undefined;
        if (!canBreak || levels.isComplete(from, to)) this.addPeaks(from, to);
        else {
          const partCount = this.findParts(from, to);
          for (let part = 0; part < partCount; part += 1) this.addPeaks(this.parts[part * 2]!, this.parts[part * 2 + 1]!);
        }
      }
    }
    const after = connectGaps ? levels.first(end, seriesEnd) : end < seriesEnd && levels.isActive(end) ? end : NO_POSITION;
    if (after !== NO_POSITION) this.add(after, false);
    this.close();
  }

  /** Moves the single points behind the lines, so that they can have rounder ends. */
  addDots(): void {
    const { dots } = this;
    for (let dot = 0; dot < dots.length; dot += 4) {
      this.addMark(dots[dot]!, dots[dot + 1]!, dots[dot]!, dots[dot + 1]!, dots[dot + 2]!, dots[dot + 3]!);
    }
    this.dots = [];
  }

  /** A segment of its own. */
  addMark(x: number, y: number, x2: number, y2: number, color: number, style: number): void {
    this.write(x, y, color, style, 0);
    this.write(x2, y2, color, 0, 0);
  }

  /**
   * First, smallest, largest and last value of a pixel column, the idea of M4:
   * Jugel et al., PVLDB 7(10), 2014, https://doi.org/10.14778/2732951.2732953
   */
  private addPeaks(from: number, to: number): void {
    const { levels } = this.run;
    const first = to - from === 1 ? (levels.isActive(from) ? from : NO_POSITION) : levels.first(from, to);
    if (first === NO_POSITION) return;
    this.add(first, false);
    if (to - from === 1) return;
    const last = levels.last(from, to);
    if (last === first) return;
    levels.find(from, to);
    const low = Math.min(levels.min, levels.max);
    const high = Math.max(levels.min, levels.max);
    if (low !== first && low !== last) this.add(low, true);
    if (high !== low && high !== first && high !== last) this.add(high, true);
    this.add(last, true);
  }

  /** Splits a pixel column at its gaps, or keeps it in one part when it has too many. */
  private findParts(from: number, to: number): number {
    const { parts, run: { levels } } = this;
    let count = 0;
    for (let start = levels.first(from, to); start !== NO_POSITION;) {
      if (count === MAX_PARTS || this.count >= MAX_POINTS) {
        parts[0] = from;
        parts[1] = to;
        return 1;
      }
      const end = levels.firstMissing(start, to);
      parts[count * 2] = start;
      parts[count * 2 + 1] = end;
      count += 1;
      start = levels.first(end, to);
    }
    return count;
  }

  private isConnected(from: number, to: number): boolean {
    const { breaks, connectGaps } = this.run;
    return to - from === 1 || (connectGaps && (breaks === undefined || breaks.first(from + 1, to) === NO_POSITION));
  }

  private add(position: number, isSameColumn: boolean): void {
    const { area, run } = this;
    const x = area.left + (run.x[position]! - area.xMin) * area.xScale;
    const y = area.top + (area.yMax - run.y[position]!) * area.yScale;
    if (this.isOpen) {
      if (isSameColumn || this.isConnected(this.position, position)) this.addSegment(x, y);
      else this.close();
    }
    if (!this.isOpen) {
      this.hasStart = false;
      this.isOpen = true;
      this.outX = x;
      this.outY = y;
    }
    const { style } = run;
    const row = run.order === null ? position : run.order[position]!;
    const width = style.getWidthPx?.(row) ?? style.widthPx;
    if (width > this.maxWidthPx) this.maxWidthPx = width;
    this.color = style.getColor?.(row) ?? style.color;
    this.period = run.dash === 'solid' ? 0 : getDashPeriodPx(run.dash, width);
    if (run.dash !== 'solid') {
      // A pattern along X starts at 0 on the axis, so that it moves with the data.
      if (run.dashAlongX) this.distance = x - area.left + positiveModulo(area.xMin * area.xScale, this.period);
      else if (Math.floor(position / DASH_RESTART_ROWS) !== Math.floor(this.position / DASH_RESTART_ROWS)) this.distance = 0;
    }
    this.styleWord = packLineStyle(
      run.index, width, run.dash === 'solid' ? 0 : DASH_CODES[run.dash] + (run.dashAlongX ? DASH_ALONG_X : 0),
    );
    this.position = position;
    this.x = x;
    this.y = y;
  }

  private addSegment(nextX: number, nextY: number): void {
    const { area, color, styleWord } = this;
    const left = area.left - CUT_MARGIN_PX;
    const right = area.right + CUT_MARGIN_PX;
    const top = area.top - CUT_MARGIN_PX;
    const bottom = area.bottom + CUT_MARGIN_PX;
    const length = this.run.dash === 'solid' ? 0 : this.run.dashAlongX ? nextX - this.x : Math.hypot(nextX - this.x, nextY - this.y);
    let distance = this.distance;
    let x = this.x;
    let y = this.y;
    let endX = nextX;
    let endY = nextY;
    // Rows far outside would leave too few digits for the visible part.
    if (x < left || endX > right) {
      const deltaX = endX - x;
      const deltaY = endY - y;
      if (endX > right) {
        endY = y + ((right - x) / deltaX) * deltaY;
        endX = right;
      }
      if (x < left) {
        const share = (left - x) / deltaX;
        distance += share * length;
        y += share * deltaY;
        x = left;
      }
    }
    if (y >= top && y <= bottom && endY >= top && endY <= bottom) {
      this.write(x, y, color, styleWord, distance);
      this.outX = endX;
      this.outY = endY;
    } else {
      // Follows the edge outside of the plot, so that an area keeps its shape.
      const clamp = (value: number) => Math.min(bottom, Math.max(top, value));
      const deltaX = endX - x;
      const deltaY = endY - y;
      this.write(x, clamp(y), color, styleWord, distance);
      const edges = deltaY > 0 ? [top, bottom] : [bottom, top];
      for (const edge of edges) {
        const share = (edge - y) / deltaY;
        if (share > 0 && share < 1) this.write(x + share * deltaX, edge, color, styleWord, distance + share * length);
      }
      this.outX = endX;
      this.outY = clamp(endY);
    }
    this.distance += length;
    this.hasStart = true;
  }

  /** Ends the current line. A row without neighbors becomes a dot. */
  private close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    if (this.hasStart) this.write(this.outX, this.outY, this.color, 0, 0);
    else if (this.x >= this.area.left && this.x <= this.area.right) {
      const width = Math.max(this.run.dotWidthPx, (this.styleWord & ((1 << WIDTH_BITS) - 1)) / WIDTH_STEPS_PER_PX);
      this.dots.push(this.x, this.y, this.color, packLineStyle(this.run.index, width));
    }
  }

  private getDistanceBefore(position: number): number {
    const { area, levels, seriesStart, x, y } = this.run;
    const { xScale, yScale } = area;
    let distance = 0;
    let previous = -1;
    for (let at = Math.max(seriesStart, position - position % DASH_RESTART_ROWS); at <= position; at += 1) {
      if (!levels.isActive(at)) continue;
      // The pattern stops in a gap, as it does for the drawn rows.
      if (previous >= 0 && this.isConnected(previous, at)) distance += Math.hypot((x[at]! - x[previous]!) * xScale, (y[at]! - y[previous]!) * yScale);
      previous = at;
    }
    return distance;
  }

  private write(x: number, y: number, color: number, style: number, distance: number): void {
    const at = this.count * LINE_POINT_WORDS;
    if (at + LINE_POINT_WORDS > this.floats.length) this.grow();
    const { floats, words } = this;
    floats[at] = x;
    floats[at + 1] = y;
    words[at + 2] = color;
    words[at + 3] = style;
    // Close to the start of the pattern, since the GPU has few digits.
    floats[at + 4] = this.period === 0 ? 0 : distance % this.period;
    this.count += 1;
  }

  private grow(): void {
    const floats = new Float32Array(Math.max(this.floats.length * 2, 4096 * LINE_POINT_WORDS));
    floats.set(this.floats);
    this.floats = floats;
    this.words = new Uint32Array(floats.buffer);
  }
}

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}
