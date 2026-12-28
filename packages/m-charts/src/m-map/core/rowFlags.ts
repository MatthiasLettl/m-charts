import { countBits, type RowMask } from '../../client-data-view/core/rowMask.js';
import { createArrayLike, hasThreads, MIN_THREAD_ROWS, runOnWorkers, toShared } from '../../plot-engine/core/rowKernelThreads.js';
import { BLOCK_ROWS, CHUNK_ROWS, nextBufferVersion, PART_FLAG_WORDS, PART_ROWS } from './buffers.js';

const CHUNK_WORDS = CHUNK_ROWS / 32;
/** Chunks that a worker reads at once. */
const TASK_CHUNKS = 32;

/** Rows and the blocks of an order that have all of them. */
export interface RowArea {
  readonly blocks: readonly number[];
  readonly mask: RowMask;
}

/** Whether all rows of a mask are in another one. */
function isPart(mask: RowMask, all: RowMask): boolean {
  for (let word = 0; word < mask.length; word += 1) if ((mask[word]! & ~all[word]!) !== 0) return false;
  return true;
}

/** One bit per position in an order for the rows that a mask lets through. Only the parts that something needs are read. */
export class RowFlags {
  readonly version = nextBufferVersion();
  private known: Uint8Array;
  private words: Uint32Array;

  /** `area` when all of the rows are in some blocks of the order. */
  constructor(private mask: RowMask, private rows: Uint32Array, public length: number, area: RowArea | null = null) {
    this.known = new Uint8Array(Math.ceil(length / CHUNK_ROWS));
    if (area !== null && isPart(mask, area.mask)) {
      this.known.fill(1);
      for (const block of area.blocks) this.known[Math.floor(block * BLOCK_ROWS / CHUNK_ROWS)] = 0;
    }
    this.words = createArrayLike(Uint32Array, Math.max(1, Math.ceil(length / PART_ROWS)) * PART_FLAG_WORDS, rows);
  }

  /** Positions with room in a buffer for all flags. */
  get capacity(): number {
    return this.words.length * 32;
  }

  /** Goes on with a mask that lets the same rows through, and with more rows behind them. */
  extend(mask: RowMask, rows: Uint32Array, length: number): this {
    const first = Math.floor(this.length / CHUNK_ROWS);
    if (length > this.capacity) {
      const words = createArrayLike(Uint32Array, Math.max(Math.ceil(length / PART_ROWS) * PART_FLAG_WORDS, this.words.length * 2), rows);
      words.set(this.words);
      this.words = words;
    }
    const known = new Uint8Array(Math.ceil(length / CHUNK_ROWS));
    known.set(this.known.subarray(0, first));
    [this.known, this.length, this.mask, this.rows] = [known, length, mask, rows];
    return this;
  }

  /** Many flags of these runs come from all cores while the page goes on. Without them, `readBlock` reads what it needs. */
  * prepare(runs: readonly number[]): Generator<undefined, void> {
    const { known, length, mask, rows, words } = this;
    if (!hasThreads([rows, words])) return;
    const missing = new Set<number>();
    for (let run = 0; run < runs.length; run += 2) {
      const end = Math.ceil((runs[run]! + runs[run + 1]!) / CHUNK_ROWS);
      for (let chunk = Math.floor(runs[run]! / CHUNK_ROWS); chunk < end; chunk += 1) if (known[chunk] === 0) missing.add(chunk);
    }
    if (missing.size * CHUNK_ROWS < MIN_THREAD_ROWS) return;
    const chunks = toShared(Uint32Array.from(missing));
    const step = { chunkRows: TASK_CHUNKS, chunks, count: chunks.length, flagRows: CHUNK_ROWS, length, mask: toShared(mask), phase: 'readFlags', rows, words };
    if (yield* runOnWorkers(step, Math.ceil(chunks.length / TASK_CHUNKS))) for (const chunk of chunks) known[chunk] = 1;
  }

  /** False when it is known already that the mask lets no row of a block through. */
  mayHaveRows(block: number): boolean {
    const word = block * (BLOCK_ROWS / 32);
    return this.known[Math.floor(block * BLOCK_ROWS / CHUNK_ROWS)] === 0 || (this.words[word]! | this.words[word + 1]!) !== 0;
  }

  /** The words with the flags from the position `from`, a multiple of 32, to `to`. */
  readRange(from: number, to: number): Uint32Array {
    this.read(from, to);
    return this.words.subarray(from / 32, Math.ceil(to / 32));
  }

  /** The words of a block. */
  readBlock(block: number): readonly [number, number] {
    const word = block * (BLOCK_ROWS / 32);
    this.read(block * BLOCK_ROWS, Math.min(this.length, (block + 1) * BLOCK_ROWS));
    return [this.words[word]!, this.words[word + 1]!];
  }

  /** How many rows of a block the mask lets through. */
  countBlock(block: number): number {
    const [low, high] = this.readBlock(block);
    return countBits(low) + countBits(high);
  }

  private read(from: number, to: number): void {
    const { known, length, mask, rows, words } = this;
    for (let chunk = Math.floor(from / CHUNK_ROWS); chunk * CHUNK_ROWS < to; chunk += 1) {
      if (known[chunk] === 1) continue;
      known[chunk] = 1;
      for (let word = chunk * CHUNK_WORDS; word < (chunk + 1) * CHUNK_WORDS; word += 1) {
        let bits = 0;
        const end = Math.min(length, word * 32 + 32);
        for (let position = word * 32; position < end; position += 1) {
          const row = rows[position]!;
          bits |= (mask[row >>> 5]! >>> (row & 31) & 1) << (position & 31);
        }
        words[word] = bits;
      }
    }
  }
}
