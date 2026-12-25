import { createStars } from './galaxy.ts';
import { createRandom } from './random.ts';

/** Only what a test of the graphics card needs, since memory runs out first with 100 million rows. */
export interface Swarm {
  readonly color: Uint32Array<ArrayBuffer>;
  readonly x: Float32Array<ArrayBuffer>;
  readonly y: Float32Array<ArrayBuffer>;
}

const SEEDS = 500_000;

/** Fills a galaxy with any number of points. Rows between two stars stay between them, so nothing needs sorting. */
export function createSwarm(count: number, isDark: boolean, onProgress: (share: number) => void = () => {}): Swarm {
  const seeds = createStars(Math.min(SEEDS, count));
  const random = createRandom(7);
  const seedCount = seeds.x.length;
  const source = isDark ? seeds.dark : seeds.light;
  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const color = new Uint32Array(count);
  let row = 0;
  for (let seed = 0; seed < seedCount; seed += 1) {
    if ((seed & 0x3fff) === 0) onProgress(seed / seedCount);
    const end = Math.floor((seed + 1) * count / seedCount);
    const copies = end - row;
    const [left, right] = [seeds.x[seed]!, seeds.x[Math.min(seedCount - 1, seed + 1)]!];
    const spread = 0.002 + 0.006 * Math.abs(seeds.y[seed]!);
    for (let copy = 0; copy < copies; copy += 1) {
      x[row] = left + (right - left) * ((copy + random()) / copies);
      y[row] = seeds.y[seed]! + (copy === 0 ? 0 : (random() + random() - 1) * spread);
      color[row] = source[seed]!;
      row += 1;
    }
  }
  onProgress(1);
  return { color, x, y };
}
