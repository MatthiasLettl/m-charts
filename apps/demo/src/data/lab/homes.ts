import { createRandomFrom, randomAt, type RowMaker } from '../rowMaker.ts';
import { createGaussian } from './random.ts';

/** How a home uses electricity. The last three are strange. */
export const HABITS = ['usual', 'solar', 'night', 'stuck', 'outage', 'pulse'] as const;
export type Habit = (typeof HABITS)[number];
/** No home uses or returns more than this. */
export const KILOWATTS = { max: 5, min: -2.5 } as const;
export const FIRST_STRANGE = HABITS.indexOf('stuck');

/** One day of electricity, home after home, each from midnight to midnight. */
export interface HomeRows {
  /** The home of each row. */
  readonly home: Uint16Array;
  /** Hours since midnight. */
  readonly hour: Float32Array;
  /** Kilowatts, below 0 for homes that feed in. */
  readonly power: Float32Array;
}
export interface HomeRequest {
  readonly homes: number;
  /** Readings of each home. */
  readonly steps: number;
}

const STRANGE = 9;
const bump = (hour: number, at: number, width: number) => Math.exp(-(((hour - at) / width) ** 2));

const SEED = 24;
/** More than any home needs for itself, next to two for each of its readings. */
const NUMBERS_PER_HOME = 32;
const CHUNK_ROWS = 32_768;

/** The index of its habit in `HABITS`. Strange homes come last. */
export function getHabit(home: number, homes: number): number {
  const strange = home - (homes - STRANGE);
  if (strange >= 0) return FIRST_STRANGE + strange % 3;
  const pick = randomAt(SEED + 1, home);
  return pick < 0.14 ? 1 : pick < 0.21 ? 2 : 0;
}

export const homeMaker: RowMaker<HomeRequest, HomeRows> = {
  countRows: ({ homes, steps }) => homes * steps,
  getColumns: () => ({ home: 'u16', hour: 'f32', power: 'f32' }),
  kind: 'homes',
  start({ homes, steps }) {
    const homesPerChunk = Math.max(1, Math.floor(CHUNK_ROWS / steps));
    return {
      fill(chunk, rows) {
        const count = rows.power.length / steps;
        for (let index = 0; index < count; index += 1) fillHome(chunk * homesPerChunk + index, index * steps, { homes, steps }, rows);
      },
      starts: Array.from({ length: Math.ceil(homes / homesPerChunk) + 1 }, (_, chunk) => Math.min(homes, chunk * homesPerChunk) * steps),
    };
  },
};

function fillHome(index: number, first: number, { homes, steps }: HomeRequest, { home, hour, power }: HomeRows): void {
  const random = createRandomFrom(SEED, index * (NUMBERS_PER_HOME + 2 * steps));
  const normal = createGaussian(random);
  const strange = index - (homes - STRANGE);
  const habit = getHabit(index, homes);
  const size = Math.exp(normal() * 0.28);
  const [wake, dinner] = [7 + normal() * 0.8, 19 + normal() * 0.9];
  const [morning, evening, base] = [0.55 * size * (0.7 + 0.6 * random()), 1.15 * size * (0.7 + 0.6 * random()), 0.16 + 0.12 * random()];
  const [sun, cloud, phase] = [1.5 + random(), random() * 3, random() * 9];
  const [breaks, returns] = [9 + strange, 14 + strange * 0.6];
  let drift = 0;
  for (let step = 0; step < steps; step += 1) {
    const at = step / (steps - 1) * 24;
    drift = drift * 0.9 + normal() * 0.018 * size;
    let value = base + morning * bump(at, wake, 1.1) + 0.3 * size * bump(at, 13, 2.2) + evening * bump(at, dinner, 1.9) + drift + 0.03 * Math.sin(at * 9 + phase);
    if (habit === 1) value -= sun * Math.max(0, bump(at, 13, 3.1) - 0.05) * (1 - 0.12 * Math.abs(Math.sin(at * 2.3 + cloud)));
    else if (habit === 2) value = base + 0.5 * size * bump(at, 16, 1.6) + 1.2 * size * (bump(at, 2, 1.8) + bump(at, 26, 1.8)) + drift;
    else if (habit === 3) value = 2.9 + strange * 0.09 + drift * 0.6;
    else if (habit === 4 && at > breaks && at < returns) value = 0;
    else if (habit === 5) value += (at * 0.7 + phase) % 1 < 0.3 ? 1.7 : 0;
    hour[first + step] = at;
    home[first + step] = index;
    power[first + step] = value;
  }
}
