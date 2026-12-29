import { runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import { DOT_CODE, MAX_STAGED, type LineCover } from './lineCover.js';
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
const WIDTH_MASK = (1 << WIDTH_BITS) - 1;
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

/** A line, or some of its rows. Whoever adds many of them can use one object again. */
export interface LineRun {
  readonly area: LineArea;
  /** Rows that interrupt the line even with `connectGaps`, unless the line contains them. */
  readonly breaks?: LineLevels | undefined;
  /** Positions where pixel columns start. Null draws every row. */
  columnStarts: Uint32Array | null;
  columnCount: number;
  readonly connectGaps: boolean;
  readonly dash: LineDash;
  /** The pattern follows X instead of the length of the line. */
  readonly dashAlongX: boolean;
  readonly dotWidthPx: number;
  /** Positions of the visible rows. */
  end: number;
  /** Lines with a higher index are in front. */
  readonly index: number;
  readonly levels: LineLevels;
  readonly order: Uint32Array | null;
  readonly seriesEnd: number;
  readonly seriesStart: number;
  start: number;
  readonly style: LineRowStyle;
  /** Values by position. */
  readonly x: ArrayLike<number>;
  readonly y: ArrayLike<number>;
}

/** Resolves the color and width of a row. */
export interface LineRowStyle {
  /** Of every row, unless `readRows` tells others. */
  readonly color: number;
  readonly hasRowColors?: boolean;
  readonly widthPx: number;
  /** Writes both for some rows, one after the other. */
  readRows?(rows: Uint32Array, colors: Uint32Array, widths: Float32Array): void;
}

/** Pixel columns and rows that are added in a fraction of a millisecond. */
const STEP_COLUMNS = 128;
const STEP_ROWS = 512;

/** Points whose styles are read at once. */
const PENDING_POINTS = 4096;
const pendingPositions = new Uint32Array(PENDING_POINTS);
const pendingRows = new Uint32Array(PENDING_POINTS);
const pendingColors = new Uint32Array(PENDING_POINTS);
const pendingWidths = new Float32Array(PENDING_POINTS);
/** One for a point that belongs to the pixel column of the one before. */
const pendingColumns = new Uint8Array(PENDING_POINTS);

/** @internal RGBA bytes in the order of the GPU. */
export function packLineColor([red, green, blue, alpha]: LineColor, opacity = 1): number {
  const channel = (value: number) => Math.round(Math.min(255, Math.max(0, value)));
  return (channel(red) | (channel(green) << 8) | (channel(blue) << 16) | (channel(alpha * opacity) << 24)) >>> 0;
}

/** @internal Width 0 ends a line. */
export function packLineStyle(index: number, widthPx: number, dash = 0): number {
  const width = Math.min(WIDTH_MASK, Math.round(widthPx * WIDTH_STEPS_PER_PX));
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
  /** Without the points of a line that is not finished. */
  count = 0;
  floats = new Float32Array(0);
  /** Whether a line has a dash pattern, which takes a larger shader. */
  hasDashes = false;
  /** Largest width of a line since `reset`. */
  maxWidthPx = 0;
  /** Nobody draws these points again, so that their memory on the GPU is free. */
  isReleased = false;
  /** The points stay as they are, so the GPU can keep the only copy. */
  isFinal = false;
  /** Whether all lines go to the GPU from back to front, as blending needs it. */
  isBlended = false;
  /** Whether the first lines are in front. */
  isFrontFirst = false;
  /** Changes with the points. */
  version = 0;
  words = new Uint32Array(0);
  /** Rows without a neighbor: x, y, color and style of each. */
  private readonly dots: number[] = [];

  // The point before the next one.
  private area!: LineArea;
  private color = 0;
  private distance = 0;
  /** Whether the last written point leads to the next one. */
  private isDrawing = false;
  private hasSegment = false;
  private isOpen = false;
  private outX = 0;
  private outY = 0;
  /** Start and end of each part of a line in a pixel column. */
  private readonly parts = new Uint32Array(2 * MAX_PARTS);
  private pendingCount = 0;
  private period = 0;
  private position = 0;
  private run!: LineRun;
  /** Points before the first line that lets others shine through. */
  private solidEnd = Infinity;
  /** Points that wait for the cover. */
  private stagedCount = 0;
  private styleWord = 0;
  private writtenCount = 0;
  private x = 0;
  private y = 0;

  constructor(
    /** Leaves out what is hidden behind the lines before. Lines then have to come from front to back, each up to `finishLine`. */
    private cover: LineCover | null = null,
  ) {}

  /** Finished chunks only need the output. The coverage grid is scratch space for the strip. */
  finishChunk(): void {
    this.isFinal = true;
    this.cover = null;
  }

  reset(): void {
    this.count = this.writtenCount = 0;
    this.hasDashes = false;
    this.maxWidthPx = 0;
    this.solidEnd = Infinity;
    this.version += 1;
  }

  /** Forgets the points, except for their number. */
  dropCopy(): void {
    this.floats = new Float32Array(0);
    this.words = new Uint32Array(0);
  }

  release(): void {
    this.cover = null;
    this.dropCopy();
    this.isReleased = true;
  }

  /** The points for the GPU. From the first line that lets others shine through on, they come from back to front. The ones before follow as they are. */
  getUpload(): Float32Array {
    return this.solidCount === this.count ? this.floats : this.toBlendable();
  }

  /** Whether no line lets others shine through. */
  get isSolid(): boolean {
    return !this.isBlended && this.solidEnd === Infinity;
  }

  /** Points of the lines in front of the first one that lets others shine through. The order of these does not depend on what follows. */
  get solidCount(): number {
    return !this.isFrontFirst ? this.count : this.isBlended ? 0 : Math.min(this.count, this.solidEnd);
  }

  private toBlendable(): Float32Array {
    const { count, floats, solidCount, words } = this;
    const sorted = new Float32Array(count * LINE_POINT_WORDS);
    const getStyle = (point: number) => words[point * LINE_POINT_WORDS + 3]!;
    let target = 0;
    const add = (start: number, end: number) => {
      sorted.set(floats.subarray(start * LINE_POINT_WORDS, end * LINE_POINT_WORDS), target);
      target += (end - start) * LINE_POINT_WORDS;
    };
    for (let end = count; end > solidCount;) {
      // The parts of one line stay in their order, since the first ones are in front there. The last point of a part has no style.
      const line = getStyle(end - 2) >>> 16;
      let start = end - 2;
      while (start > solidCount && (getStyle(start - 1) || getStyle(start - 2)) >>> 16 === line) start -= 1;
      add(start, end);
      end = start;
    }
    add(0, solidCount);
    return sorted;
  }

  private setBlended(): void {
    if (this.solidEnd === Infinity) this.solidEnd = this.count;
  }

  /** Adds the visible part of one line. */
  addLine(run: LineRun): void {
    runNow(this.addRun(run));
    this.finishLine();
  }

  /** Adds some rows of a line, which shows them after `finishLine`. Other lists may get points during the pauses. */
  *addRun(run: LineRun): RowWork<void> {
    const { columnCount, columnStarts, connectGaps, end, levels, seriesEnd, seriesStart, start } = run;
    this.run = run;
    this.area = run.area;
    this.isOpen = false;
    this.distance = 0;
    const before = connectGaps ? levels.last(seriesStart, start)
      : start > seriesStart && levels.isActive(start - 1) ? start - 1 : NO_POSITION;
    this.position = before === NO_POSITION ? start : before;
    if (run.dash !== 'solid' && !run.dashAlongX) this.distance = this.getDistanceBefore(this.position);
    if (before !== NO_POSITION) this.visit(before, false);
    if (columnStarts === null) {
      for (let position = start; position < end; position += 1) {
        if (levels.isActive(position)) this.visit(position, false);
        if ((position - start) % STEP_ROWS !== STEP_ROWS - 1) continue;
        this.addPending();
        yield;
      }
    } else {
      for (let column = 0; column < columnCount; column += 1) {
        if (column % STEP_COLUMNS === STEP_COLUMNS - 1) {
          this.addPending();
          yield;
        }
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
    if (after !== NO_POSITION) this.visit(after, false);
    this.addPending();
    this.close();
  }

  /** The next run belongs to another line. */
  finishLine(): void {
    if (this.stagedCount > 0) this.addShown();
    this.stagedCount = 0;
    this.cover?.finishLine();
    this.count = this.writtenCount;
  }

  /** Points that `addDots` will add. */
  get dotPointCount(): number {
    return this.dots.length / 2;
  }

  /** Moves the single points behind the lines, or to other marks, so that they can have rounder ends. */
  addDots(marks: LinePoints = this): void {
    const { dots } = this;
    if (dots.length === 0) return;
    for (let dot = 0; dot < dots.length; dot += 4) {
      marks.addMark(dots[dot]!, dots[dot + 1]!, dots[dot]!, dots[dot + 1]!, dots[dot + 2]!, dots[dot + 3]!);
    }
    this.dropDots();
  }

  dropDots(): void {
    this.dots.length = 0;
  }

  /** A segment of its own. */
  addMark(x: number, y: number, x2: number, y2: number, color: number, style: number): void {
    this.write(x, y, color, style, 0);
    this.write(x2, y2, color, 0, 0);
    this.count = this.writtenCount;
  }

  /**
   * First, smallest, largest and last value of a pixel column, the idea of M4:
   * Jugel et al., PVLDB 7(10), 2014, https://doi.org/10.14778/2732951.2732953
   */
  private addPeaks(from: number, to: number): void {
    const { levels } = this.run;
    const first = to - from === 1 ? (levels.isActive(from) ? from : NO_POSITION) : levels.first(from, to);
    if (first === NO_POSITION) return;
    this.visit(first, false);
    if (to - from === 1) return;
    const last = levels.last(from, to);
    if (last === first) return;
    levels.find(from, to);
    const low = Math.min(levels.min, levels.max);
    const high = Math.max(levels.min, levels.max);
    if (low !== first && low !== last) this.visit(low, true);
    if (high !== low && high !== first && high !== last) this.visit(high, true);
    this.visit(last, true);
  }

  /** Splits a pixel column at its gaps, or keeps it in one part when it has too many. */
  private findParts(from: number, to: number): number {
    const { parts, run: { levels } } = this;
    let count = 0;
    for (let start = levels.first(from, to); start !== NO_POSITION;) {
      if (count === MAX_PARTS || this.writtenCount >= MAX_POINTS) {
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

  /** The next row. The ones with a style of their own wait for more of them. */
  private visit(position: number, isSameColumn: boolean): void {
    const { style } = this.run;
    if (style.readRows === undefined) {
      this.add(position, isSameColumn, style.color, style.widthPx);
      return;
    }
    if (this.pendingCount === PENDING_POINTS) this.addPending();
    pendingPositions[this.pendingCount] = position;
    pendingColumns[this.pendingCount] = Number(isSameColumn);
    this.pendingCount += 1;
  }

  private addPending(): void {
    const { pendingCount: count, run: { order, style } } = this;
    if (count === 0) return;
    if (order !== null) for (let index = 0; index < count; index += 1) pendingRows[index] = order[pendingPositions[index]!]!;
    style.readRows!((order === null ? pendingPositions : pendingRows).subarray(0, count), pendingColors, pendingWidths);
    this.pendingCount = 0;
    for (let index = 0; index < count; index += 1) {
      this.add(pendingPositions[index]!, pendingColumns[index] === 1, pendingColors[index]!, pendingWidths[index]!);
    }
  }

  private add(position: number, isSameColumn: boolean, color: number, width: number): void {
    const { area, run } = this;
    const x = area.left + (run.x[position]! - area.xMin) * area.xScale;
    const y = area.top + (area.yMax - run.y[position]!) * area.yScale;
    if (this.isOpen) {
      if (isSameColumn || this.isConnected(this.position, position)) this.addSegment(x, y);
      else this.close();
    }
    if (!this.isOpen) {
      this.hasSegment = false;
      this.isDrawing = false;
      this.isOpen = true;
      this.outX = x;
      this.outY = y;
    }
    if (width > this.maxWidthPx) this.maxWidthPx = width;
    this.color = color;
    this.period = run.dash === 'solid' ? 0 : getDashPeriodPx(run.dash, width);
    if (run.dash !== 'solid') {
      this.hasDashes = true;
      this.setBlended();
      // A pattern along X starts at 0 on the axis, so that it moves with the data.
      if (run.dashAlongX) this.distance = x - area.left + positiveModulo(area.xMin * area.xScale, this.period);
      else if (getDashBlock(run, position) !== getDashBlock(run, this.position)) this.distance = 0;
    }
    this.styleWord = packLineStyle(
      run.index, width, run.dash === 'solid' ? 0 : DASH_CODES[run.dash] + (run.dashAlongX ? DASH_ALONG_X : 0),
    );
    this.position = position;
    this.x = x;
    this.y = y;
  }

  private addSegment(nextX: number, nextY: number): void {
    this.hasSegment = true;
    const { area, color, styleWord } = this;
    // A cached strip starts at zero. Its X origin can be far to the right after a pan.
    const left = -CUT_MARGIN_PX;
    const right = area.right + CUT_MARGIN_PX;
    const top = area.top - CUT_MARGIN_PX;
    const bottom = area.bottom + CUT_MARGIN_PX;
    const length = this.run.dash === 'solid' ? 0 : this.run.dashAlongX ? nextX - this.x : Math.hypot(nextX - this.x, nextY - this.y);
    if (this.cover !== null) {
      this.stage(this.cover, this.x, this.y, color, styleWord);
      this.outX = nextX;
      this.outY = nextY;
      this.distance += length;
      this.isDrawing = true;
      return;
    }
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
    this.isDrawing = true;
  }

  /** Leaves a point to the cover, which needs all digits of it. */
  private stage(cover: LineCover, x: number, y: number, color: number, style: number): void {
    const { looks, places } = cover.lists;
    if (this.stagedCount === MAX_STAGED) {
      this.addShown();
      // The next segment starts there.
      places.copyWithin(0, (MAX_STAGED - 1) * 4);
      looks.copyWithin(0, (MAX_STAGED - 1) * 2);
      this.stagedCount = 1;
    }
    const at = this.stagedCount * 4;
    places[at] = x;
    places[at + 1] = y;
    places[at + 2] = this.period === 0 ? 0 : this.distance % this.period;
    places[at + 3] = this.period;
    looks[at / 2] = color;
    looks[at / 2 + 1] = style;
    if (color >>> 24 !== 255) this.setBlended();
    this.stagedCount += 1;
  }

  /** Adds what no line in front of the staged points hides. */
  private addShown(): void {
    const cover = this.cover!;
    cover.coverPoints(this.stagedCount);
    const { lists: { dots, found }, dotCount, foundCount } = cover;
    const at = this.writtenCount * LINE_POINT_WORDS;
    this.writtenCount += foundCount;
    while (this.writtenCount * LINE_POINT_WORDS > this.floats.length) this.grow();
    this.floats.set(found.subarray(0, foundCount * LINE_POINT_WORDS), at);
    const words = new Uint32Array(dots.buffer, dots.byteOffset, dots.length);
    for (let dot = 0; dot < dotCount * 4; dot += 4) this.dots.push(dots[dot]!, dots[dot + 1]!, words[dot + 2]!, words[dot + 3]!);
  }

  /** Ends the written line, although the line itself goes on. */
  private pause(): void {
    if (this.isDrawing) {
      if (this.cover === null) this.write(this.outX, this.outY, this.color, 0, 0);
      else this.stage(this.cover, this.outX, this.outY, this.color, 0);
    }
    this.isDrawing = false;
  }

  /** Ends the current line. A row without neighbors becomes a dot. */
  private close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.pause();
    // The rows around the run may have their neighbors on the other side.
    if (this.hasSegment) return;
    if (this.position >= this.run.start && this.position < this.run.end) {
      const width = Math.max(this.run.dotWidthPx, (this.styleWord & WIDTH_MASK) / WIDTH_STEPS_PER_PX);
      const style = packLineStyle(this.run.index, width);
      if (this.cover === null) this.dots.push(this.x, this.y, this.color, style);
      else {
        this.stage(this.cover, this.x, this.y, this.color, style | DOT_CODE << WIDTH_BITS);
        this.stage(this.cover, this.x, this.y, this.color, 0);
      }
    }
  }

  private getDistanceBefore(position: number): number {
    const { area, levels, seriesStart, x, y } = this.run;
    const { xScale, yScale } = area;
    let distance = 0;
    let previous = -1;
    for (let at = seriesStart + getDashBlock(this.run, position) * DASH_RESTART_ROWS; at <= position; at += 1) {
      if (!levels.isActive(at)) continue;
      // The pattern stops in a gap, as it does for the drawn rows.
      if (previous >= 0 && this.isConnected(previous, at)) distance += Math.hypot((x[at]! - x[previous]!) * xScale, (y[at]! - y[previous]!) * yScale);
      previous = at;
    }
    return distance;
  }

  private write(x: number, y: number, color: number, style: number, distance: number): void {
    const at = this.writtenCount * LINE_POINT_WORDS;
    if (at + LINE_POINT_WORDS > this.floats.length) this.grow();
    const { floats, words } = this;
    floats[at] = x;
    floats[at + 1] = y;
    words[at + 2] = color;
    words[at + 3] = style;
    if (color >>> 24 !== 255) this.setBlended();
    // Close to the start of the pattern, since the GPU has few digits.
    floats[at + 4] = this.period === 0 ? 0 : distance % this.period;
    this.writtenCount += 1;
  }

  private grow(): void {
    const floats = new Float32Array(Math.max(this.floats.length * 2, 4096 * LINE_POINT_WORDS));
    floats.set(this.floats);
    this.floats = floats;
    this.words = new Uint32Array(floats.buffer);
  }
}

/** Counts from the start of the line, since rows of a stream can move together. */
function getDashBlock({ seriesStart }: LineRun, position: number): number {
  return Math.floor((position - seriesStart) / DASH_RESTART_ROWS);
}

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}
