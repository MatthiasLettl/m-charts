import { createRandomFrom } from '../rowMaker.ts';

/** Numbers from 0 to 1, the same ones for the same seed. */
export const createRandom = (seed: number): (() => number) => createRandomFrom(seed, 0);

/** Every chunk has its own part of the random numbers, so that it never matters which one comes first. */
const NUMBERS_PER_CHUNK = 2 ** 21;
export const createChunkRandom = (seed: number, chunk: number): (() => number) => createRandomFrom(seed, chunk * NUMBERS_PER_CHUNK);

/** A normal distribution, by the polar method of Marsaglia, which makes two numbers at a time. */
export function createGaussian(random: () => number): () => number {
  let hasSpare = false;
  let spare = 0;
  return () => {
    if (hasSpare) {
      hasSpare = false;
      return spare;
    }
    for (;;) {
      const [x, y] = [random() * 2 - 1, random() * 2 - 1];
      const square = x * x + y * y;
      if (square >= 1 || square === 0) continue;
      const scale = Math.sqrt(-2 * Math.log(square) / square);
      hasSpare = true;
      spare = y * scale;
      return x * scale;
    }
  };
}
