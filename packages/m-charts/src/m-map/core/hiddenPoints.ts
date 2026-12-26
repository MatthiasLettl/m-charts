import { createKernelMemory } from '../../plot-engine/core/rowKernels.js';
import { BLOCK_ROWS } from './buffers.js';
import { isPolar, WORLD_UNITS } from './mercator.js';

/** Boxes with the bounds of `BLOCK_ROWS` rows that `findBoxes` can look at together. */
export const MAX_BOXES = 1024;
/** Boxes with rows that `findRows` can look at. */
export const MAX_OPEN_BOXES = 512;
const MAX_ROWS = MAX_OPEN_BOXES * BLOCK_ROWS;
const GROUP = 64;
/** Pixels to each side of a tile. */
const TILE = 8;
const MAX_TILES = 24;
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

export interface HiddenView {
  readonly columns: number;
  /** By shape and as a share of the radius: what a mark covers in every direction. */
  readonly covers: readonly number[];
  /** How far the pixels in there are from an edge or a seam at least. */
  readonly depths: readonly number[];
  readonly haloPx: number;
  readonly lines: number;
  /** From steps around the origin to pixels: X, Y and W for X, for Y and for the origin. */
  readonly matrix: readonly number[];
  readonly near: number;
  /** Of all marks, besides their own opacities. */
  readonly opacity: number;
  readonly originX: number;
  readonly originY: number;
  /** Pixels that the largest mark can reach. */
  readonly reach: number;
  /** How far a mark reaches, by shape. */
  readonly reaches: readonly number[];
  /** Pixels per step of a radius. */
  readonly stepPx: number;
}

/** Memory for one view, and what finds the marks that others hide in it. */
export interface HiddenPoints {
  /** Smallest X, largest X, smallest Y and largest Y of up to `MAX_BOXES` boxes. */
  readonly bounds: Uint32Array;
  /** Numbers of the boxes that `findRows` looks at. */
  readonly boxes: Uint32Array;
  /** Color and style of each mark. */
  readonly looks: Uint32Array;
  /** X and Y of the rows in each box. */
  readonly places: Uint32Array;
  /** Results of `findRows`, as the box times `BLOCK_ROWS` and the row in it. */
  readonly rows: Uint32Array;
  /** Two words for each box with a bit for each row that takes part. */
  readonly shown: Uint32Array;
  /** Results of `hide`. */
  readonly visible: Uint32Array;
  /** Lists the boxes with a row that can show. The first one has the number `first`. */
  findBoxes(count: number, first: number): number;
  /** Lists the rows of the first `count` boxes that can show, from the last to the first. */
  findRows(count: number): number;
  /** Looks again which tiles still show something behind them. */
  findTiles(): void;
  /** Goes through the rows of `findRows` from the front to the back, and lists the ones that show. */
  hide(count: number): number;
}

interface HideKernels {
  find_boxes(view: number, tiles: number, bounds: number, count: number, first: number, out: number): number;
  find_rows(view: number, tiles: number, places: number, shown: number, count: number, out: number, pixels: number): number;
  find_tiles(view: number, left: number, tiles: number): void;
  hide(view: number, left: number, pixels: number, looks: number, count: number, out: number): number;
}

/** Room around the view so that every mark in it has all of its pixels, and whole tiles. */
export function getRoomySize(widthPx: number, heightPx: number, reach: number): { readonly columns: number; readonly lines: number } {
  return { columns: Math.ceil((widthPx + 4 * reach) / (2 * TILE)) * 2 * TILE, lines: Math.ceil((heightPx + 4 * reach) / TILE) * TILE };
}

/** `widthPx` and `heightPx` are the size of the view without the room around it. */
export function createHiddenPoints(view: HiddenView, widthPx: number, heightPx: number, hasKernels = true): HiddenPoints {
  const { columns, lines, reach } = view;
  const sizes = {
    view: VIEW_BYTES, left: columns * lines + SPARE, tiles: columns * lines / TILE ** 2 + SPARE, bounds: MAX_BOXES * 16, boxes: MAX_BOXES * 4,
    places: MAX_ROWS * 8, shown: MAX_OPEN_BOXES * 8, rows: MAX_ROWS * 4, pixels: MAX_ROWS * 8, looks: MAX_ROWS * 8, visible: MAX_ROWS * 4,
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
  const words = (name: 'bounds' | 'boxes' | 'looks' | 'places' | 'rows' | 'shown' | 'visible') => new Uint32Array(buffer, at[name], sizes[name] / 4);
  const left = new Uint8Array(buffer, at.left, columns * lines);
  // Nobody sees the pixels around the view.
  for (let line = 2 * reach; line < 2 * reach + heightPx; line += 1) left.fill(FULL, line * columns + 2 * reach, line * columns + 2 * reach + widthPx);
  const views = {
    bounds: words('bounds'), boxes: words('boxes'), looks: words('looks'), places: words('places'), rows: words('rows'), shown: words('shown'),
    visible: words('visible'),
  };
  if (memory === null) {
    const plain = new PlainPoints(view, { ...views, left, pixels: new Float32Array(buffer, at.pixels, MAX_ROWS * 2), tiles: new Uint8Array(buffer, at.tiles, columns * lines / TILE ** 2) });
    return Object.assign(plain, views);
  }
  writeView(view, buffer, at.view);
  const kernels = memory.exports as unknown as HideKernels;
  return {
    ...views,
    findBoxes: (count, first) => kernels.find_boxes(at.view, at.tiles, at.bounds, count, first, at.boxes),
    findRows: (count) => kernels.find_rows(at.view, at.tiles, at.places, at.shown, count, at.rows, at.pixels),
    findTiles: () => { kernels.find_tiles(at.view, at.left, at.tiles); },
    hide: (count) => kernels.hide(at.view, at.left, at.pixels, at.looks, count, at.visible),
  };
}

function writeView(view: HiddenView, buffer: ArrayBuffer, at: number): void {
  const { columns, covers, depths, haloPx, lines, matrix, near, opacity, originX, originY, reach, reaches, stepPx } = view;
  new Float64Array(buffer, at, 10).set([...matrix, near]);
  new Uint32Array(buffer, at + 80, 5).set([originX, originY, columns, lines, reach]);
  const floats = new Float32Array(buffer, at, LAYERS_AT / 4);
  floats.set([stepPx, haloPx, opacity], 25);
  [covers, depths, reaches].forEach((shares, index) => floats.set(shares, SHAPES_AT + index * 8));
  new Uint8Array(buffer, at + LAYERS_AT, 256).set(createLayers(opacity));
}

/** What a mark takes from the pixels that it covers, by the byte of its opacity. */
const createLayers = (opacity: number): Uint8Array => Uint8Array.from({ length: 256 }, (_, byte) =>
  Math.min(FULL, Math.floor(Math.log(1 - Math.min(1, byte / 255 * opacity)) / Math.log(VISIBLE_SHARE) * FULL)));

interface PlainMemory extends Pick<HiddenPoints, 'bounds' | 'boxes' | 'looks' | 'places' | 'rows' | 'shown' | 'visible'> {
  readonly left: Uint8Array;
  readonly pixels: Float32Array;
  readonly tiles: Uint8Array;
}

/** The same without WebAssembly. */
class PlainPoints {
  private readonly layers: Uint8Array;

  constructor(private readonly view: HiddenView, private readonly memory: PlainMemory) {
    this.layers = createLayers(view.opacity);
  }

  findTiles(): void {
    const { memory: { left, tiles }, view: { columns, lines } } = this;
    tiles.fill(0);
    for (let line = 0; line < lines; line += 1) {
      const row = Math.floor(line / TILE) * columns / TILE;
      for (let column = 0; column < columns; column += 1) if (left[line * columns + column] !== 0) tiles[row + (column >>> 3)] = 1;
    }
  }

  findBoxes(count: number, first: number): number {
    const { memory: { bounds, boxes } } = this;
    const group = new Uint32Array(4);
    let found = 0;
    for (let from = 0; from < count; from += GROUP) {
      const end = Math.min(count, from + GROUP);
      group.set([0xffff_ffff, 0, 0xffff_ffff, 0]);
      for (let at = from * 4; at < end * 4; at += 4) {
        for (let side = 0; side < 4; side += 2) {
          group[side] = Math.min(group[side]!, bounds[at + side]!);
          group[side + 1] = Math.max(group[side + 1]!, bounds[at + side + 1]!);
        }
      }
      if (!this.isOpen(group, 0)) continue;
      for (let box = from; box < end; box += 1) if (this.isOpen(bounds, box * 4)) boxes[found++] = first + box;
    }
    return found;
  }

  findRows(count: number): number {
    const { memory: { pixels, places, rows, shown }, view: { columns, lines, matrix: m, near, originX, originY, reach } } = this;
    let found = 0;
    for (let index = count * BLOCK_ROWS - 1; index >= 0; index -= 1) {
      if ((shown[index >>> 5]! >>> (index & 31) & 1) === 0) continue;
      const x = (places[index * 2]! - originX) | 0;
      const y = toFlat(places[index * 2 + 1]!) - originY;
      const w = m[2]! * x + m[5]! * y + m[8]!;
      const column = (m[0]! * x + m[3]! * y + m[6]!) / w;
      const line = (m[1]! * x + m[4]! * y + m[7]!) / w;
      if (w < near || !(column >= reach && column < columns - reach && line >= reach && line < lines - reach)) continue;
      if (!this.isNear(column | 0, column | 0, line | 0, line | 0)) continue;
      rows[found] = index;
      pixels[found * 2] = column;
      pixels[found * 2 + 1] = line;
      found += 1;
    }
    return found;
  }

  hide(count: number): number {
    const { layers, memory: { left, looks, pixels, visible }, view: { covers, depths, haloPx, opacity: allOpacity, reaches, stepPx } } = this;
    let found = 0;
    for (let mark = 0; mark < count; mark += 1) {
      const [x, y] = [pixels[mark * 2]!, pixels[mark * 2 + 1]!];
      const style = looks[mark * 2 + 1]!;
      const byte = looks[mark * 2]! >>> 24;
      const radius = fround(Math.max(fround((style & 4095) * fround(stepPx)), 1) + fround(haloPx));
      const shape = style >>> 12 & 7;
      if (byte === 0) continue;
      let isVisible = false;
      this.visitLines(x, y, fround(fround(radius * fround(reaches[shape]!)) + 0.5), (start, _, first, last) => {
        const to = Math.floor(fround(last + 0.5));
        for (let column = Math.ceil(fround(first - 0.5)); column < to; column += 1) isVisible ||= left[start + column] !== 0;
        return isVisible;
      });
      if (!isVisible) continue;
      visible[found++] = mark;
      const end = fround(fround(radius * fround(covers[shape]!)) + 0.5);
      const most = Math.min(1, fround(fround(radius * fround(depths[shape]!)) + 0.5));
      const opacity = fround(fround(byte / fround(255)) * fround(allOpacity));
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
          const own = share >= 1 ? layers[byte]! : Math.floor(fround(depth * DEPTH_PER_LOG));
          left[start + column] = Math.max(0, left[start + column]! - own);
        }
        return false;
      });
    }
    return found;
  }

  /** Whether a row with a position in these bounds can show. */
  private isOpen(bounds: Uint32Array, at: number): boolean {
    const { columns, lines, matrix: m, near, originX, originY, reach } = this.view;
    const [minX, maxX] = [(bounds[at]! - originX) | 0, (bounds[at + 1]! - originX) | 0];
    const [minY, maxY] = [bounds[at + 2]!, bounds[at + 3]!];
    if (maxX < minX || isPolar(minY) || isPolar(maxY)) return true;
    let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const y of [minY - originY, maxY - originY]) {
      for (const x of [minX, maxX]) {
        const w = m[2]! * x + m[5]! * y + m[8]!;
        if (w < near) return true;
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
    if (left > right || top > bottom) return false;
    return right - left > MAX_TILES * TILE || bottom - top > MAX_TILES * TILE || this.isNear(left, right, top, bottom);
  }

  /** Whether a mark in these pixels can show. */
  private isNear(left: number, right: number, top: number, bottom: number): boolean {
    const { memory: { tiles }, view: { columns, reach } } = this;
    for (let line = (top - reach) >>> 3; line <= (bottom + reach) >>> 3; line += 1) {
      const start = line * columns / TILE;
      for (let tile = start + ((left - reach) >>> 3); tile <= start + ((right + reach) >>> 3); tile += 1) if (tiles[tile] !== 0) return true;
    }
    return false;
  }

  /** Lines with a pixel whose middle is this close to a mark, and the way to each side of the mark, until `visit` returns true. */
  private visitLines(x: number, y: number, radius: number, visit: (start: number, height: number, first: number, last: number) => boolean): void {
    const { columns } = this.view;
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
