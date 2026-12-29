import type { BinStack } from './binStack.js';
import type { HistogramRendererColor } from './renderer.js';
import type { HistogramRange } from './types.js';

export const SEPARATOR_LINE_WIDTH_CSS_PX = 1;
/** Colors on both sides of the middle of a pixel are drawn, as a graphics card rounds their edges. */
const PIXEL_TOLERANCE = 1 / 64;

/** Four numbers for each rectangle or color. */
export class QuadList {
  private values = new Float32Array(4096);
  length = 0;

  push(a: number, b: number, c: number, d: number): void {
    this.reserve(4);
    const { length, values } = this;
    values[length] = a;
    values[length + 1] = b;
    values[length + 2] = c;
    values[length + 3] = d;
    this.length += 4;
  }

  append(values: Float32Array): void {
    this.reserve(values.length);
    this.values.set(values, this.length);
    this.length += values.length;
  }

  view(): Float32Array {
    return this.values.subarray(0, this.length);
  }

  private reserve(count: number): void {
    if (this.length + count <= this.values.length) return;
    const { values } = this;
    this.values = new Float32Array(Math.max(values.length * 2, this.length + count));
    this.values.set(values);
  }
}

/** The visible part of a bar in CSS pixels, and how its rows become pixels. */
export interface BarPlace {
  readonly bottom: number;
  /** Device pixels for each CSS pixel. */
  readonly pixelRatio: number;
  /** Where the edges of the subplot are, and which numbers of rows they stand for. */
  readonly plotBottom: number;
  readonly plotTop: number;
  readonly range: HistogramRange;
  readonly top: number;
  readonly width: number;
  readonly x: number;
}

export interface StackPixels {
  readonly barCount: number;
  readonly colors: Float32Array;
  readonly place: BarPlace;
  readonly rects: Float32Array;
  /** Colors in the visible part of the bar. */
  readonly segmentCount: number;
  readonly separatorCount: number;
  /** Lines at the side of the bar. The others go over its whole width. */
  readonly sideLineCount: number;
}

const known = new WeakMap<BinStack, StackPixels>();

/**
 * The rectangles of a bar with more colors than pixels. A pixel shows the color
 * in its middle, so all others are left out. The picture is the same as with
 * all of them, and it stays the same when the pointer or a selection moves.
 * The rectangles are only valid until the bar is drawn again.
 */
export function drawStackPixels(stack: BinStack, place: BarPlace): StackPixels {
  const last = known.get(stack);
  if (last !== undefined && isSameHeight(last.place, place)) return moveBar(stack, last, place);
  const { bottom, pixelRatio, plotBottom, plotTop, range, top, width, x } = place;
  const rowsPerPixel = (range.max - range.min) / (plotBottom - plotTop);
  const toPixel = (rows: number) => Math.max(top, Math.min(bottom, plotBottom - (rows - range.min) / rowsPerPixel));
  const getStart = (index: number) => index === 0 ? 0 : stack.getEnd(index - 1);

  const shown: number[] = [];
  const tolerance = PIXEL_TOLERANCE / pixelRatio * rowsPerPixel;
  for (let pixel = Math.floor(bottom * pixelRatio); pixel >= Math.floor(top * pixelRatio); pixel -= 1) {
    const middle = range.min + (plotBottom - (pixel + 0.5) / pixelRatio) * rowsPerPixel;
    const before = shown.at(-1) ?? -1;
    for (let index = stack.find(middle - tolerance, Math.max(0, before)); index < stack.length && getStart(index) <= middle + tolerance; index += 1) {
      if (index > before) shown.push(index);
    }
  }

  const [rects, colors] = [new QuadList(), new QuadList()];
  const separators: { readonly color: HistogramRendererColor; readonly end: number; readonly start: number }[] = [];
  const lines: { readonly color: HistogramRendererColor; readonly top: number }[] = [];
  let start = bottom;
  shown.forEach((index, at) => {
    // A color goes on up to the next one that is drawn.
    const end = at === shown.length - 1 ? top : toPixel(getStart(shown[at + 1]!));
    const color = unpackColor(stack.getColor(index));
    if (end < start) {
      rects.push(x, end, width, start - end);
      colors.push(...color);
    }
    const separator = createSeparatorColor(color);
    const before = separators.at(-1);
    if (before?.color === separator) separators[separators.length - 1] = { ...before, end };
    else separators.push({ color: separator, end, start });
    const ownTop = toPixel(stack.getEnd(index));
    if (toPixel(getStart(index)) - ownTop > SEPARATOR_LINE_WIDTH_CSS_PX) lines.push({ color: separator, top: ownTop });
    start = end;
  });
  const barCount = rects.length / 4;
  if (hasSideLines(place)) {
    for (const { color, end, start } of separators) {
      if (!(end < start)) continue;
      rects.push(x + width - SEPARATOR_LINE_WIDTH_CSS_PX, end, SEPARATOR_LINE_WIDTH_CSS_PX, start - end);
      colors.push(...color);
    }
  }
  const sideLineCount = rects.length / 4 - barCount;
  for (const { color, top } of lines) {
    rects.push(x, top, width, SEPARATOR_LINE_WIDTH_CSS_PX);
    colors.push(...color);
  }

  const first = stack.find(range.min);
  const end = stack.find(range.max);
  const pixels = {
    barCount, colors: colors.view(), place, rects: rects.view(),
    segmentCount: end - first + Number(end < stack.length && getStart(end) < range.max), separatorCount: rects.length / 4 - barCount, sideLineCount,
  };
  known.set(stack, pixels);
  return pixels;
}

const hasSideLines = ({ width }: BarPlace): boolean => width > SEPARATOR_LINE_WIDTH_CSS_PX;

/** Whether only the left and the right edge of the bar can have moved. */
function isSameHeight(left: BarPlace, right: BarPlace): boolean {
  return left.range.min === right.range.min && left.range.max === right.range.max && hasSideLines(left) === hasSideLines(right) &&
    (['bottom', 'pixelRatio', 'plotBottom', 'plotTop', 'top'] as const).every((key) => left[key] === right[key]);
}

function moveBar(stack: BinStack, last: StackPixels, place: BarPlace): StackPixels {
  const { width, x } = place;
  if (last.place.x === x && last.place.width === width) return last;
  const { barCount, rects, sideLineCount } = last;
  for (let index = 0; index < rects.length / 4; index += 1) {
    const isSideLine = index >= barCount && index < barCount + sideLineCount;
    rects[index * 4] = isSideLine ? x + width - SEPARATOR_LINE_WIDTH_CSS_PX : x;
    if (!isSideLine) rects[index * 4 + 2] = width;
  }
  const moved = { ...last, place };
  known.set(stack, moved);
  return moved;
}

export function unpackColor(packed: number): HistogramRendererColor {
  return [
    ((packed >>> 24) & 0xff) / 255,
    ((packed >>> 16) & 0xff) / 255,
    ((packed >>> 8) & 0xff) / 255,
    (packed & 0xff) / 255,
  ];
}

const LIGHT_SEPARATOR: HistogramRendererColor = [1, 1, 1, 0.42];
const DARK_SEPARATOR: HistogramRendererColor = [0.04, 0.08, 0.12, 0.26];

export function createSeparatorColor(color: HistogramRendererColor): HistogramRendererColor {
  const luminance = color[0] * 0.2126 + color[1] * 0.7152 + color[2] * 0.0722;
  return luminance < 0.45 ? LIGHT_SEPARATOR : DARK_SEPARATOR;
}
