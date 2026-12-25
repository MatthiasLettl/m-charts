/** Side of a cell must stay well below the width of a line, or no line would ever fill one. */
const CELLS_PER_WIDTH = 3;
const MIN_CELL_PX = 0.5;
const MAX_CELL_PX = 2;
/** Larger pictures get larger cells, so that the mask stays small. */
const MAX_CELLS = 1 << 24;
/** Cells that are tested together before single segments are. */
const GROUP_COLUMNS = 8;
/** The GPU calculates with fewer digits, so borders of a line count as a little uncertain. */
const TOLERANCE = 0.02;
/** Cutting a segment ends its line in the buffer, which only pays off for long ones. */
const MIN_CUT_CELLS = 24;
/** A cell with this much weight is as good as opaque: what is behind changes no channel by a full step. */
const FULL_WEIGHT_BITS = 8;
const FULL_WEIGHT = (1 << FULL_WEIGHT_BITS) - 1;

/**
 * The parts of a picture that are hidden behind lines in front of them, as one
 * bit per cell. Lines come from front to back, the order of Greene, "Hierarchical
 * Polygon Tiling with Coverage Masks", SIGGRAPH 1996, https://doi.org/10.1145/237170.237207.
 * A cell only counts as covered when a line fills all of it, and a segment only as
 * hidden when every cell that it touches is covered. The picture is therefore the
 * same as with every segment, wherever the pixels lie on it.
 */
export class LineCover {
  readonly cellPx: number;
  readonly groupCount: number;
  readonly groupPx: number;
  /**
   * The longest run of covered cells in each group, as the range where the middle of a line is surely hidden.
   * Most lines of a crowd pass this test, which takes less time than reading the bits.
   */
  readonly hiddenBottom: Float64Array;
  readonly hiddenTop: Float64Array;
  /** Visible part of the segment of the last `find`, as shares of its length. */
  from = 0;
  to = 1;
  private readonly bits: Uint32Array;
  private readonly columns: number;
  private readonly full: Uint32Array;
  private readonly dirtyEnd: Int32Array;
  private readonly dirtyStart: Int32Array;
  private readonly lastRow: number;
  /** The same for filled areas, with one column per group. */
  private areaBits: Uint32Array | null = null;
  private areaPlanes: Uint32Array[] | null = null;
  /** Cells of the line that is being added, which counts only once per cell. */
  private own: Uint32Array | null = null;
  private readonly ownEnd: Int32Array;
  private readonly ownStart: Int32Array;
  private ownWeight = 0;
  /** Digits of the weight of every cell. */
  private planes: Uint32Array[] | null = null;
  /** Columns beside a group that its lines can reach. */
  private readonly reach: number;
  private readonly reachPx: number;
  private readonly words: number;

  constructor(widthPx: number, heightPx: number, minLinePx: number, maxLinePx: number) {
    this.cellPx = Math.max(
      Math.min(MAX_CELL_PX, Math.max(MIN_CELL_PX, minLinePx / CELLS_PER_WIDTH)), Math.sqrt(widthPx * heightPx / MAX_CELLS),
    );
    this.groupPx = GROUP_COLUMNS * this.cellPx;
    this.columns = Math.ceil(widthPx / this.cellPx);
    this.words = Math.max(1, Math.ceil(heightPx / this.cellPx / 32));
    this.lastRow = this.words * 32 - 1;
    this.groupCount = Math.ceil(this.columns / GROUP_COLUMNS);
    this.reach = Math.ceil(maxLinePx / 2 / this.cellPx + TOLERANCE);
    this.reachPx = maxLinePx / 2 + TOLERANCE * this.cellPx;
    this.hiddenBottom = new Float64Array(this.groupCount).fill(-Infinity);
    this.hiddenTop = new Float64Array(this.groupCount).fill(Infinity);
    this.bits = new Uint32Array(this.columns * this.words);
    this.full = new Uint32Array(this.groupCount * this.words);
    this.dirtyEnd = new Int32Array(this.groupCount).fill(-1);
    this.dirtyStart = new Int32Array(this.groupCount).fill(this.words);
    this.ownEnd = new Int32Array(this.columns).fill(-1);
    this.ownStart = new Int32Array(this.columns).fill(this.words);
  }

  /** Whether lines with their middle between two Y positions of a group are hidden. */
  isGroupHidden(group: number, topPx: number, bottomPx: number): boolean {
    const scale = 1 / this.cellPx;
    let first = Math.floor((topPx - this.reachPx) * scale);
    let last = Math.ceil((bottomPx + this.reachPx) * scale) - 1;
    if (first < 0) first = 0;
    if (last > this.lastRow) last = this.lastRow;
    if (first > last) return true;
    if (this.dirtyEnd[group]! >= 0) this.updateGroup(group);
    return hasRun(this.full, group * this.words, first, last);
  }

  /** Finds the visible part of a segment with square ends of `radiusPx`. False when all of it is hidden. */
  find(startX: number, startY: number, endX: number, endY: number, radiusPx: number): boolean {
    this.from = 0;
    this.to = 1;
    if (!this.setStrip(startX, startY, endX, endY, radiusPx, radiusPx, TOLERANCE)) return false;
    const { bits, lastRow, words } = this;
    const { acrossHeight, acrossSlope, alongHeight, alongSlope, unitX, unitY } = this;
    let { acrossY, alongY } = this;
    const alongUp = alongSlope > 0 ? alongSlope : 0;
    const alongDown = alongSlope - alongUp;
    const acrossUp = acrossSlope > 0 ? acrossSlope : 0;
    const acrossDown = acrossSlope - acrossUp;
    const isLong = this.length > MIN_CUT_CELLS;
    // Positions along the segment of the first and last visible cell.
    let near = Infinity;
    let far = -Infinity;
    for (let column = this.firstColumn; column < this.endColumn; column += 1, alongY += alongSlope, acrossY += acrossSlope) {
      let first = Math.floor(Math.max(alongY + alongDown - alongHeight, acrossY + acrossDown - acrossHeight));
      let last = Math.ceil(Math.min(alongY + alongUp + alongHeight, acrossY + acrossUp + acrossHeight)) - 1;
      if (first < 0) first = 0;
      if (last > lastRow) last = lastRow;
      if (first > last) continue;
      const at = column * words;
      if (hasRun(bits, at, first, last)) continue;
      if (!isLong) return true;
      const x = (column - this.startX) * unitX;
      const top = x + (findOpen(bits, at, first) - this.startY) * unitY + Math.min(0, unitX);
      const bottom = x + (findLastOpen(bits, at, last) + 1 - this.startY) * unitY + Math.max(0, unitX);
      if (top < near) near = top;
      if (bottom > far) far = bottom;
    }
    if (near > far) return false;
    if (isLong) {
      // Round ends need this much room to fill the last visible cell.
      const room = radiusPx / this.cellPx + 1;
      const from = Math.max(0, near - room);
      const to = Math.min(this.length, far + room);
      if (to - from < this.length - MIN_CUT_CELLS) {
        this.from = (this.isReversed ? this.length - to : from) / this.length;
        this.to = (this.isReversed ? this.length - from : to) / this.length;
      }
    }
    return true;
  }

  /** `weight` comes from `getCoverWeight`. `endPx` is how far the ends surely reach beyond the segment. */
  add(startX: number, startY: number, endX: number, endY: number, radiusPx: number, endPx: number, weight: number): void {
    if (weight === 0 || !this.setStrip(startX, startY, endX, endY, radiusPx, endPx, -TOLERANCE)) return;
    const isOpaque = weight >= FULL_WEIGHT;
    if (!isOpaque) {
      this.own ??= new Uint32Array(this.bits.length);
      this.ownWeight = this.ownWeight === 0 ? weight : Math.min(this.ownWeight, weight);
    }
    const bits = isOpaque ? this.bits : this.own!;
    const { lastRow, words } = this;
    const { acrossHeight, acrossSlope, alongHeight, alongSlope } = this;
    let { acrossY, alongY } = this;
    const alongUp = alongSlope > 0 ? alongSlope : 0;
    const alongDown = alongSlope - alongUp;
    const acrossUp = acrossSlope > 0 ? acrossSlope : 0;
    const acrossDown = acrossSlope - acrossUp;
    for (let column = this.firstColumn; column < this.endColumn; column += 1, alongY += alongSlope, acrossY += acrossSlope) {
      let first = Math.ceil(Math.max(alongY + alongUp - alongHeight, acrossY + acrossUp - acrossHeight));
      let last = Math.floor(Math.min(alongY + alongDown + alongHeight, acrossY + acrossDown + acrossHeight)) - 1;
      if (first < 0) first = 0;
      if (last > lastRow) last = lastRow;
      if (first > last) continue;
      const at = column * words;
      const firstWord = first >>> 5;
      const lastWord = last >>> 5;
      const head = -1 << (first & 31);
      const tail = -1 >>> (31 - (last & 31));
      if (firstWord === lastWord) bits[at + firstWord]! |= head & tail;
      else {
        bits[at + firstWord]! |= head;
        for (let word = firstWord + 1; word < lastWord; word += 1) bits[at + word] = 0xffff_ffff;
        bits[at + lastWord]! |= tail;
      }
      if (isOpaque) this.markGroups(column, firstWord, lastWord);
      else {
        if (firstWord < this.ownStart[column]!) this.ownStart[column] = firstWord;
        if (lastWord > this.ownEnd[column]!) this.ownEnd[column] = lastWord;
      }
    }
  }

  /** Counts the cells of a transparent line once it is complete, since it never covers itself twice. */
  finishLine(): void {
    const { own, ownEnd, ownStart, ownWeight, words } = this;
    if (own === null || ownWeight === 0) return;
    this.planes ??= createPlanes(own.length);
    const { bits, columns, planes } = this;
    for (let column = 0; column < columns; column += 1) {
      const last = ownEnd[column]!;
      if (last < 0) continue;
      const first = ownStart[column]!;
      for (let at = column * words + first; at <= column * words + last; at += 1) {
        const cells = own[at]!;
        if (cells === 0) continue;
        own[at] = 0;
        bits[at]! |= addWeight(planes, at, cells, ownWeight);
      }
      this.markGroups(column, first, last);
      ownEnd[column] = -1;
      ownStart[column] = words;
    }
    this.ownWeight = 0;
  }

  /** Whether an area is hidden behind lines, which are all in front of it, and other areas. */
  isAreaHidden(group: number, topPx: number, bottomPx: number): boolean {
    const first = Math.max(0, Math.floor(topPx / this.cellPx - TOLERANCE));
    const last = Math.min(this.lastRow, Math.ceil(bottomPx / this.cellPx + TOLERANCE) - 1);
    if (this.dirtyEnd[group]! >= 0) this.updateGroup(group);
    const { areaBits, full } = this;
    for (let row = first, at = group * this.words; row <= last; row = (row | 31) + 1) {
      const wanted = (-1 << (row & 31)) & (last - row >= 31 - (row & 31) ? -1 : -1 >>> (31 - (last & 31)));
      if ((~(full[at + (row >>> 5)]! | (areaBits?.[at + (row >>> 5)] ?? 0)) & wanted) !== 0) return false;
    }
    return true;
  }

  /** An area fills everything between two Y positions of a group. */
  addArea(group: number, topPx: number, bottomPx: number, weight: number): void {
    const first = Math.max(0, Math.ceil(topPx / this.cellPx + TOLERANCE));
    const last = Math.min(this.lastRow, Math.floor(bottomPx / this.cellPx - TOLERANCE) - 1);
    if (weight === 0 || first > last) return;
    this.areaBits ??= new Uint32Array(this.full.length);
    this.areaPlanes ??= createPlanes(this.full.length);
    for (let row = first, at = group * this.words; row <= last; row = (row | 31) + 1) {
      const cells = (-1 << (row & 31)) & (last - row >= 31 - (row & 31) ? -1 : -1 >>> (31 - (last & 31)));
      this.areaBits[at + (row >>> 5)]! |= weight >= FULL_WEIGHT ? cells : addWeight(this.areaPlanes, at + (row >>> 5), cells, weight);
    }
  }

  // The strip around a segment in cells: two borders along it and two at its ends, each a line over the columns.
  private acrossHeight = 0;
  private acrossSlope = 0;
  private acrossY = 0;
  private alongHeight = 0;
  private alongSlope = 0;
  private alongY = 0;
  private endColumn = 0;
  private firstColumn = 0;
  private isReversed = false;
  private length = 0;
  private startX = 0;
  private startY = 0;
  private unitX = 0;
  private unitY = 0;

  private setStrip(
    startXPx: number, startYPx: number, endXPx: number, endYPx: number, radiusPx: number, endPx: number, tolerance: number,
  ): boolean {
    const scale = 1 / this.cellPx;
    // Always from top to bottom.
    const isReversed = endYPx < startYPx;
    const startX = (isReversed ? endXPx : startXPx) * scale;
    const startY = (isReversed ? endYPx : startYPx) * scale;
    const deltaX = (isReversed ? startXPx : endXPx) * scale - startX;
    const deltaY = (isReversed ? startYPx : endYPx) * scale - startY;
    const length = Math.sqrt(deltaX * deltaX + deltaY * deltaY);
    let unitX = length > 0 ? deltaX / length : 1;
    let unitY = length > 0 ? deltaY / length : 0;
    if (unitX < MIN_UNIT && unitX > -MIN_UNIT) unitX = unitX < 0 ? -MIN_UNIT : MIN_UNIT;
    if (unitY < MIN_UNIT) unitY = MIN_UNIT;
    const radius = radiusPx * scale + tolerance;
    const half = length / 2 + endPx * scale + tolerance;
    const middleX = startX + deltaX / 2;
    const middleY = startY + deltaY / 2;
    const reachX = Math.abs(unitX) * half + unitY * radius;
    let first = Math.floor(middleX - reachX);
    let end = Math.ceil(middleX + reachX);
    if (first < 0) first = 0;
    if (end > this.columns) end = this.columns;
    if (first >= end || radius <= 0) return false;
    this.firstColumn = first;
    this.endColumn = end;
    this.isReversed = isReversed;
    this.length = length;
    this.startX = startX;
    this.startY = startY;
    this.unitX = unitX;
    this.unitY = unitY;
    this.alongSlope = -unitX / unitY;
    this.alongHeight = half / unitY;
    this.alongY = middleY + this.alongSlope * (first - middleX);
    this.acrossSlope = unitY / unitX;
    this.acrossHeight = Math.abs(radius / unitX);
    this.acrossY = middleY + this.acrossSlope * (first - middleX);
    return true;
  }

  private markGroups(column: number, firstWord: number, lastWord: number): void {
    const { dirtyEnd, dirtyStart, groupCount, reach } = this;
    const from = column < reach ? 0 : (column - reach) / GROUP_COLUMNS | 0;
    let to = (column + reach) / GROUP_COLUMNS | 0;
    if (to >= groupCount) to = groupCount - 1;
    for (let group = from; group <= to; group += 1) {
      if (firstWord < dirtyStart[group]!) dirtyStart[group] = firstWord;
      if (lastWord > dirtyEnd[group]!) dirtyEnd[group] = lastWord;
    }
  }

  private updateGroup(group: number): void {
    const { bits, columns, full, reach, words } = this;
    const from = Math.max(0, group * GROUP_COLUMNS - reach) * words;
    const to = Math.min(columns, (group + 1) * GROUP_COLUMNS + reach) * words;
    const last = this.dirtyEnd[group]!;
    for (let word = this.dirtyStart[group]!; word <= last; word += 1) {
      let all = -1;
      for (let at = from + word; at < to && all !== 0; at += words) all &= bits[at]!;
      full[group * words + word] = all;
    }
    this.dirtyEnd[group] = -1;
    this.dirtyStart[group] = words;
    this.updateHidden(group);
  }

  private updateHidden(group: number): void {
    const { full, lastRow, words } = this;
    const at = group * words;
    let longest = 0;
    let end = 0;
    let length = 0;
    for (let word = 0; word < words; word += 1) {
      const bits = full[at + word]!;
      if (bits === 0xffff_ffff) length += 32;
      else {
        // Runs inside of a word are too short to matter.
        length += Math.clz32(~bits & -~bits) ^ 31;
        if (length > longest) {
          longest = length;
          end = word * 32 + (Math.clz32(~bits & -~bits) ^ 31);
        }
        length = Math.clz32(~bits);
      }
    }
    if (length > longest) {
      longest = length;
      end = words * 32;
    }
    if (longest === 0) return;
    // Nothing outside of the mask is ever visible.
    this.hiddenTop[group] = end === longest ? -Infinity : (end - longest) * this.cellPx + this.reachPx;
    this.hiddenBottom[group] = end > lastRow ? Infinity : end * this.cellPx - this.reachPx;
  }
}

/** Slopes stay finite. */
const MIN_UNIT = 1e-6;

/** How much of what is behind a line of this opacity it hides. The sum of all layers counts, and `FULL_WEIGHT` is opaque. */
export function getCoverWeight(alpha: number): number {
  if (alpha >= 1) return FULL_WEIGHT;
  return alpha <= 0 ? 0 : Math.min(FULL_WEIGHT - 1, Math.floor((FULL_WEIGHT + 1) * Math.log(1 - alpha) / Math.log(1 / 255)));
}

const createPlanes = (length: number) => Array.from({ length: FULL_WEIGHT_BITS }, () => new Uint32Array(length));

/** Adds a weight to up to 32 cells at once, digit by digit. Returns the cells that are full now. */
function addWeight(planes: readonly Uint32Array[], at: number, cells: number, weight: number): number {
  let carry = 0;
  for (let digit = 0; digit < FULL_WEIGHT_BITS; digit += 1) {
    const plane = planes[digit]!;
    const value = plane[at]!;
    const added = (weight >>> digit & 1) === 1 ? cells : 0;
    plane[at] = value ^ added ^ carry;
    carry = (value & added) | (carry & (value ^ added));
  }
  return carry;
}

/** Whether the bits from `first` to `last` of a column are all set. */
function hasRun(bits: Uint32Array, at: number, first: number, last: number): boolean {
  const firstWord = first >>> 5;
  const lastWord = last >>> 5;
  const head = -1 << (first & 31);
  const tail = -1 >>> (31 - (last & 31));
  if (firstWord === lastWord) return (~bits[at + firstWord]! & head & tail) === 0;
  if ((~bits[at + firstWord]! & head) !== 0 || (~bits[at + lastWord]! & tail) !== 0) return false;
  for (let word = firstWord + 1; word < lastWord; word += 1) if (bits[at + word] !== 0xffff_ffff) return false;
  return true;
}

/** The first row from `row` that is not set. There has to be one. */
function findOpen(bits: Uint32Array, at: number, row: number): number {
  let word = row >>> 5;
  let open = ~bits[at + word]! & (-1 << (row & 31));
  while (open === 0) open = ~bits[at + (word += 1)]!;
  return word * 32 + 31 - Math.clz32(open & -open);
}

/** The last row up to `row` that is not set. There has to be one. */
function findLastOpen(bits: Uint32Array, at: number, row: number): number {
  let word = row >>> 5;
  let open = ~bits[at + word]! & (-1 >>> (31 - (row & 31)));
  while (open === 0) open = ~bits[at + (word -= 1)]!;
  return word * 32 + 31 - Math.clz32(open);
}
