import { KERNEL_ROWS } from './rowKernelProgram.js';

const DIGITS = 2048;
/** Numbers of a task, see `orderThreads.ts`. */
export const TASK_WORDS = 8;
/** Numbers of a slice: where each of its parts starts, and which record of all is its first one. */
export const SLICE_WORDS = DIGITS + 2;
/** The page has forgotten an order that did not go on for so long. */
const KEEP_MS = 10_000;

/**
 * How workers put the points of a map in order. Every step does the same as the one in `kernelOrder.ts` with the same kernels, but the
 * records of all slices are in one array, which gets the result afterwards. Until nobody reads it any more, every worker keeps its own parts
 * of the result. It is a text for the reason that `rowKernelThreads.ts` has.
 */
export const MAP_ORDER_SOURCE = `
const toRowUnits = (latitude, { steps, stretch, world }) => {
  const sine = Math.min(1 - 1e-13, Math.max(1e-13 - 1, Math.sin(latitude * (Math.PI / 180))));
  const y = (0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI)) * world;
  const south = world - steps;
  return y < steps ? Math.max(0, steps - (steps - y) / (1 + stretch)) : y > south ? Math.min(world - 1, south + (y - south) / (1 + stretch)) : y;
};
const openMapOrder = ({ at, grid }) => {
  const { base } = kernels;
  const { buffer } = reserve(kernels, base + at.end);
  new Uint32Array(buffer, base + at.grid, 4).set(grid);
  return buffer;
};
const splitRecords = ({ at, starts }, buffer, count, shift, slice) => {
  const { base, exports } = kernels;
  exports.split(base + at.records, count, base + at.grid, shift, base + at.entries, base + at.moved, base + at.starts);
  starts.set(new Uint32Array(buffer, base + at.starts, ${DIGITS + 1}), slice * ${SLICE_WORDS});
  return new Uint32Array(buffer, base + at.moved, count * 3);
};
/** Puts the records of a slice behind those that are there already. */
const addSlice = ({ memory, starts, written }, records, slice) => {
  const first = Atomics.add(written, 0, records.length / 3);
  memory.set(records, first * 3);
  starts[slice * ${SLICE_WORDS} + ${DIGITS + 1}] = first;
};
/** The page closes the gate of an order that it gives up. Its memory belongs to the next one as soon as nobody is behind the gate. */
const isClosed = (gate) => Atomics.load(gate, 1) !== 0;
const addMapPhase = (name, run) => {
  sortPhases[name] = (step, from, to, chunk) => {
    Atomics.add(step.gate, 0, 1);
    if (!isClosed(step.gate)) run(step, from, to, chunk);
    Atomics.sub(step.gate, 0, 1);
  };
};
/** What this worker keeps of an order. */
const keptParts = new Map();
const openParts = ({ gate, order }) => {
  let parts = keptParts.get(order);
  if (!parts) {
    for (const [other, { gate }] of keptParts) if (isClosed(gate)) keptParts.delete(other);
    keptParts.set(order, parts = { gate, slices: [], sorted: [] });
  }
  clearTimeout(parts.timer);
  parts.timer = setTimeout(() => { keptParts.delete(order); }, ${KEEP_MS});
  return parts;
};
/** Newer browsers give the memory back at once. */
const release = ({ buffer }) => { if (buffer.transfer) buffer.transfer(0); };
addMapPhase('splitRows', (step, from, to, chunk) => {
  const { at, curves, isEncoded, own, poles, shift, types, x, y } = step;
  const { base, columns, exports, mask, numbers, painted } = kernels;
  const buffer = openMapOrder(step);
  new Float64Array(buffer, base + at.curves, curves.length).set(curves);
  const ownY = new Uint32Array(buffer, numbers + ${KERNEL_ROWS * 8}, ${KERNEL_ROWS});
  let length = 0;
  for (let start = from; start < to; start += ${KERNEL_ROWS}) {
    const end = Math.min(to, start + ${KERNEL_ROWS});
    const shown = own && own.slice(start / 32, Math.ceil(end / 32));
    if (shown && shown.every((word) => word === 0)) continue;
    const words = new Uint32Array(buffer, mask, Math.ceil((end - start) / 32));
    if (isEncoded) {
      new Uint32Array(buffer, numbers, ${KERNEL_ROWS}).set(x.subarray(start, end));
      ownY.set(y.subarray(start, end));
      words.fill(0xffffffff);
      if ((end & 31) > 0) words[words.length - 1] = 0xffffffff >>> 32 - (end & 31);
    } else {
      [x, y].forEach((values, slot) => { new TYPES[types[slot]](buffer, columns + slot * ${KERNEL_ROWS * 8}, ${KERNEL_ROWS}).set(values.subarray(start, end)); });
      const count = exports.project(types[0], types[1], base + at.curves, end - start);
      for (const row of new Uint32Array(buffer, painted, count)) ownY[row] = toRowUnits(y[start + row], poles);
    }
    if (shown) for (let index = 0; index < words.length; index += 1) words[index] &= shown[index];
    length += exports.pack(end - start, start, base + at.records + length * 12);
  }
  addSlice(step, splitRecords(step, buffer, length, shift, chunk), chunk);
});
/** Puts the records of a task into the memory. */
const gatherRecords = ({ at, memory, sourceStarts }, buffer, [first, last, from, to, skipped, count]) => {
  const target = new Uint32Array(buffer, kernels.base + at.records, count * 3);
  let skip = skipped, length = 0;
  for (let slice = first; slice < last && length < count; slice += 1) {
    const own = slice * ${SLICE_WORDS}, start = sourceStarts[own + from] + skip, end = sourceStarts[own + to];
    skip = Math.max(0, start - end);
    if (start >= end) continue;
    const size = Math.min(end - start, count - length), place = sourceStarts[own + ${DIGITS + 1}] + start;
    target.set(memory.subarray(place * 3, (place + size) * 3), length * 3);
    length += size;
  }
};
const readTask = ({ tasks }, chunk) => tasks.subarray(chunk * ${TASK_WORDS}, (chunk + 1) * ${TASK_WORDS});
addMapPhase('splitParts', (step, from, to, chunk) => {
  const buffer = openMapOrder(step), task = readTask(step, chunk);
  gatherRecords(step, buffer, task);
  openParts(step).slices.push({ records: splitRecords(step, buffer, task[5], task[6], chunk).slice(), slice: chunk });
});
/** All workers have read the last slices. */
addMapPhase('moveParts', (step) => {
  for (const { records, slice } of openParts(step).slices.splice(0)) {
    addSlice(step, records, slice);
    release(records);
  }
});
addMapPhase('sortParts', (step, from, to, chunk) => {
  const { at, blockRows, blocks, sizes } = step;
  const { base, exports } = kernels;
  const buffer = openMapOrder(step), task = readTask(step, chunk), steps = sizes.length - 1;
  const count = task[5];
  gatherRecords(step, buffer, task);
  const samples = new Uint32Array(buffer, base + at.samples, at.maxSteps * 3 + 4);
  samples.set(sizes);
  samples[at.maxSteps + 1] = steps;
  exports.sort(
    base + at.records, count, base + at.grid, task[6], base + at.entries, base + at.counts, task[7], base + at.samples, base + at.rows, base + at.places, base + at.blocks,
  );
  const runs = [];
  openParts(step).sorted.push({ places: new Uint32Array(buffer, base + at.places, count * 2).slice(), rows: new Uint32Array(buffer, base + at.rows, count).slice(), runs });
  const outBlocks = new Uint32Array(buffer, base + at.blocks, at.end - at.blocks >>> 2);
  for (let sample = 0, block = 0; sample <= steps; sample += 1) {
    const position = samples[at.maxSteps + 2 + sample * 2], size = samples[at.maxSteps + 3 + sample * 2];
    if (size === 0) continue;
    runs.push(position, size);
    const first = Math.floor(position / blockRows), last = Math.floor((position + size - 1) / blockRows);
    // Other tasks have rows in the first and the last block as well.
    for (const index of first === last ? [first] : [first, last]) {
      for (let bound = 0; bound < 4; bound += 1) {
        const pick = bound % 2 === 0 ? Math.min : Math.max, target = index * 4 + bound, value = outBlocks[(block + index - first) * 4 + bound];
        for (let known = Atomics.load(blocks, target), next; (next = pick(known, value)) !== known;) {
          const seen = Atomics.compareExchange(blocks, target, known, next);
          if (seen === known) break;
          known = seen;
        }
      }
    }
    if (last > first + 1) blocks.set(outBlocks.subarray((block + 1) * 4, (block + last - first) * 4), (first + 1) * 4);
    block += last - first + 1;
  }
});
/** All workers have read the last slices, so the result can take their place. */
addMapPhase('placeParts', (step) => {
  const { outPlaces, outRows, written } = step;
  for (const { places, rows, runs } of openParts(step).sorted.splice(0)) {
    for (let run = 0, done = 0; run < runs.length; run += 2) {
      const position = runs[run], end = done + runs[run + 1];
      outRows.set(rows.subarray(done, end), position);
      outPlaces.set(places.subarray(done * 2, end * 2), position * 2);
      done = end;
    }
    Atomics.add(written, 0, rows.length);
    release(places);
    release(rows);
  }
});
/** One bit per position for the rows of some chunks that a mask has. */
sortPhases.readFlags = ({ chunks, flagRows, length, mask, rows, words }, from, to) => {
  for (let index = from; index < to; index += 1) {
    const start = chunks[index] * flagRows;
    gatherRows(mask, 5, start, Math.min(length, start + flagRows), rows, words.subarray(start / 32));
  }
};`;
