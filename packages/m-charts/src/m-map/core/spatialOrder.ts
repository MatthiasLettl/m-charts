import type { MapPositions } from './mercator.js';

/** Rows per block. Looking at a block costs about as much as looking at one row. */
export const BLOCK_ROWS = 64;

/** Bounds of every `BLOCK_ROWS` rows: smallest X, largest X, smallest Y, largest Y. */
export type Blocks = Uint32Array;

/**
 * Rows with a position, close ones next to each other. The view and the pointer
 * then only touch a few runs of rows, however the table is sorted. Rows of the
 * same small square stay in the order of the table.
 */
export function createSpatialOrder({ count, valid, x, y }: MapPositions): Uint32Array {
  let [minX, minY, maxX, maxY] = [0xffff_ffff, 0xffff_ffff, 0, 0];
  let total = 0;
  const has = (row: number) => valid === null || (valid[row >>> 5]! >>> (row & 31) & 1) === 1;
  for (let row = 0; row < count; row += 1) {
    if (!has(row)) continue;
    total += 1;
    const px = x[row]!;
    const py = y[row]!;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  const shiftX = Math.max(0, 16 - Math.clz32(maxX - minX));
  const shiftY = Math.max(0, 16 - Math.clz32(maxY - minY));
  // Squares along a Z curve, sorted by their number in two passes of 16 bits.
  const keys = new Uint32Array(total);
  let order = new Uint32Array(total);
  let index = 0;
  for (let row = 0; row < count; row += 1) {
    if (!has(row)) continue;
    keys[index] = spread((x[row]! - minX) >>> shiftX) | spread((y[row]! - minY) >>> shiftY) << 1;
    order[index] = row;
    index += 1;
  }
  let sorted = new Uint32Array(total);
  let sortedKeys = new Uint32Array(total);
  let currentKeys = keys;
  for (const bit of [0, 16]) {
    const starts = new Uint32Array(65_537);
    for (let position = 0; position < total; position += 1) starts[(currentKeys[position]! >>> bit & 0xffff) + 1]! += 1;
    for (let code = 0; code < 65_536; code += 1) starts[code + 1]! += starts[code]!;
    for (let position = 0; position < total; position += 1) {
      const target = starts[currentKeys[position]! >>> bit & 0xffff]!++;
      sorted[target] = order[position]!;
      sortedKeys[target] = currentKeys[position]!;
    }
    [order, sorted] = [sorted, order];
    [currentKeys, sortedKeys] = [sortedKeys, currentKeys];
  }
  return order;
}

/**
 * A place from 0 to `size - 1` inside of the group of rows with this number. A
 * sample with the same place in every group would miss or only show data that
 * repeats, such as the way back of a path or every second row of a filter.
 */
export function pickInGroup(group: number, size: number): number {
  let bits = Math.imul(group ^ group >>> 16, 0x045d_9f3b);
  bits = Math.imul(bits ^ bits >>> 16, 0x045d_9f3b);
  return Math.floor(((bits ^ bits >>> 16) >>> 0) / 2 ** 32 * size);
}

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

/** Bounds of the rows of `order`. With `ends` they contain a line from every row to its end. */
export function createBlocks(
  { x, y }: MapPositions, order: Uint32Array, count: number,
  { ends, previous }: {
    readonly ends?: MapPositions & { readonly isCurved?: boolean };
    /** Blocks that are full already. */
    readonly previous?: Blocks;
  } = {},
): Blocks {
  const blocks = new Uint32Array(Math.ceil(count / BLOCK_ROWS) * 4);
  if (previous !== undefined) blocks.set(previous);
  for (let block = (previous?.length ?? 0) / 4; block * 4 < blocks.length; block += 1) {
    let [minX, minY, maxX, maxY] = [0xffff_ffff, 0xffff_ffff, 0, 0];
    const add = (px: number, py: number) => {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    };
    const end = Math.min(count, (block + 1) * BLOCK_ROWS);
    for (let position = block * BLOCK_ROWS; position < end; position += 1) {
      const row = order[position]!;
      const px = x[row]!;
      add(px, y[row]!);
      if (ends === undefined || (ends.valid !== null && (ends.valid[row >>> 5]! >>> (row & 31) & 1) === 0)) continue;
      add(ends.x[row]!, ends.y[row]!);
      const width = Math.abs(px - ends.x[row]!);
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
    blocks.set([minX, maxX, minY, maxY], block * 4);
  }
  return blocks;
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

/** Whether a way between two rows can be inside of an area. */
export function createWayTest({ x, y }: MapPositions, area: Area | null, originX: number, originY: number): (row: number, next: number) => boolean {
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
