import { SLICE_WORDS, TASK_WORDS } from '../../plot-engine/core/mapOrderSource.js';
import { typeOf, type KernelNumbers } from '../../plot-engine/core/rowKernelProgram.js';
import { hasThreads, MIN_THREAD_ROWS, runOnAllWorkers, runOnWorkers, toShared } from '../../plot-engine/core/rowKernelThreads.js';
import { BLOCK_ROWS } from './buffers.js';
import { arena, DIGIT, DIGIT_BITS, MAX_STEPS, movedAt, SORT_ROWS, type PositionSource } from './mapKernels.js';
import { keepArrays } from '../../plot-engine/core/sortThreads.js';
import { getCurves, POLAR_STEPS, POLAR_STRETCH, WORLD_UNITS } from './mercator.js';

/** Where the sorted rows go, see `SampledOrder`. */
export interface OrderTarget {
  readonly blocks: Uint32Array;
  /** Has `order` and `places`, and until then what the workers give to each other: the position and the row of each point need as much room as the result. */
  readonly memory: Uint32Array;
  readonly order: Uint32Array;
  readonly places: Uint32Array;
}

/** What all rows have in common. */
export interface OrderFrame {
  readonly grid: Uint32Array;
  /** Rows of each sample, from all of them to the coarsest one. */
  readonly sizes: readonly number[];
}

/** Rows whose squares only differ below `shift + DIGIT_BITS`. */
interface Part {
  /** The first slice and the one after the last. */
  readonly first: number;
  readonly last: number;
  /** Of its first row among all sorted ones. */
  readonly position: number;
}

export const canOrderOnWorkers = ({ count, x, y }: PositionSource): boolean => count >= MIN_THREAD_ROWS && hasThreads([x, y]);

const createWords = (length: number) => new Uint32Array(new SharedArrayBuffer(length * 4));

let lastOrder = 0;

/**
 * What `createKernelOrder` does with one thread. Slices of the rows are in parts by 11 bits of their squares. False when the browser has no room
 * for it, or when a worker died.
 */
export function* orderOnWorkers(source: PositionSource, frame: OrderFrame, target: OrderTarget): Generator<undefined, boolean> {
  /** How many workers are writing, and whether the others may start to. */
  const gate = new Int32Array(new SharedArrayBuffer(8));
  let isOver = false;
  try {
    const isDone = yield* runOrder(source, frame, target, gate);
    isOver = true;
    return isDone;
  } finally {
    if (!isOver) {
      Atomics.store(gate, 1, 1);
      keepLater(target.memory, gate);
    }
  }
}

/** Another order can have the memory once the last worker has stopped. */
function keepLater(memory: Uint32Array, gate: Int32Array, looks = 100): void {
  if (Atomics.load(gate, 0) === 0) keepArrays([memory]);
  else if (looks > 0) setTimeout(() => { keepLater(memory, gate, looks - 1); }, 5);
}

function* runOrder(source: PositionSource, { grid, sizes }: OrderFrame, target: OrderTarget, gate: Int32Array): Generator<undefined, boolean> {
  const total = sizes[0]!;
  const { blocks, memory } = target;
  const step = {
    at: { ...arena, maxSteps: MAX_STEPS, moved: movedAt }, blockRows: BLOCK_ROWS, blocks, chunkRows: SORT_ROWS, count: source.count, gate, grid, memory, order: lastOrder += 1, sizes,
  };
  try {
    /** Tells whether the workers have written all rows. One that took too long has forgotten its part of them. */
    const written = createWords(1);
    let shift = 32 - DIGIT_BITS;
    let count = Math.ceil(source.count / SORT_ROWS);
    let sourceStarts = createWords(count * SLICE_WORDS);
    const { isEncoded, mask, x, y } = source;
    if (!(yield* runOnWorkers({
      ...step, curves: getCurves(), isEncoded, own: mask && toShared(mask), phase: 'splitRows', poles: { steps: POLAR_STEPS, stretch: POLAR_STRETCH, world: WORLD_UNITS },
      shift, starts: sourceStarts, types: [typeOf(x as KernelNumbers), typeOf(y as KernelNumbers)], written, x, y,
    }, count)) || written[0] !== total) return false;
    let parts: readonly Part[] = [{ first: 0, last: count, position: 0 }];
    while (parts.length > 0) {
      const larger: Part[] = [];
      const [sorted, split]: [number[], number[]] = [[], []];
      for (const part of parts) planPart(sourceStarts, part, shift, { larger, sorted, split });
      yield;
      if (!(yield* runOnWorkers({ ...step, phase: 'sortParts', sourceStarts, tasks: toShared(Uint32Array.from(sorted)) }, sorted.length / TASK_WORDS))) return false;
      count = split.length / TASK_WORDS;
      if (count > 0) {
        const starts = createWords(count * SLICE_WORDS);
        if (!(yield* runOnWorkers({ ...step, phase: 'splitParts', sourceStarts, starts, tasks: toShared(Uint32Array.from(split)) }, count))) return false;
        written[0] = 0;
        if (!(yield* runOnAllWorkers({ ...step, phase: 'moveParts', starts, written }))) return false;
        let rows = 0;
        for (let task = 0; task < split.length; task += TASK_WORDS) rows += split[task + 5]!;
        if (written[0] !== rows) return false;
        sourceStarts = starts;
      }
      [parts, shift] = [larger, Math.max(0, shift - DIGIT_BITS)];
    }
    written[0] = 0;
    return (yield* runOnAllWorkers({ ...step, outPlaces: target.places, outRows: target.order, phase: 'placeParts', written })) && written[0] === total;
  } catch {
    return false;
  }
}

/** Adds the tasks for the rows of a part: the first and last slice, the first and last digit, how many of their rows come before, the number of rows, bits, position. */
function planPart(
  starts: Uint32Array, { first, last, position }: Part, shift: number,
  { larger, sorted, split }: { readonly larger: Part[]; readonly sorted: number[]; readonly split: number[] },
): void {
  const sums = new Float64Array(DIGIT + 1);
  for (let slice = first; slice < last; slice += 1) for (let digit = 0; digit <= DIGIT; digit += 1) sums[digit]! += starts[slice * SLICE_WORDS + digit]!;
  for (let from = 0, to; from < DIGIT; from = to) {
    to = from + 1;
    while (to < DIGIT && sums[to + 1]! - sums[from]! <= SORT_ROWS) to += 1;
    const count = sums[to]! - sums[from]!;
    const at = position + sums[from]!;
    if (count === 0) continue;
    if (count <= SORT_ROWS) {
      sorted.push(first, last, from, to, 0, count, to === from + 1 ? shift : Math.min(32, shift + DIGIT_BITS), at);
      continue;
    }
    // More rows than fit, all with one digit. Those with the same square in all bits keep the order of the table.
    const isSame = shift === 0;
    const slice = split.length / TASK_WORDS;
    for (let skipped = 0; skipped < count; skipped += SORT_ROWS) {
      const rows = Math.min(SORT_ROWS, count - skipped);
      if (isSame) sorted.push(first, last, from, to, skipped, rows, 0, at + skipped);
      else split.push(first, last, from, to, skipped, rows, Math.max(0, shift - DIGIT_BITS), 0);
    }
    if (!isSame) larger.push({ first: slice, last: split.length / TASK_WORDS, position: at });
  }
}
