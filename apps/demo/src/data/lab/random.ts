import { createRandomFrom } from '../rowMaker.ts';

/** Numbers from 0 to 1, the same ones for the same seed. */
export const createRandom = (seed: number): (() => number) => createRandomFrom(seed, 0);

/** Every chunk has its own part of the random numbers, so that it never matters which one comes first. */
const NUMBERS_PER_CHUNK = 2 ** 21;
export const createChunkRandom = (seed: number, chunk: number): (() => number) => createRandomFrom(seed, chunk * NUMBERS_PER_CHUNK);

/** A normal distribution, by the method of Box and Muller. */
export const createGaussian = (random: () => number) => () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
