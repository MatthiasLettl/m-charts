import { NO_POSITION, type LineLevels } from './lineLevels.js';
import { POINTS_PER_COLUMN } from './linePicture.js';
import { findNearPosition, findPosition } from './lineRows.js';

/** Rows this close to the pointer count as below it. */
const REACH_CSS_PX = 3;
/** With more rows below the pointer, a line is as wide as the space between its peaks. */
const MAX_READ_ROWS = 32;

/** A subplot in CSS pixels, with the pointer above it. */
export interface LineLookupArea {
  readonly connectGaps: boolean;
  readonly heightPx: number;
  readonly leftPx: number;
  readonly pointerX: number;
  readonly pointerY: number;
  readonly topPx: number;
  readonly widthPx: number;
  /** X value of each position. */
  readonly x: ArrayLike<number>;
  /** Range of the view. */
  readonly xMax: number;
  readonly xMin: number;
  /** The next number after `xMax`, since several rows can lie exactly there. */
  readonly xEnd: number;
  /** Width of a pixel column of the drawn lines in data coordinates. */
  readonly xStep: number;
  readonly yMax: number;
  readonly yMin: number;
  readonly pixelRatio: number;
}

/** Finds the line below the pointer, and its closest row. */
export class LineLookup {
  /** Rows that were compared. */
  candidateCount = 0;
  /** Of the closest line so far. */
  distance = Infinity;
  position = NO_POSITION;
  private lineDistance = Infinity;

  // The line that is compared, and its closest row.
  private ownDistance = Infinity;
  private ownLineDistance = Infinity;
  private ownPosition = NO_POSITION;
  private y!: ArrayLike<number>;

  private readonly reachEnd: number;
  private readonly reachStart: number;
  private readonly scaleX: number;
  private scaleY: number;
  private yMin: number;

  constructor(private readonly area: LineLookupArea) {
    const { heightPx, leftPx, pointerX, widthPx, xEnd, xMax, xMin, yMax, yMin } = area;
    this.scaleX = widthPx / Math.max(1e-9, xMax - xMin);
    this.scaleY = heightPx / Math.max(1e-9, yMax - yMin);
    this.yMin = yMin;
    // Rows outside of the view only matter for the segments that lead to them.
    this.reachStart = Math.max(xMin, xMin + (pointerX - REACH_CSS_PX - leftPx) / this.scaleX);
    this.reachEnd = Math.min(xEnd, xMin + (pointerX + REACH_CSS_PX - leftPx) / this.scaleX);
  }

  /** Compare all lines in pixels, keeping the best hit so far when the scale changes. */
  setYRange({ min, max }: { min: number; max: number }): void {
    this.yMin = min;
    this.scaleY = this.area.heightPx / Math.max(1e-9, max - min);
  }

  /** Returns whether a line is closer than the ones before. */
  test(levels: LineLevels, y: ArrayLike<number>, seriesStart: number, seriesEnd: number): boolean {
    const { area: { x }, reachEnd, reachStart } = this;
    const from = findNearPosition(x, reachStart, seriesStart, seriesEnd);
    const to = findPosition(x, reachEnd, from, seriesEnd);
    const before = levels.last(seriesStart, from);
    const after = levels.first(to, seriesEnd);
    this.y = y;
    // Many rows can lie below the pointer. Their peaks are what people point at.
    const isRead = to - from <= MAX_READ_ROWS;
    if (isRead && this.isFarAway(levels, before, from, to, after)) return false;
    this.ownDistance = Infinity;
    this.ownLineDistance = Infinity;
    this.ownPosition = NO_POSITION;
    this.consider(before);
    this.consider(after);
    if (isRead) this.readRows(levels, before, from, to, after);
    else this.readPeaks(levels, seriesStart, from, to, seriesEnd);
    if (this.ownPosition === NO_POSITION) return false;
    // The pointer is on every line that is this close, so the closest row decides.
    const lineDistance = Math.max(REACH_CSS_PX, this.ownLineDistance);
    if (!(lineDistance < this.lineDistance || (lineDistance === this.lineDistance && this.ownDistance < this.distance))) return false;
    this.lineDistance = lineDistance;
    this.distance = this.ownDistance;
    this.position = this.ownPosition;
    return true;
  }

  /** Whether all rows and segments lie further above or below than the closest line so far. Most lines need nothing else. */
  private isFarAway(levels: LineLevels, before: number, from: number, to: number, after: number): boolean {
    const { area: { pointerY, x, xMax, xMin }, y } = this;
    let low = Infinity;
    let high = -Infinity;
    let count = 0;
    for (const position of [before, after]) {
      if (position === NO_POSITION) continue;
      low = Math.min(low, y[position]!);
      high = Math.max(high, y[position]!);
      if (x[position]! >= xMin && x[position]! <= xMax) count += 1;
    }
    for (let position = from; position < to; position += 1) {
      if (!levels.isActive(position)) continue;
      low = Math.min(low, y[position]!);
      high = Math.max(high, y[position]!);
      count += 1;
    }
    if (!(Math.max(this.toPixelY(high) - pointerY, pointerY - this.toPixelY(low)) > this.lineDistance)) return false;
    this.candidateCount += count;
    return true;
  }

  private readRows(levels: LineLevels, before: number, from: number, to: number, after: number): void {
    let previous = before;
    for (let position = from; position <= to; position += 1) {
      const next = position === to ? after : levels.isActive(position) ? position : NO_POSITION;
      if (next === NO_POSITION) continue;
      if (position < to) this.consider(position);
      if (previous !== NO_POSITION && (next - previous === 1 || this.area.connectGaps)) this.considerSegment(previous, next);
      previous = next;
    }
  }

  private readPeaks(levels: LineLevels, seriesStart: number, from: number, to: number, seriesEnd: number): void {
    const { connectGaps, leftPx, pixelRatio, pointerX, pointerY, widthPx, x, xEnd, xMin, xStep } = this.area;
    const middle = findPosition(x, xMin + (pointerX - leftPx) / this.scaleX, from, to, to - from);
    const left = levels.last(seriesStart, middle);
    const right = levels.first(middle, seriesEnd);
    this.consider(left);
    this.consider(right);
    // The rows can end before the pointer, next to a gap that the line crosses.
    if (left !== NO_POSITION && right !== NO_POSITION && (right - left === 1 || connectGaps)) this.considerSegment(left, right);
    // A line with up to 8 rows per pixel column draws all of them, however many share one X. Single columns can have more.
    const firstVisible = findNearPosition(x, xMin, seriesStart, seriesEnd);
    const visibleCount = findNearPosition(x, xEnd, to, seriesEnd) - firstVisible;
    const drawsAll = visibleCount <= 2 * POINTS_PER_COLUMN * widthPx * pixelRatio;
    // The same pixel columns as those of the drawn lines.
    const firstColumn = Math.floor(this.reachStart / xStep);
    const columnCount = Math.ceil(2 * REACH_CSS_PX * pixelRatio) + 1;
    // So many rows fill the space between their peaks, except for gaps. More gaps would only be noise.
    for (let start = levels.first(from, to), part = 1; start !== NO_POSITION; part += 1) {
      const end = connectGaps || part === MAX_READ_ROWS ? to : levels.firstMissing(start, to);
      for (let column = 1, position = start; column <= columnCount && position < end; column += 1) {
        const next = column === columnCount ? end : findPosition(x, (firstColumn + column) * xStep, position, end, end - position);
        if (drawsAll || next - position <= 4 * POINTS_PER_COLUMN) {
          for (; position < next; position += 1) if (levels.isActive(position)) this.consider(position);
          continue;
        }
        levels.find(position, next);
        const { max, min } = levels;
        this.consider(levels.first(position, next));
        this.consider(levels.last(position, next));
        this.consider(min);
        this.consider(max);
        position = next;
      }
      levels.find(start, end);
      const { max, min } = levels;
      this.ownLineDistance = Math.min(this.ownLineDistance,
        Math.max(0, this.toPixelY(this.y[max]!) - pointerY, pointerY - this.toPixelY(this.y[min]!)));
      start = levels.first(end, to);
    }
  }

  private consider(position: number): void {
    if (position === NO_POSITION) return;
    const { pointerX, pointerY, x, xMax, xMin } = this.area;
    const value = x[position]!;
    if (value < xMin || value > xMax) return;
    const deltaX = this.toPixelX(value) - pointerX;
    const deltaY = this.toPixelY(this.y[position]!) - pointerY;
    const distance = Math.sqrt(deltaX * deltaX + deltaY * deltaY);
    this.candidateCount += 1;
    if (distance < this.ownLineDistance) this.ownLineDistance = distance;
    if (this.ownPosition === NO_POSITION || distance < this.ownDistance) {
      this.ownDistance = distance;
      this.ownPosition = position;
    }
  }

  private considerSegment(from: number, to: number): void {
    const { pointerX, pointerY, x } = this.area;
    const startX = this.toPixelX(x[from]!);
    const startY = this.toPixelY(this.y[from]!);
    const deltaX = this.toPixelX(x[to]!) - startX;
    const deltaY = this.toPixelY(this.y[to]!) - startY;
    const length = deltaX * deltaX + deltaY * deltaY;
    const share = length === 0 ? 0 : Math.min(1, Math.max(0, ((pointerX - startX) * deltaX + (pointerY - startY) * deltaY) / length));
    const distanceX = startX + share * deltaX - pointerX;
    const distanceY = startY + share * deltaY - pointerY;
    this.ownLineDistance = Math.min(this.ownLineDistance, Math.sqrt(distanceX * distanceX + distanceY * distanceY));
  }

  private toPixelX(value: number): number {
    return this.area.leftPx + (value - this.area.xMin) * this.scaleX;
  }

  private toPixelY(value: number): number {
    return this.area.topPx + this.area.heightPx - (value - this.yMin) * this.scaleY;
  }
}
