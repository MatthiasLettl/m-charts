import { countBits, type RowMask } from '../../client-data-view/core/rowMask.js';
import { BLOCK_ROWS, CHUNK_ROWS, nextBufferVersion, PART_FLAG_WORDS, PART_ROWS } from './buffers.js';

const CHUNK_WORDS = CHUNK_ROWS / 32;

/** One bit per position in an order for the rows that a mask lets through. Only the parts that something needs are read. */
export class RowFlags {
  readonly version = nextBufferVersion();
  private readonly known: Uint8Array;
  private readonly words: Uint32Array;

  constructor(private readonly mask: RowMask, private readonly rows: Uint32Array, readonly length: number) {
    this.known = new Uint8Array(Math.ceil(length / CHUNK_ROWS));
    this.words = new Uint32Array(Math.max(1, Math.ceil(length / PART_ROWS)) * PART_FLAG_WORDS);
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
