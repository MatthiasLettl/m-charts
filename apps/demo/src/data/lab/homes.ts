import { createRandom } from './random.ts';

/** How a home uses electricity. The last three are strange. */
export const HABITS = ['usual', 'solar', 'night', 'stuck', 'outage', 'pulse'] as const;
export type Habit = (typeof HABITS)[number];
/** No home uses or returns more than this. */
export const KILOWATTS = { max: 5, min: -2.5 } as const;
export const FIRST_STRANGE = HABITS.indexOf('stuck');

/** One day of electricity, home after home, each from midnight to midnight. */
export interface Homes {
  /** The index of its habit in `HABITS`, per home. Strange homes come last. */
  readonly habits: Uint8Array<ArrayBuffer>;
  /** Hours since midnight, per row. */
  readonly hour: Float32Array<ArrayBuffer>;
  /** The home of each row. */
  readonly home: Uint16Array<ArrayBuffer>;
  /** Kilowatts, below 0 for homes that feed in. */
  readonly power: Float32Array<ArrayBuffer>;
}

const STRANGE = 9;
const bump = (hour: number, at: number, width: number) => Math.exp(-(((hour - at) / width) ** 2));

export function createHomes(homes: number, steps: number, onProgress: (share: number) => void = () => {}): Homes {
  const random = createRandom(24);
  const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const [hour, home, power, habits] = [new Float32Array(homes * steps), new Uint16Array(homes * steps), new Float32Array(homes * steps), new Uint8Array(homes)];
  for (let index = 0; index < homes; index += 1) {
    if ((index & 511) === 0) onProgress(index / homes);
    const strange = index - (homes - STRANGE);
    const pick = random();
    const habit = strange >= 0 ? FIRST_STRANGE + strange % 3 : pick < 0.14 ? 1 : pick < 0.21 ? 2 : 0;
    habits[index] = habit;
    const size = Math.exp(normal() * 0.28);
    const [wake, dinner] = [7 + normal() * 0.8, 19 + normal() * 0.9];
    const [morning, evening, base] = [0.55 * size * (0.7 + 0.6 * random()), 1.15 * size * (0.7 + 0.6 * random()), 0.16 + 0.12 * random()];
    const [sun, cloud, phase] = [1.5 + random(), random() * 3, random() * 9];
    const [breaks, returns] = [9 + strange, 14 + strange * 0.6];
    let drift = 0;
    for (let step = 0; step < steps; step += 1) {
      const row = index * steps + step;
      const at = step / (steps - 1) * 24;
      drift = drift * 0.9 + normal() * 0.018 * size;
      let value = base + morning * bump(at, wake, 1.1) + 0.3 * size * bump(at, 13, 2.2) + evening * bump(at, dinner, 1.9) + drift + 0.03 * Math.sin(at * 9 + phase);
      if (habit === 1) value -= sun * Math.max(0, bump(at, 13, 3.1) - 0.05) * (1 - 0.12 * Math.abs(Math.sin(at * 2.3 + cloud)));
      else if (habit === 2) value = base + 0.5 * size * bump(at, 16, 1.6) + 1.2 * size * (bump(at, 2, 1.8) + bump(at, 26, 1.8)) + drift;
      else if (habit === 3) value = 2.9 + strange * 0.09 + drift * 0.6;
      else if (habit === 4 && at > breaks && at < returns) value = 0;
      else if (habit === 5) value += (at * 0.7 + phase) % 1 < 0.3 ? 1.7 : 0;
      hour[row] = at;
      home[row] = index;
      power[row] = value;
    }
  }
  onProgress(1);
  return { habits, home, hour, power };
}
