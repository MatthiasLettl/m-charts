import { createKernelMemory } from '../../plot-engine/core/rowKernels.js';
import { BLOCK_ROWS } from './buffers.js';
import { isPolar, WORLD_UNITS } from './mercator.js';

/** Boxes of `BLOCK_ROWS` rows that one call can go through. */
export const MAX_BOXES = 512;
const MAX_ROWS = MAX_BOXES * BLOCK_ROWS;
const GROUP = 64;
/** What a pixel needs until nothing shows behind it. */
const FULL = 250;
/** Nobody sees what is behind marks that let less than this part of the light through. */
const VISIBLE_SHARE = 1 / 512;
/** Kernels read 16 bytes at once. */
const SPARE = 16;

/** What a view needs, in the layout of `hide.rs`. */
const SHAPES_AT = 28;
const LAYERS_AT = (SHAPES_AT + 3 * 8) * 4;
const VIEW_BYTES = LAYERS_AT + 256;
/** Six pointers and two numbers. */
const JOB_WORDS = 8;

/** Where the marks of a layer are and what they have in common. */
export interface HiddenView {
  /** By shape and as a share of the radius: what a mark covers in every direction. */
  readonly covers: readonly number[];
  /** How far the pixels in there are from an edge or a seam at least. */
  readonly depths: readonly number[];
  readonly haloPx: number;
  /** From steps around the origin to pixels: X, Y and W for X, for Y and for the origin. The pixels start `2 * reach` before the view. */
  readonly matrix: readonly number[];
  readonly near: number;
  /** Of all marks, besides their own opacities. */
  readonly opacity: number;
  readonly originX: number;
  readonly originY: number;
  /** Pixels that the largest mark can reach. */
  readonly reach: number;
  /** How far a mark reaches, by shape and as a share of the radius. */
  readonly reaches: readonly number[];
  /** Pixels per step of a radius. */
  readonly stepPx: number;
}

/** The pixels of a view with room around it, so that every mark in it has all of its pixels. */
interface Area {
  readonly columns: number;
  readonly lines: number;
}

/** Memory for one picture, and what finds the marks that others hide in it. */
export interface HiddenPoints {
  /** Smallest X, largest X, smallest Y and largest Y of up to `MAX_BOXES` boxes. */
  readonly bounds: Uint32Array;
  /** How many marks show since `start`. */
  readonly foundCount: number;
  /** Colors and styles of these marks, from the front to the back. */
  readonly foundLooks: Uint32Array;
  /** X and Y of the same ones. */
  readonly foundPlaces: Uint32Array;
  /** Color and style of the rows that take part in one box. */
  readonly looks: Uint32Array;
  /** X and Y of the same rows. */
  readonly places: Uint32Array;
  /** Two words for each box with a bit for each row that takes part. */
  readonly shown: Uint32Array;
  /**
   * Goes on until the last box that is left can show something, and returns how many are left. The next call needs the
   * rows of that box, and their number.
   */
  hide(rowCount: number): number;
  /** For the marks from now on, which are behind the ones before. */
  setView(view: HiddenView): void;
  /** Goes to the next boxes, once `bounds` has them. */
  start(count: number): void;
}

type Words = Pick<HiddenPoints, 'bounds' | 'foundLooks' | 'foundPlaces' | 'looks' | 'places' | 'shown'> & {
  /** See `Boxes` in `hide.rs`. */
  readonly job: Uint32Array;
};

/** `reach` is how many pixels the largest mark of all views can reach. */
export function createHiddenPoints(widthPx: number, heightPx: number, reach: number, hasKernels = true): HiddenPoints {
  const area = { columns: widthPx + 4 * reach, lines: heightPx + 4 * reach };
  const { columns, lines } = area;
  const sizes = {
    view: VIEW_BYTES, left: columns * lines + SPARE, job: JOB_WORDS * 4, bounds: MAX_BOXES * 16, shown: MAX_BOXES * 8,
    places: BLOCK_ROWS * 8, looks: BLOCK_ROWS * 8, foundPlaces: MAX_ROWS * 8, foundLooks: MAX_ROWS * 8,
  };
  let end = 0;
  const offsets = Object.fromEntries(Object.entries(sizes).map(([name, size]) => {
    const at = end;
    end += Math.ceil(size / 16) * 16;
    return [name, at];
  })) as Record<keyof typeof sizes, number>;
  const memory = hasKernels ? createKernelMemory(end) : null;
  const { base, buffer } = memory ?? { base: 0, buffer: new ArrayBuffer(end) };
  const at = Object.fromEntries(Object.entries(offsets).map(([name, offset]) => [name, base + offset])) as typeof offsets;
  const words = Object.fromEntries((['bounds', 'foundLooks', 'foundPlaces', 'job', 'looks', 'places', 'shown'] as const)
    .map((name) => [name, new Uint32Array(buffer, at[name], sizes[name] / 4)])) as unknown as Words;
  const left = new Uint8Array(buffer, at.left, columns * lines);
  // Nobody sees the pixels around the view.
  for (let line = 2 * reach; line < 2 * reach + heightPx; line += 1) left.fill(FULL, line * columns + 2 * reach, line * columns + 2 * reach + widthPx);
  const { job } = words;
  const plain = memory === null ? new PlainPoints(area, words, left) : null;
  const kernels = memory?.exports as unknown as { hide(view: number, left: number, job: number, rowCount: number): number };
  job.set([at.bounds, at.shown, at.places, at.looks, at.foundPlaces, at.foundLooks]);
  return {
    ...words,
    get foundCount() { return job[JOB_WORDS - 1]!; },
    hide: (rowCount) => plain?.hide(rowCount) ?? kernels.hide(at.view, at.left, at.job, rowCount),
    setView: (view) => {
      if (plain === null) writeView(area, view, buffer, at.view);
      else plain.view = view;
    },
    start: (count) => { job.set([count, 0], JOB_WORDS - 2); },
  };
}

function writeView(
  { columns, lines }: Area, { covers, depths, haloPx, matrix, near, opacity, originX, originY, reach, reaches, stepPx }: HiddenView, buffer: ArrayBuffer, at: number,
): void {
  new Float64Array(buffer, at, 10).set([...matrix, near]);
  new Uint32Array(buffer, at + 80, 5).set([originX, originY, columns, lines, reach]);
  const floats = new Float32Array(buffer, at, LAYERS_AT / 4);
  floats.set([stepPx, haloPx, opacity], 25);
  [covers, depths, reaches].forEach((shares, index) => floats.set(shares, SHAPES_AT + index * 8));
  new Uint8Array(buffer, at + LAYERS_AT, 256).set(Uint8Array.from({ length: 256 }, (_, byte) => getLayer(byte, opacity)));
}

/** What a mark takes from the pixels that it covers, by the byte of its opacity. */
const getLayer = (byte: number, opacity: number): number =>
  Math.min(FULL, Math.floor(Math.log(1 - Math.min(1, byte / 255 * opacity)) / Math.log(VISIBLE_SHARE) * FULL));

/** The same without WebAssembly. */
class PlainPoints {
  view!: HiddenView;

  constructor(private readonly area: Area, private readonly words: Words, private readonly left: Uint8Array) {}

  hide(rowCount: number): number {
    const { bounds, job, shown } = this.words;
    const group = new Uint32Array(4);
    let count = job[JOB_WORDS - 2]!;
    if (rowCount > 0) {
      this.hideRows(rowCount, count - 1);
      count -= 1;
    }
    for (; count > 0; count -= 1) {
      if (count % GROUP === 0) {
        group.set([0xffff_ffff, 0, 0xffff_ffff, 0]);
        for (let at = (count - GROUP) * 4; at < count * 4; at += 4) {
          for (let side = 0; side < 4; side += 2) {
            group[side] = Math.min(group[side]!, bounds[at + side]!);
            group[side + 1] = Math.max(group[side + 1]!, bounds[at + side + 1]!);
          }
        }
        if (!this.isOpen(group, 0)) {
          count -= GROUP - 1;
          continue;
        }
      }
      if ((shown[count * 2 - 2]! | shown[count * 2 - 1]!) !== 0 && this.isOpen(bounds, count * 4 - 4)) break;
    }
    return job[JOB_WORDS - 2] = count;
  }

  private hideRows(count: number, box: number): void {
    const { area: { columns, lines }, left, view, words: { bounds, foundLooks, foundPlaces, job, looks, places } } = this;
    const { covers, depths, haloPx, matrix: m, near, opacity: allOpacity, originX, originY, reach, reaches, stepPx } = view;
    let found = job[JOB_WORDS - 1]!;
    for (let mark = count - 1; mark >= 0; mark -= 1) {
      // The marks of a small box soon hide all the others in there.
      if (mark % 8 === 7 && !this.isOpen(bounds, box * 4)) break;
      const px = (places[mark * 2]! - originX) | 0;
      const py = toFlat(places[mark * 2 + 1]!) - originY;
      const w = m[2]! * px + m[5]! * py + m[8]!;
      const column = (m[0]! * px + m[3]! * py + m[6]!) / w;
      const line = (m[1]! * px + m[4]! * py + m[7]!) / w;
      const byte = looks[mark * 2]! >>> 24;
      if (w < near || !(column >= reach && column < columns - reach && line >= reach && line < lines - reach) || byte === 0) continue;
      const [x, y] = [fround(column), fround(line)];
      const style = looks[mark * 2 + 1]!;
      const radius = fround(Math.max(fround((style & 4095) * fround(stepPx)), 1) + fround(haloPx));
      const shape = style >>> 12 & 7;
      let isVisible = false;
      this.visitLines(x, y, fround(fround(radius * fround(reaches[shape]!)) + 0.5), (start, _, first, last) => {
        const to = Math.floor(fround(last + 0.5));
        for (let at = Math.ceil(fround(first - 0.5)); at < to; at += 1) isVisible ||= left[start + at] !== 0;
        return isVisible;
      });
      if (!isVisible) continue;
      foundPlaces.set(places.subarray(mark * 2, mark * 2 + 2), found * 2);
      foundLooks.set(looks.subarray(mark * 2, mark * 2 + 2), found * 2);
      found += 1;
      const end = fround(fround(radius * fround(covers[shape]!)) + 0.5);
      const most = Math.min(1, fround(fround(radius * fround(depths[shape]!)) + 0.5));
      const opacity = fround(fround(byte / fround(255)) * fround(allOpacity));
      const full = getLayer(byte, allOpacity);
      this.visitLines(x, y, end, (start, height, first, last) => {
        const [from, to] = [Math.floor(first), Math.floor(fround(last + 0.5))];
        const square = fround(height * height);
        for (let column = from; column < to; column += 1) {
          // The kernel adds up to 15 to the first way of 16.
          const lane = (column - from) & 15;
          const way = fround(fround(fround(fround(column - lane + 0.5) - x) + (lane & 12)) + (lane & 3));
          const share = Math.min(most, Math.max(0, fround(end - fround(Math.sqrt(fround(fround(way * way) + square))))));
          if (share === 0) continue;
          const alpha = fround(share * opacity);
          const alphas = fround(alpha * alpha);
          const depth = fround(fround(alpha + fround(alphas * 0.5)) + fround(fround(alphas * alpha) * fround(1 / 3)));
          const own = share >= 1 ? full : Math.floor(fround(depth * DEPTH_PER_LOG));
          left[start + column] = Math.max(0, left[start + column]! - own);
        }
        return false;
      });
    }
    job[JOB_WORDS - 1] = found;
  }

  /** Whether a mark with a position in these bounds can show. */
  private isOpen(bounds: Uint32Array, at: number): boolean {
    const { area: { columns, lines }, view: { matrix: m, near, originX, originY, reach } } = this;
    const [minX, maxX] = [(bounds[at]! - originX) | 0, (bounds[at + 1]! - originX) | 0];
    const [minY, maxY] = [bounds[at + 2]!, bounds[at + 3]!];
    if (maxX < minX || isPolar(minY) || isPolar(maxY)) return this.hasLight([0, columns - 1, 0, lines - 1]);
    let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const y of [minY - originY, maxY - originY]) {
      for (const x of [minX, maxX]) {
        const w = m[2]! * x + m[5]! * y + m[8]!;
        if (w < near) return this.hasLight([0, columns - 1, 0, lines - 1]);
        const column = (m[0]! * x + m[3]! * y + m[6]!) / w;
        const line = (m[1]! * x + m[4]! * y + m[7]!) / w;
        left = Math.min(left, column);
        right = Math.max(right, column);
        top = Math.min(top, line);
        bottom = Math.max(bottom, line);
      }
    }
    // Marks further out do not reach the view.
    left = Math.floor(Math.max(reach, left));
    right = Math.floor(Math.min(columns - reach - 1, Math.max(0, right)));
    top = Math.floor(Math.max(reach, top));
    bottom = Math.floor(Math.min(lines - reach - 1, Math.max(0, bottom)));
    return left <= right && top <= bottom && this.hasLight([left - reach, right + reach, top - reach, bottom + reach]);
  }

  /** Whether something still shows in these pixels. */
  private hasLight([first, last, top, bottom]: readonly [number, number, number, number]): boolean {
    for (let line = top; line <= bottom; line += 1) {
      const start = line * this.area.columns;
      for (let at = start + first; at <= start + last; at += 1) if (this.left[at] !== 0) return true;
    }
    return false;
  }

  /** Lines with a pixel whose middle is this close to a mark, and the way to each side of the mark, until `visit` returns true. */
  private visitLines(x: number, y: number, radius: number, visit: (start: number, height: number, first: number, last: number) => boolean): void {
    const { columns } = this.area;
    const bottom = Math.floor(fround(fround(y + radius) + 0.5));
    for (let line = Math.ceil(fround(fround(y - radius) - 0.5)); line < bottom; line += 1) {
      const height = fround(fround(line + 0.5) - y);
      const way = fround(Math.sqrt(Math.max(0, fround(fround(radius * radius) - fround(height * height)))));
      if (visit(line * columns, height, fround(x - way), fround(x + way))) return;
    }
  }
}

/** The kernels work with 32-bit floats here. */
const { fround } = Math;
const DEPTH_PER_LOG = fround(FULL / fround(6.238_325));

/** Y on a flat map, which ends before the poles. */
const toFlat = (y: number): number => (!isPolar(y) ? y : y < WORLD_UNITS / 2 ? 0 : WORLD_UNITS);
