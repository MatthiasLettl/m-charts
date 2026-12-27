import { DOT_CODE, FULL_WEIGHT, GROUP_COLUMNS, NUMBER, TOLERANCE, WORD, type CoverJob, type CoverLists, type CoverWork } from './lineCover.js';

/** Cutting a segment ends its line in the buffer, which only pays off for long ones. */
const MIN_CUT_CELLS = 24;
/** Slopes stay finite, and the ends of the longest lines in their place. */
const MIN_UNIT = 1e-150;
const WIDTH_MASK = 8191;
const WIDTH_STEPS_PER_RADIUS = 64;
const DASH_ALONG_X = 4;

/** Finds hidden lines without WebAssembly. `cover.rs` does the same in the same steps. */
export class PlainCover implements CoverWork {
  /** Visible part of the segment of the last `find`, as shares of its length. */
  private from = 0;
  private to = 1;
  private isReversed = false;
  /** The current segment in cells, always from top to bottom. */
  private length = 0;
  private middleX = 0;
  private middleY = 0;
  private startX = 0;
  private startY = 0;
  private unitX = 0;
  private unitY = 0;
  /** The strip around it: two borders along it and two at its ends, each a line over the columns. */
  private acrossHigh = 0;
  private acrossLow = 0;
  private acrossSlope = 0;
  private alongHigh = 0;
  private alongLow = 0;
  private alongSlope = 0;
  private endColumn = 0;
  private firstColumn = 0;

  constructor(private readonly job: CoverJob, private readonly lists: CoverLists) {}

  testGroups(): number {
    const { job: { numbers, words }, lists: { bottoms, groups, isVisible, tops } } = this;
    const [groupCount, rows] = [words[WORD.groupCount]!, words[WORD.rows]!];
    const [cellPx, reachPx] = [numbers[NUMBER.cellPx]!, numbers[NUMBER.reachPx]!];
    let count = 0;
    for (let group = 0; group < groupCount; group += 1) {
      const first = Math.max(0, Math.floor((tops[group]! - reachPx) / cellPx));
      const end = Math.min(rows, Math.ceil((bottoms[group]! + reachPx) / cellPx));
      const isOpen = tops[group]! <= bottoms[group]! && first < end;
      if (isOpen) this.updateGroup(group);
      isVisible[group] = Number(isOpen && !isFull(groups, group * rows + first, group * rows + end));
      count += isVisible[group]!;
    }
    return count;
  }

  coverAreas(baselinePx: number, weight: number, from: number, end: number): number {
    const { job: { numbers, words }, lists: { areas, bottoms, groups, isVisible, tops } } = this;
    const [groupCount, rows] = [words[WORD.groupCount]!, words[WORD.rows]!];
    const cellPx = numbers[NUMBER.cellPx]!;
    let count = 0;
    for (let group = 0; group < groupCount; group += 1) {
      const [top, bottom, at] = [tops[group]!, bottoms[group]!, group * rows];
      const last = Math.min(rows, Math.ceil(Math.max(bottom, baselinePx) / cellPx + TOLERANCE));
      let row = Math.max(0, Math.floor(Math.min(top, baselinePx) / cellPx - TOLERANCE));
      if (top <= bottom) this.updateGroup(group);
      while (row < last && (groups[at + row] === FULL_WEIGHT || areas[at + row] === FULL_WEIGHT)) row += 1;
      isVisible[group] = Number(top <= bottom && row < last);
      if (isVisible[group] === 0) continue;
      count += 1;
      if (group < from || group >= end || (bottom >= baselinePx && top <= baselinePx)) continue;
      const start = Math.max(0, Math.ceil(Math.min(bottom, baselinePx) / cellPx + TOLERANCE));
      const filled = Math.min(rows, Math.floor(Math.max(top, baselinePx) / cellPx - TOLERANCE));
      for (let cell = at + start; cell < at + filled; cell += 1) areas[cell] = Math.min(FULL_WEIGHT, areas[cell]! + weight);
    }
    return count;
  }

  coverPoints(count: number): void {
    const { job: { numbers, words }, lists: { dots, found, looks, places, weights } } = this;
    const [dotWords, foundWords] = [new Uint32Array(dots.buffer, dots.byteOffset, dots.length), new Uint32Array(found.buffer, found.byteOffset, found.length)];
    const endShare = numbers[NUMBER.endShare]!;
    let dotAt = 0;
    let foundAt = 0;
    const write = (x: number, y: number, color: number, style: number, distance: number) => {
      found[foundAt] = x;
      found[foundAt + 1] = y;
      foundWords[foundAt + 2] = color;
      foundWords[foundAt + 3] = style;
      found[foundAt + 4] = distance;
      foundAt += 5;
    };
    // Ends the written line, although the line itself may go on.
    const pause = () => {
      if (words[WORD.isDrawing] === 1) write(numbers[NUMBER.outX]!, numbers[NUMBER.outY]!, words[WORD.color]!, 0, 0);
      words[WORD.isDrawing] = 0;
    };
    for (let point = 0; point < count; point += 1) {
      const color = looks[point * 2]!;
      const style = looks[point * 2 + 1]!;
      const radius = (style & WIDTH_MASK) / WIDTH_STEPS_PER_RADIUS;
      const at = point * 4;
      if (radius === 0) pause();
      if (radius === 0 || point === count - 1) continue;
      const x = places[at]!;
      const y = places[at + 1]!;
      const dash = style >>> 13 & 7;
      const weight = weights[color >>> 24]!;
      if (dash === DOT_CODE) {
        if (color >>> 24 === 0 || !this.find(x, y, x, y, radius)) continue;
        dots[dotAt] = x;
        dots[dotAt + 1] = y;
        dotWords[dotAt + 2] = color;
        dotWords[dotAt + 3] = style ^ DOT_CODE << 13;
        dotAt += 4;
        // The largest part of the circle that is a wide segment.
        this.add(x - 0.78 * radius, y, x + 0.78 * radius, y, 0.58 * radius, 0, weight);
        continue;
      }
      const nextX = places[at + 4]!;
      const nextY = places[at + 5]!;
      if (color >>> 24 === 0 || !this.find(x, y, nextX, nextY, radius)) {
        pause();
        continue;
      }
      const { from, to } = this;
      if (from > 0) pause();
      let distance = places[at + 2]!;
      if (dash > 0 && from > 0) {
        const period = places[at + 3]!;
        const height = dash > DASH_ALONG_X ? 0 : nextY - y;
        distance += from * Math.sqrt((nextX - x) * (nextX - x) + height * height);
        distance -= Math.trunc(distance / period) * period;
      }
      write(x + from * (nextX - x), y + from * (nextY - y), color, style, distance);
      numbers[NUMBER.outX] = x + to * (nextX - x);
      numbers[NUMBER.outY] = y + to * (nextY - y);
      words[WORD.isDrawing] = 1;
      words[WORD.color] = color;
      if (to < 1) pause();
      if (dash === 0) this.add(x, y, nextX, nextY, radius, radius * endShare, weight);
    }
    words[WORD.foundCount] = foundAt / 5;
    words[WORD.dotCount] = dotAt / 4;
  }

  finishLine(): void {
    const { own } = this.lists;
    for (let at = 0; at < own.length; at += 2) {
      own[at] = 0x7fff_ffff;
      own[at + 1] = 0;
    }
  }

  /** Finds the visible part of a segment with square ends of `radiusPx`. False when all of it is hidden. */
  private find(startX: number, startY: number, endX: number, endY: number, radiusPx: number): boolean {
    const { job: { numbers, words }, lists: { cells } } = this;
    const rows = words[WORD.rows]!;
    this.from = 0;
    this.to = 1;
    this.setSegment(startX, startY, endX, endY);
    // Most segments show at both of their ends.
    if (this.isOpen(startX, startY) && this.isOpen(endX, endY)) return true;
    const radius = radiusPx / numbers[NUMBER.cellPx]! + TOLERANCE;
    this.setStrip(radius, this.length / 2 + radius, true);
    const { acrossHigh, acrossLow, acrossSlope, alongHigh, alongLow, alongSlope, endColumn, firstColumn, length, unitX, unitY } = this;
    const isLong = length > MIN_CUT_CELLS;
    // Positions along the segment of the first and last visible cell.
    let near = Infinity;
    let far = -Infinity;
    for (let column = firstColumn; column < endColumn; column += 1) {
      const step = column - firstColumn;
      const first = Math.max(0, Math.floor(Math.max(alongLow + alongSlope * step, acrossLow + acrossSlope * step)));
      const end = Math.min(rows, Math.ceil(Math.min(alongHigh + alongSlope * step, acrossHigh + acrossSlope * step)));
      const at = column * rows;
      if (first >= end || isFull(cells, at + first, at + end)) continue;
      if (!isLong) return true;
      let top = first;
      let bottom = end;
      while (cells[at + top] === FULL_WEIGHT) top += 1;
      while (cells[at + bottom - 1] === FULL_WEIGHT) bottom -= 1;
      const x = (column - this.startX) * unitX;
      near = Math.min(near, x + (top - this.startY) * unitY + Math.min(0, unitX));
      far = Math.max(far, x + (bottom - this.startY) * unitY + Math.max(0, unitX));
    }
    if (near > far) return false;
    // Round ends need this much room to fill the last visible cell.
    const room = radius + 1;
    const from = Math.max(0, near - room);
    const to = Math.min(length, far + room);
    if (to - from < length - MIN_CUT_CELLS) {
      this.from = (this.isReversed ? length - to : from) / length;
      this.to = (this.isReversed ? length - from : to) / length;
    }
    return true;
  }

  /** Whether something shows in the cell of a place. False outside of the picture. */
  private isOpen(x: number, y: number): boolean {
    const { job: { numbers, words }, lists: { cells } } = this;
    const [cellPx, columns, rows] = [numbers[NUMBER.cellPx]!, words[WORD.columns]!, words[WORD.rows]!];
    const [column, row] = [Math.floor(x / cellPx), Math.floor(y / cellPx)];
    return column >= 0 && row >= 0 && column < columns && row < rows && cells[column * rows + row] !== FULL_WEIGHT;
  }

  /** `endPx` is how far the ends surely reach beyond the segment. */
  private add(startX: number, startY: number, endX: number, endY: number, radiusPx: number, endPx: number, weight: number): void {
    const { job: { numbers, words }, lists: { cells, own } } = this;
    const [cellPx, rows] = [numbers[NUMBER.cellPx]!, words[WORD.rows]!];
    const radius = radiusPx / cellPx - TOLERANCE;
    if (weight === 0 || radius <= 0) return;
    this.setSegment(startX, startY, endX, endY);
    this.setStrip(radius, this.length / 2 + endPx / cellPx - TOLERANCE, false);
    const { acrossHigh, acrossLow, acrossSlope, alongHigh, alongLow, alongSlope, endColumn, firstColumn } = this;
    for (let column = firstColumn; column < endColumn; column += 1) {
      const step = column - firstColumn;
      const first = Math.max(0, Math.ceil(Math.max(alongLow + alongSlope * step, acrossLow + acrossSlope * step)));
      const end = Math.min(rows, Math.floor(Math.min(alongHigh + alongSlope * step, acrossHigh + acrossSlope * step)));
      if (first >= end) continue;
      const [ownStart, ownEnd] = [own[column * 2]!, own[column * 2 + 1]!];
      // Cells between two parts of a line count as its own, which only leaves out some weight.
      for (let row = first; row < end; row += 1) {
        const at = column * rows + row;
        if ((row >= ownStart && row < ownEnd) || cells[at] === FULL_WEIGHT) continue;
        cells[at] = Math.min(FULL_WEIGHT, cells[at]! + weight);
        if (cells[at] === FULL_WEIGHT) this.markGroups(column, row);
      }
      own[column * 2] = Math.min(ownStart, first);
      own[column * 2 + 1] = Math.max(ownEnd, end);
    }
  }

  private setSegment(startXPx: number, startYPx: number, endXPx: number, endYPx: number): void {
    const cellPx = this.job.numbers[NUMBER.cellPx]!;
    const isReversed = endYPx < startYPx;
    this.isReversed = isReversed;
    this.startX = (isReversed ? endXPx : startXPx) / cellPx;
    this.startY = (isReversed ? endYPx : startYPx) / cellPx;
    const deltaX = (isReversed ? startXPx : endXPx) / cellPx - this.startX;
    const deltaY = (isReversed ? startYPx : endYPx) / cellPx - this.startY;
    const length = Math.sqrt(deltaX * deltaX + deltaY * deltaY);
    const unitX = length > 0 ? deltaX / length : 1;
    this.length = length;
    this.unitX = Math.abs(unitX) >= MIN_UNIT ? unitX : unitX < 0 ? -MIN_UNIT : MIN_UNIT;
    this.unitY = Math.max(MIN_UNIT, length > 0 ? deltaY / length : 0);
    this.middleX = this.startX + deltaX / 2;
    this.middleY = this.startY + deltaY / 2;
  }

  /** Rows of a column that the strip touches when it is `outer`, or else the ones that it fills. */
  private setStrip(radius: number, half: number, isOuter: boolean): void {
    const { middleX, middleY, unitX, unitY } = this;
    const reachX = Math.abs(unitX) * half + unitY * radius;
    this.firstColumn = Math.max(0, Math.floor(middleX - reachX));
    this.endColumn = Math.min(this.job.words[WORD.columns]!, Math.ceil(middleX + reachX));
    const alongSlope = -unitX / unitY;
    const acrossSlope = unitY / unitX;
    const along = middleY + alongSlope * (this.firstColumn - middleX);
    const across = middleY + acrossSlope * (this.firstColumn - middleX);
    const alongHeight = half / unitY;
    const acrossHeight = radius / Math.abs(unitX);
    const [alongUp, acrossUp] = [Math.max(0, alongSlope), Math.max(0, acrossSlope)];
    const [alongDown, acrossDown] = [Math.min(0, alongSlope), Math.min(0, acrossSlope)];
    this.alongSlope = alongSlope;
    this.acrossSlope = acrossSlope;
    this.alongLow = along + (isOuter ? alongDown : alongUp) - alongHeight;
    this.alongHigh = along + (isOuter ? alongUp : alongDown) + alongHeight;
    this.acrossLow = across + (isOuter ? acrossDown : acrossUp) - acrossHeight;
    this.acrossHigh = across + (isOuter ? acrossUp : acrossDown) + acrossHeight;
  }

  private markGroups(column: number, row: number): void {
    const { job: { words }, lists: { dirtyEnds, dirtyStarts } } = this;
    const reach = words[WORD.reach]!;
    const last = Math.min(words[WORD.groupCount]! - 1, Math.floor((column + reach) / GROUP_COLUMNS));
    for (let group = Math.max(0, Math.floor((column - reach) / GROUP_COLUMNS)); group <= last; group += 1) {
      dirtyStarts[group] = dirtyEnds[group] === 0 ? row : Math.min(dirtyStarts[group]!, row);
      dirtyEnds[group] = Math.max(dirtyEnds[group]!, row + 1);
    }
  }

  private updateGroup(group: number): void {
    const { job: { words }, lists: { cells, dirtyEnds, dirtyStarts, groups } } = this;
    const [columns, reach, rows] = [words[WORD.columns]!, words[WORD.reach]!, words[WORD.rows]!];
    const [first, end] = [Math.max(0, group * GROUP_COLUMNS - reach), Math.min(columns, (group + 1) * GROUP_COLUMNS + reach)];
    for (let row = dirtyStarts[group]!; row < dirtyEnds[group]!; row += 1) {
      let column = first;
      while (column < end && cells[column * rows + row] === FULL_WEIGHT) column += 1;
      if (column === end) groups[group * rows + row] = FULL_WEIGHT;
    }
    dirtyEnds[group] = 0;
  }
}

function isFull(cells: Uint8Array, first: number, end: number): boolean {
  for (let at = first; at < end; at += 1) if (cells[at] !== FULL_WEIGHT) return false;
  return true;
}
