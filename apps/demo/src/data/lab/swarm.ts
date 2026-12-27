import { type RowMaker } from '../rowMaker.ts';
import { createChunkRandom } from './random.ts';

/** Five bytes per row, since memory runs out first with hundreds of millions of them. */
export interface Swarm {
  /** Every second one of the temperatures. */
  readonly light: Uint8Array;
  /** In steps of the grid. */
  readonly x: Uint16Array;
  readonly y: Uint16Array;
}
export interface SwarmRequest {
  readonly rows: number;
  /** The stars of a galaxy in the order of X. */
  readonly seeds: { readonly light: Uint8Array; readonly x: Float32Array; readonly y: Float32Array };
}

/** The sky reaches from -5 to 5. In whole steps it fits into two bytes. */
export const SWARM_GRID = { middle: 32_768, steps: 6550 } as const;

/** Stars of their own. With more copies of each one, streaks would show. */
export const countSeeds = (rows: number) => Math.min(rows, Math.max(500_000, Math.ceil(rows / 50)));
const CHUNK_ROWS = 65_536;
/** Any other seed than the one of the galaxy. */
const SEED = 7;

/** Fills a galaxy with any number of points. Rows between two stars stay between them, so nothing needs sorting. */
export const swarmMaker: RowMaker<SwarmRequest, Swarm> = {
  countRows: ({ rows }) => rows,
  getColumns: () => ({ light: 'u8', x: 'u16', y: 'u16' }),
  isLarge: true,
  kind: 'swarm',
  start({ rows, seeds }) {
    const { middle, steps } = SWARM_GRID;
    const seedCount = seeds.x.length;
    const startOf = (seed: number) => Math.floor(seed * rows / seedCount);
    const seedsPerChunk = Math.max(1, Math.round(CHUNK_ROWS * seedCount / rows));
    const starts = Array.from({ length: Math.ceil(seedCount / seedsPerChunk) + 1 }, (_, chunk) => startOf(Math.min(seedCount, chunk * seedsPerChunk)));
    return {
      starts,
      fill(chunk, { light, x, y }) {
        const random = createChunkRandom(SEED, chunk);
        const start = starts[chunk]!;
        const firstSeed = chunk * seedsPerChunk;
        for (let seed = firstSeed; seed < Math.min(seedCount, firstSeed + seedsPerChunk); seed += 1) {
          const first = startOf(seed) - start;
          const copies = startOf(seed + 1) - start - first;
          const [left, right] = [seeds.x[seed]!, seeds.x[Math.min(seedCount - 1, seed + 1)]!];
          const spread = 0.002 + 0.006 * Math.abs(seeds.y[seed]!);
          for (let copy = 0; copy < copies; copy += 1) {
            x[first + copy] = middle + steps * (left + (right - left) * ((copy + random()) / copies));
            y[first + copy] = middle + steps * (seeds.y[seed]! + (copy === 0 ? 0 : (random() + random() - 1) * spread));
            light[first + copy] = seeds.light[seed]!;
          }
        }
      },
    };
  },
};
