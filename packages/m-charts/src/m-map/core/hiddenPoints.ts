import { createKernelMemory } from '../../plot-engine/core/rowKernels.js';
import { countWorkers, runOnWorkers } from '../../plot-engine/core/rowKernelThreads.js';
import { HIDDEN_BOXES, HIDDEN_ROWS, LINES_AT, TESTED_BOXES } from '../../plot-engine/core/hideSource.js';
import { isPolar, toFlat } from './mercator.js';

export { TESTED_BOXES };
/** Of a box with rows that are far apart. */
export const NO_BOUNDS = [0xffff_ffff, 0, 0xffff_ffff, 0];
const GROUP = 64;
/** What a pixel needs until nothing shows behind it. */
const FULL = 250;
/** Nobody sees what is behind marks that let less than this part of the light through. */
const VISIBLE_SHARE = 1 / 512;
/** Kernels read 16 bytes at once. */
const SPARE = 16;

/** What a view needs, in the layout of `hide.rs`. */
const SHAPES_AT = LINES_AT / 4 + 6;
const LAYERS_AT = (SHAPES_AT + 3 * 8) * 4;
const VIEW_BYTES = LAYERS_AT + 256;
/** Five pointers and the number of boxes. */
const JOB_WORDS = 6;

/** With fewer rows, this thread is done before the other ones wake up. */
const MIN_WORKER_ROWS = 2 ** 13;
/** Threads share the lines of a view in bands. More bands than threads, since a few of them can have most of the marks. */
const BANDS_PER_WORKER = 3;
/** Lower ones would share too many marks. */
const MIN_BAND_LINES = 24;
/** Boxes and rows for all threads at once. */
const SHARED_BOXES = 2 ** 16;
const SHARED_ROWS = 2 ** 20;

/** Where the marks of a layer are and what they have in common. */
export interface HiddenView {
  /** By shape and as a share of the radius: what a mark covers in every direction. */
  readonly covers: readonly number[];
  /** How far the pixels in there are from an edge or a seam at least. */
  readonly depths: readonly number[];
  readonly haloPx: number;
  /** From steps around the origin to pixels: X, Y and W for X, for Y and for the origin. The pixels start `room` before the view. */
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
  /** A multiple of 32. */
  readonly columns: number;
  readonly lines: number;
  /** Pixels before the view in both directions. */
  readonly room: number;
}

/** Memory for one picture, and what finds the marks that others hide in it. */
export interface HiddenPoints extends Area {
  /** Boxes and rows that `hide` can go through at once. */
  readonly maxBoxes: number;
  readonly maxRows: number;
  /** Smallest X, largest X, smallest Y and largest Y of the boxes from the front to the back, or `NO_BOUNDS`. */
  readonly bounds: Uint32Array;
  /** Rows of each box that take part. */
  readonly counts: Uint8Array;
  /** Zero where nothing more shows, one line of pixels after the other. */
  readonly left: Uint8Array;
  /** Color and style of the rows that take part, one box after the other. Later rows of a box are in front. */
  readonly looks: Uint32Array;
  /** X and Y of the same rows. */
  readonly places: Uint32Array;
  /** One bit for each of up to `TESTED_BOXES` boxes with these bounds, set where something still shows. The next call uses the same memory. */
  findOpen(bounds: Uint32Array): Uint32Array;
  /** One bit for each row that takes part, set when its mark shows. The next call uses the same memory. */
  hide(boxCount: number, rowCount: number): Generator<undefined, Uint32Array>;
  /** The next picture can have the memory. */
  release(): void;
  /** For the marks from now on, which are behind the ones before. */
  setView(view: HiddenView): void;
}

type Words = Pick<HiddenPoints, 'bounds' | 'counts' | 'looks' | 'places'> & { readonly found: Uint32Array };

/** Memory that all threads see. */
interface SharedWords extends Words {
  /** The first row of each box. */
  readonly starts: Uint32Array;
}

/** `room` is at least two pixels more than twice what the largest mark can reach. */
export function createHiddenPoints(widthPx: number, heightPx: number, room: number, hasKernels = true): HiddenPoints {
  const area = { columns: Math.ceil((widthPx + 2 * room) / 32) * 32, lines: heightPx + 2 * room, room };
  const { columns, lines } = area;
  const sizes = {
    view: VIEW_BYTES, job: JOB_WORDS * 4, bounds: HIDDEN_BOXES * 16, counts: HIDDEN_BOXES, places: HIDDEN_ROWS * 8, looks: HIDDEN_ROWS * 8, found: HIDDEN_ROWS / 8,
    open: TESTED_BOXES / 8, tested: TESTED_BOXES * 16, left: columns * lines + SPARE,
  };
  let end = 0;
  const at = Object.fromEntries(Object.entries(sizes).map(([name, size]) => {
    const start = end;
    end += Math.ceil(size / 16) * 16;
    return [name, start];
  })) as Record<keyof typeof sizes, number>;
  const memory = hasKernels ? createKernelMemory(end) : null;
  const { base, buffer } = memory ?? { base: 0, buffer: new ArrayBuffer(end) };
  const getWords = (name: keyof typeof sizes) => new Uint32Array(buffer, base + at[name], sizes[name] / 4);
  const own: Words = {
    bounds: getWords('bounds'), counts: new Uint8Array(buffer, base + at.counts, sizes.counts), found: getWords('found'), looks: getWords('looks'), places: getWords('places'),
  };
  const [open, tested] = [getWords('open'), getWords('tested')];
  const left = new Uint8Array(buffer, base + at.left, columns * lines);
  // Nobody sees the pixels around the view.
  for (let line = room; line < room + heightPx; line += 1) left.fill(FULL, line * columns + room, line * columns + room + widthPx);
  const alone = { ...own, ...area, left, maxBoxes: HIDDEN_BOXES, maxRows: HIDDEN_ROWS, release: () => {} };
  if (memory === null) {
    const plain = new PlainPoints(area, own, left);
    return {
      ...alone,
      findOpen: (bounds) => plain.findOpen(bounds, open),
      * hide(boxCount, rowCount) {
        yield;
        return plain.hide(boxCount, rowCount);
      },
      setView: (view) => { plain.view = view; },
    };
  }

  const kernels = memory.exports as unknown as {
    find_open(view: number, left: number, bounds: number, count: number, open: number): void;
    hide(view: number, left: number, job: number): void;
  };
  const view = new Uint8Array(buffer, base + at.view, VIEW_BYTES);
  const job = getWords('job');
  job.set([at.bounds, at.counts, at.places, at.looks, at.found].map((place) => base + place));
  const hide = (boxCount: number) => {
    job[JOB_WORDS - 1] = boxCount;
    kernels.hide(base + at.view, base + at.left, base + at.job);
  };
  const functions = {
    findOpen(bounds: Uint32Array) {
      tested.set(bounds);
      kernels.find_open(base + at.view, base + at.left, base + at.tested, bounds.length / 4, base + at.open);
      return open;
    },
    setView: (next: HiddenView) => { writeView(area, next, buffer, base + at.view); },
  };
  const workerCount = countWorkers();
  const shared = workerCount === 0 ? null : openSharedWords();
  if (shared === null) {
    return {
      ...alone, ...functions,
      * hide(boxCount) {
        yield;
        hide(boxCount);
        return own.found;
      },
    };
  }

  const bandCount = Math.max(1, Math.min(workerCount * BANDS_PER_WORKER, Math.floor(heightPx / MIN_BAND_LINES)));
  const step = {
    ...shared, at, bands: Array.from({ length: bandCount + 1 }, (_, band) => room + Math.floor(heightPx * band / bandCount)), chunkRows: 1, columns, count: bandCount,
    left: createShared(left), order: Array.from({ length: bandCount }, (_, band) => band), phase: 'hide',
    /** Milliseconds for each band the last time. */
    times: new Float32Array(new SharedArrayBuffer(bandCount * 4)), view: createShared(view),
  };
  /** Whether the threads have the pixels of this one. */
  let isCurrent = true;
  let isBusy = false;
  return {
    ...alone, ...shared, ...functions, maxBoxes: SHARED_BOXES, maxRows: SHARED_ROWS,
    * hide(boxCount, rowCount) {
      const { bounds, counts, found, looks, places, starts } = shared;
      found.fill(0, 0, Math.ceil(rowCount / 32));
      if (rowCount >= MIN_WORKER_ROWS) {
        for (let box = 0, start = 0; box < boxCount; box += 1) {
          starts[box] = start;
          start += counts[box]!;
        }
        step.view.set(view);
        if (!isCurrent) step.left.set(left);
        // The one with the most work should not be the last one.
        step.order.sort((left, right) => step.times[right]! - step.times[left]!);
        isBusy = true;
        const isDone = yield* runOnWorkers({ ...step, boxCount }, bandCount);
        isBusy = false;
        if (isDone) {
          isCurrent = true;
          left.set(step.left);
          return found;
        }
        found.fill(0, 0, Math.ceil(rowCount / 32));
      }
      isCurrent = false;
      for (let box = 0, row = 0; box < boxCount;) {
        const [firstBox, firstRow] = [box, row];
        while (box < boxCount && box - firstBox < HIDDEN_BOXES && row - firstRow + counts[box]! <= HIDDEN_ROWS) {
          row += counts[box]!;
          box += 1;
        }
        own.bounds.set(bounds.subarray(firstBox * 4, box * 4));
        own.counts.set(counts.subarray(firstBox, box));
        own.looks.set(looks.subarray(firstRow * 2, row * 2));
        own.places.set(places.subarray(firstRow * 2, row * 2));
        hide(box - firstBox);
        for (let index = 0; index < row - firstRow; index += 1) {
          if ((own.found[index >>> 5]! >>> (index & 31) & 1) === 1) found[(firstRow + index) >>> 5]! |= 1 << (firstRow + index & 31);
        }
        yield;
      }
      return found;
    },
    release() {
      // Threads can still write.
      if (!isBusy) spareWords = shared;
    },
  };
}

/** Browsers give shared memory back late, so the next picture gets the one of the last. */
let spareWords: SharedWords | null = null;

/** Null when there is no room for it. */
function openSharedWords(): SharedWords | null {
  const words = spareWords;
  spareWords = null;
  if (words !== null) return words;
  try {
    const create = (length: number) => new Uint32Array(new SharedArrayBuffer(length * 4));
    return {
      bounds: create(SHARED_BOXES * 4), counts: new Uint8Array(new SharedArrayBuffer(SHARED_BOXES)), found: create(SHARED_ROWS / 32), looks: create(SHARED_ROWS * 2),
      places: create(SHARED_ROWS * 2), starts: create(SHARED_BOXES),
    };
  } catch {
    return null;
  }
}

function createShared(bytes: Uint8Array): Uint8Array {
  const shared = new Uint8Array(new SharedArrayBuffer(bytes.length));
  shared.set(bytes);
  return shared;
}

function writeView(
  { columns, lines }: Area, { covers, depths, haloPx, matrix, near, opacity, originX, originY, reach, reaches, stepPx }: HiddenView, buffer: ArrayBuffer, at: number,
): void {
  new Float64Array(buffer, at, 10).set([...matrix, near]);
  new Uint32Array(buffer, at + 80, 6).set([originX, originY, columns, lines, 0, lines]);
  const floats = new Float32Array(buffer, at, LAYERS_AT / 4);
  floats.set([reach, stepPx, haloPx, opacity], 26);
  [covers, depths, reaches].forEach((shares, index) => floats.set(shares, SHAPES_AT + index * 8));
  new Uint8Array(buffer, at + LAYERS_AT, 256).set(Uint8Array.from({ length: 256 }, (_, byte) => getLayer(byte, opacity)));
}

/** What a mark takes from the pixels that it covers, by the byte of its opacity. */
const getLayer = (byte: number, opacity: number): number =>
  Math.min(FULL, Math.floor(Math.log(1 - Math.min(1, byte / 255 * opacity)) / Math.log(VISIBLE_SHARE) * FULL));

/** First and last column, first and last line. */
type Place = readonly [number, number, number, number];

/** The same without WebAssembly. */
class PlainPoints {
  view!: HiddenView;

  constructor(private readonly area: Area, private readonly words: Words, private readonly left: Uint8Array) {}

  findOpen(bounds: Uint32Array, open: Uint32Array): Uint32Array {
    const group = new Uint32Array(4);
    open.fill(0);
    for (let from = 0; from < bounds.length; from += GROUP * 4) {
      const to = Math.min(bounds.length, from + GROUP * 4);
      group.set(NO_BOUNDS);
      for (let at = from; at < to; at += 4) {
        for (let side = 0; side < 4; side += 2) {
          group[side] = Math.min(group[side]!, bounds[at + side]!);
          group[side + 1] = Math.max(group[side + 1]!, bounds[at + side + 1]!);
        }
      }
      if (!this.isOpen(group, 0)) continue;
      for (let at = from; at < to; at += 4) if (this.isOpen(bounds, at)) open[at >>> 7]! |= 1 << (at >>> 2 & 31);
    }
    return open;
  }

  hide(boxCount: number, rowCount: number): Uint32Array {
    const { counts, found } = this.words;
    found.fill(0, 0, Math.ceil(rowCount / 32));
    for (let box = 0, start = 0; box < boxCount; box += 1) {
      this.hideRows(box, start, start + counts[box]!);
      start += counts[box]!;
    }
    return found;
  }

  private hideRows(box: number, start: number, end: number): void {
    const { area: { columns, lines }, left, view, words: { bounds, found, looks, places } } = this;
    const { covers, depths, haloPx, matrix: m, near, opacity: allOpacity, originX, originY, reach, reaches, stepPx } = view;
    const low = fround(reach) + 1;
    for (let mark = end - 1; mark >= start; mark -= 1) {
      // The marks of a small box soon hide all the others in there.
      if ((end - 1 - mark) % 8 === 0 && !this.isOpen(bounds, box * 4)) break;
      const px = (places[mark * 2]! - originX) | 0;
      const py = toFlat(places[mark * 2 + 1]!) - originY;
      const w = m[2]! * px + m[5]! * py + m[8]!;
      const column = (m[0]! * px + m[3]! * py + m[6]!) / w;
      const line = (m[1]! * px + m[4]! * py + m[7]!) / w;
      const byte = looks[mark * 2]! >>> 24;
      if (w < near || !(column >= low && column < columns - low && line >= low && line < lines - low) || byte === 0) continue;
      const [x, y] = [fround(column), fround(line)];
      const style = looks[mark * 2 + 1]!;
      const radius = fround(Math.max(fround((style & 4095) * fround(stepPx)), 1) + fround(haloPx));
      const shape = style >>> 12 & 7;
      if (!this.isVisible([x, x, y, y], fround(fround(radius * fround(reaches[shape]!)) + 0.5))) continue;
      found[mark >>> 5]! |= 1 << (mark & 31);
      const covered = fround(fround(radius * fround(covers[shape]!)) + 0.5);
      const most = Math.min(1, fround(fround(radius * fround(depths[shape]!)) + 0.5));
      const opacity = fround(fround(byte / fround(255)) * fround(allOpacity));
      const full = getLayer(byte, allOpacity);
      this.visitLines([x, x, y, y], covered, (at, height, first, last) => {
        const [from, to] = [Math.floor(first), Math.floor(fround(last + 0.5))];
        const square = fround(height * height);
        for (let column = from; column < to; column += 1) {
          // The kernel adds up to 15 to the first way of 16.
          const lane = (column - from) & 15;
          const way = fround(fround(fround(fround(column - lane + 0.5) - x) + (lane & 12)) + (lane & 3));
          const share = Math.min(most, Math.max(0, fround(covered - fround(Math.sqrt(fround(fround(way * way) + square))))));
          if (share === 0) continue;
          const alpha = fround(share * opacity);
          const alphas = fround(alpha * alpha);
          const depth = fround(fround(alpha + fround(alphas * 0.5)) + fround(fround(alphas * alpha) * fround(1 / 3)));
          const own = share >= 1 ? full : Math.floor(fround(depth * DEPTH_PER_LOG));
          left[at + column] = Math.max(0, left[at + column]! - own);
        }
        return false;
      });
    }
  }

  /** Whether a mark with a position in these bounds can show. */
  private isOpen(bounds: Uint32Array, at: number): boolean {
    const { area: { columns, lines }, view: { matrix: m, near, originX, originY } } = this;
    if (bounds[at + 2]! > bounds[at + 3]!) return true;
    const reach = fround(this.view.reach);
    const low = reach + 1;
    const everything: Place = [fround(low), fround(columns - low), fround(low), fround(lines - low)];
    const [minX, maxX] = [(bounds[at]! - originX) | 0, (bounds[at + 1]! - originX) | 0];
    const [minY, maxY] = [bounds[at + 2]!, bounds[at + 3]!];
    if (maxX < minX || isPolar(minY) || isPolar(maxY)) return this.isVisible(everything, reach);
    let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const y of [minY - originY, maxY - originY]) {
      for (const x of [minX, maxX]) {
        const w = m[2]! * x + m[5]! * y + m[8]!;
        if (w < near) return this.isVisible(everything, reach);
        const column = (m[0]! * x + m[3]! * y + m[6]!) / w;
        const line = (m[1]! * x + m[4]! * y + m[7]!) / w;
        left = Math.min(left, column);
        right = Math.max(right, column);
        top = Math.min(top, line);
        bottom = Math.max(bottom, line);
      }
    }
    // Marks further out do not reach the view.
    [left, right] = [Math.max(low, left), Math.min(columns - low, right)];
    [top, bottom] = [Math.max(low, top), Math.min(lines - low, bottom)];
    return left <= right && top <= bottom && this.isVisible([fround(left), fround(right), fround(top), fround(bottom)], reach);
  }

  /** Whether something still shows this close to a place. */
  private isVisible(place: Place, radius: number): boolean {
    let isVisible = false;
    this.visitLines(place, radius, (start, _, first, last) => {
      const to = Math.floor(fround(last + 0.5));
      for (let at = Math.ceil(fround(first - 0.5)); at < to; at += 1) isVisible ||= this.left[start + at] !== 0;
      return isVisible;
    });
    return isVisible;
  }

  /** Lines with a pixel whose middle is this close to a place, and how far that goes to each side, until `visit` returns true. */
  private visitLines([left, right, top, bottom]: Place, radius: number, visit: (start: number, height: number, first: number, last: number) => boolean): void {
    const end = Math.floor(fround(fround(bottom + radius) + 0.5));
    for (let line = Math.ceil(fround(fround(top - radius) - 0.5)); line < end; line += 1) {
      const height = fround(line + 0.5 - Math.min(Math.max(line + 0.5, top), bottom));
      const way = fround(Math.sqrt(Math.max(0, fround(fround(radius * radius) - fround(height * height)))));
      if (visit(line * this.area.columns, height, fround(left - way), fround(right + way))) return;
    }
  }
}

/** The kernels work with 32-bit floats here. */
const { fround } = Math;
const DEPTH_PER_LOG = fround(FULL / fround(6.238_325));
