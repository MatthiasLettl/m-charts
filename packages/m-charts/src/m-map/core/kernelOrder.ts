import { getNext } from '../../plot-engine/core/numberSteps.js';
import { KERNEL_ROWS, type KernelNumbers } from '../../plot-engine/core/rowKernelProgram.js';
import { createSharedArray } from '../../plot-engine/core/rowKernelThreads.js';
import { createRowRunner, type RowKernel } from '../../plot-engine/core/rowKernels.js';
import { takeArray } from '../../plot-engine/core/sortThreads.js';
import { BLOCK_ROWS } from './buffers.js';
import { arena, DIGIT, DIGIT_BITS, MAX_STEPS, movedAt, SORT_ROWS, projectBlock, RECORD_WORDS, openMapKernels, writeCurves, type PositionSource } from './mapKernels.js';
import { latToRowUnits, lonToUnits, WORLD_UNITS } from './mercator.js';
import { canOrderOnWorkers, orderOnWorkers } from './orderThreads.js';
import { getSampleSteps, type SampledOrder } from './spatialOrder.js';

/** Records in parts, one after the other. */
interface Slice {
  readonly records: Uint32Array;
  readonly starts: Uint32Array;
}

/** The smallest and largest value of both columns in some rows, and how many of these there are. Stops often. */
function* measureRows(rows: RowKernel, { count, x, y }: PositionSource): Generator<undefined, readonly [minX: number, maxX: number, minY: number, maxY: number, total: number]> {
  const runner = createRowRunner({ arg: { arg: rows, op: 'measure', values: x as KernelNumbers }, op: 'measure', values: y as KernelNumbers })!;
  let [minX, maxX, minY, maxY, total] = [Infinity, -Infinity, Infinity, -Infinity, 0];
  for (let row = 0; row < count; row += SORT_ROWS * 4) {
    const { markedCount, ranges: [byX, byY] } = runner.run(row, Math.min(count, row + SORT_ROWS * 4));
    [minX, maxX] = [Math.min(minX, byX!.min), Math.max(maxX, byX!.max)];
    [minY, maxY] = [Math.min(minY, byY!.min), Math.max(maxY, byY!.max)];
    total += markedCount;
    yield;
  }
  return [minX, maxX, minY, maxY, total];
}

/** The smallest and largest steps of all rows, and how many rows have a position. */
function* measureSource(source: PositionSource): Generator<undefined, { readonly bounds: readonly [number, number, number, number]; readonly total: number }> {
  const { isEncoded, mask } = source;
  const [longitudes, latitudes] = [source.x as KernelNumbers, source.y as KernelNumbers];
  const own: RowKernel[] = mask ? [{ mask, op: 'mask' }] : [];
  const valid: RowKernel = isEncoded ? own[0] ?? { op: 'all' } : {
    args: [...own, { max: 540, min: -540, op: 'range', values: longitudes }, { max: 90, min: -90, op: 'range', values: latitudes }], op: 'and',
  };
  const [minX, maxX, minY, maxY, total] = yield* measureRows(valid, source);
  if (total === 0) return { bounds: [0, 0, 0, 0], total };
  if (isEncoded) return { bounds: [minX, maxX, minY, maxY], total };
  let [west, east] = [Math.floor(lonToUnits(minX)), Math.floor(lonToUnits(maxX))];
  if (west < 0 || east >= WORLD_UNITS) {
    // Longitudes beyond the antimeridian are on the other side of the world.
    const [first, last] = [Math.floor(west / WORLD_UNITS), Math.floor(east / WORLD_UNITS)];
    [west, east] = [0xffff_ffff, 0];
    for (let turn = first; turn <= last; turn += 1) {
      const middle = turn * 360;
      const [min, max, , , rows] = yield* measureRows({ args: [valid, { max: -getNext(-middle - 180), min: middle - 180, op: 'range', values: longitudes }], op: 'and' }, source);
      if (rows === 0) continue;
      const end = Math.floor(lonToUnits(max)) - turn * WORLD_UNITS;
      // The last number before the next turn can be rounded to its start.
      west = end === WORLD_UNITS ? 0 : Math.min(west, Math.floor(lonToUnits(min)) - turn * WORLD_UNITS);
      east = Math.max(east, Math.min(0xffff_ffff, end));
    }
  }
  return { bounds: [west, east, Math.floor(latToRowUnits(maxY)), Math.floor(latToRowUnits(minY))], total };
}

/** Null when the browser has no room for it in one piece. */
function openMemory(words: number, rowCount: number): Uint32Array | null {
  try {
    return takeArray(words, rowCount);
  } catch {
    return null;
  }
}

/** The same order as `createSampledOrder` in WebAssembly. Every step keeps to memory that fits into the caches of a processor. */
export function* createKernelOrder(source: PositionSource): Generator<undefined, SampledOrder> {
  const { bounds: [minX, maxX, minY, maxY], total } = yield* measureSource(source);
  const grid = Uint32Array.of(minX, minY, Math.max(0, 16 - Math.clz32(maxX - minX)), Math.max(0, 16 - Math.clz32(maxY - minY)));
  const steps = getSampleSteps(total);
  const sizes = Array.from({ length: steps + 1 }, (_, step) => Math.ceil(total / 2 ** step));
  const blocks = createSharedArray(Uint32Array, Math.ceil(total / BLOCK_ROWS) * 4, source.count);
  const clear = () => { for (let at = 0; at < blocks.length; at += 2) [blocks[at], blocks[at + 1]] = [0xffff_ffff, 0]; };
  clear();
  const memory = canOrderOnWorkers(source) ? openMemory(source.count + total * 2, source.count) : null;
  const order = memory?.subarray(0, source.count) ?? new Uint32Array(source.count);
  const places = memory?.subarray(source.count) ?? new Uint32Array(total * 2);
  if (memory !== null) {
    if (yield* orderOnWorkers(source, { grid, sizes }, { blocks, memory, order, places })) return { blocks, length: total, memory, order, places, starts: sizes.reverse() };
    clear();
  }
  let done = 0;

  const open = () => {
    const memory = openMapKernels()!;
    new Uint32Array(memory.buffer, memory.base + arena.grid, 4).set(grid);
    return memory;
  };
  type Memory = ReturnType<typeof open>;
  const getRecords = ({ base, buffer }: Memory) => new Uint32Array(buffer, base + arena.records, SORT_ROWS * RECORD_WORDS);

  /** The rows with a position of a part of the table. Returns their number. */
  const readRows = (memory: Memory, from: number): number => {
    const { count, isEncoded, mask, x, y } = source;
    const { base, buffer, kernels, numbers } = memory;
    writeCurves(memory);
    let length = 0;
    for (let start = from; start < Math.min(count, from + SORT_ROWS); start += KERNEL_ROWS) {
      const end = Math.min(count, start + KERNEL_ROWS);
      const own = mask?.subarray(start / 32, Math.ceil(end / 32));
      if (own?.every((word) => word === 0) === true) continue;
      const words = new Uint32Array(buffer, memory.mask, Math.ceil((end - start) / 32));
      if (isEncoded) {
        new Uint32Array(buffer, numbers, KERNEL_ROWS).set((x as Uint32Array).subarray(start, end));
        new Uint32Array(buffer, numbers + KERNEL_ROWS * 8, KERNEL_ROWS).set((y as Uint32Array).subarray(start, end));
        words.fill(0xffff_ffff);
        if ((end & 31) > 0) words[words.length - 1] = 0xffff_ffff >>> 32 - (end & 31);
      } else projectBlock(memory, x, y, start, end);
      if (own !== undefined) for (let index = 0; index < words.length; index += 1) words[index]! &= own[index]!;
      length += kernels.pack(end - start, start, base + arena.records + length * RECORD_WORDS * 4);
    }
    return length;
  };

  /** Sorts the records in the memory and puts them where they belong. */
  const write = (memory: Memory, count: number, bits: number) => {
    const { base, buffer, kernels } = memory;
    const samples = new Uint32Array(buffer, base + arena.samples, (MAX_STEPS + 1) * 3 + 1);
    samples.set(sizes);
    samples[MAX_STEPS + 1] = steps;
    kernels.sort(
      base + arena.records, count, base + arena.grid, bits, base + arena.entries, base + arena.counts, done, base + arena.samples,
      base + arena.rows, base + arena.places, base + arena.blocks,
    );
    const outRows = new Uint32Array(buffer, base + arena.rows, count);
    const outPlaces = new Uint32Array(buffer, base + arena.places, count * 2);
    const outBlocks = new Uint32Array(buffer, base + arena.blocks, arena.end - arena.blocks >>> 2);
    let from = 0;
    let block = 0;
    for (let step = 0; step <= steps; step += 1) {
      const position = samples[MAX_STEPS + 2 + step * 2]!;
      const size = samples[MAX_STEPS + 3 + step * 2]!;
      if (size === 0) continue;
      order.set(outRows.subarray(from, from + size), position);
      places.set(outPlaces.subarray(from * 2, (from + size) * 2), position * 2);
      from += size;
      const first = Math.floor(position / BLOCK_ROWS);
      const last = Math.floor((position + size - 1) / BLOCK_ROWS);
      // Other parts have rows in the first and the last block as well.
      for (const index of first === last ? [first] : [first, last]) {
        const [own, target] = [(block + index - first) * 4, index * 4];
        for (let bound = 0; bound < 4; bound += 1) {
          const pick = bound % 2 === 0 ? Math.min : Math.max;
          blocks[target + bound] = pick(blocks[target + bound]!, outBlocks[own + bound]!);
        }
      }
      if (last > first + 1) blocks.set(outBlocks.subarray((block + 1) * 4, (block + last - first) * 4), (first + 1) * 4);
      block += last - first + 1;
    }
    done += count;
  };

  const split = (memory: Memory, count: number, shift: number): Slice => {
    const { base, buffer, kernels } = memory;
    kernels.split(base + arena.records, count, base + arena.grid, shift, base + arena.entries, base + movedAt, base + arena.starts);
    return {
      records: new Uint32Array(buffer, base + movedAt, count * RECORD_WORDS).slice(),
      starts: new Uint32Array(buffer, base + arena.starts, DIGIT + 1).slice(),
    };
  };

  /** Puts records of several slices one after the other into the memory. */
  const gather = (memory: Memory, slices: readonly Slice[], from: number, to: number): number => {
    const records = getRecords(memory);
    let length = 0;
    for (const { records: own, starts } of slices) {
      const [start, end] = [starts[from]! * RECORD_WORDS, starts[to]! * RECORD_WORDS];
      if (start === end) continue;
      records.set(own.subarray(start, end), length);
      length += end - start;
    }
    return length / RECORD_WORDS;
  };

  /** Slices have parts by 11 bits of the squares from `shift` on. The bits above are the same in all of them. */
  function* sortSlices(slices: readonly Slice[], shift: number): Generator<undefined, void> {
    const sums = new Float64Array(DIGIT + 1);
    for (const { starts } of slices) for (let part = 0; part <= DIGIT; part += 1) sums[part]! += starts[part]!;
    for (let from = 0, to; from < DIGIT; from = to) {
      to = from + 1;
      while (to < DIGIT && sums[to + 1]! - sums[from]! <= SORT_ROWS) to += 1;
      const count = sums[to]! - sums[from]!;
      if (count === 0) continue;
      if (count <= SORT_ROWS) {
        const memory = open();
        write(memory, gather(memory, slices, from, to), to === from + 1 ? shift : Math.min(32, shift + DIGIT_BITS));
        yield;
        continue;
      }
      // More rows than fit, all in one part.
      const next = Math.max(0, shift - DIGIT_BITS);
      const finer: Slice[] = [];
      let memory = open();
      let length = 0;
      const flush = () => {
        if (length === 0) return;
        // The same square in all bits keeps the order of the table.
        if (shift === 0) write(memory, length, 0);
        else finer.push(split(memory, length, next));
        length = 0;
      };
      for (const { records, starts } of slices) {
        for (let at = starts[from]!; at < starts[to]!;) {
          const end = Math.min(starts[to]!, at + SORT_ROWS - length);
          getRecords(memory).set(records.subarray(at * RECORD_WORDS, end * RECORD_WORDS), length * RECORD_WORDS);
          length += end - at;
          at = end;
          if (length < SORT_ROWS) continue;
          flush();
          yield;
          memory = open();
        }
        // Between two steps something else can use the memory, but not in here.
      }
      flush();
      yield;
      if (finer.length > 0) yield* sortSlices(finer, next);
    }
  }

  if (source.count <= SORT_ROWS) {
    const memory = open();
    const count = readRows(memory, 0);
    if (count > 0) write(memory, count, 32);
  } else {
    const slices: Slice[] = [];
    const first = 32 - DIGIT_BITS;
    for (let from = 0; from < source.count; from += SORT_ROWS) {
      const memory = open();
      const count = readRows(memory, from);
      if (count > 0) slices.push(split(memory, count, first));
      yield;
    }
    yield* sortSlices(slices, first);
  }
  return { blocks, length: total, order, places, starts: sizes.reverse() };
}
