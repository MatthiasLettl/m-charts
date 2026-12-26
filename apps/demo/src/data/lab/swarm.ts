import { type RowMaker } from '../rowMaker.ts';
import { createChunkRandom } from './random.ts';

/** Only what a test of the graphics card needs, since memory runs out first with 100 million rows. */
export interface Swarm {
  readonly color: Uint32Array;
  readonly x: Float32Array;
  readonly y: Float32Array;
}
export interface SwarmRequest {
  readonly rows: number;
  /** The stars of a galaxy in the order of X. */
  readonly seeds: Swarm;
}

export const SEED_STARS = 500_000;
const CHUNK_ROWS = 65_536;
/** Any other seed than the one of the galaxy. */
const SEED = 7;

/** Fills a galaxy with any number of points. Rows between two stars stay between them, so nothing needs sorting. */
export const swarmMaker: RowMaker<SwarmRequest, Swarm> = {
  countRows: ({ rows }) => rows,
  getColumns: () => ({ color: 'u32', x: 'f32', y: 'f32' }),
  isLarge: true,
  kind: 'swarm',
  start({ rows, seeds }) {
    const seedCount = seeds.x.length;
    const startOf = (seed: number) => Math.floor(seed * rows / seedCount);
    const seedsPerChunk = Math.max(1, Math.round(CHUNK_ROWS * seedCount / rows));
    const starts = Array.from({ length: Math.ceil(seedCount / seedsPerChunk) + 1 }, (_, chunk) => startOf(Math.min(seedCount, chunk * seedsPerChunk)));
    return {
      starts,
      fill(chunk, { color, x, y }) {
        const random = createChunkRandom(SEED, chunk);
        const start = starts[chunk]!;
        const firstSeed = chunk * seedsPerChunk;
        for (let seed = firstSeed; seed < Math.min(seedCount, firstSeed + seedsPerChunk); seed += 1) {
          const first = startOf(seed) - start;
          const copies = startOf(seed + 1) - start - first;
          const [left, right] = [seeds.x[seed]!, seeds.x[Math.min(seedCount - 1, seed + 1)]!];
          const spread = 0.002 + 0.006 * Math.abs(seeds.y[seed]!);
          for (let copy = 0; copy < copies; copy += 1) {
            x[first + copy] = left + (right - left) * ((copy + random()) / copies);
            y[first + copy] = seeds.y[seed]! + (copy === 0 ? 0 : (random() + random() - 1) * spread);
            color[first + copy] = seeds.color[seed]!;
          }
        }
      },
    };
  },
};
