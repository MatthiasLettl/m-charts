import { mixBits } from '../../plot-engine/core/mixBits.js';
import { BLOCK_ROWS } from './buffers.js';
import { EARTH_RADIUS_METERS, WORLD_UNITS, type MapPositions } from './mercator.js';

export { BLOCK_ROWS };

/** Bounds of every `BLOCK_ROWS` rows: smallest X, largest X, smallest Y, largest Y. */
export type Blocks = Uint32Array;

/** Blocks with common bounds, so that a search can skip most of them at once. */
const GROUP_BLOCKS = 64;

/** The coarsest sample has every 64th row, or fewer when that would still be too many for a frame. */
const MIN_SAMPLE_STEPS = 6;
const MAX_SAMPLE_ROWS = 400_000;
/** How often the coarsest sample leaves out every second row. */
export const getSampleSteps = (rows: number): number => Math.max(MIN_SAMPLE_STEPS, Math.ceil(Math.log2(rows / MAX_SAMPLE_ROWS)));
/** Bits of a square that choose its part of the first pass. */
const PART_BITS = 11;
const PARTS = 2 ** PART_BITS;
const REST_BITS = 32 - PART_BITS;
const DIGIT = 2048;
const DIGIT_BITS = 11;
/** Rows of one step, less than a millisecond. */
const STEP_ROWS = 131_072;

export interface SampledOrder {
  readonly blocks: Blocks;
  readonly length: number;
  /** The shared memory that `order` and `places` are in. `keepArrays` gives it to the next order when nobody needs this one any more. */
  readonly memory?: Uint32Array;
  /** Rows by position in the order. Has room for as many rows as the positions. */
  readonly order: Uint32Array;
  /** X and Y by position in the order. */
  readonly places: Uint32Array;
  /** Where each finer sample starts. */
  readonly starts: readonly number[];
}

/**
 * Sorts the rows with a position by squares along a Z curve, so that close ones
 * are next to each other, and rows of the same small square stay in the order
 * of the table. Then it puts the coarsest sample first, followed by the rows
 * that each finer one adds. Of every two rows one is part of the next coarser
 * sample. Stops often, so that the page can work in between.
 *
 * The first pass moves the positions together with the rows, so everything
 * after it only touches a small part of the memory at a time.
 */
export function* createSampledOrder(positions: MapPositions): Generator<undefined, SampledOrder> {
  const { count } = positions;
  const range = Float64Array.of(0xffff_ffff, 0, 0xffff_ffff, 0, 0);
  for (let row = 0; row < count; row += STEP_ROWS) {
    measureRange(positions, row, Math.min(count, row + STEP_ROWS), range);
    yield;
  }
  const [minX, maxX, minY, maxY, total] = range as unknown as [number, number, number, number, number];
  const grid: Grid = {
    minX, minY, shiftX: Math.max(0, 16 - Math.clz32(maxX - minX)), shiftY: Math.max(0, 16 - Math.clz32(maxY - minY)),
  };
  const starts = new Uint32Array(PARTS + 1);
  for (let row = 0; row < count; row += STEP_ROWS) {
    countParts(positions, grid, row, Math.min(count, row + STEP_ROWS), starts);
    yield;
  }
  let largest = 0;
  for (let part = 0; part < PARTS; part += 1) {
    largest = Math.max(largest, starts[part + 1]!);
    starts[part + 1]! += starts[part]!;
  }
  const moved: Places = { rows: new Uint32Array(total), x: new Uint32Array(total), y: new Uint32Array(total) };
  const next = starts.slice();
  for (let row = 0; row < count; row += STEP_ROWS) {
    moveToParts(positions, grid, row, Math.min(count, row + STEP_ROWS), next, moved);
    yield;
  }
  const writer = new SampleWriter(total, positions.x.length);
  const sorter = new PartSorter(largest);
  let done = 0;
  for (let part = 0; part < PARTS; part += 1) {
    const [start, end] = [starts[part]!, starts[part + 1]!];
    if (start === end) continue;
    const places = yield* sorter.sort(moved, grid, start, end);
    for (let from = start; from < end; from += STEP_ROWS) {
      const to = Math.min(end, from + STEP_ROWS);
      writer.add(moved, start, places, from, to);
      done += to - from;
      if (done >= STEP_ROWS) {
        done = 0;
        yield;
      }
    }
  }
  return writer.finish();
}

interface Grid {
  readonly minX: number;
  readonly minY: number;
  readonly shiftX: number;
  readonly shiftY: number;
}

/** Rows with their positions. */
interface Places {
  readonly rows: Uint32Array;
  readonly x: Uint32Array;
  readonly y: Uint32Array;
}

/** Whether a row has a bit in a mask. Null means that all of them have one. */
export const hasPosition = (valid: Uint32Array | null, row: number): boolean => valid === null || (valid[row >>> 5]! >>> (row & 31) & 1) === 1;

/** Smallest and largest X and Y, and the number of rows with a position. */
function measureRange({ valid, x, y }: MapPositions, from: number, to: number, range: Float64Array): void {
  let [minX, maxX, minY, maxY, total] = range as unknown as [number, number, number, number, number];
  for (let row = from; row < to; row += 1) {
    if (!hasPosition(valid, row)) continue;
    total += 1;
    const px = x[row]!;
    const py = y[row]!;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  range.set([minX, maxX, minY, maxY, total]);
}

function countParts({ valid, x, y }: MapPositions, { minX, minY, shiftX, shiftY }: Grid, from: number, to: number, starts: Uint32Array): void {
  for (let row = from; row < to; row += 1) {
    if (!hasPosition(valid, row)) continue;
    const square = spread((x[row]! - minX) >>> shiftX) | spread((y[row]! - minY) >>> shiftY) << 1;
    starts[(square >>> REST_BITS) + 1]! += 1;
  }
}

function moveToParts(
  { valid, x, y }: MapPositions, { minX, minY, shiftX, shiftY }: Grid, from: number, to: number, next: Uint32Array, out: Places,
): void {
  const { rows: outRows, x: outX, y: outY } = out;
  for (let row = from; row < to; row += 1) {
    if (!hasPosition(valid, row)) continue;
    const px = x[row]!;
    const py = y[row]!;
    const square = spread((px - minX) >>> shiftX) | spread((py - minY) >>> shiftY) << 1;
    const target = next[square >>> REST_BITS]!++;
    outX[target] = px;
    outY[target] = py;
    outRows[target] = row;
  }
}

/** Sorts one part by the rest of the square, in two passes that keep the order of equal ones. */
class PartSorter {
  private keys: Uint32Array;
  private movedKeys: Uint32Array;
  private movedPlaces: Uint32Array;
  private places: Uint32Array;
  private readonly low = new Uint32Array(DIGIT + 1);
  private readonly high = new Uint32Array(DIGIT + 1);

  constructor(length: number) {
    this.keys = new Uint32Array(length);
    this.movedKeys = new Uint32Array(length);
    this.movedPlaces = new Uint32Array(length);
    this.places = new Uint32Array(length);
  }

  /** Returns places from `start` on in their order. The next call uses the same memory. */
  * sort(from: Places, grid: Grid, start: number, end: number): Generator<undefined, Uint32Array> {
    const count = end - start;
    const { high, low } = this;
    low.fill(0);
    high.fill(0);
    for (const pass of [this.readKeys, this.moveLow, this.moveHigh]) {
      for (let at = 0; at < count; at += STEP_ROWS) {
        pass.call(this, at, Math.min(count, at + STEP_ROWS), from, grid, start);
        if (count > STEP_ROWS) yield;
      }
      if (pass !== this.readKeys) continue;
      for (let digit = 0; digit < DIGIT; digit += 1) {
        low[digit + 1]! += low[digit]!;
        high[digit + 1]! += high[digit]!;
      }
    }
    return this.places;
  }

  private readKeys(from: number, to: number, { x, y }: Places, { minX, minY, shiftX, shiftY }: Grid, start: number): void {
    const { high, keys, low } = this;
    for (let index = from; index < to; index += 1) {
      const square = spread((x[start + index]! - minX) >>> shiftX) | spread((y[start + index]! - minY) >>> shiftY) << 1;
      const key = square & (1 << REST_BITS) - 1;
      keys[index] = key;
      low[(key & DIGIT - 1) + 1]! += 1;
      high[(key >>> DIGIT_BITS) + 1]! += 1;
    }
  }

  private moveLow(from: number, to: number): void {
    const { keys, low, movedKeys, movedPlaces } = this;
    for (let index = from; index < to; index += 1) {
      const key = keys[index]!;
      const target = low[key & DIGIT - 1]!++;
      movedKeys[target] = key;
      movedPlaces[target] = index;
    }
  }

  private moveHigh(from: number, to: number): void {
    const { high, movedKeys, movedPlaces, places } = this;
    for (let index = from; index < to; index += 1) places[high[movedKeys[index]! >>> DIGIT_BITS]!++] = movedPlaces[index]!;
  }
}

/** Puts sorted rows into their samples and measures the blocks of the result. */
class SampleWriter {
  private readonly blocks: Blocks;
  /** Rows of the sorted order that belong together, as every sample has one of every 1, 2, 4, … of them. */
  private readonly chunk: Places;
  private readonly chunkRows: number;
  private index = 0;
  private readonly next: number[];
  private readonly order: Uint32Array;
  private readonly picked: Uint32Array;
  private readonly places: Uint32Array;
  private readonly sizes: readonly number[];
  private readonly steps: number;

  constructor(private readonly total: number, capacity: number) {
    this.steps = getSampleSteps(total);
    const size = this.chunkRows = 2 ** this.steps;
    this.chunk = { rows: new Uint32Array(size), x: new Uint32Array(size), y: new Uint32Array(size) };
    this.picked = new Uint32Array(size);
    this.order = new Uint32Array(capacity);
    this.places = new Uint32Array(total * 2);
    this.blocks = new Uint32Array(Math.ceil(total / BLOCK_ROWS) * 4);
    for (let at = 0; at < this.blocks.length; at += 2) this.blocks[at] = 0xffff_ffff;
    this.sizes = Array.from({ length: this.steps + 2 }, (_, steps) => (steps > this.steps ? 0 : Math.ceil(total / 2 ** steps)));
    this.next = this.sizes.slice(1);
  }

  /** The rows at some places of a part that starts at `start`. */
  add(from: Places, start: number, places: Uint32Array, first: number, end: number): void {
    const { chunk: { rows, x, y }, chunkRows } = this;
    let { index } = this;
    for (let at = first - start; at < end - start; at += 1) {
      const place = start + places[at]!;
      const target = index & chunkRows - 1;
      rows[target] = from.rows[place]!;
      x[target] = from.x[place]!;
      y[target] = from.y[place]!;
      index += 1;
      if (target === chunkRows - 1) this.writeChunk(index / chunkRows - 1);
    }
    this.index = index;
  }

  finish(): SampledOrder {
    const { chunkRows, index, sizes, total } = this;
    for (let position = index - index % chunkRows; position < index; position += 1) {
      let steps = 0;
      for (let place = position; steps < this.steps; steps += 1) {
        const isAlone = (place ^ 1) >= sizes[steps]!;
        if (!isAlone && (place & 1) !== pickOfTwo(place >>> 1)) break;
        place >>>= 1;
      }
      this.write(position % chunkRows, this.next[steps]!++);
    }
    return { blocks: this.blocks, length: total, order: this.order, places: this.places, starts: sizes.slice(0, -1).reverse() };
  }

  private writeChunk(chunk: number): void {
    const { chunkRows, next, picked } = this;
    for (let place = 0; place < chunkRows; place += 1) picked[place] = place;
    for (let steps = 0, pairs = chunkRows / 2; steps < this.steps; steps += 1, pairs /= 2) {
      let target = next[steps]!;
      for (let pair = 0; pair < pairs; pair += 1) {
        const pick = pickOfTwo(chunk * pairs + pair);
        this.write(picked[pair * 2 + 1 - pick]!, target);
        picked[pair] = picked[pair * 2 + pick]!;
        target += 1;
      }
      next[steps] = target;
    }
    this.write(picked[0]!, next[this.steps]!++);
  }

  private write(place: number, target: number): void {
    const { blocks, chunk: { rows, x, y }, order, places } = this;
    order[target] = rows[place]!;
    const px = places[target * 2] = x[place]!;
    const py = places[target * 2 + 1] = y[place]!;
    const at = (target >>> 6) * 4;
    if (px < blocks[at]!) blocks[at] = px;
    if (px > blocks[at + 1]!) blocks[at + 1] = px;
    if (py < blocks[at + 2]!) blocks[at + 2] = py;
    if (py > blocks[at + 3]!) blocks[at + 3] = py;
  }
}

/**
 * A place from 0 to `size - 1` inside of the group of rows with this number. A
 * sample with the same place in every group would miss or only show data that
 * repeats, such as the way back of a path or every second row of a filter.
 */
export function pickInGroup(group: number, size: number): number {
  return Math.floor(mixBits(group) / 2 ** 32 * size);
}

/** The same for groups of two. */
const pickOfTwo = (group: number): number => mixBits(group) >>> 31;

/** Whether a sample of one row of every `size` rows has this one. */
export const isInSample = (row: number, size: number): boolean => size === 1 || row % size === pickInGroup(Math.floor(row / size), size);

/** Puts a zero in front of each of the lower 16 bits. */
function spread(value: number): number {
  let bits = value & 0xffff;
  bits = (bits | bits << 8) & 0x00ff_00ff;
  bits = (bits | bits << 4) & 0x0f0f_0f0f;
  bits = (bits | bits << 2) & 0x3333_3333;
  return (bits | bits << 1) & 0x5555_5555;
}

/** Bounds of the rows by position. */
export function createPlaceBlocks(places: Uint32Array, count: number): Blocks {
  const blocks = new Uint32Array(Math.ceil(count / BLOCK_ROWS) * 4);
  fillPlaceBlocks(blocks, places, 0, count);
  return blocks;
}

/** The same for the blocks between two positions. The first one is the start of a block. */
export function fillPlaceBlocks(blocks: Blocks, places: Uint32Array, from: number, to: number): void {
  for (let start = from; start < to; start += BLOCK_ROWS) {
    const at = start / BLOCK_ROWS * 4;
    let [minX, maxX, minY, maxY] = [0xffff_ffff, 0, 0xffff_ffff, 0];
    const end = Math.min(to, start + BLOCK_ROWS) * 2;
    for (let index = start * 2; index < end; index += 2) {
      const x = places[index]!;
      const y = places[index + 1]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    blocks[at] = minX;
    blocks[at + 1] = maxX;
    blocks[at + 2] = minY;
    blocks[at + 3] = maxY;
  }
}

/** The ends of strokes. */
export interface BlockEnds extends MapPositions {
  readonly isCurved?: boolean;
  /** The length of all strokes in meters, if they are straight and have the same. */
  readonly reach?: number;
}

/** What an order has of the starts of strokes. */
export interface BlockStarts {
  readonly blocks: Blocks;
  readonly order: Uint32Array;
  readonly places: Uint32Array;
}

/** Bounds of strokes, from the blocks of their starts between two positions of the order. Both are the start of a block or the end of all rows. */
export function fillEndBlocks(blocks: Blocks, starts: BlockStarts, ends: BlockEnds, from: number, to: number): void {
  if (ends.reach !== undefined) return widenBlocks(blocks, starts.blocks, ends.reach, from / BLOCK_ROWS * 4, Math.ceil(to / BLOCK_ROWS) * 4);
  const { order, places } = starts;
  for (let start = from; start < to; start += BLOCK_ROWS) {
    const at = start / BLOCK_ROWS * 4;
    let [minX, maxX, minY, maxY] = [starts.blocks[at]!, starts.blocks[at + 1]!, starts.blocks[at + 2]!, starts.blocks[at + 3]!];
    const end = Math.min(to, start + BLOCK_ROWS);
    for (let position = start; position < end; position += 1) {
      const row = order[position]!;
      if (!hasPosition(ends.valid, row)) continue;
      const x = ends.x[row]!;
      const y = ends.y[row]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      const width = Math.abs(places[position * 2]! - x);
      if (width > 0x8000_0000) {
        // The shorter way crosses the antimeridian.
        minX = 0;
        maxX = 0xffff_ffff;
      }
      if (ends.isCurved === true && width > 0x20_0000) {
        // The way over the ground runs closer to a pole than its ends.
        const room = Math.min(width, 0x1_0000_0000 - width) > 0x4000_0000 ? 0xffff_ffff : width / 4;
        minY = Math.max(0, minY - room);
        maxY = Math.min(0xffff_ffff, maxY + room);
      }
    }
    blocks[at] = minX;
    blocks[at + 1] = maxX;
    blocks[at + 2] = minY;
    blocks[at + 3] = maxY;
  }
}

/** A latitude in Mercator radians, just before the edge of the flat map. Closer to a pole a stroke can reach any longitude. */
const POLAR_RADIANS = 3.1;

/** Strokes with a short length go no further than that, so nobody has to look at their ends. */
function widenBlocks(blocks: Blocks, starts: Blocks, meters: number, from: number, to: number): void {
  const angle = Math.max(0, meters) / EARTH_RADIUS_METERS;
  const radians = 2 * Math.PI / WORLD_UNITS;
  for (let at = from; at < to; at += 4) {
    const [minX, maxX, minY, maxY] = [starts[at]!, starts[at + 1]!, starts[at + 2]!, starts[at + 3]!];
    const latitude = Math.max(Math.abs(minY - WORLD_UNITS / 2), Math.abs(maxY - WORLD_UNITS / 2)) * radians;
    // The scale of the map grows towards the poles, also on the way of the stroke.
    const farthest = latitude + 1.5 * angle * Math.cosh(latitude);
    const room = farthest > POLAR_RADIANS ? WORLD_UNITS : 1.01 * angle * Math.cosh(farthest) / radians + 2;
    const isAround = minX < room || maxX + room >= WORLD_UNITS;
    blocks[at] = isAround ? 0 : minX - room;
    blocks[at + 1] = isAround ? 0xffff_ffff : maxX + room;
    blocks[at + 2] = Math.max(0, minY - room);
    blocks[at + 3] = Math.min(0xffff_ffff, maxY + room);
  }
}

/** An area as steps from an origin, see `UnitArea`. */
export interface Area {
  readonly maxX: number;
  readonly maxY: number;
  readonly minX: number;
  readonly minY: number;
}

/** Whether a block can have positions inside of an area. The area may cross the antimeridian. */
export function createBlockTest(blocks: Blocks, area: Area | null, originX: number, originY: number): (block: number) => boolean {
  if (area === null) return (block) => blocks[block * 4]! <= blocks[block * 4 + 1]!;
  const spanX = area.maxX - area.minX;
  const left = originX + area.minX;
  const top = originY + area.minY;
  const bottom = originY + area.maxY;
  const world = 0x1_0000_0000;
  if (spanX >= world) {
    return (block) => blocks[block * 4 + 2]! <= bottom && blocks[block * 4 + 3]! >= top;
  }
  const start = left - Math.floor(left / world) * world;
  const end = start + spanX;
  return (block) => {
    const at = block * 4;
    const minX = blocks[at]!;
    const maxX = blocks[at + 1]!;
    return blocks[at + 2]! <= bottom && blocks[at + 3]! >= top && minX <= maxX &&
      ((minX <= end && maxX >= start) || (minX + world <= end));
  };
}

/** Whether an area contains a block. */
function createInsideTest(blocks: Blocks, area: Area | null, originX: number, originY: number): (block: number) => boolean {
  if (area === null) return () => true;
  const world = 0x1_0000_0000;
  const spanX = area.maxX - area.minX;
  const left = originX + area.minX;
  const top = originY + area.minY;
  const bottom = originY + area.maxY;
  const start = left - Math.floor(left / world) * world;
  const end = start + spanX;
  return (block) => {
    const at = block * 4;
    if (blocks[at + 2]! < top || blocks[at + 3]! > bottom) return false;
    if (spanX >= world) return true;
    const minX = blocks[at]!;
    const maxX = blocks[at + 1]!;
    return (minX >= start && maxX <= end) || (minX + world >= start && maxX + world <= end);
  };
}

const groupsByBlocks = new WeakMap<Blocks, Blocks>();

/** Bounds of every `GROUP_BLOCKS` blocks. Blocks never change. */
function getGroups(blocks: Blocks): Blocks {
  let groups = groupsByBlocks.get(blocks);
  if (groups !== undefined) return groups;
  groups = new Uint32Array(Math.ceil(blocks.length / 4 / GROUP_BLOCKS) * 4);
  for (let group = 0; group < groups.length; group += 4) {
    let [minX, maxX, minY, maxY] = [0xffff_ffff, 0, 0xffff_ffff, 0];
    const end = Math.min(blocks.length, (group + 4) * GROUP_BLOCKS);
    for (let at = group * GROUP_BLOCKS; at < end; at += 4) {
      minX = Math.min(minX, blocks[at]!);
      maxX = Math.max(maxX, blocks[at + 1]!);
      minY = Math.min(minY, blocks[at + 2]!);
      maxY = Math.max(maxY, blocks[at + 3]!);
    }
    groups[group] = minX;
    groups[group + 1] = maxX;
    groups[group + 2] = minY;
    groups[group + 3] = maxY;
  }
  groupsByBlocks.set(blocks, groups);
  return groups;
}

/** The blocks that can have positions inside of an area, as the first one and the one after the last, one after the other. */
export function findBlocks(blocks: Blocks, area: Area | null, originX: number, originY: number): number[] {
  const found: number[] = [];
  const add = (from: number, to: number) => {
    const last = found.length - 1;
    if (last >= 0 && found[last] === from) found[last] = to;
    else found.push(from, to);
  };
  const groups = getGroups(blocks);
  const isGroupVisible = createBlockTest(groups, area, originX, originY);
  const isGroupInside = createInsideTest(groups, area, originX, originY);
  const isVisible = createBlockTest(blocks, area, originX, originY);
  const count = blocks.length / 4;
  for (let group = 0; group * GROUP_BLOCKS < count; group += 1) {
    if (!isGroupVisible(group)) continue;
    const start = group * GROUP_BLOCKS;
    const end = Math.min(count, start + GROUP_BLOCKS);
    if (isGroupInside(group)) add(start, end);
    else for (let block = start; block < end; block += 1) if (isVisible(block)) add(block, block + 1);
  }
  return found;
}

/** Whether a way between two rows can be inside of an area. */
export function createWayTest({ x, y }: Pick<MapPositions, 'x' | 'y'>, area: Area | null, originX: number, originY: number): (row: number, next: number) => boolean {
  const way = new Uint32Array(4);
  const isVisible = createBlockTest(way, area, originX, originY);
  return (row, next) => {
    const [fromX, toX, fromY, toY] = [x[row]!, x[next]!, y[row]!, y[next]!];
    const isAround = Math.abs(fromX - toX) > 0x8000_0000;
    way[0] = isAround ? 0 : Math.min(fromX, toX);
    way[1] = isAround ? 0xffff_ffff : Math.max(fromX, toX);
    way[2] = Math.min(fromY, toY);
    way[3] = Math.max(fromY, toY);
    return isVisible(0);
  };
}
