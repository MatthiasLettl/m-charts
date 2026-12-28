import { CHUNK_ROWS, createRowBuffer, PART_ROWS } from './buffers.js';

/** At most 64 MB. */
const MAX_CHUNKS = 4096;
/** Reading more rows than this at once would throw away the first ones before anything needs them again. */
export const MAX_KEPT_ROWS = MAX_CHUNKS * CHUNK_ROWS;
const CHUNK_WORDS = CHUNK_ROWS / 32;
/** Fewer rows say little about the time for one. */
const MIN_MEASURED_ROWS = 1024;

interface Chunk {
  /** One bit per row that is ready. */
  readonly known: Uint32Array;
  /** Rows that are not ready. */
  missing: number;
  readonly words: Uint32Array;
}

type WriteLooks = (rows: Uint32Array, out: Uint32Array) => void;

const createBuffers = () => ({
  /** Row and index in the result of the values that are missing. */
  missingPlaces: new Uint32Array(PART_ROWS),
  missingRows: createRowBuffer(PART_ROWS),
  missingWords: new Uint32Array(PART_ROWS * 2),
  range: new Uint32Array(PART_ROWS),
});
let buffers: ReturnType<typeof createBuffers> | undefined;
/** All caches share them. Apps without such a map need no memory for them. */
const getBuffers = () => buffers ??= createBuffers();

/**
 * Colors and styles by position in the order of a layer. Only rows that
 * something needs are worked out, and then the next view or filter has them
 * already.
 */
export class LookCache {
  private chunks = new Map<number, Chunk>();

  /** `rowMs` is about how long a row takes. */
  constructor(public rowMs: number) {}

  /** The values of some positions, one after the other, up to `PART_ROWS`. `write` works out some rows. */
  read(rows: Uint32Array, positions: Uint32Array, out: Uint32Array, write: WriteLooks): void {
    const { length } = positions;
    const { missingPlaces, missingRows, missingWords } = getBuffers();
    let missing = 0;
    let last = -1;
    let chunk!: Chunk;
    for (let index = 0; index < length; index += 1) {
      const position = positions[index]!;
      const own = Math.floor(position / CHUNK_ROWS);
      if (own !== last) {
        chunk = this.getChunk(own);
        last = own;
      }
      const place = position % CHUNK_ROWS;
      if ((chunk.known[place >>> 5]! >>> (place & 31) & 1) === 0) {
        missingRows[missing] = rows[position]!;
        missingPlaces[missing++] = index;
      } else {
        out[index * 2] = chunk.words[place * 2]!;
        out[index * 2 + 1] = chunk.words[place * 2 + 1]!;
      }
    }
    if (missing === 0) return;
    const startedAt = performance.now();
    write(missingRows.subarray(0, missing), missingWords.subarray(0, missing * 2));
    if (missing >= MIN_MEASURED_ROWS) this.rowMs = (performance.now() - startedAt) / missing;
    for (let index = 0; index < missing; index += 1) {
      const at = missingPlaces[index]!;
      const position = positions[at]!;
      const own = Math.floor(position / CHUNK_ROWS);
      if (own !== last) {
        chunk = this.getChunk(own);
        last = own;
      }
      const place = position % CHUNK_ROWS;
      const bit = 1 << (place & 31);
      if ((chunk.known[place >>> 5]! & bit) === 0) {
        chunk.known[place >>> 5]! |= bit;
        chunk.missing -= 1;
      }
      out[at * 2] = chunk.words[place * 2] = missingWords[index * 2]!;
      out[at * 2 + 1] = chunk.words[place * 2 + 1] = missingWords[index * 2 + 1]!;
    }
  }

  /** The same for so many rows that it is not worth keeping them. */
  readOnce(rows: Uint32Array, positions: Uint32Array, out: Uint32Array, write: WriteLooks): void {
    const { missingRows } = getBuffers();
    for (let index = 0; index < positions.length; index += 1) missingRows[index] = rows[positions[index]!]!;
    write(missingRows.subarray(0, positions.length), out);
  }

  /** The same for positions that follow each other. */
  readRange(rows: Uint32Array, start: number, count: number, out: Uint32Array, write: WriteLooks): void {
    const { range } = getBuffers();
    for (let index = 0; index < count; index += 1) range[index] = start + index;
    this.read(rows, range.subarray(0, count), out, write);
  }

  /** Rows without values in the chunks with these runs of positions, as first one and number. */
  countMissing(runs: readonly number[]): number {
    let count = 0;
    visitChunks(runs, (own) => { count += this.chunks.get(own)?.missing ?? CHUNK_ROWS; });
    return count;
  }

  /** The first rows of the chunks with values that are missing. */
  findMissing(runs: readonly number[]): readonly number[] {
    const found: number[] = [];
    visitChunks(runs, (own) => { if (this.chunks.get(own)?.missing !== 0) found.push(own * CHUNK_ROWS); });
    return found;
  }

  private getChunk(index: number): Chunk {
    let chunk = this.chunks.get(index);
    if (chunk === undefined) {
      if (this.chunks.size >= MAX_CHUNKS) this.chunks = new Map();
      chunk = { known: new Uint32Array(CHUNK_WORDS), missing: CHUNK_ROWS, words: new Uint32Array(CHUNK_ROWS * 2) };
      this.chunks.set(index, chunk);
    }
    return chunk;
  }
}

function visitChunks(runs: readonly number[], visit: (chunk: number) => void): void {
  let last = -1;
  for (let index = 0; index < runs.length; index += 2) {
    const end = runs[index]! + runs[index + 1]!;
    for (let own = Math.floor(runs[index]! / CHUNK_ROWS); own * CHUNK_ROWS < end; own += 1) {
      if (own !== last) visit(own);
      last = own;
    }
  }
}
